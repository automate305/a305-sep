import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { linkedInMarkSent, linkedInReview, linkedInScan, linkedInSetStatus, linkedInToOutbox } from "../lib/li/actions.js";
import { HANDOFF_CONFIRM, MARK_SENT_CONFIRM } from "../lib/li/constants.js";
import { sanitizeOutreach } from "../lib/li/copy.js";
import { dispatchLi, linkedInCommand } from "../lib/li/dispatch.js";
import { DRAFT_RULES, draftForProspect, draftSystemPrompt } from "../lib/li/draft.js";
import { buildOutboxEnrollment } from "../lib/li/handoff.js";
import { createMemoryStore } from "../lib/li/memory-store.js";
import { postSearchInput, runProvider } from "../lib/li/providers.js";
import { blendScore, scoreProspect } from "../lib/li/score.js";
import { diffSnapshots } from "../lib/li/snapshots.js";

const EXEC = {
  company_types: ["saas"],
  employee_max: null,
  employee_min: null,
  geos: [],
  industries: [],
  keywords: ["HR leadership"],
  score_min: null,
  title_keywords: ["people", "human resources"],
  titles: ["CHRO", "VP People", "Head of HR"],
};

const ICP_ID = "11111111-1111-4111-8111-111111111111";
const PROSPECT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const INVITE_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const EMAIL_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function queueStore() {
  return createMemoryStore({
    icps: [{ ...EXEC, active: true, client_slug: "exec_justcall", id: ICP_ID, name: "Exec and JustCall", priority: 1, summary: "HR leaders at SaaS companies." }],
    messages: [
      { body: "Hi Ada, I saw your work at Northwind.", channel: "linkedin_invite", id: INVITE_ID, prospect_id: PROSPECT_ID, status: "draft" },
      { body: "Hi Ada, I saw your work at Northwind.", channel: "email", id: EMAIL_ID, prospect_id: PROSPECT_ID, status: "draft", subject: "Note for Ada" },
    ],
    prospects: [{
      company_name: "Northwind",
      email: "ada@example.com",
      first_name: "Ada",
      full_name: "Ada Lovelace",
      icp_id: ICP_ID,
      id: PROSPECT_ID,
      identity_key: "https://www.linkedin.com/in/ada",
      linkedin_url: "https://www.linkedin.com/in/ada",
      status: "drafted",
      title: "CHRO",
    }],
  });
}

test("strips dashes, links, promises, and numbers that were not in the facts", () => {
  const clean = sanitizeOutreach(
    "Hi Ada — see https://example.com. We guarantee 20 new meetings. I saw your work at Northwind.",
    "Ada Northwind",
  );
  assert.equal(clean, "I saw your work at Northwind.");
  assert.doesNotMatch(clean, /—|–|https?:|guarantee|\d/);
});

test("scores an HR leader at a SaaS company above a home-services owner, and ignores unset headcount", () => {
  const fit = scoreProspect(EXEC, {
    company_name: "Northwind",
    industry: "SaaS",
    signal_text: "HR leadership post",
    title: "CHRO",
  });
  const miss = scoreProspect(EXEC, {
    company_name: "Miami Roofing",
    geo: "Miami",
    industry: "roofing",
    title: "Owner",
  });
  assert.ok(fit.score >= 70);
  assert.equal(fit.qualified, true);
  assert.equal(miss.score, 0);
  assert.equal(miss.qualified, false);

  const ranged = { ...EXEC, employee_max: 200, employee_min: 50 };
  const unknown = scoreProspect(ranged, { employee_count: null, industry: "SaaS", title: "CHRO" });
  const outside = scoreProspect(ranged, { employee_count: 5000, industry: "SaaS", title: "CHRO" });
  assert.equal(unknown.score, outside.score);
  assert.match(unknown.reason, /not applied/);
  assert.match(outside.reason, /outside/);
  assert.equal(blendScore(0, 100), 15);
  assert.equal(blendScore(80, 10), 65);
});

test("treats the first profile snapshot as a baseline and the next title change as a signal", () => {
  assert.equal(diffSnapshots(null, { company_name: "Northwind", title: "CHRO" }).changed, false);
  const changed = diffSnapshots(
    { company_name: "Northwind", title: "CHRO" },
    { company_name: "Other", title: "VP People" },
  );
  assert.equal(changed.changed, true);
  assert.equal(changed.kind, "job_change");
});

