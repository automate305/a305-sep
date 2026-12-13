import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { brandLabel, brandsFromCampaigns } from "../lib/brands.ts";
import {
  isParkedWithoutCredential,
  needsCredentialsReadinessRow,
} from "../lib/services/readiness-report.js";
import {
  campaignReadyFromVerdicts,
  createSenderGate,
  describeSenderState,
} from "../lib/services/sender-gate.js";
import {
  getSmtpPasswordEnvironmentVariable,
  resolveSmtpPassword,
} from "../lib/services/smtp.js";

const CAM_PASSWORD = { SMTP_PASS_CAM: "real-google-app-password" };

const fusion = {
  active: false,
  campaign: "fusionauth",
  daily_limit: 0,
  email: "cam@fusionauth.io",
  host: "unconfigured",
  port: 465,
  sends_today: 0,
  warmed: false,
};

const meet = {
  ...fusion,
  email: "cam@meetfusionauth.io",
};

function recordingVerifier() {
  const attempted = [];
  async function verify(sender) {
    attempted.push(sender.email);
  }
  verify.attempted = attempted;
  return verify;
}

test("brand list is derived from campaign data and includes FusionAuth in label order", () => {
  const brands = brandsFromCampaigns([
    "hvac",
    "aesthetic",
    "fusionauth",
    "hvac",
    null,
    "",
    "general",
    "all",
    "north_star",
  ]);

  assert.deepEqual(brands.map((brand) => brand.label), [
    "Aesthetic Device Pro",
    "Automate305",
    "FusionAuth",
    "North Star",
  ]);
  assert.deepEqual(brands.map((brand) => brand.id), [
    "aesthetic",
    "hvac",
    "fusionauth",
    "north_star",
  ]);
  assert.equal(brandLabel("fusionauth"), "FusionAuth");
  assert.equal(brandLabel("hvac"), "Automate305");
  assert.equal(brandLabel("aesthetic"), "Aesthetic Device Pro");
});

test("FusionAuth mailboxes do not reuse the Automate305 SMTP credential", () => {
  assert.equal(getSmtpPasswordEnvironmentVariable("cam@automate305.com"), "SMTP_PASS_CAM");
  assert.equal(getSmtpPasswordEnvironmentVariable("cam@fusionauth.io"), "SMTP_PASS_CAM_FUSIONAUTH_IO");
  assert.equal(
    getSmtpPasswordEnvironmentVariable("cam@meetfusionauth.io"),
    "SMTP_PASS_CAM_MEETFUSIONAUTH_IO",
  );

  assert.equal(resolveSmtpPassword("cam@fusionauth.io", CAM_PASSWORD).password, undefined);
  assert.equal(resolveSmtpPassword("cam@meetfusionauth.io", CAM_PASSWORD).password, undefined);
  assert.equal(resolveSmtpPassword("cam@automate305.com", CAM_PASSWORD).user, "cam@automate305.com");
  assert.equal(resolveSmtpPassword("hello@automate305.com", CAM_PASSWORD).user, "cam@automate305.com");
});

test("credential-less senders are never send-eligible and SMTP is never opened", async () => {
  for (const sender of [fusion, meet]) {
    assert.equal(isParkedWithoutCredential(sender, CAM_PASSWORD), true);
    const blocked = describeSenderState(sender, CAM_PASSWORD);
    assert.equal(blocked.credentialConfigured, false);
    assert.equal(blocked.permittedStatically, false);
    assert.equal(blocked.sendableStatically, false);
  }

  // Even if the flags were flipped on, Cam's Google password still does not count.
  const flipped = { ...fusion, active: true, daily_limit: 20, warmed: true };
  const flippedState = describeSenderState(flipped, CAM_PASSWORD);
  assert.equal(flippedState.credentialConfigured, false);
  assert.equal(flippedState.sendableStatically, false);

  const verifySender = recordingVerifier();
  const gate = createSenderGate({ environment: CAM_PASSWORD, verifySender });
  await assert.rejects(
    () => gate.selectSender([fusion, meet], "fusionauth"),
    (error) => {
      assert.match(error.message, /cam@fusionauth\.io/);
      assert.match(error.message, /cam@meetfusionauth\.io/);
      return true;
    },
  );
  assert.deepEqual(verifySender.attempted, []);
});

test("readiness shows credential-less senders as needs credentials and ignores them", () => {
  const fusionRow = needsCredentialsReadinessRow(fusion);
  const meetRow = needsCredentialsReadinessRow(meet);
  assert.equal(fusionRow.status, "needs credentials");
  assert.equal(fusionRow.error.message, "needs credentials");
  assert.equal(fusionRow.credentialConfigured, false);
  assert.equal(fusionRow.ignored, true);

  const ready = { email: "cam@automate305.com", permitted: true, warmed: true };
  const withReadySender = campaignReadyFromVerdicts([fusionRow, meetRow, ready]);
  assert.equal(withReadySender.ready, true);
  assert.equal(withReadySender.readySenderCount, 1);
  assert.deepEqual(withReadySender.ignoredWarming, [
    "cam@fusionauth.io",
    "cam@meetfusionauth.io",
  ]);
  assert.equal(campaignReadyFromVerdicts([fusionRow, meetRow]).ready, false);
});

test("the warmup job cannot pick a disabled mailbox that has not started", async () => {
  const source = await readFile(new URL("../lib/services/warmup.ts", import.meta.url), "utf8");
  const query = source.slice(
    source.indexOf("async function warmableSenders"),
    source.indexOf("export async function startWarmup"),
  );

  assert.match(query, /\.eq\("active", true\)/);
  assert.match(query, /\.eq\("warmed", false\)/);
  assert.match(query, /\.not\("warmup_started_at", "is", null\)/);
});

test("FusionAuth is seeded disabled, unwarmed, and without a credential or sequence", async () => {
  const sql = await readFile(
    new URL("../supabase/migrations/20261129_fusionauth_senders.sql", import.meta.url),
    "utf8",
  );

  assert.match(sql, /'cam@fusionauth\.io'/);
  assert.match(sql, /'cam@meetfusionauth\.io'/);
  assert.equal((sql.match(/'fusionauth'/g) || []).length, 2);
  assert.equal((sql.match(/0,\s*false,\s*'unconfigured',\s*465,\s*false/g) || []).length, 2);
  assert.match(sql, /on conflict \(email\) do nothing/i);
  assert.doesNotMatch(sql, /smtp_pass|secret|api[_-]?key|password/i);
  assert.doesNotMatch(sql, /insert into (sequences|contacts|templates|enrollments)/i);
  const insertColumns = sql.slice(sql.toLowerCase().indexOf("insert into"), sql.toLowerCase().indexOf(") values"));
  assert.doesNotMatch(insertColumns, /warmup_started_at|active\s+true|warmed\s+true/i);
});
