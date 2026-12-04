import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  detectAutoReply,
  oooResumeDays,
  parseBounce,
  parseReturnDate,
  resumeOnFor,
} from "../lib/services/inbound-classify.js";
import { pauseContactForOoo, resumeDueOooEnrollments } from "../lib/services/ooo-pause.js";
import { syncProspectReplies } from "../lib/services/reply-sync.js";
import { loadNotifications, markNotificationsRead, runItems, validNotificationKeys } from "../lib/services/notifications.js";

// A small PostgREST stand-in. `respond(table, call)` returns { data, error }.
function fakeSupabase(respond) {
  const calls = [];
  return {
    calls,
    from(table) {
      const call = { filters: [], op: "select", payload: null, table };
      calls.push(call);
      const builder = {
        eq(column, value) { call.filters.push(["eq", column, value]); return builder; },
        gte(column, value) { call.filters.push(["gte", column, value]); return builder; },
        ilike(column, value) { call.filters.push(["ilike", column, value]); return builder; },
        in(column, values) { call.filters.push(["in", column, values]); return builder; },
        limit() { return builder; },
        lte(column, value) { call.filters.push(["lte", column, value]); return builder; },
        neq(column, value) { call.filters.push(["neq", column, value]); return builder; },
        order() { return builder; },
        select(columns) { if (call.op === "select") call.columns = columns; return builder; },
        then(resolve, reject) { return Promise.resolve(respond(table, call)).then(resolve, reject); },
        update(payload) { call.op = "update"; call.payload = payload; return builder; },
        upsert(payload, options) { call.op = "upsert"; call.payload = payload; call.options = options; return builder; },
      };
      return builder;
    },
  };
}

const ENV = { SMTP_PASS_CAM: "cam-app-password" };
const SENDERS = [{ campaign: "hvac", email: "cam@automate305.com", host: "smtp.gmail.com" }];
const NOW = new Date("2026-12-03T20:00:00Z");

function raw(headers, body) {
  return Buffer.from(`${Object.entries(headers).map(([key, value]) => `${key}: ${value}`).join("\r\n")}\r\n\r\n${body}`);
}

// ── Out-of-office detection ──────────────────────────────────
test("auto-reply headers mark an out-of-office; Auto-Submitted: no does not", () => {
  assert.equal(detectAutoReply({ headers: { "auto-submitted": "auto-replied" } }).auto, true);
  assert.equal(detectAutoReply({ headers: { "x-autoreply": "yes" } }).auto, true);
  assert.equal(detectAutoReply({ headers: { "x-autorespond": "1" } }).auto, true);
  assert.equal(detectAutoReply({ headers: { precedence: "auto_reply" } }).auto, true);
  assert.equal(detectAutoReply({ headers: { "auto-submitted": "no" }, subject: "Re: quick question", text: "Sounds good, call me." }).auto, false);
  assert.equal(detectAutoReply({ headers: { precedence: "bulk" }, subject: "Re: hi", text: "Thanks" }).auto, false);
});

test("out-of-office subjects are caught in several languages", () => {
  for (const subject of [
    "Automatic reply: Quick question",
    "Out of Office: Re: HVAC follow up",
    "Respuesta automática: hola",
    "Fuera de la oficina",
    "Réponse automatique : votre message",
    "Abwesenheitsnotiz: Ihre Nachricht",
    "Resposta automática",
    "Fuori ufficio",
    "Afwezig",
  ]) {
    assert.equal(detectAutoReply({ subject }).auto, true, subject);
  }
});

test("out-of-office body wording counts only on a short note", () => {
  assert.equal(detectAutoReply({ subject: "Re: hi", text: "I am currently out of the office with limited access to email." }).auto, true);
  assert.equal(detectAutoReply({ subject: "Re: hi", text: "Estoy fuera de la oficina hasta el lunes." }).auto, true);
  const longHuman = `I'm on vacation right now but this is interesting. ${"Tell me more about pricing and setup. ".repeat(50)}`;
  assert.equal(detectAutoReply({ subject: "Re: hi", text: longHuman }).auto, false);
  assert.equal(detectAutoReply({ subject: "Re: hi", text: "Not interested, thanks." }).auto, false);
});

