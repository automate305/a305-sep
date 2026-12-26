import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  copySafeguardHoldReason,
  mergeTemplate,
  renderCampaignEmail,
} from "../lib/services/email-render.js";

const SENDER = { name: "Cam", signature: "Cam" };
const HVAC_FALLBACK = "I came across your company while looking at HVAC shops in the area.";
const AESTHETIC_FALLBACK = "while reviewing local aesthetics teams";
const WEBSITE_FALLBACK = "There are a few quick wins that could help it convert more visitors into booked calls.";

const STEP1_LINE = `Hey {{first_name}},

{{personalized_line}}

Would a 15-minute call this week make sense?

{{signature}}`;

const STEP1_PARAGRAPH = `Hi {{first_name}},

{{personalized_paragraph}}

Would a short menu review be useful this month?

{{signature}}`;

const STEP2_FOLLOWUP = `{{first_name}},

Most shops I talk to are losing inbound leads because they cannot respond fast enough.

Worth a quick conversation?

{{signature}}`;

const STEP3_WEBSITE = `{{first_name}},

I took a look at {{company}}'s online presence. {{website_observation}}

Happy to show you what it'd look like.

{{signature}}`;

function contact(overrides = {}) {
  return {
    area: "Brickell",
    campaign: "hvac",
    company: "Acme HVAC",
    first_name: "Pat",
    personalized_line: "Saw Pacman HVAC covers electric and fire on top of AC.",
    personalized_paragraph: "Saw Pacman HVAC covers electric and fire on top of AC.",
    website_observation: "The booking form sits below the fold on mobile.",
    ...overrides,
  };
}

function mergedSend(subjectTemplate, bodyTemplate, item) {
  const subject = mergeTemplate(subjectTemplate, item, SENDER).toLowerCase();
  const body = mergeTemplate(bodyTemplate, item, SENDER);
  return {
    body,
    holdReason: copySafeguardHoldReason({
      body,
      subject,
      templates: [subjectTemplate, bodyTemplate],
    }),
    subject,
  };
}

test("a populated personalized_line renders cleanly and passes copy safeguards", () => {
  const rendered = mergedSend("quick question today", STEP1_LINE, contact());

  assert.match(rendered.body, /Saw Pacman HVAC covers electric and fire on top of AC\./);
  assert.doesNotMatch(rendered.body, /\{\{/);
  assert.equal(rendered.body.includes(HVAC_FALLBACK), false);
  assert.equal(rendered.holdReason, null);
});

test("empty or null personalized_line on a template that uses it is held and never injects fallback text", () => {
  for (const personalized_line of [null, "", "   "]) {
    const rendered = mergedSend(
      "quick question today",
      STEP1_LINE,
      contact({ campaign: "aesthetic", personalized_line }),
    );

    assert.equal(rendered.body.includes(HVAC_FALLBACK), false);
    assert.doesNotMatch(rendered.body, /I came across/);
    assert.match(rendered.body, /\{\{personalized_line\}\}/);
    assert.equal(rendered.holdReason, "Missing personalized_line");
  }
});

test("templates that do not use personalized_line still render when that field is empty", () => {
  const rendered = mergedSend(
    "quick follow up",
    STEP2_FOLLOWUP,
    contact({ personalized_line: null, personalized_paragraph: null }),
  );

  assert.match(rendered.body, /^Pat,/);
  assert.doesNotMatch(rendered.body, /\{\{/);
  assert.doesNotMatch(rendered.body, /I came across/);
  assert.equal(rendered.holdReason, null);
});

test("personalized_paragraph can use a populated personalized_line when the paragraph field is empty", () => {
  const rendered = mergedSend(
    "quick question today",
    STEP1_PARAGRAPH,
    contact({
      personalized_line: "Saw Pacman HVAC covers electric and fire on top of AC.",
      personalized_paragraph: null,
    }),
  );
  assert.match(rendered.body, /Saw Pacman HVAC covers electric and fire on top of AC\./);
  assert.doesNotMatch(rendered.body, /\{\{/);
  assert.equal(rendered.holdReason, null);
});

test("empty personalized_paragraph or website_observation is held instead of filled with generic copy", () => {
  const paragraph = mergedSend(
    "quick question today",
    STEP1_PARAGRAPH,
    contact({
      campaign: "aesthetic",
      personalized_line: null,
      personalized_paragraph: null,
      practice_name: "Glow Studio",
    }),
  );
  assert.equal(paragraph.body.includes(AESTHETIC_FALLBACK), false);
  assert.doesNotMatch(paragraph.body, /I came across/);
  assert.match(paragraph.body, /\{\{personalized_paragraph\}\}/);
  assert.equal(paragraph.holdReason, "Missing personalized_paragraph");

  const website = mergedSend(
    "quick follow up",
    STEP3_WEBSITE,
    contact({ website_observation: "  " }),
  );
  assert.equal(website.body.includes(WEBSITE_FALLBACK), false);
  assert.match(website.body, /\{\{website_observation\}\}/);
  assert.equal(website.holdReason, "Missing website_observation");
});

test("existing copy safeguards still hold unresolved fields, em dashes, and bad subject length", () => {
  const item = contact();
  assert.equal(
    mergedSend("quick question today", "Hey {{first_name}}, {{unknown_field}}", item).holdReason,
    "Template failed copy safeguards",
  );
  assert.equal(
    mergedSend("quick question today", "Hey Pat, a quick note — then a question.", item).holdReason,
    "Template failed copy safeguards",
  );
  assert.equal(mergedSend("hello", STEP2_FOLLOWUP, item).holdReason, "Template failed copy safeguards");
  assert.equal(
    mergedSend("one two three four five", STEP2_FOLLOWUP, item).holdReason,
    "Template failed copy safeguards",
  );
});

test("campaign rendering still appends the reply-unsubscribe footer", () => {
  const body = renderCampaignEmail(
    "Hi {{first_name}}, {{company}} in {{area}}.",
    contact(),
    SENDER,
  );
  assert.match(body, /^Hi Pat, Acme HVAC in Brickell\./);
  assert.match(body, /Not interested\? Just reply "unsubscribe"/);
});

test("the send route holds copy-safeguard failures before SMTP", async () => {
  const source = await readFile(new URL("../pages/api/send.js", import.meta.url), "utf8");
  const mergeAt = source.indexOf("mergeTemplate(item.body_text");
  const holdAt = source.indexOf("copySafeguardHoldReason({");
  const sendAt = source.indexOf("transporter.sendMail");

  assert.ok(mergeAt !== -1, "send still merges the template body");
  assert.ok(holdAt !== -1 && holdAt > mergeAt, "send checks copy safeguards after merge");
  assert.ok(sendAt !== -1 && sendAt > holdAt, "SMTP send happens only after the safeguard hold");
  assert.match(source, /status: 'held'/);
  assert.match(source, /hold_reason: holdReason/);
});

test("email rendering no longer ships hardcoded I-opening or client fallback copy", async () => {
  const source = await readFile(new URL("../lib/services/email-render.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /I came across/);
  assert.doesNotMatch(source, /HVAC shops in the area/);
  assert.doesNotMatch(source, /local aesthetics teams/);
  assert.doesNotMatch(source, /quick wins that could help it convert/);
});
