import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { answerQuestion, enforceAnswer } from "../lib/claims/agent.js";
import { sanitizeCitations } from "../lib/claims/citations.js";
import { createMemoryStore } from "../lib/claims/memory-store.js";
import { validateKnowledgePack } from "../lib/claims/schema.js";
import {
  askClaimsQuestion,
  importKnowledgePack,
  loadClaimsBoard,
  reviewClaimsItem,
} from "../lib/claims/service.js";
import { dispatchClaims } from "../lib/claims/dispatch.js";
import { callTool, TOOLS } from "../mcp/tools.mjs";

const fixture = JSON.parse(await readFile(new URL("./fixtures/claims-pack.synthetic.json", import.meta.url), "utf8"));

function loadedStore() {
  const validated = validateKnowledgePack(fixture);
  assert.equal(validated.ok, true);
  return { pack: validated.pack, store: createMemoryStore() };
}

test("validates the synthetic pack and rejects a missing source list", () => {
  const ok = validateKnowledgePack(fixture);
  assert.equal(ok.ok, true);
  assert.equal(ok.pack.sources.length, 2);
  const bad = validateKnowledgePack({ version: "x", skills: [], claims: [], answers: [] });
  assert.equal(bad.ok, false);
});

test("drops citations that are not verbatim in the named source", () => {
  const pack = validateKnowledgePack(fixture).pack;
  const result = sanitizeCitations([
    { quote: "Sessions last twelve minutes.", source_id: "src-alpha" },
    { quote: "Sessions last about twelve minutes.", source_id: "src-alpha" },
    { quote: "Sessions last twelve minutes.", source_id: "missing" },
  ], pack);
  assert.deepEqual(result.kept, [{ quote: "Sessions last twelve minutes.", source_id: "src-alpha" }]);
  assert.equal(result.dropped.length, 2);
});

test("forces unknown when no citation survives and always pending", () => {
  const pack = validateKnowledgePack(fixture).pack;
  const enforced = enforceAnswer({
    answer: "A guessed statistic of 40 percent.",
    basis: "sourced",
    citations: [{ quote: "not in the source", source_id: "src-alpha" }],
    status: "approved",
  }, pack);
  assert.equal(enforced.answer, "unknown");
  assert.equal(enforced.basis, "unknown");
  assert.equal(enforced.status, "pending_cam_approval");
  assert.deepEqual(enforced.citations, []);
});

test("falls back to stored answers and source passages without an LLM key", async () => {
  const previous = process.env.LI_LLM_API_KEY;
  delete process.env.LI_LLM_API_KEY;
  const { pack, store } = loadedStore();
  await importKnowledgePack(fixture, { importedBy: "Cam", store });
  const asked = await askClaimsQuestion({ question: "How long is a session?" }, { store });
  assert.equal(asked.status, 200);
  assert.equal(asked.body.item.status, "pending_cam_approval");
  assert.equal(asked.body.item.payload.basis, "sourced");
  assert.match(asked.body.item.payload.answer, /twelve minutes/);
  assert.ok(asked.body.item.payload.citations.some((citation) => citation.quote === "Sessions last twelve minutes."));
  const unknown = await answerQuestion({
    environment: {},
    items: await store.listItems(),
    pack,
    question: "What is the lunar landing site for this campaign?",
  });
  assert.equal(unknown.answer, "unknown");
  assert.equal(unknown.basis, "unknown");
  assert.equal(unknown.status, "pending_cam_approval");
  if (previous === undefined) delete process.env.LI_LLM_API_KEY;
  else process.env.LI_LLM_API_KEY = previous;
});

test("sanitizes model output, ignores an approved status, and stores pending", async () => {
  const { store } = loadedStore();
  await importKnowledgePack(fixture, { importedBy: "Cam", store });
  const asked = await askClaimsQuestion(
    { question: "Does the kit include tips?" },
    {
      completeChat: async () => ({
        skipped: false,
        text: JSON.stringify({
          answer: "The kit includes two tips.",
          basis: "sourced",
          citations: [
            { quote: "The kit includes two tips.", source_id: "src-alpha" },
            { quote: "The kit includes three tips.", source_id: "src-alpha" },
          ],
          status: "approved",
        }),
      }),
      environment: { LI_LLM_API_KEY: "test-llm-key", LI_LLM_BASE_URL: "https://api.openai.com/v1" },
      store,
    },
  );
  assert.equal(asked.status, 200);
  assert.equal(asked.body.item.status, "pending_cam_approval");
  assert.deepEqual(asked.body.item.payload.citations, [
    { quote: "The kit includes two tips.", source_id: "src-alpha" },
  ]);
});

test("records reviewer and time, and approval does not rewrite other items", async () => {
  const { store } = loadedStore();
  await importKnowledgePack(fixture, { importedBy: "Cam", store });
  const before = await store.listItems();
  const reviewed = await reviewClaimsItem({ decision: "approve", id: "claim-1", reviewedBy: "Cam" }, { store });
  assert.equal(reviewed.status, 200);
  assert.equal(reviewed.body.item.status, "approved");
  assert.equal(reviewed.body.item.reviewed_by, "Cam");
  assert.ok(reviewed.body.item.reviewed_at);
  const after = await store.listItems();
  assert.equal(after.length, before.length);
  const board = await loadClaimsBoard({ store });
  const dropped = board.body.claims.find((item) => item.id === "claim-2");
  assert.equal(dropped.payload.quote, "");
});

test("HTTP dispatch can list and ask, and refuses review", async () => {
  const listed = await dispatchClaims("review", { method: "POST", body: { id: "claim-1", decision: "approve" } });
  assert.equal(listed.status, 403);
  assert.match(listed.body.error, /dashboard/);
});

test("MCP exposes read and ask only", async () => {
  const names = TOOLS.map((tool) => tool.name);
  assert.ok(names.includes("outbox_claims_list"));
  assert.ok(names.includes("outbox_claims_ask"));
  assert.equal(names.includes("outbox_claims_review"), false);
  const refused = await callTool("outbox_claims_approve", { id: "claim-1" });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /dashboard/);
});