// ── Return dates ─────────────────────────────────────────────
test("return dates are read in common formats and the latest one wins", () => {
  assert.equal(parseReturnDate("Out until Monday, December 8th.", "2026-12-03"), "2026-12-08");
  assert.equal(parseReturnDate("Away Dec 1 to Dec 9, 2026", "2026-12-03"), "2026-12-09");
  assert.equal(parseReturnDate("Back on 12/10", "2026-12-03"), "2026-12-10");
  assert.equal(parseReturnDate("Back 2026-12-15", "2026-12-03"), "2026-12-15");
  assert.equal(parseReturnDate("Regreso el 15 de diciembre", "2026-12-03"), "2026-12-15");
  assert.equal(parseReturnDate("De retour le 9 décembre", "2026-12-03"), "2026-12-09");
  assert.equal(parseReturnDate("Ab dem 10.12. wieder im Büro", "2026-12-03"), "2026-12-10");
});

test("a return date without a year rolls into next year, and past or far dates are ignored", () => {
  assert.equal(parseReturnDate("Back January 5", "2026-12-20"), "2027-01-05");
  assert.equal(parseReturnDate("I was out November 20", "2026-12-03"), null);
  assert.equal(parseReturnDate("Back 2027-06-01", "2026-12-03"), null);
  assert.equal(parseReturnDate("I am out of the office.", "2026-12-03"), null);
});

// ── Resume scheduling ────────────────────────────────────────
test("resume is the next business day after the return date, capped at 30 days", () => {
  // Fri Dec 11 -> Mon Dec 14
  assert.equal(resumeOnFor({ receivedOn: "2026-12-03", returnDate: "2026-12-11" }), "2026-12-14");
  // Tue Dec 8 -> Wed Dec 9
  assert.equal(resumeOnFor({ receivedOn: "2026-12-03", returnDate: "2026-12-08" }), "2026-12-09");
  // No date: 7 days (Thu Dec 10)
  assert.equal(resumeOnFor({ receivedOn: "2026-12-03" }), "2026-12-10");
  // Default lands on Sat Dec 5 -> Mon Dec 7
  assert.equal(resumeOnFor({ defaultDays: 2, receivedOn: "2026-12-03" }), "2026-12-07");
  // Far return date is capped at 30 days out
  assert.equal(resumeOnFor({ receivedOn: "2026-12-03", returnDate: "2027-02-20" }), "2027-01-02");
});

test("the default resume delay is configurable and bounded", () => {
  assert.equal(oooResumeDays({}), 7);
  assert.equal(oooResumeDays({ OOO_RESUME_DAYS: "10" }), 10);
  assert.equal(oooResumeDays({ OOO_RESUME_DAYS: "90" }), 30);
  assert.equal(oooResumeDays({ OOO_RESUME_DAYS: "zero" }), 7);
});

// ── Bounces ──────────────────────────────────────────────────
const GMAIL_DSN = raw({
  "Content-Type": 'multipart/report; report-type=delivery-status; boundary="b1"',
  From: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>",
  "Message-ID": "<dsn-1@mx.google.com>",
  Subject: "Delivery Status Notification (Failure)",
}, [
  "--b1", "Content-Type: text/plain", "", "Address not found", "",
  "--b1", "Content-Type: message/delivery-status", "",
  "Final-Recipient: rfc822; gone@example.com", "Action: failed", "Status: 5.1.1",
  "Diagnostic-Code: smtp; 550-5.1.1 The email account that you tried to reach does not exist.", "",
  "--b1", "Content-Type: text/rfc822-headers", "",
  "Message-ID: <outbox-step1@automate305.com>", "To: gone@example.com", "",
  "--b1--",
].join("\r\n"));

test("a Gmail DSN gives the recipient, a hard 5.1.1 status and the original Message-ID", () => {
  const bounce = parseBounce(GMAIL_DSN, { headers: { "message-id": "<dsn-1@mx.google.com>" } });
  assert.equal(bounce.recipient, "gone@example.com");
  assert.equal(bounce.status, "5.1.1");
  assert.equal(bounce.hard, true);
  assert.deepEqual(bounce.originalMessageIds, ["<outbox-step1@automate305.com>"]);
});

test("a Microsoft 550 5.4.1 is hard and a 4.4.7 delay is soft", () => {
  const microsoft = parseBounce(raw({ From: "postmaster@outlook.com", Subject: "Undeliverable: Quick question" },
    "Delivery has failed to these recipients or groups:\n\nyolanda@example.com\n\nRemote server returned '550 5.4.1 Recipient address rejected: Access denied'\n\nX-Failed-Recipients: yolanda@example.com"),
  { headers: { "x-failed-recipients": "yolanda@example.com" } });
  assert.equal(microsoft.hard, true);
  assert.equal(microsoft.smtpCode, "550");
  assert.equal(microsoft.status, "5.4.1");
  assert.equal(microsoft.recipient, "yolanda@example.com");

  const delayed = parseBounce(raw({ From: "mailer-daemon@hostinger.com" },
    "Final-Recipient: rfc822; slow@example.com\nStatus: 4.4.7\nDiagnostic-Code: smtp; 451 4.4.7 delivery delayed"));
  assert.equal(delayed.hard, false);
  assert.equal(delayed.soft, true);
});

