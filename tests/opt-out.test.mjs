import assert from "node:assert/strict";
import test from "node:test";

import { classifyInbound, isOptOutRequest } from "../lib/services/inbound-classify.js";
import { eventItem } from "../lib/services/notifications.js";
import { syncProspectReplies } from "../lib/services/reply-sync.js";
import { stopContactForUnsubscribe } from "../lib/services/stop-contact.js";

test("unsubscribe, remove, and stop are opt-outs; a longer note that merely says stop is not", () => {
  assert.equal(isOptOutRequest({ subject: "unsubscribe" }), true);
  assert.equal(isOptOutRequest({ subject: "Re: Unsubscribe" }), true);
  assert.equal(isOptOutRequest({ subject: "Fwd: stop" }), true);
  assert.equal(isOptOutRequest({ text: "Please remove me from this list." }), true);
  assert.equal(isOptOutRequest({ text: "stop emailing me" }), true);
  assert.equal(isOptOutRequest({ text: "STOP" }), true);
  assert.equal(isOptOutRequest({ text: "opt-out" }), true);
  assert.equal(isOptOutRequest({ text: "Please stop by the office next week." }), false);
  assert.equal(isOptOutRequest({ text: "Can you remove the old dispatch board?" }), false);
  assert.equal(isOptOutRequest({ subject: "Re: quick question", text: "Yes, send the pricing." }), false);
  assert.equal(isOptOutRequest({ subject: "Out of office", text: "I am out until Monday." }), false);
});

test("a quoted unsubscribe line does not opt the person out", () => {
  const source = [
    "Yes, let's talk Thursday.",
    "",
    "On Tue, Cam wrote:",
    "> Not interested? Just reply \"unsubscribe\" and I'll take you off the list.",
  ].join("\n");
  const classified = classifyInbound({
    from: "pat@example.com",
    source: `Subject: Re: quick question\r\n\r\n${source}`,
    subject: "Re: quick question",
  });

  assert.equal(classified.kind, "human");
});

test("a mailto subject of unsubscribe is an opt-out even with an empty body", () => {
  const classified = classifyInbound({
    from: "pat@example.com",
    subject: "unsubscribe",
    text: "",
  });

  assert.equal(classified.kind, "opt_out");
});

test("stopping an unsubscribe sets the contact flag and the enrollment status", async () => {
  const updates = [];
  const supabase = {
    from(table) {
      const builder = {
        eq() { return builder; },
        in() { return builder; },
        maybeSingle() {
          return Promise.resolve({ data: { id: "contact-1" }, error: null });
        },
        select() { return builder; },
        update(payload) {
          updates.push({ payload, table });
          return builder;
        },
        then(resolve, reject) {
          const rows = table === "enrollments" ? [{ id: "held-1" }] : [];
          return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
    rpc(name, args) {
      updates.push({ args, name });
      return Promise.resolve({ data: { contact_found: true, contact_id: "contact-1" }, error: null });
    },
  };

  const result = await stopContactForUnsubscribe(supabase, "Pat@Example.com");

  assert.equal(result.enrollments_stood_down, 1);
  assert.equal(updates[0].args.suppression_source, "opt-out");
  assert.equal(updates[1].payload.status, "unsubscribed");
  assert.equal(updates[2].payload.unsubscribed, true);
});

test("an inbox unsubscribe marks the contact unsubscribed and does not count as a sales reply", async () => {
  const stopped = [];
  const unsubscribed = [];
  const supabase = {
    from(table) {
      const builder = {
        in(_column, values) {
          const known = [
            { email: "pat@example.com", id: "c-pat" },
            { email: "owner@example.com", id: "c-owner" },
          ];
          return Promise.resolve({
            data: known.filter((row) => values.includes(row.email) || values.includes(row.id)),
            error: null,
          });
        },
        select() { return builder; },
        upsert() {
          return { select: () => Promise.resolve({ data: [{ id: "ev-1" }], error: null }) };
        },
        then(resolve, reject) {
          const data = table === "senders"
            ? [{ campaign: "hvac", email: "cam@automate305.com", host: "smtp.gmail.com" }]
            : [];
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  };

  const result = await syncProspectReplies(supabase, {
    environment: { SMTP_PASS_CAM: "cam-app-password" },
    listMessages: async () => [
      { from: "pat@example.com", messageId: "<u-1@example.com>", subject: "unsubscribe", text: "" },
      { from: "owner@example.com", messageId: "<r-1@example.com>", subject: "Re: quick question", text: "Please stop by Tuesday." },
    ],
    stopReply: async (_db, email) => {
      stopped.push(email);
      return { contact_found: true };
    },
    stopUnsubscribe: async (_db, email) => {
      unsubscribed.push(email);
      return { contact_found: true };
    },
  });

  assert.deepEqual(unsubscribed, ["pat@example.com"]);
  assert.deepEqual(stopped, ["owner@example.com"]);
  assert.equal(result.optOuts, 1);
  assert.equal(result.stopped, 2);
});

test("the bell calls an opt-out an unsubscribe", () => {
  const item = eventItem({
    detail: { opt_out: true },
    from_email: "pat@example.com",
    id: "e-opt",
    kind: "human_reply",
    received_at: "2026-12-03T15:00:00Z",
    subject: "unsubscribe",
  });

  assert.equal(item.label, "Unsubscribed");
  assert.equal(item.reason, "Unsubscribed. Sequence stopped.");
});