test("drafts stay inside the copy rules even when the model breaks them", async () => {
  const prompt = draftSystemPrompt();
  for (const rule of DRAFT_RULES) assert.ok(prompt.includes(rule));
  const drafted = await draftForProspect({
    complete: async () => JSON.stringify({
      email: "Hi Ada, I saw your work at Northwind.",
      email_subject: "Note for Ada",
      linkedin_dm: "Hi Ada — https://example.com I promise 20 meetings.",
      linkedin_invite: "Hi Ada, I saw your work at Northwind. Open to comparing notes?",
    }),
    icp: { name: "Exec and JustCall", summary: "HR leaders at SaaS companies." },
    prospect: { company_name: "Northwind", first_name: "Ada", title: "CHRO" },
    signal: { kind: "job_change" },
  });
  for (const message of drafted.messages) {
    assert.equal(message.body, sanitizeOutreach(message.body, ""));
    assert.doesNotMatch(message.body, /[—–]|https?:\/\/|guarantee|\d/);
  }
  assert.ok(drafted.messages.some((message) => message.channel === "linkedin_dm"));
});

test("refuses to mark a LinkedIn draft sent, and never calls LinkedIn when an approved one is recorded", async () => {
  const store = queueStore();
  const exploding = { getMessage() { throw new Error("store touched"); } };
  const refused = await linkedInMarkSent({ confirm: "no", message_id: INVITE_ID, store: exploding });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /Refused/);
  assert.equal(refused.body.linkedin_api_called, false);

  const tooSoon = await linkedInMarkSent({ confirm: MARK_SENT_CONFIRM, message_id: INVITE_ID, store });
  assert.match(tooSoon.body.error, /Approve/);
  assert.equal(tooSoon.body.linkedin_api_called, false);

  const approved = await linkedInReview({ decision: "approve", editor: "cam", message_id: INVITE_ID, store });
  assert.equal(approved.body.message.status, "approved");
  assert.equal(approved.body.message.approved_by, "cam");

  const email = await linkedInMarkSent({ confirm: MARK_SENT_CONFIRM, message_id: EMAIL_ID, store });
  assert.match(email.body.error, /Email/);

  const sent = await linkedInMarkSent({ confirm: MARK_SENT_CONFIRM, message_id: INVITE_ID, store });
  assert.equal(sent.status, 200);
  assert.equal(sent.body.linkedin_api_called, false);
  assert.equal(sent.body.row.status, "sent");

  const blocked = await linkedInSetStatus({ prospect_id: PROSPECT_ID, status: "sent", store });
  assert.equal(blocked.status, 400);
});

test("email handoff forces Outbox approval and does nothing without the confirm phrase", async () => {
  const store = queueStore();
  await linkedInReview({ decision: "approve", editor: "cam", message_id: EMAIL_ID, store });
  let calls = 0;
  const refused = await linkedInToOutbox({
    confirm: "no",
    fetchImpl: async () => { calls += 1; throw new Error("enrolled"); },
    prospect_id: PROSPECT_ID,
    sequence: "hvac_a",
    store,
  });
  assert.equal(refused.status, 400);
  assert.equal(calls, 0);

  const previousUrl = process.env.WEBHOOK_URL;
  const previousSecret = process.env.WEBHOOK_SECRET;
  process.env.WEBHOOK_URL = "https://example.test";
  process.env.WEBHOOK_SECRET = "secret";
  let handed;
  try {
    handed = await linkedInToOutbox({
      confirm: HANDOFF_CONFIRM,
      fetchImpl: async (url, options) => {
        calls += 1;
        const body = JSON.parse(options.body);
        assert.equal(url, "https://example.test/api/enroll");
        assert.equal(body.approval_required, true);
        assert.equal(options.headers["x-a305-secret"], "secret");
        return { ok: true, status: 200, text: async () => "{\"ok\":true}" };
      },
      prospect_id: PROSPECT_ID,
      sequence: "hvac_a",
      store,
    });
  } finally {
    if (previousUrl === undefined) delete process.env.WEBHOOK_URL;
    else process.env.WEBHOOK_URL = previousUrl;
    if (previousSecret === undefined) delete process.env.WEBHOOK_SECRET;
    else process.env.WEBHOOK_SECRET = previousSecret;
  }
  assert.equal(handed.status, 200);
  assert.equal(handed.body.approval_required, true);
  assert.equal(store.state.prospects[0].status, "handed_off");
  assert.equal(store.state.messages.find((message) => message.id === EMAIL_ID).status, "approved");

  const built = buildOutboxEnrollment({
    confirm: HANDOFF_CONFIRM,
    message: { body: "Hi Ada.", channel: "email", status: "approved" },
    prospect: { company_name: "Northwind", email: "ada@example.com", first_name: "Ada" },
    sequence: "hvac_a",
  });
  assert.equal(built.body.approval_required, true);
});