// ── Reply sync end to end (fake inbox + fake database) ───────
function syncHarness({ contacts = [], events = "ok", seenKeys = [], sends = [] } = {}) {
  const seen = new Set(seenKeys);
  const supabase = fakeSupabase((table, call) => {
    if (table === "senders") return { data: SENDERS, error: null };
    if (table === "contacts") {
      const filter = call.filters.find((entry) => entry[0] === "in" || entry[0] === "ilike");
      if (!filter) return { data: [], error: null };
      if (filter[0] === "ilike") {
        const domain = filter[2].replace("%@", "");
        return { data: contacts.filter((row) => row.email.endsWith(`@${domain}`)), error: null };
      }
      return { data: contacts.filter((row) => filter[2].includes(filter[1] === "id" ? row.id : row.email)), error: null };
    }
    if (table === "send_log") {
      const ids = call.filters.find((entry) => entry[0] === "in")[2];
      return { data: sends.filter((row) => ids.includes(row.message_id)), error: null };
    }
    if (table === "inbound_events") {
      if (events !== "ok") return { data: null, error: { message: 'relation "inbound_events" does not exist' } };
      if (seen.has(call.payload.message_key)) return { data: [], error: null };
      seen.add(call.payload.message_key);
      return { data: [{ id: `ev-${seen.size}` }], error: null };
    }
    return { data: [], error: null };
  });
  const actions = { bounced: [], paused: [], stopped: [] };
  const options = {
    environment: ENV,
    now: NOW,
    pauseOoo: async (_db, contactId, { resumeOn }) => { actions.paused.push({ contactId, resumeOn }); return { paused: 1 }; },
    stopBounce: async (_db, email, reason) => { actions.bounced.push({ email, reason }); return { contact_found: true }; },
    stopReply: async (_db, email, reason) => { actions.stopped.push({ email, reason }); return { contact_found: true }; },
  };
  return { actions, options, supabase };
}

const OOO_MESSAGE = {
  from: "pat@acme.test",
  messageId: "<ooo-1@acme.test>",
  receivedAt: new Date("2026-12-03T15:00:00Z"),
  source: raw({ "Auto-Submitted": "auto-replied", Subject: "Automatic reply: Quick question" }, "I am out of the office until December 10."),
  subject: "Automatic reply: Quick question",
};

test("an out-of-office pauses the contact with a resume date and does not stop the sequence", async () => {
  const { actions, options, supabase } = syncHarness({ contacts: [{ email: "pat@acme.test", id: "c-pat" }] });
  const result = await syncProspectReplies(supabase, { ...options, listMessages: async () => [OOO_MESSAGE] });
  assert.deepEqual(actions.stopped, []);
  assert.deepEqual(actions.paused, [{ contactId: "c-pat", resumeOn: "2026-12-11" }]);
  assert.equal(result.paused, 1);
  const event = supabase.calls.find((call) => call.table === "inbound_events");
  assert.equal(event.payload.kind, "auto_reply");
  assert.equal(event.payload.detail.resume_on, "2026-12-11");
});

test("an out-of-office already handled is not paused again after it resumes", async () => {
  const { actions, options, supabase } = syncHarness({ contacts: [{ email: "pat@acme.test", id: "c-pat" }], seenKeys: ["<ooo-1@acme.test>"] });
  await syncProspectReplies(supabase, { ...options, listMessages: async () => [OOO_MESSAGE] });
  assert.deepEqual(actions.paused, []);
  assert.deepEqual(actions.stopped, []);
});

test("a human reply still stops the sequence, even alongside an out-of-office", async () => {
  const { actions, options, supabase } = syncHarness({ contacts: [{ email: "pat@acme.test", id: "c-pat" }] });
  const human = { from: "pat@acme.test", messageId: "<h-1@acme.test>", receivedAt: new Date("2026-12-03T16:00:00Z"), source: raw({ Subject: "Re: Quick question" }, "Yes, send me pricing."), subject: "Re: Quick question" };
  await syncProspectReplies(supabase, { ...options, listMessages: async () => [OOO_MESSAGE, human] });
  assert.deepEqual(actions.paused, []);
  assert.equal(actions.stopped.length, 1);
  assert.equal(actions.stopped[0].email, "pat@acme.test");
});

