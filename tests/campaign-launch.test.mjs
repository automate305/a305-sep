import assert from "node:assert/strict";
import test from "node:test";

import {
  campaignAutomationEnabled,
  campaignBlockedBySurbl,
  domainsForCampaign,
  ignoredSurblDomains,
  surblSendBlock,
} from "../lib/services/campaign-launch.js";

test("aesthetic sending starts Monday and the listed domain stays behind the global flag", () => {
  const saturday = new Date("2026-11-21T15:00:00Z");
  const monday = new Date("2026-11-23T13:00:00Z");

  assert.equal(campaignAutomationEnabled("aesthetic", {}, saturday), false);
  assert.equal(campaignAutomationEnabled("hvac", {}, monday), false);
  assert.equal(campaignAutomationEnabled("aesthetic", {}, monday), true);
  assert.equal(
    campaignAutomationEnabled("hvac", { CAMPAIGN_AUTOMATION_ENABLED: "true" }, saturday),
    true,
  );
});

test("SURBL abuse blocks sending and an unknown Spamhaus answer does not", () => {
  assert.equal(
    surblSendBlock({
      lists: [{ list: "SURBL multi", outcome: "listed", reason: "ABUSE (spam/abuse)" }],
    }).blocked,
    true,
  );
  assert.equal(
    surblSendBlock({
      lists: [
        { list: "SURBL multi", outcome: "clean" },
        { list: "Spamhaus DBL", outcome: "unavailable" },
      ],
    }).blocked,
    false,
  );
  const unavailable = surblSendBlock({ lists: [{ list: "SURBL multi", outcome: "unavailable" }] });
  assert.equal(unavailable.blocked, false);
  assert.match(unavailable.warning, /could not be checked|not answering/);
});

test("a blocklist lookup that cannot be completed warns and does not throw", async () => {
  let clockWasCallable = false;
  const decision = await campaignBlockedBySurbl("aesthetic", [
    { campaign: "aesthetic", email: "matt@aestheticdevicepro.com" },
  ], {
    evaluate: async (_domain, _expectation, context) => {
      clockWasCallable = typeof context.now === "function";
      context.now();
      return { lists: [{ list: "SURBL multi", outcome: "unavailable", reason: "lookup did not complete" }] };
    },
  });

  assert.equal(clockWasCallable, true);
  assert.equal(decision.blocked, false);
  assert.match(decision.warnings[0], /lookup did not complete/);
});

test("a campaign domain comes from its own senders", () => {
  const senders = [
    { campaign: "aesthetic", email: "matt@aestheticdevicepro.com" },
    { campaign: "aesthetic", email: "tamiko@aestheticdevicepro.com" },
    { campaign: "hvac", email: "cam@automate305.com" },
  ];

  assert.deepEqual(domainsForCampaign(senders, "aesthetic"), ["aestheticdevicepro.com"]);
  assert.deepEqual(domainsForCampaign(senders, "hvac"), ["automate305.com"]);
});

test("SURBL_IGNORE_DOMAINS lets a listed sending domain through and leaves others blocked", async () => {
  const senders = [
    { campaign: "hvac", email: "cam@automate305.com" },
    { campaign: "aesthetic", email: "matt@aestheticdevicepro.com" },
  ];
  let evaluated = [];
  const evaluate = async (domain) => {
    evaluated.push(domain);
    return { lists: [{ list: "SURBL multi", outcome: "listed", reason: "ABUSE (spam/abuse)" }] };
  };

  const ignoredHvac = await campaignBlockedBySurbl("hvac", senders, {
    environment: { SURBL_IGNORE_DOMAINS: " Automate305.com, other.test " },
    evaluate,
  });
  assert.equal(ignoredHvac.blocked, false);
  assert.match(ignoredHvac.warnings[0], /SURBL_IGNORE_DOMAINS/);
  assert.deepEqual(evaluated, []);

  const listedAesthetic = await campaignBlockedBySurbl("aesthetic", senders, {
    environment: { SURBL_IGNORE_DOMAINS: "automate305.com" },
    evaluate,
  });
  assert.equal(listedAesthetic.blocked, true);
  assert.match(listedAesthetic.reason, /aestheticdevicepro.com: SURBL listed/);
  assert.deepEqual(evaluated, ["aestheticdevicepro.com"]);

  const unset = await campaignBlockedBySurbl("hvac", senders, { environment: {}, evaluate });
  assert.equal(unset.blocked, true);
  assert.match(unset.reason, /automate305.com: SURBL listed/);
});

test("ignoredSurblDomains splits on commas or whitespace and ignores blanks", () => {
  assert.deepEqual([...ignoredSurblDomains({})], []);
  assert.deepEqual([...ignoredSurblDomains({ SURBL_IGNORE_DOMAINS: "  " })], []);
  assert.deepEqual(
    [...ignoredSurblDomains({ SURBL_IGNORE_DOMAINS: "Automate305.com, Example.COM  other.test" })].sort(),
    ["automate305.com", "example.com", "other.test"],
  );
});
