import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";

function frame(message) {
  const payload = Buffer.from(JSON.stringify(message), "utf8");
  return Buffer.concat([
    Buffer.from(`Content-Length: ${payload.length}\r\n\r\n`, "utf8"),
    payload,
  ]);
}

function readFrames(socket) {
  let buffer = Buffer.alloc(0);
  const messages = [];
  return {
    push(chunk) {
      buffer = Buffer.concat([buffer, chunk]);
      while (true) {
        const headerEnd = buffer.indexOf("\r\n\r\n");
        if (headerEnd === -1) return;
        const header = buffer.slice(0, headerEnd).toString("utf8");
        const match = header.match(/Content-Length:\s*(\d+)/i);
        if (!match) throw new Error("missing content length");
        const length = Number(match[1]);
        const start = headerEnd + 4;
        if (buffer.length < start + length) return;
        messages.push(JSON.parse(buffer.slice(start, start + length).toString("utf8")));
        buffer = buffer.slice(start + length);
      }
    },
    messages,
  };
}

function line(message) {
  return `${JSON.stringify(message)}\n`;
}

function readLines() {
  let buffer = "";
  const messages = [];
  return {
    push(chunk) {
      buffer += chunk.toString("utf8");
      while (true) {
        const newline = buffer.indexOf("\n");
        if (newline === -1) return;
        const text = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!text) continue;
        messages.push(JSON.parse(text));
      }
    },
    messages,
  };
}

const initialize = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "test", version: "0" },
  },
};

test("lists Outbox tools and refuses a send without the confirm phrase", async () => {
  const child = spawn(process.execPath, ["mcp/server.mjs"], {
    cwd: new URL("..", import.meta.url),
    stdio: ["pipe", "pipe", "pipe"],
  });
  const reader = readFrames();
  child.stdout.on("data", (chunk) => reader.push(chunk));
  const stderr = [];
  child.stderr.on("data", (chunk) => stderr.push(chunk.toString()));

  child.stdin.write(frame(initialize));
  child.stdin.write(frame({ jsonrpc: "2.0", method: "notifications/initialized" }));
  child.stdin.write(frame({ jsonrpc: "2.0", id: 2, method: "tools/list" }));
  child.stdin.write(frame({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "outbox_send_approved", arguments: { confirm: "no" } },
  }));
  child.stdin.end();

  const exitCode = await new Promise((resolve) => child.on("close", resolve));
  assert.equal(exitCode, 0, stderr.join(""));
  assert.equal(reader.messages[0].result.serverInfo.name, "outbox");
  const names = reader.messages[1].result.tools.map((tool) => tool.name);
  assert.deepEqual(names, [
    "outbox_health",
    "outbox_readiness",
    "outbox_overview",
    "outbox_read_replies",
    "outbox_enroll",
    "outbox_review_hold",
    "outbox_set_contact_status",
    "outbox_send_approved",
    "linkedin_signals_scan",
    "linkedin_find_prospects",
    "linkedin_score_icp",
    "linkedin_draft_messages",
    "linkedin_review_queue",
    "linkedin_mark_sent",
    "linkedin_set_status",
    "linkedin_to_outbox",
    "linkedin_daily_report",
  ]);
  const markSent = reader.messages[1].result.tools.find((tool) => tool.name === "linkedin_mark_sent");
  assert.deepEqual(markSent.inputSchema.required, ["message_id", "confirm"]);
  const handoff = reader.messages[1].result.tools.find((tool) => tool.name === "linkedin_to_outbox");
  assert.deepEqual(handoff.inputSchema.required, ["prospect_id", "sequence", "confirm"]);
  const readReplies = reader.messages[1].result.tools.find((tool) => tool.name === "outbox_read_replies");
  assert.equal(readReplies.inputSchema.properties.since_hours.maximum, 336);
  assert.equal(readReplies.inputSchema.properties.limit.maximum, 50);
  assert.equal(readReplies.inputSchema.properties.include_bodies.type, "boolean");
  const sendTool = reader.messages[1].result.tools.find((tool) => tool.name === "outbox_send_approved");
  assert.equal(sendTool.inputSchema.properties.campaign.type, "string");
  assert.equal(reader.messages[2].result.isError, true);
  assert.match(reader.messages[2].result.content[0].text, /Refused/);
});

test("answers a newline initialize and tools/list round trip", async () => {
  const child = spawn(process.execPath, ["mcp/server.mjs"], {
    cwd: new URL("..", import.meta.url),
    stdio: ["pipe", "pipe", "pipe"],
  });
  const reader = readLines();
  child.stdout.on("data", (chunk) => reader.push(chunk));
  const stderr = [];
  child.stderr.on("data", (chunk) => stderr.push(chunk.toString()));

  child.stdin.write("\n");
  child.stdin.write(line(initialize));
  child.stdin.write(line({ jsonrpc: "2.0", method: "notifications/initialized" }));
  child.stdin.write(line({ jsonrpc: "2.0", id: 2, method: "tools/list" }));
  child.stdin.end();

  const exitCode = await new Promise((resolve) => child.on("close", resolve));
  assert.equal(exitCode, 0, stderr.join(""));
  assert.equal(reader.messages.length, 2);
  assert.equal(reader.messages[0].id, 1);
  assert.equal(reader.messages[0].result.protocolVersion, "2024-11-05");
  assert.equal(reader.messages[0].result.serverInfo.name, "outbox");
  assert.equal(reader.messages[1].id, 2);
  assert.deepEqual(
    reader.messages[1].result.tools.map((tool) => tool.name),
    [
      "outbox_health",
      "outbox_readiness",
      "outbox_overview",
      "outbox_enroll",
      "outbox_review_hold",
      "outbox_set_contact_status",
      "outbox_send_approved",
    ],
  );
});