test("without the event table an out-of-office falls back to stopping, as today", async () => {
  const { actions, options, supabase } = syncHarness({ contacts: [{ email: "pat@acme.test", id: "c-pat" }], events: "missing" });
  const result = await syncProspectReplies(supabase, { ...options, listMessages: async () => [OOO_MESSAGE] });
  assert.deepEqual(actions.paused, []);
  assert.equal(actions.stopped.length, 1);
  assert.equal(result.eventLog, "unavailable");
});

test("a reply from a different address is matched by In-Reply-To to the original contact", async () => {
  const { actions, options, supabase } = syncHarness({
    contacts: [{ email: "owner@acme.test", id: "c-owner" }],
    sends: [{ contact_id: "c-owner", message_id: "<step1-abc@automate305.com>" }],
  });
  const message = {
    from: "assistant@acme-mail.test",
    inReplyTo: "<step1-abc@automate305.com>",
    messageId: "<r-2@acme-mail.test>",
    receivedAt: new Date("2026-12-03T17:00:00Z"),
    source: raw({ "In-Reply-To": "<step1-abc@automate305.com>", Subject: "Re: Quick question" }, "He asked me to set up a call."),
    subject: "Re: Quick question",
  };
  await syncProspectReplies(supabase, { ...options, listMessages: async () => [message] });
  assert.equal(actions.stopped.length, 1);
  assert.equal(actions.stopped[0].email, "owner@acme.test");
  assert.match(actions.stopped[0].reason, /matched by thread/);
});

test("a same-domain colleague with no thread match is flagged for review, not stopped", async () => {
  const { actions, options, supabase } = syncHarness({ contacts: [{ email: "owner@acme.test", id: "c-owner" }] });
  const message = { from: "office@acme.test", messageId: "<r-3@acme.test>", receivedAt: NOW, source: raw({ Subject: "Re: hi" }, "Who is this?"), subject: "Re: hi" };
  const result = await syncProspectReplies(supabase, { ...options, listMessages: async () => [message] });
  assert.deepEqual(actions.stopped, []);
  assert.equal(result.review, 1);
  const event = supabase.calls.find((call) => call.table === "inbound_events");
  assert.equal(event.payload.kind, "review");
  assert.deepEqual(event.payload.detail.candidates, ["owner@acme.test"]);
});

test("a hard bounce marks the contact bounced; a soft bounce only goes to the bell", async () => {
  const { actions, options, supabase } = syncHarness({
    contacts: [{ bounced: false, email: "gone@example.com", id: "c-gone" }, { bounced: false, email: "slow@example.com", id: "c-slow" }],
  });
  const soft = { from: "mailer-daemon@hostinger.com", messageId: "<dsn-2@hostinger>", receivedAt: NOW, source: raw({ Subject: "Delayed" }, "Final-Recipient: rfc822; slow@example.com\nStatus: 4.4.7"), subject: "Delayed" };
  const hard = { from: "mailer-daemon@googlemail.com", messageId: "<dsn-1@mx.google.com>", receivedAt: NOW, source: GMAIL_DSN, subject: "Delivery Status Notification (Failure)" };
  const result = await syncProspectReplies(supabase, { ...options, listMessages: async () => [hard, soft] });
  assert.deepEqual(actions.bounced.map((entry) => entry.email), ["gone@example.com"]);
  assert.match(actions.bounced[0].reason, /^Hard bounce: .*5\.1\.1/);
  assert.deepEqual(result.bounces, { hard: 1, soft: 1, unmatched: 0 });
  const kinds = supabase.calls.filter((call) => call.table === "inbound_events").map((call) => call.payload.kind);
  assert.deepEqual(kinds.sort(), ["bounce_hard", "bounce_soft"]);
});

test("a bounce for a contact that is already bounced is not applied twice", async () => {
  const { actions, options, supabase } = syncHarness({ contacts: [{ bounced: true, email: "gone@example.com", id: "c-gone" }] });
  const hard = { from: "mailer-daemon@googlemail.com", messageId: "<dsn-1@mx.google.com>", receivedAt: NOW, source: GMAIL_DSN, subject: "x" };
  await syncProspectReplies(supabase, { ...options, listMessages: async () => [hard] });
  assert.deepEqual(actions.bounced, []);
});

