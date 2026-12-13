import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  SEND_SOCKET_TIMEOUT_MS,
  VERIFY_SOCKET_TIMEOUT_MS,
  createSmtpTransporter,
  getSmtpPasswordEnvironmentVariable,
  getSmtpTransportSettings,
  isUsableEnvironmentValue,
  resolveSmtpPassword,
  senderHasCapacity,
} from "../lib/services/smtp.js";
import { describeSenderState } from "../lib/services/sender-gate.js";

const baseSender = {
  active: true,
  daily_limit: 5,
  email: "cam@automate305.com",
  host: "smtp.hostinger.com",
  port: 465,
  sends_today: 0,
  warmed: true,
};

test("routes confirmed domains through their actual email providers", () => {
  assert.deepEqual(getSmtpTransportSettings(baseSender), {
    host: "smtp.gmail.com",
    port: 465,
    provider: "google-workspace",
    secure: true,
  });

  assert.deepEqual(
    getSmtpTransportSettings({ ...baseSender, email: "matt@aestheticdevicepro.com" }),
    {
      host: "smtp.hostinger.com",
      port: 465,
      provider: "hostinger",
      secure: true,
    },
  );
});

test("derives the existing per-mailbox credential names", () => {
  assert.equal(getSmtpPasswordEnvironmentVariable("cam@automate305.com"), "SMTP_PASS_CAM");
  assert.equal(
    getSmtpPasswordEnvironmentVariable("matt@aestheticdevicepro.com"),
    "SMTP_PASS_MATT",
  );
});

test("rejects placeholders, cold mailboxes, and exhausted senders", () => {
  assert.equal(isUsableEnvironmentValue("your-cam-hostinger-password"), false);
  assert.equal(isUsableEnvironmentValue("real-app-password"), true);
  assert.equal(senderHasCapacity({ ...baseSender, daily_limit: 0 }), false);
  assert.equal(senderHasCapacity({ ...baseSender, sends_today: 5 }), false);
  assert.equal(
    describeSenderState(baseSender, { SMTP_PASS_CAM: "your-cam-hostinger-password" })
      .sendableStatically,
    false,
  );
  assert.equal(
    describeSenderState({ ...baseSender, warmed: false }, { SMTP_PASS_CAM: "real-app-password" })
      .sendableStatically,
    false,
  );
  assert.equal(
    describeSenderState(baseSender, { SMTP_PASS_CAM: "real-app-password" }).sendableStatically,
    true,
  );
});

