import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { mergeTemplate, renderCampaignEmail, replySubject, resolveSentBody } from "../lib/services/email-render.js";
import { loadContactThread } from "../lib/services/contact-thread.js";
import { sendManualReply } from "../lib/services/manual-reply.js";

test("campaign rendering matches the send-time merge and footer", () => {
  const body = renderCampaignEmail(
    "Hi {{first_name}}, {{company}} in {{area}}.",
    { area: "Brickell", campaign: "hvac", company: "Acme HVAC", first_name: "Pat" },
    { name: "Cam", signature: "Cam" },
  );
  assert.match(body, /^Hi Pat, Acme HVAC in Brickell\./);
  assert.match(body, /Not interested\? Just reply "unsubscribe"/);
  assert.equal(mergeTemplate("{{sender_name}}", {}, { name: "Tamiko" }), "Tamiko");
});

test("a stored body wins; a missing body is reconstructed from the template", () => {
  const stored = resolveSentBody({
    contact: { first_name: "Pat" },
    sender: { name: "Cam" },
    storedBody: "Exact sent text",
    templateBody: "Hi {{first_name}}",
  });
  assert.deepEqual(stored, { body: "Exact sent text", reconstructed: false });
  const rebuilt = resolveSentBody({
    contact: { campaign: "hvac", company: "Acme", first_name: "Pat" },
    sender: { name: "Cam", signature: "Cam" },
    storedBody: null,
    templateBody: "Hi {{first_name}} at {{company}}",
  });
  assert.equal(rebuilt.reconstructed, true);
  assert.match(rebuilt.body, /^Hi Pat at Acme/);
});

test("reply subjects get a single Re: prefix", () => {
  assert.equal(replySubject("quick question"), "Re: quick question");
  assert.equal(replySubject("Re: quick question"), "Re: quick question");
});

function fakeSupabase(respond) {
  return {
    from(table) {
      const call = { filters: [], table };
      const builder = {
        eq(column, value) { call.filters.push(["eq", column, value]); return builder; },
        in(column, values) { call.filters.push(["in", column, values]); return builder; },
        insert(payload) { call.op = "insert"; call.payload = payload; return builder; },
        limit() { return builder; },
        maybeSingle() { call.single = true; return builder; },
        order() { return builder; },
        select() { return builder; },
        then(resolve, reject) { return Promise.resolve(respond(table, call)).then(resolve, reject); },
        update(payload) { call.op = "update"; call.payload = payload; return builder; },
      };
      return builder;
    },
  };
}

test("the contact thread merges sends, replies, auto-replies, and bounces in time order", async () => {
  const supabase = fakeSupabase((table) => {
    if (table === "contacts") {
      return { data: { area: "Brickell", city: null, company: "Acme HVAC", email: "pat@acme.test", first_name: "Pat", id: "c-pat", last_name: "Lee", pain_point: null, personalized_line: null, personalized_paragraph: null, practice_name: null, website_observation: null }, error: null };
    }
    if (table === "send_log") {
      return { data: [{ body: null, enrollment_id: "e1", id: "s1", message_id: "<step1@automate305.com>", sender: { campaign: "hvac", email: "cam@automate305.com", id: "snd", name: "Cam", signature: "Cam" }, sent_at: "2026-12-18T14:00:00Z", status: "sent", step: 1, subject: "quick question", template: null, template_id: null }], error: null };
    }
    if (table === "inbound_events") {
      return { data: [
        { body: "Yes, send pricing.", detail: {}, from_email: "pat@acme.test", id: "r1", kind: "human_reply", mailbox: "cam@automate305.com", message_key: "<reply@acme.test>", received_at: "2026-12-18T16:00:00Z", subject: "Re: quick question" },
        { body: "I am out until Monday.", detail: {}, from_email: "pat@acme.test", id: "r2", kind: "auto_reply", mailbox: "cam@automate305.com", message_key: "<ooo@acme.test>", received_at: "2026-12-18T15:00:00Z", subject: "Automatic reply" },
        { body: null, detail: { diagnostic: "User unknown", smtp_code: "550", status: "5.1.1" }, from_email: "mailer-daemon@example.com", id: "r3", kind: "bounce_hard", mailbox: "cam@automate305.com", message_key: "<dsn@example.com>", received_at: "2026-12-18T17:00:00Z", subject: "Undeliverable" },
      ], error: null };
    }
    if (table === "enrollments") {
      return { data: [{ current_step: 1, id: "e1", sequence: { campaign: "hvac", name: "hvac_a" }, sequence_id: "seq", status: "replied" }], error: null };
    }
    if (table === "templates") {
      return { data: [{ body_text: "Hi {{first_name}} at {{company}}", id: "t1", sequence_id: "seq", step: 1, subject: "quick question" }], error: null };
    }
    return { data: [], error: null };
  });

  const thread = await loadContactThread(supabase, "c-pat");
  assert.equal(thread.contact.name, "Pat Lee");
  assert.deepEqual(thread.items.map((item) => item.kind), ["sent", "auto_reply", "human_reply", "bounce_hard"]);
  assert.equal(thread.items[0].reconstructed || thread.items[0].bodyNote?.includes("Reconstructed"), true);
  assert.match(thread.items[0].body, /Hi Pat at Acme HVAC/);
  assert.equal(thread.items[2].body, "Yes, send pricing.");
  assert.equal(thread.mailbox, "cam@automate305.com");
  assert.match(thread.items[0].occurredAtEt, /EST|EDT/);
});

test("manual reply refuses missing auth inputs and records a threaded send", async () => {
  const missing = await sendManualReply(fakeSupabase(() => ({ data: null, error: null })), { body: "", contactId: "c", mailbox: "cam@automate305.com" });
  assert.equal(missing.ok, false);

  const inserts = [];
  const supabase = fakeSupabase((table, call) => {
    if (table === "contacts") return { data: { bounced: false, email: "pat@acme.test", id: "c-pat", unsubscribed: false }, error: null };
    if (table === "senders" && call.op !== "update") return { data: { email: "cam@automate305.com", id: "snd", name: "Cam", reply_to: "cam@automate305.com", sends_today: 2 }, error: null };
    if (table === "send_log") { inserts.push(call.payload); return { data: null, error: null }; }
    return { data: null, error: null };
  });
  const sent = [];
  const result = await sendManualReply(supabase, {
    body: "Happy to send times.",
    contactId: "c-pat",
    createTransport: () => ({
      close() {},
      async sendMail(payload) { sent.push(payload); return { messageId: "manual-1@automate305.com" }; },
    }),
    environment: { SMTP_PASS_CAM: "app-password" },
    mailbox: "cam@automate305.com",
    subject: "quick question",
    threadMessageId: "<reply@acme.test>",
  });
  assert.equal(result.ok, true);
  assert.equal(sent[0].subject, "Re: quick question");
  assert.equal(sent[0].headers["In-Reply-To"], "<reply@acme.test>");
  assert.equal(inserts[0].body, "Happy to send times.");
  assert.equal(inserts[0].step, 0);
});

test("the body migration is additive and does not rewrite rows", async () => {
  const migration = await readFile(new URL("../supabase/migrations/20261219_send_log_and_inbound_bodies.sql", import.meta.url), "utf8");
  assert.match(migration, /alter table public\.send_log add column if not exists body text/);
  assert.match(migration, /alter table public\.inbound_events add column if not exists body text/);
  assert.doesNotMatch(migration, /\bupdate\b|\bdelete from\b|\btruncate\b|\bdrop\b/i);
});