// ── Pause and resume in the database ─────────────────────────
test("pausing keeps the step, never moves the send date earlier, and leaves held steps alone", async () => {
  const supabase = fakeSupabase((table, call) => {
    if (call.op === "select") {
      return { data: [
        { id: "e-active", next_send_date: "2026-12-04", pause_reason: null, status: "active" },
        { id: "e-later", next_send_date: "2026-12-20", pause_reason: null, status: "active" },
        { id: "e-manual", next_send_date: "2026-12-04", pause_reason: "manual", status: "paused" },
      ], error: null };
    }
    return { data: null, error: null };
  });
  const result = await pauseContactForOoo(supabase, "c-pat", { now: NOW, resumeOn: "2026-12-11" });
  assert.equal(result.paused, 2);
  const select = supabase.calls[0];
  assert.deepEqual(select.filters.find((entry) => entry[1] === "status")[2], ["active", "paused"]);
  const updates = supabase.calls.filter((call) => call.op === "update");
  assert.deepEqual(updates.map((call) => [call.filters[0][2], call.payload.next_send_date]), [["e-active", "2026-12-11"], ["e-later", "2026-12-20"]]);
  for (const call of updates) {
    assert.equal(call.payload.status, "paused");
    assert.equal(call.payload.pause_reason, "ooo");
    assert.equal(Object.hasOwn(call.payload, "current_step"), false);
  }
});

test("resume reactivates only out-of-office pauses that are due today (ET)", async () => {
  const supabase = fakeSupabase((_table, call) => (call.op === "select"
    ? { data: [{ id: "e-1" }, { id: "e-2" }], error: null }
    : { data: null, error: null }));
  const result = await resumeDueOooEnrollments(supabase, { now: new Date("2026-12-11T04:30:00Z") });
  assert.equal(result.today, "2026-12-10");
  assert.equal(result.resumed, 2);
  const select = supabase.calls[0];
  assert.deepEqual(select.filters, [["eq", "status", "paused"], ["eq", "pause_reason", "ooo"], ["lte", "resume_on", "2026-12-10"]]);
  const update = supabase.calls[1];
  assert.equal(update.payload.status, "active");
  assert.equal(Object.hasOwn(update.payload, "current_step"), false);
  assert.equal(Object.hasOwn(update.payload, "next_send_date"), false);
});

test("resume fails soft before the migration", async () => {
  const supabase = fakeSupabase(() => ({ data: null, error: { message: "column enrollments.pause_reason does not exist" } }));
  const result = await resumeDueOooEnrollments(supabase, { now: NOW });
  assert.equal(result.ok, false);
  assert.equal(result.resumed, 0);
});

test("the daily send resumes due pauses before reading the queue, and daily-replies logs its run", async () => {
  const sendCron = await readFile(new URL("../pages/api/cron/daily-send.js", import.meta.url), "utf8");
  assert.ok(sendCron.indexOf("await resumeDueOooEnrollments") < sendCron.indexOf(".from('todays_queue')"));
  assert.ok(sendCron.indexOf("await resumeDueOooEnrollments") > sendCron.indexOf("await resetSendsForEasternDay"));
  const replyCron = await readFile(new URL("../pages/api/cron/daily-replies.js", import.meta.url), "utf8");
  assert.match(replyCron, /recordOutboxRun/);
  assert.match(replyCron, /job: 'daily-replies'/);
  const migration = await readFile(new URL("../supabase/migrations/20261203_inbound_events_ooo_notifications.sql", import.meta.url), "utf8");
  assert.match(migration, /add column if not exists resume_on date/);
  assert.match(migration, /message_key text not null unique/);
  assert.match(migration, /create table if not exists public\.notification_reads/);
  assert.doesNotMatch(migration, /\bdrop\b|\bdelete from\b|\btruncate\b/i);
});

