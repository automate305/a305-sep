import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  easternTimestamp,
  listReplyMessages,
  plainTextFromSource,
  readProspectReplies,
  splitQuotedReply,
} from "../lib/services/reply-read.js";

const MATT = "matt@aestheticdevicepro.com";
const TAMIKO = "tamiko@aestheticdevicepro.com";
const MATT_SECRET = "matt-secret";
const TAMIKO_SECRET = "tamiko-secret";

function environment() {
  return {
    SMTP_PASS_CAM: "cam-secret",
    SMTP_PASS_DON: "don-secret",
    SMTP_PASS_MATT: MATT_SECRET,
    SMTP_PASS_TAMIKO: TAMIKO_SECRET,
    WARMUP_SEED_RECIPIENTS: "seed@example.com",
  };
}

function scriptedSupabase({ contacts = [], enrollments = [], senders = [], sends = [], sequences = [] } = {}) {
  const tables = { contacts, enrollments, send_log: sends, senders, sequences };
  return {
    from(table) {
      const filters = [];
      const builder = {
        eq(column, value) {
          filters.push((row) => row[column] === value);
          return builder;
        },
        in(column, values) {
          const allowed = new Set(values);
          filters.push((row) => allowed.has(row[column]));
          return builder;
        },
        rpc() {
          throw new Error("reply read must not write");
        },
        select() {
          return builder;
        },
        update() {
          throw new Error("reply read must not write");
        },
        then(resolve, reject) {
          const data = (tables[table] || []).filter((row) => filters.every((keep) => keep(row)));
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  };
}

function aestheticSenders() {
  return [
    { active: true, campaign: "aesthetic", email: MATT, host: "smtp.hostinger.com", id: "matt-id" },
    { active: false, campaign: "aesthetic", email: "don@aestheticdevicepro.com", host: "smtp.hostinger.com", id: "don-id" },
    { active: true, campaign: "hvac", email: "cam@automate305.com", host: "smtp.gmail.com", id: "cam-id" },
    { active: true, campaign: "aesthetic", email: TAMIKO, host: "smtp.hostinger.com", id: "tamiko-id" },
  ];
}

function message(from, extras = {}) {
  return {
    from,
    fromName: extras.fromName || null,
    inReplyTo: extras.inReplyTo || null,
    messageId: extras.messageId || `<${from}>`,
    receivedAt: extras.receivedAt || new Date("2026-11-29T15:04:05.000Z"),
    subject: extras.subject || "Re: Quick question",
  };
}

test("only real prospect replies are returned, and a bad window is clamped", async () => {
  const seen = [];
  const result = await readProspectReplies(scriptedSupabase({ senders: aestheticSenders() }), {
    environment: environment(),
    include_bodies: false,
    limit: 20,
    listMessages: async (mailbox) => {
      seen.push({ since: mailbox.since.toISOString(), user: mailbox.user });
      if (mailbox.user !== MATT) return [];
      return [
        message("Pat@Example.com", { fromName: "Pat Example", messageId: "<pat>" }),
        message("seed@example.com"),
        message("hello@automate305.com"),
        message("tamiko@aestheticdevicepro.com"),
        message("MAILER-DAEMON@hostinger.com"),
        message("postmaster@hostinger.com"),
      ];
    },
    now: new Date("2026-11-29T12:00:00.000Z"),
    since_hours: 9000,
  });

  assert.deepEqual(seen.map((entry) => entry.user), [MATT, TAMIKO]);
  assert.equal(seen[0].since, "2026-11-15T12:00:00.000Z");
  assert.equal(result.campaign, "aesthetic");
  assert.equal(result.since_hours, 336);
  assert.deepEqual(result.replies.map((row) => row.prospect_email), ["pat@example.com"]);
  assert.equal(result.replies[0].prospect_name, "Pat Example");
  assert.equal(result.replies[0].reply_text, null);
  assert.equal(result.replies[0].quoted_text, null);
  assert.equal(result.replies[0].sent_body, null);
  assert.equal(result.errors.length, 0);
  assert.equal(JSON.stringify(result).includes(MATT_SECRET), false);
});

test("joins the latest send from that mailbox before the reply", async () => {
  const received = new Date("2026-11-29T15:04:05.000Z");
  const supabase = scriptedSupabase({
    contacts: [
      { email: "pat@example.com", first_name: "Pat", id: "contact-pat", last_name: "Example" },
      { email: "sam@clinic.test", first_name: "Sam", id: "contact-sam", last_name: "Clinic" },
    ],
    enrollments: [
      { id: "enr-dp4", sequence_id: "seq-dp4" },
      { id: "enr-clearview", sequence_id: "seq-clearview" },
    ],
    senders: aestheticSenders(),
    sends: [
      { contact_id: "contact-pat", enrollment_id: "enr-dp4", sender_id: "matt-id", sent_at: "2026-11-20T15:00:00.000Z", status: "sent", step: 1 },
      { contact_id: "contact-pat", enrollment_id: "enr-dp4", sender_id: "matt-id", sent_at: "2026-11-25T15:00:00.000Z", status: "sent", step: 2 },
      { contact_id: "contact-pat", enrollment_id: "enr-dp4", sender_id: "matt-id", sent_at: "2026-11-29T16:00:00.000Z", status: "sent", step: 3 },
      { contact_id: "contact-pat", enrollment_id: "enr-clearview", sender_id: "tamiko-id", sent_at: "2026-11-28T15:00:00.000Z", status: "sent", step: 9 },
      { contact_id: "contact-sam", enrollment_id: "enr-clearview", sender_id: "matt-id", sent_at: "2026-11-27T15:00:00.000Z", status: "sent", step: 1 },
    ],
    sequences: [
      { campaign: "aesthetic", id: "seq-dp4", name: "dp4" },
      { campaign: "aesthetic", id: "seq-clearview", name: "clearview" },
    ],
  });
  const listMessages = async (mailbox) => {
    if (mailbox.user !== MATT) return [];
    return [
      message("pat@example.com", { messageId: "<pat-reply>", receivedAt: received }),
      message("sam@clinic.test", {
        messageId: "<sam-reply>",
        receivedAt: new Date("2026-11-28T15:04:05.000Z"),
      }),
    ];
  };

  const all = await readProspectReplies(supabase, {
    environment: environment(),
    include_bodies: false,
    listMessages,
    now: new Date("2026-11-29T18:00:00.000Z"),
  });
  const pat = all.replies.find((row) => row.prospect_email === "pat@example.com");
  const sam = all.replies.find((row) => row.prospect_email === "sam@clinic.test");

  assert.equal(pat.mailbox, MATT);
  assert.equal(pat.prospect_name, "Pat Example");
  assert.equal(pat.sequence, "dp4");
  assert.equal(pat.step, 2);
  assert.equal(pat.received_at, "2026-11-29T15:04:05.000Z");
  assert.equal(pat.received_at_et, "2026-11-29T10:04:05-05:00");
  assert.equal(sam.sequence, "clearview");
  assert.equal(sam.step, 1);
  assert.equal(easternTimestamp(new Date("2026-07-15T15:00:00.000Z")), "2026-07-15T11:00:00-04:00");

  const onlyDp4 = await readProspectReplies(supabase, {
    environment: environment(),
    include_bodies: false,
    listMessages,
    sequence: "dp4",
  });
  assert.deepEqual(onlyDp4.replies.map((row) => row.prospect_email), ["pat@example.com"]);
});

const RAW_REPLY = [
  "From: Pat Example <pat@example.com>",
  "Subject: Re: Quick question",
  "MIME-Version: 1.0",
  'Content-Type: multipart/alternative; boundary="bound"',
  "",
  "--bound",
  'Content-Type: text/plain; charset="utf-8"',
  "Content-Transfer-Encoding: quoted-printable",
  "",
  "Thanks, Thursday works.",
  "",
  "On Fri, Nov 27, 2026 at 10:00 AM Matt wrote:",
  "> Hi Pat, worth a 10-minute call?",
  ">",
  "> Best,",
  "> Matt",
  "--bound",
  'Content-Type: text/html; charset="utf-8"',
  "",
  "<p>Thanks, Thursday works.</p>",
  "--bound--",
  "",
].join("\r\n");

function fakeImap(messages) {
  const calls = [];
  const client = {
    calls,
    async connect() {
      calls.push({ op: "connect" });
    },
    fetch(uids, query, options) {
      calls.push({ op: "fetch", options, query, uids: [...uids] });
      const wanted = new Set(uids);
      return (async function* yieldMessages() {
        for (const message of messages) {
          if (wanted.has(message.uid)) yield message;
        }
      })();
    },
    async getMailboxLock(path, options) {
      calls.push({ op: "lock", options, path });
      return { release() { calls.push({ op: "release" }); } };
    },
    async logout() {
      calls.push({ op: "logout" });
    },
    async search(query, options) {
      calls.push({ op: "search", options, query });
      return messages.map((message) => message.uid);
    },
  };
  for (const forbidden of ["append", "messageDelete", "messageFlagsAdd", "messageMove", "setFlags"]) {
    client[forbidden] = () => {
      throw new Error(`forbidden ${forbidden}`);
    };
  }
  return client;
}

function prospectAndSeed() {
  return [
    {
      envelope: {
        date: new Date("2026-11-28T12:00:00.000Z"),
        from: [{ address: "seed@example.com", name: "Seed" }],
        messageId: "<seed>",
        subject: "warmup ping",
      },
      uid: 1,
    },
    {
      envelope: {
        date: new Date("2026-11-29T15:04:05.000Z"),
        from: [{ address: "pat@example.com", name: "Pat Example" }],
        inReplyTo: "<sent@aestheticdevicepro.com>",
        messageId: "<reply@example.com>",
        subject: "Re: Quick question",
      },
      source: Buffer.from(RAW_REPLY),
      uid: 2,
    },
  ];
}

test("opens the mailbox read-only and fetches the body with BODY.PEEK", async () => {
  const client = fakeImap(prospectAndSeed());
  const result = await readProspectReplies(scriptedSupabase({
    senders: [{ active: true, campaign: "aesthetic", email: MATT, host: "smtp.hostinger.com", id: "matt-id" }],
  }), {
    createClient: () => client,
    environment: environment(),
    now: new Date("2026-11-29T18:00:00.000Z"),
  });

  assert.deepEqual(client.calls.map((call) => call.op), [
    "connect", "lock", "search", "fetch", "fetch", "release", "logout",
  ]);
  assert.deepEqual(client.calls[1], { op: "lock", options: { readOnly: true }, path: "INBOX" });
  assert.equal(client.calls[2].options.uid, true);
  assert.deepEqual(client.calls[3].query, { envelope: true });
  assert.deepEqual(client.calls[3].uids, [1, 2]);
  assert.equal(client.calls[3].options.uid, true);
  assert.deepEqual(client.calls[4].query, { envelope: true, source: true });
  assert.deepEqual(client.calls[4].uids, [2]);
  assert.equal(result.replies.length, 1);
  assert.equal(result.replies[0].prospect_email, "pat@example.com");
  assert.equal(result.replies[0].subject, "Re: Quick question");
  assert.equal(result.replies[0].message_id, "<reply@example.com>");
  assert.equal(result.replies[0].in_reply_to, "<sent@aestheticdevicepro.com>");
  assert.equal(result.replies[0].reply_text, "Thanks, Thursday works.");
  assert.equal(result.replies[0].quoted_text, "Hi Pat, worth a 10-minute call?\n\nBest,\nMatt");
  assert.equal(JSON.stringify(client.calls).includes(MATT_SECRET), false);
  assert.equal(JSON.stringify(result).includes(MATT_SECRET), false);

  const quiet = fakeImap(prospectAndSeed());
  const envelopes = await listReplyMessages({
    createClient: () => quiet,
    host: "imap.hostinger.com",
    includeBodies: false,
    password: MATT_SECRET,
    seeds: new Set(["seed@example.com"]),
    since: new Date("2026-11-26T00:00:00.000Z"),
    user: MATT,
  });
  assert.deepEqual(quiet.calls.map((call) => call.op), [
    "connect", "lock", "search", "fetch", "release", "logout",
  ]);
  assert.deepEqual(quiet.calls[3].query, { envelope: true });
  assert.equal(envelopes.length, 1);
  assert.equal(envelopes[0].source, undefined);

  const source = await readFile(new URL("../lib/services/reply-read.js", import.meta.url), "utf8");
  assert.match(source, /readOnly: true/);
  assert.match(source, /source: true/);
  assert.match(source, /BODY\.PEEK/);
  assert.doesNotMatch(source, /messageFlagsAdd|messageDelete|messageMove|\\Seen|stopContact|\.update\(|\.rpc\(/);
});

test("one mailbox failure is reported and the other mailbox is still read", async () => {
  const opened = [];
  const result = await readProspectReplies(scriptedSupabase({ senders: aestheticSenders() }), {
    createClient({ user }) {
      opened.push(user);
      if (user === TAMIKO) {
        return { async connect() { throw new Error(`AUTH ${TAMIKO_SECRET} failed`); } };
      }
      return fakeImap([
        {
          envelope: {
            date: new Date("2026-11-29T14:00:00.000Z"),
            from: [{ address: "sam@clinic.test", name: "Sam Clinic" }],
            messageId: "<sam>",
            subject: "Re: DP4",
          },
          source: Buffer.from("From: Sam <sam@clinic.test>\r\n\r\nCan you send the price?\r\n"),
          uid: 7,
        },
      ]);
    },
    environment: environment(),
  });

  assert.deepEqual(opened, [MATT, TAMIKO]);
  assert.equal(result.mailboxes, 2);
  assert.deepEqual(result.errors, [{ mailbox: TAMIKO, message: "Inbox check failed" }]);
  assert.deepEqual(result.replies.map((row) => row.prospect_email), ["sam@clinic.test"]);
  assert.equal(result.replies[0].reply_text, "Can you send the price?");
  const encoded = JSON.stringify(result);
  assert.equal(encoded.includes(MATT_SECRET), false);
  assert.equal(encoded.includes(TAMIKO_SECRET), false);
  assert.equal(encoded.includes("AUTH"), false);
});

test("reply text stays plain, drops the html part, and is trimmed", () => {
  const thread = splitQuotedReply(plainTextFromSource(RAW_REPLY));
  assert.equal(thread.reply, "Thanks, Thursday works.");
  assert.equal(thread.quoted.includes("<p>"), false);

  const htmlOnly = [
    "Content-Type: text/html; charset=utf-8",
    "",
    "<style>body { color: red }</style>",
    "<script>alert(1)</script >",
    "<p>See you Tuesday. Tom &amp; Jerry &amp;lt;3</p>",
  ].join("\r\n");
  const htmlText = plainTextFromSource(htmlOnly);
  assert.equal(htmlText.includes("See you Tuesday."), true);
  assert.equal(htmlText.includes("Tom & Jerry &lt;3"), true);
  assert.equal(htmlText.includes("<p>"), false);
  assert.equal(htmlText.includes("alert"), false);
  assert.equal(htmlText.includes("color:"), false);

  const longReply = `Content-Type: text/plain\r\n\r\n${"a".repeat(9000)}`;
  assert.equal(splitQuotedReply(plainTextFromSource(longReply)).reply.length, 8000);
});

test("the reply route is protected and does not run without a usable database", async () => {
  process.env.WEBHOOK_SECRET = "test-webhook-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_KEY = "test-service-role-key";
  const { default: handler } = await import("../pages/api/replies.js");

  function response() {
    return {
      body: null,
      headers: new Map(),
      statusCode: 200,
      json(payload) { this.body = payload; return this; },
      setHeader(name, value) { this.headers.set(name, value); },
      status(statusCode) { this.statusCode = statusCode; return this; },
    };
  }

  const denied = response();
  await handler({ headers: {}, method: "GET", query: {} }, denied);
  assert.equal(denied.statusCode, 401);
  assert.deepEqual(denied.body, { error: "Unauthorized" });

  const posted = response();
  await handler({
    headers: { "x-a305-secret": process.env.WEBHOOK_SECRET },
    method: "POST",
    query: {},
  }, posted);
  assert.equal(posted.statusCode, 405);

  const invalid = response();
  await handler({
    headers: { "x-a305-secret": process.env.WEBHOOK_SECRET },
    method: "GET",
    query: { campaign: "Aesthetic Device" },
  }, invalid);
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.body.error, "Invalid campaign filter");

  const originalUrl = process.env.SUPABASE_URL;
  process.env.SUPABASE_URL = "https://your-project-id.supabase.co";
  try {
    const unconfigured = response();
    await handler({
      headers: { "x-a305-secret": process.env.WEBHOOK_SECRET },
      method: "GET",
      query: {},
    }, unconfigured);
    assert.equal(unconfigured.statusCode, 503);
    assert.equal(unconfigured.body.error, "Supabase is not configured");
  } finally {
    process.env.SUPABASE_URL = originalUrl;
  }
});
