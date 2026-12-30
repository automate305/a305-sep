import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("claims modules have no send, enroll, or template path", async () => {
  const files = [
    "../lib/claims/agent.js",
    "../lib/claims/service.js",
    "../lib/claims/dispatch.js",
    "../lib/claims/store.js",
    "../app/claims-actions.ts",
    "../pages/api/claims/[action].js",
  ];
  for (const file of files) {
    const source = await readFile(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(source, /sendMail|\/api\/send|\/api\/enroll|from\("templates"\)|from\("senders"\)|from\("sequences"\)/);
    assert.doesNotMatch(source, /smtp\.js|sender-gate/);
  }
});

test("dashboard claims review stays behind the session and MCP cannot approve", async () => {
  const actions = await readFile(new URL("../app/claims-actions.ts", import.meta.url), "utf8");
  const panel = await readFile(new URL("../components/dashboard/claims-review-panel.tsx", import.meta.url), "utf8");
  const tools = await readFile(new URL("../mcp/tools.mjs", import.meta.url), "utf8");
  const migration = await readFile(new URL("../supabase/migrations/20261230_claims_answers.sql", import.meta.url), "utf8");
  const fixture = await readFile(new URL("./fixtures/claims-pack.synthetic.json", import.meta.url), "utf8");

  assert.match(actions, /await hasDashboardAccess\(\)/);
  assert.match(actions, /reviewClaimsItemAction/);
  assert.doesNotMatch(panel, /SUPABASE_SERVICE_KEY|WEBHOOK_SECRET|createClient/);
  assert.match(tools, /name: 'outbox_claims_list'/);
  assert.match(tools, /name: 'outbox_claims_ask'/);
  assert.doesNotMatch(tools, /name: 'outbox_claims_review'/);
  assert.doesNotMatch(tools, /name: 'outbox_claims_approve'/);
  assert.match(migration, /enable row level security/);
  assert.match(migration, /revoke all on table public.claims_knowledge_packs from public, anon, authenticated/);
  assert.match(migration, /revoke all on table public.claims_items from public, anon, authenticated/);
  assert.match(fixture, /synthetic-1/);
  assert.doesNotMatch(fixture, /@/);
});

test("committed claims files do not contain a live knowledge pack", async () => {
  const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
  assert.match(readme, /\/claims/);
  assert.doesNotMatch(readme, /knowledge\.json/);
});