// ── The bell's data query ────────────────────────────────────
function bellSupabase({ eventsError = null, reads = [] } = {}) {
  return fakeSupabase((table, call) => {
    if (table === "inbound_events") {
      if (eventsError) return { data: null, error: { message: eventsError } };
      return { data: [
        { contact: { email: "pat@acme.test", first_name: "Pat", last_name: "Lee" }, detail: { resume_on: "2026-12-11" }, from_email: "pat@acme.test", id: "e1", kind: "auto_reply", mailbox: "cam@automate305.com", received_at: "2026-12-03T15:00:00Z", subject: "Automatic reply" },
        { contact: { email: "owner@acme.test", first_name: null, last_name: null }, detail: { matched_by: "from" }, from_email: "owner@acme.test", id: "e2", kind: "human_reply", mailbox: "cam@automate305.com", received_at: "2026-12-03T14:28:00Z", subject: "Re: hi" },
        { contact: { email: "yl@example.com", first_name: "Yo", last_name: "L" }, detail: { diagnostic: "Access denied", smtp_code: "550", status: "5.4.1" }, from_email: "postmaster@outlook.com", id: "e3", kind: "bounce_hard", mailbox: "cam@automate305.com", received_at: "2026-12-03T14:30:00Z", subject: "Undeliverable" },
      ], error: null };
    }
    if (table === "send_log") {
      assert.deepEqual(call.filters.find((entry) => entry[0] === "neq"), ["neq", "status", "sent"]);
      return { data: [{ contact: { email: "x@example.com", first_name: "X", last_name: null }, error_message: "Connection timeout", id: "s1", sender: { email: "matt@aestheticdevicepro.com" }, sent_at: "2026-12-02T16:05:00Z", status: "failed", step: 2 }], error: null };
    }
    if (table === "outbox_run_log") {
      return { data: [
        { campaign: null, details: { blockedCampaigns: [{ campaign: "hvac", reason: "automate305.com is listed on SURBL" }] }, id: "r1", job: "daily-send", run_at: "2026-12-02T14:05:00Z", status: "ok", stop_reason: null },
        { campaign: null, details: {}, id: "r2", job: "daily-send", run_at: "2026-12-02T13:05:00Z", status: "ok", stop_reason: "Nothing in queue today" },
        { campaign: null, details: {}, id: "r3", job: "daily-send", run_at: "2026-12-01T13:38:36Z", status: "error", stop_reason: "Contact suppression lookup failed. No email was sent." },
      ], error: null };
    }
    if (table === "notification_reads") {
      const keys = call.filters.find((entry) => entry[0] === "in")[2];
      return { data: reads.filter((key) => keys.includes(key)).map((key) => ({ item_key: key })), error: null };
    }
    return { data: [], error: null };
  });
}

test("the bell lists replies, out-of-office, bounces, failed sends and blocked runs with ET times", async () => {
  const result = await loadNotifications(bellSupabase({ reads: ["event:e2"] }), { now: NOW });
  assert.deepEqual(result.items.map((item) => item.key), ["event:e1", "event:e3", "event:e2", "send:s1", "run:r1:hvac", "run:r3"]);
  assert.equal(result.unread, 5);
  const ooo = result.items[0];
  assert.equal(ooo.category, "auto_reply");
  assert.equal(ooo.contact, "Pat Lee");
  assert.equal(ooo.href, "/contacts?q=pat%40acme.test");
  assert.match(ooo.reason, /paused until Fri, Dec 11/);
  assert.equal(ooo.occurredAtEt, "Dec 3, 10:00 AM ET");
  assert.equal(result.items[1].label, "Hard bounce");
  assert.match(result.items[1].reason, /550 5\.4\.1 Access denied/);
  assert.equal(result.items[2].read, true);
  assert.equal(result.items[3].mailbox, "matt@aestheticdevicepro.com");
  assert.match(result.items[3].reason, /Step 2: Connection timeout/);
  assert.match(result.items[4].reason, /SURBL/);
  assert.equal(result.items[5].label, "Run error");
});

test("a missing source drops only that source", async () => {
  const result = await loadNotifications(bellSupabase({ eventsError: 'relation "inbound_events" does not exist' }), { now: NOW });
  assert.deepEqual(result.unavailable, ["inbound_events"]);
  assert.ok(result.items.every((item) => !item.key.startsWith("event:")));
});

test("quiet runs are not notifications and keys are validated before being saved", async () => {
  assert.deepEqual(runItems({ details: {}, id: "r", job: "daily-send", run_at: "2026-12-02T13:05:00Z", status: "stopped", stop_reason: "No email was sent." }), []);
  assert.deepEqual(validNotificationKeys(["event:e1", "event:e1", "drop table", "run:r1:hvac", ""]), ["event:e1", "run:r1:hvac"]);
  const supabase = fakeSupabase(() => ({ data: null, error: null }));
  const result = await markNotificationsRead(supabase, ["event:e1", "nope"], { now: NOW });
  assert.equal(result.marked, 1);
  assert.deepEqual(supabase.calls[0].payload, [{ item_key: "event:e1", read_at: NOW.toISOString() }]);
  assert.equal(supabase.calls[0].options.onConflict, "item_key");
});
