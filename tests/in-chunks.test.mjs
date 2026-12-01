import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { loadSuppressionRows } from "../lib/services/send-block.js";
import { chunkValues, selectInChunks } from "../lib/utils/supabase-in.js";

// Stands in for PostgREST, which rejects a request whose URL is too long
// (HTTP 400 at about 26 KB in production on Dec 1 2026, 671 contact ids).
const URL_LIMIT = 8000;

function urlLimitedSupabase(tables) {
  const requests = [];
  return {
    requests,
    from(table) {
      let inFilter = null;
      const builder = {
        select() {
          return builder;
        },
        in(column, values) {
          inFilter = { column, values };
          return builder;
        },
        then(resolve, reject) {
          const length = inFilter ? inFilter.values.join(",").length : 0;
          requests.push({ length, table });
          if (length > URL_LIMIT) {
            return Promise.resolve({ data: null, error: { message: "URI too long" } }).then(resolve, reject);
          }
          const allowed = new Set(inFilter ? inFilter.values : []);
          const data = (tables[table] || []).filter((row) => !inFilter || allowed.has(row[inFilter.column]));
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  };
}

test("chunkValues splits a list into fixed-size batches", () => {
  assert.deepEqual(chunkValues([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(chunkValues([], 2), []);
  assert.deepEqual(chunkValues(undefined, 2), []);
});

test("the unbatched lookup fails on a 671 contact queue, the batched one does not", async () => {
  const ids = Array.from({ length: 671 }, () => randomUUID());
  const tables = { contacts: ids.map((id, index) => ({ bounced: index === 5, id, unsubscribed: false })) };
  const supabase = urlLimitedSupabase(tables);

  const unbatched = await supabase.from("contacts").select("id,bounced,unsubscribed").in("id", ids);
  assert.ok(unbatched.error, "a single 671 id request is rejected");

  const batched = await selectInChunks(
    (batch) => supabase.from("contacts").select("id,bounced,unsubscribed").in("id", batch),
    ids,
  );
  assert.equal(batched.error, null);
  assert.equal(batched.data.length, 671);
  assert.equal(batched.data.filter((row) => row.bounced).length, 1);
});

test("selectInChunks stops at the first error and returns it", async () => {
  let calls = 0;
  const result = await selectInChunks(
    async () => {
      calls += 1;
      return calls === 2 ? { data: null, error: { message: "boom" } } : { data: [{ ok: true }], error: null };
    },
    Array.from({ length: 450 }, (_, index) => index),
    100,
  );

  assert.equal(result.data, null);
  assert.equal(result.error.message, "boom");
  assert.equal(calls, 2);
});

test("suppression lookup covers a large queue and still finds email and domain rows", async () => {
  const emails = Array.from({ length: 700 }, (_, index) => `person${index}@clinic${index % 40}.example`);
  const tables = {
    suppressions: [
      { campaign: null, match_type: "email", scope: "global", source: "unsubscribe", value: "person650@clinic10.example" },
      { campaign: null, match_type: "domain", scope: "global", source: "bounce", value: "clinic7.example" },
      { campaign: null, match_type: "email", scope: "global", source: "reply", value: "other@elsewhere.example" },
    ],
  };
  const supabase = urlLimitedSupabase(tables);

  const rows = await loadSuppressionRows(supabase, emails);

  assert.deepEqual(rows.map((row) => row.value).sort(), ["clinic7.example", "person650@clinic10.example"]);
  assert.ok(supabase.requests.length > 1, "the lookup was split into batches");
  assert.ok(supabase.requests.every((request) => request.length <= URL_LIMIT));
});

test("suppression lookup still fails closed when a batch errors", async () => {
  const supabase = {
    from() {
      const builder = {
        in: () => builder,
        select: () => builder,
        then: (resolve) => Promise.resolve({ data: null, error: { message: "down" } }).then(resolve),
      };
      return builder;
    },
  };

  await assert.rejects(
    () => loadSuppressionRows(supabase, ["a@example.com"]),
    (error) => error.code === "SUPPRESSION_LOOKUP_FAILED" && /No email was sent/.test(error.message),
  );
});

test("the send route batches its contact flag lookup", async () => {
  const source = await readFile(new URL("../pages/api/send.js", import.meta.url), "utf8");

  assert.match(source, /selectInChunks\(\s*\(ids\) => supabase\s*\.from\('contacts'\)/);
  assert.doesNotMatch(source, /\.from\('contacts'\)\s*\.select\('id,bounced,unsubscribed'\)\s*\.in\('id', contactIds\)/);
});
