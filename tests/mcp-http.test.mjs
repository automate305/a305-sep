import assert from "node:assert/strict";
import test from "node:test";

function createResponse() {
  return {
    body: null,
    chunks: "",
    ended: false,
    headers: new Map(),
    statusCode: 200,
    end() {
      this.ended = true;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    setHeader(name, value) {
      this.headers.set(String(name).toLowerCase(), value);
    },
    status(statusCode) {
      this.statusCode = statusCode;
      return this;
    },
    write(chunk) {
      this.chunks += chunk;
    },
  };
}

test("remote MCP rejects tools/list without a bearer token", async () => {
  process.env.MCP_BEARER_TOKEN = "mcp-test-token";
  const { default: handler } = await import("../pages/api/mcp.js");
  const response = createResponse();
  await handler({
    body: { id: 1, jsonrpc: "2.0", method: "tools/list" },
    headers: {},
    method: "POST",
  }, response);
  assert.equal(response.statusCode, 401);
  assert.equal(response.body.error, "Unauthorized");
});

test("remote MCP lists Outbox and LinkedIn tools with the bearer token", async () => {
  process.env.MCP_BEARER_TOKEN = "mcp-test-token";
  const { default: handler } = await import("../pages/api/mcp.js");
  const denied = createResponse();
  await handler({
    body: { id: 1, jsonrpc: "2.0", method: "tools/list" },
    headers: { authorization: "Bearer wrong-token" },
    method: "POST",
  }, denied);
  assert.equal(denied.statusCode, 401);

  const response = createResponse();
  await handler({
    body: { id: 2, jsonrpc: "2.0", method: "tools/list" },
    headers: { accept: "application/json", authorization: "Bearer mcp-test-token" },
    method: "POST",
  }, response);
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.result.serverInfo, undefined);
  const names = response.body.result.tools.map((tool) => tool.name);
  assert.ok(names.includes("outbox_enroll"));
  assert.ok(names.includes("outbox_send_approved"));
  assert.ok(names.includes("linkedin_review_queue"));
  assert.ok(names.includes("linkedin_mark_sent"));
  assert.ok(names.includes("linkedin_to_outbox"));

  const refused = createResponse();
  await handler({
    body: {
      id: 3,
      jsonrpc: "2.0",
      method: "tools/call",
      params: { arguments: { confirm: "no", message_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" }, name: "linkedin_mark_sent" },
    },
    headers: { accept: "application/json", authorization: "Bearer mcp-test-token" },
    method: "POST",
  }, refused);
  assert.equal(refused.statusCode, 200);
  assert.equal(refused.body.result.isError, true);
  assert.match(refused.body.result.content[0].text, /Refused/);
});

test("daily LinkedIn cron requires the cron bearer and stays quiet when the scan is off", async () => {
  process.env.CRON_SECRET = "cron-test-secret";
  process.env.LI_SCAN_ENABLED = "false";
  const { default: handler } = await import("../pages/api/cron/daily-linkedin.js");
  const denied = createResponse();
  await handler({ headers: {}, method: "GET" }, denied);
  assert.equal(denied.statusCode, 401);

  const response = createResponse();
  await handler({ headers: { authorization: "Bearer cron-test-secret" }, method: "GET" }, response);
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.skipped, true);
  assert.match(response.body.message, /Nothing was fetched or sent/);
});
