import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { loadRepliesInbox, replyTabForKind } from "../lib/services/replies-inbox.js";
import { eventItem } from "../lib/services/notifications.js";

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
        in(column, values) { call.filters.push(["in", column, values]); return builder; },
        limit() { return builder; },
        order() { return builder; },
        select(columns) { if (call.op === "select") call.columns = columns; return builder; },
        then(resolve, reject) { return Promise.resolve(respond(table, call)).then(resolve, reject); },
      };
      return builder;
    },
  };
}

const NOW = new Date("2026-12-19T21:00:00Z");

function inboxSupabase({ eventsError = null, reads = [] } = {}) {
  return fakeSupabase((table, call) => {
    if (table === "inbound_events") {
      if (eventsError) return { data: null, error: { message: eventsError } };
      const kinds = call.filters.find((entry) => entry[0] === "in" && entry[1] === "kind")?.[2] || [];
      const rows = [
        {
          contact: { company: "Acme HVAC", email: "pat@acme.test", first_name: "Pat", last_name: "Lee", id: "c-pat", practice_name: null },
          contact_id: "c-pat",
          detail: { matched_by: "from" },
          from_email: "pat@acme.test",
          id: "11111111-1111-4111-8111-111111111111",
          kind: "human_reply",
          mailbox: "cam@automate305.com",
          received_at: "2026-12-18T20:25:00Z",
          subject: "Re: quick question",
        },
        {
          contact: { company: null, email: "owner@clinic.test", first_name: "Ann", last_name: "Cole", id: "c-ann", practice_name: "Cole Derm" },
          contact_id: "c-ann",
          detail: { resume_on: "2026-12-22" },
          from_email: "ann@clinic.test",
          id: "22222222-2222-4222-8222-222222222222",
          kind: "auto_reply",
          mailbox: "tamiko@aestheticdevicepro.com",
          received_at: "2026-12-18T19:00:00Z",
          subject: "Automatic reply",
        },
        {
          contact: { company: "Acme HVAC", email: "pat@acme.test", first_name: "Pat", last_name: "Lee", id: "c-pat", practice_name: null },
          contact_id: "c-pat",
          detail: { candidates: ["pat@acme.test"], kind: "human", matched_by: "domain" },
          from_email: "office@acme.test",
          id: "33333333-3333-4333-8333-333333333333",
          kind: "review",
          mailbox: "cam@automate305.com",
          received_at: "2026-12-18T18:00:00Z",
          subject: "Who is this?",
        },
        {
          contact: { company: "Gone Co", email: "gone@example.com", first_name: "Gone", last_name: null, id: "c-gone", practice_name: null },
          contact_id: "c-gone",
          detail: { smtp_code: "550" },
          from_email: "mailer-daemon@example.com",
          id: "44444444-4444-4444-8444-444444444444",
          kind: "bounce_hard",
          mailbox: "cam@automate305.com",
          received_at: "2026-12-18T17:00:00Z",
          subject: "Undeliverable",
        },
      ];
      return { data: rows.filter((row) => kinds.includes(row.kind)), error: null };
    }
    if (table === "senders") {
      return {
        data: [
          { campaign: "hvac", email: "cam@automate305.com" },
          { campaign: "aesthetic", email: "tamiko@aestheticdevicepro.com" },
        ],
        error: null,
      };
    }
    if (table === "enrollments") {
      return {
        data: [
          { completed_at: "2026-12-18T20:25:00Z", contact_id: "c-pat", enrolled_at: "2026-12-10T12:00:00Z", sequence: { campaign: "hvac", name: "hvac_a" }, status: "replied" },
          { completed_at: null, contact_id: "c-ann", enrolled_at: "2026-12-10T12:00:00Z", sequence: { campaign: "aesthetic", name: "dp4_b" }, status: "paused" },
        ],
        error: null,
      };
    }
    if (table === "notification_reads") {
      const keys = call.filters.find((entry) => entry[0] === "in")?.[2] || [];
      return { data: reads.filter((key) => keys.includes(key)).map((key) => ({ item_key: key })), error: null };
    }
    return { data: [], error: null };
  });
}

test("the replies inbox lists human, review, and auto-replies with brand, sequence, and ET time", async () => {
  const result = await loadRepliesInbox(inboxSupabase({ reads: ["event:11111111-1111-4111-8111-111111111111"] }), { now: NOW });
  assert.equal(result.available, true);
  assert.deepEqual(result.items.map((item) => item.kind), ["human_reply", "auto_reply", "review"]);
  const human = result.items[0];
  assert.equal(human.name, "Pat Lee");
  assert.equal(human.email, "pat@acme.test");
  assert.equal(human.company, "Acme HVAC");
  assert.equal(human.mailbox, "cam@automate305.com");
  assert.equal(human.campaign, "hvac");
  assert.equal(human.sequenceName, "hvac_a");
  assert.equal(human.subject, "Re: quick question");
  assert.equal(human.read, true);
  assert.equal(human.receivedAtEt, "Dec 18, 2026, 3:25 PM EST");
  assert.equal(result.items[1].company, "Cole Derm");
  assert.equal(result.items[1].campaign, "aesthetic");
  assert.equal(result.items[1].sequenceName, "dp4_b");
  assert.equal(result.unreadHuman, 0);
  assert.equal(result.unread, 2);
});

test("a missing inbound_events table fails soft", async () => {
  const result = await loadRepliesInbox(inboxSupabase({ eventsError: 'relation "inbound_events" does not exist' }), { now: NOW });
  assert.equal(result.available, false);
  assert.deepEqual(result.items, []);
  assert.equal(result.unread, 0);
});

test("reply notification links open the Replies inbox and keep bounce links on contacts", () => {
  const reply = eventItem({
    contact: { email: "pat@acme.test", first_name: "Pat", last_name: "Lee" },
    detail: { matched_by: "from" },
    from_email: "pat@acme.test",
    id: "11111111-1111-4111-8111-111111111111",
    kind: "human_reply",
    mailbox: "cam@automate305.com",
    received_at: "2026-12-18T20:25:00Z",
    subject: "Re: hi",
  });
  assert.equal(reply.href, "/replies?id=11111111-1111-4111-8111-111111111111");
  const bounce = eventItem({
    contact: { email: "gone@example.com", first_name: "Gone", last_name: null },
    detail: { diagnostic: "no", smtp_code: "550", status: "5.1.1" },
    from_email: "mailer-daemon@example.com",
    id: "e3",
    kind: "bounce_hard",
    mailbox: "cam@automate305.com",
    received_at: "2026-12-18T17:00:00Z",
    subject: "Undeliverable",
  });
  assert.equal(bounce.href, "/contacts?q=gone%40example.com");
});

test("reply tabs map kinds onto the inbox filters", () => {
  assert.equal(replyTabForKind("human_reply"), "human");
  assert.equal(replyTabForKind("review"), "review");
  assert.equal(replyTabForKind("auto_reply"), "auto");
  assert.equal(replyTabForKind("bounce_hard"), "all");
});

test("the notification panel is portaled above page cards", async () => {
  const bell = await readFile(new URL("../components/dashboard/notification-bell.tsx", import.meta.url), "utf8");
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(bell, /createPortal/);
  assert.match(bell, /document\.body/);
  assert.match(css, /\.bell-panel-portal\s*\{[^}]*position:\s*fixed/);
  assert.match(css, /\.bell-panel-portal\s*\{[^}]*z-index:\s*80/);
});