test("runs no-send readiness before the Cowork daily send", async () => {
  const dailyTrigger = await readFile(
    new URL("../scripts/daily-trigger.js", import.meta.url),
    "utf8",
  );
  const sendRoute = await readFile(new URL("../pages/api/send.js", import.meta.url), "utf8");

  assert.ok(dailyTrigger.indexOf("await resetDailySends()") < dailyTrigger.indexOf("await checkSendingReadiness()"));
  assert.ok(dailyTrigger.indexOf("await checkSendingReadiness()") < dailyTrigger.indexOf("${WEBHOOK_URL}/api/send"));
  assert.match(dailyTrigger, /\/api\/readiness/);
  // The send route no longer filters warmed in SQL: an unwarmed mailbox
  // has to reach the gate so the refusal can name it. The gate enforces
  // warmed — see sender-gate.test.mjs.
  assert.match(sendRoute, /createSenderGate\(\)/);
  assert.match(sendRoute, /gate\.selectSender\(/);
  const picker = sendRoute.slice(
    sendRoute.indexOf("async function pickSender"),
    sendRoute.indexOf("async function stepOneThread"),
  );
  assert.doesNotMatch(picker, /\.limit\(1\)/);
});

// ── Alias login ──────────────────────────────────────────────────────────────
const aliasEnvironment = { SMTP_PASS_CAM: "app-password-for-cam-0000" };

test("an alias with no password of its own logs in as the primary account", () => {
  for (const alias of ["hello@automate305.com", "info@automate305.com"]) {
    const resolved = resolveSmtpPassword(alias, aliasEnvironment);
    assert.equal(resolved.user, "cam@automate305.com");
    assert.equal(resolved.variable, "SMTP_PASS_CAM");
    assert.equal(resolved.password, aliasEnvironment.SMTP_PASS_CAM);
  }
});

test("cam@ and a mailbox with its own password log in as themselves", () => {
  assert.equal(resolveSmtpPassword("cam@automate305.com", aliasEnvironment).user, "cam@automate305.com");
  const own = resolveSmtpPassword("hello@automate305.com", { ...aliasEnvironment, SMTP_PASS_HELLO: "its-own-password-0000" });
  assert.equal(own.user, "hello@automate305.com");
  assert.equal(own.variable, "SMTP_PASS_HELLO");
});

test("Hostinger senders never fall back to the Google login", () => {
  const resolved = resolveSmtpPassword("matt@aestheticdevicepro.com", aliasEnvironment);
  assert.equal(resolved.password, undefined);
  assert.equal(resolved.user, "matt@aestheticdevicepro.com");
});

test("the transporter logs in as the primary account while the sender keeps its own address", () => {
  const sender = { ...baseSender, email: "info@automate305.com", host: "smtp.gmail.com" };
  const transporter = createSmtpTransporter(sender, aliasEnvironment);
  try {
    assert.equal(transporter.options.auth.user, "cam@automate305.com");
    assert.equal(sender.email, "info@automate305.com");
  } finally {
    transporter.close();
  }
});

test("an alias with no usable credential anywhere is still refused", () => {
  assert.throws(
    () => createSmtpTransporter({ ...baseSender, email: "hello@automate305.com" }, {}),
    (error) => error.code === "SMTP_CREDENTIAL_MISSING",
  );
});

// ── Timeouts ─────────────────────────────────────────────────────────────────
test("sending connections wait longer than the login check", () => {
  const sender = { ...baseSender, email: "hello@automate305.com", host: "smtp.gmail.com" };
  const sending = createSmtpTransporter(sender, aliasEnvironment);
  const checking = createSmtpTransporter(sender, aliasEnvironment, { socketTimeout: VERIFY_SOCKET_TIMEOUT_MS });
  try {
    assert.equal(sending.options.socketTimeout, SEND_SOCKET_TIMEOUT_MS);
    assert.equal(checking.options.socketTimeout, VERIFY_SOCKET_TIMEOUT_MS);
    assert.ok(SEND_SOCKET_TIMEOUT_MS > VERIFY_SOCKET_TIMEOUT_MS);
  } finally {
    sending.close();
    checking.close();
  }
});

// ── Azure ACS ───────────────────────────────────────────────────────────────
const azureEnvironment = {
  AZURE_ACS_RESOURCE: "a305comms",
  AZURE_ACS_APP_ID: "11111111-2222-3333-4444-555555555555",
  AZURE_ACS_TENANT_ID: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  AZURE_ACS_CLIENT_SECRET: "entra-client-secret-value",
};

test("routes Azure ACS subdomains through smtp.azurecomm.net with STARTTLS", () => {
  const settings = getSmtpTransportSettings({ ...baseSender, email: "camilo@mail.automate305.com" });
  assert.deepEqual(settings, {
    host: "smtp.azurecomm.net",
    port: 587,
    provider: "azure-acs",
    secure: false,
    requireTLS: true,
  });

  const adp = getSmtpTransportSettings({ ...baseSender, email: "matt@mail.aestheticdevicepro.com" });
  assert.equal(adp.host, "smtp.azurecomm.net");
  assert.equal(adp.requireTLS, true);
  assert.equal(adp.secure, false);
});

test("Azure ACS senders resolve the shared Entra credential", () => {
  const resolved = resolveSmtpPassword("camilo@mail.automate305.com", azureEnvironment);
  assert.equal(resolved.user, "a305comms.11111111-2222-3333-4444-555555555555.aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
  assert.equal(resolved.password, azureEnvironment.AZURE_ACS_CLIENT_SECRET);
  assert.equal(resolved.variable, "AZURE_ACS_CLIENT_SECRET");
});

test("Azure ACS credential is undefined when any component is missing", () => {
  const incomplete = { ...azureEnvironment };
  delete incomplete.AZURE_ACS_TENANT_ID;
  const resolved = resolveSmtpPassword("camilo@mail.automate305.com", incomplete);
  assert.equal(resolved.password, undefined);
  assert.equal(resolved.variable, "AZURE_ACS_CLIENT_SECRET");
});

test("Azure ACS transporter uses requireTLS and the constructed username", () => {
  const sender = { ...baseSender, email: "camilo@mail.automate305.com" };
  const transporter = createSmtpTransporter(sender, azureEnvironment);
  try {
    assert.equal(transporter.options.host, "smtp.azurecomm.net");
    assert.equal(transporter.options.port, 587);
    assert.equal(transporter.options.secure, false);
    assert.equal(transporter.options.requireTLS, true);
    assert.equal(transporter.options.auth.user, "a305comms.11111111-2222-3333-4444-555555555555.aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
  } finally {
    transporter.close();
  }
});

test("root-domain senders are unaffected by Azure ACS config", () => {
  const resolved = resolveSmtpPassword("cam@automate305.com", { ...aliasEnvironment, ...azureEnvironment });
  assert.equal(resolved.user, "cam@automate305.com");
  assert.equal(resolved.variable, "SMTP_PASS_CAM");

  const settings = getSmtpTransportSettings(baseSender);
  assert.equal(settings.host, "smtp.gmail.com");
  assert.equal(settings.requireTLS, undefined);
});

test("the login check keeps its short timeout", async () => {
  const source = await readFile(new URL("../lib/services/smtp.js", import.meta.url), "utf8");
  const verify = source.slice(source.indexOf("export async function verifySmtpSender"));

  assert.match(verify, /socketTimeout: VERIFY_SOCKET_TIMEOUT_MS/);
});

test("the dashboard no-send check resolves credentials the way sending does", async () => {
  const source = await readFile(new URL("../app/actions.ts", import.meta.url), "utf8");
  const check = source.slice(source.indexOf("export async function runSmtpReadinessCheck"), source.indexOf("export async function runDomainAuthenticationCheck"));

  assert.match(check, /resolveSmtpPassword\(sender\.email\)/);
  assert.doesNotMatch(check, /process\.env\[passwordName\]/, "it must not read the alias's own variable directly");
});