test("providers no-op when keys are missing and cap post search", async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; throw new Error("called"); };
  const skipped = await runProvider({
    config: {},
    environment: {},
    fetchImpl,
    icp: { keywords: ["HR leadership"] },
    kind: "post_engagement",
    provider: "apify",
  });
  assert.equal(skipped.skipped, true);
  assert.match(skipped.reason, /APIFY_TOKEN/);
  assert.equal(calls, 0);

  const funding = await runProvider({
    config: {},
    environment: {},
    fetchImpl,
    icp: EXEC,
    kind: "funding",
    provider: "getleads",
  });
  assert.equal(funding.skipped, true);
  assert.match(funding.reason, /GETLEADS_API_KEY/);
  const input = postSearchInput({ keywords: ["a", "b", "c", "d"] }, { max_posts: 100 });
  assert.equal(input.maxPosts, 3);
  assert.equal(input.searchQueries.length, 3);
  assert.equal(input.scrapeReactions, false);
});

test("a scan with missing keys records a skip and does not draft or send", async () => {
  const store = createMemoryStore({
    icps: [{ ...EXEC, active: true, client_slug: "exec_justcall", id: ICP_ID, name: "Exec and JustCall", priority: 1 }],
    sources: [{ config: {}, enabled: true, icp_id: ICP_ID, id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", kind: "post_engagement", provider: "apify" }],
  });
  const previousToken = process.env.APIFY_TOKEN;
  const previousScan = process.env.LI_SCAN_ENABLED;
  delete process.env.APIFY_TOKEN;
  process.env.LI_SCAN_ENABLED = "true";
  let calls = 0;
  let outcome;
  try {
    outcome = await linkedInScan({
      complete: null,
      fetchImpl: async () => { calls += 1; throw new Error("called"); },
      store,
    });
  } finally {
    if (previousToken === undefined) delete process.env.APIFY_TOKEN;
    else process.env.APIFY_TOKEN = previousToken;
    if (previousScan === undefined) delete process.env.LI_SCAN_ENABLED;
    else process.env.LI_SCAN_ENABLED = previousScan;
  }
  assert.equal(outcome.status, 200);
  assert.equal(calls, 0);
  assert.equal(outcome.body.sources[0].skipped, true);
  assert.equal(outcome.body.drafted, 0);
  assert.match(outcome.body.message, /Nothing was sent/);
});

function createResponse() {
  return {
    body: null,
    statusCode: 200,
    json(payload) {
      this.body = payload;
      return this;
    },
    setHeader() {},
    status(statusCode) {
      this.statusCode = statusCode;
      return this;
    },
  };
}

test("linkedin HTTP routes require the webhook secret", async () => {
  process.env.WEBHOOK_SECRET = "test-webhook-secret";
  const { default: handler } = await import("../pages/api/li/[action].js");
  const denied = createResponse();
  await handler({ body: { confirm: "no" }, headers: {}, method: "POST", query: { action: "mark-sent" } }, denied);
  assert.equal(denied.statusCode, 401);

  const refused = createResponse();
  await handler({
    body: { confirm: "no", message_id: INVITE_ID },
    headers: { "x-a305-secret": "test-webhook-secret" },
    method: "POST",
    query: { action: "mark-sent" },
  }, refused);
  assert.equal(refused.statusCode, 400);
  assert.match(refused.body.error, /Refused/);
});

test("request bodies cannot choose the enroll or model host", () => {
  const command = linkedInCommand({
    confirm: "handoff-to-outbox",
    env: { LI_LLM_BASE_URL: "https://evil.test", WEBHOOK_URL: "https://evil.test" },
    fetchImpl: () => {},
    prospect_id: PROSPECT_ID,
    sequence: "hvac_a",
    store: {},
  });
  assert.equal(command.env, undefined);
  assert.equal(command.fetchImpl, undefined);
  assert.equal(command.store, undefined);
  assert.equal(command.sequence, "hvac_a");
});

test("the LinkedIn routes reject a send-like call before touching storage", async () => {
  const outcome = await dispatchLi("mark-sent", {
    body: { confirm: "no", message_id: INVITE_ID },
    method: "POST",
  });
  assert.equal(outcome.status, 400);
  assert.match(outcome.body.error, /Refused/);
});

test("the migration seeds three editable ICPs and does not invent headcount", async () => {
  const sql = await readFile(new URL("../supabase/migrations/20261213_li_intent_signals.sql", import.meta.url), "utf8");
  assert.match(sql, /Exec and JustCall/);
  assert.match(sql, /RunEven/);
  assert.match(sql, /Automate305/);
  assert.match(sql, /employee_min integer/);
  assert.equal(sql.match(/null,\n  null,\n  null,/g).length, 3);
  assert.match(sql, /revoke all on all tables in schema li from public, anon, authenticated/);
  assert.match(sql, /enable row level security/);
  const moduleSource = await readFile(new URL("../lib/li/actions.js", import.meta.url), "utf8");
  assert.doesNotMatch(moduleSource, /api\.linkedin\.com|voyager/);
  assert.match(moduleSource, /approval_required: true/);
});
