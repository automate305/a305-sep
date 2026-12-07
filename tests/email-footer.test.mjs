import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { EMAIL_FOOTER_TEXT, buildEmailFooter, emailFooterEnabled } from "../lib/services/email-footer.js";

const LINK = "https://outbox.automate305.com/api/unsubscribe?token=abc";
const FOOTER = `\n\n---\n${EMAIL_FOOTER_TEXT}`;
const ON = { EMAIL_FOOTER_ENABLED: "true" };

function hasVisibleLink(text) {
  return /https?:\/\//i.test(text) || /<a\s/i.test(text);
}

test("the visible footer is off by default, including aesthetic", () => {
  assert.equal(emailFooterEnabled("aesthetic", {}), false);
  assert.equal(emailFooterEnabled("hvac", {}), false);
  assert.equal(emailFooterEnabled("fusionauth", {}), false);
  assert.equal(buildEmailFooter({ environment: {} }), "");
  assert.equal(buildEmailFooter({ campaign: "aesthetic", environment: {} }), "");
  assert.equal(buildEmailFooter({ campaign: "hvac", environment: {}, unsubscribeUrl: LINK }), "");
  assert.equal(buildEmailFooter({ campaign: "unknown", unsubscribeUrl: LINK, environment: {} }), "");
});

test("a global off switch beats an allow-list, and a global on shows the reply line", () => {
  assert.equal(emailFooterEnabled("hvac", { EMAIL_FOOTER_CAMPAIGNS: "hvac", EMAIL_FOOTER_ENABLED: "false" }), false);
  assert.equal(emailFooterEnabled("aesthetic", { EMAIL_FOOTER_CAMPAIGNS: "aesthetic", EMAIL_FOOTER_ENABLED: "off" }), false);
  assert.equal(buildEmailFooter({ campaign: "aesthetic", environment: ON }), FOOTER);
  assert.equal(buildEmailFooter({ campaign: "hvac", environment: ON, unsubscribeUrl: LINK }), FOOTER);
});

test("the allow-list turns the reply line on for named campaigns only", () => {
  const environment = { EMAIL_FOOTER_CAMPAIGNS: "hvac, fusionauth" };

  assert.equal(emailFooterEnabled("hvac", environment), true);
  assert.equal(emailFooterEnabled("fusionauth", environment), true);
  assert.equal(emailFooterEnabled("aesthetic", environment), false);
  assert.equal(buildEmailFooter({ campaign: "HVAC", environment }), FOOTER);
  assert.equal(buildEmailFooter({ campaign: "aesthetic", environment }), "");
});

test("an enabled footer is reply text only: no URL, HTML link, or postal address", () => {
  const body = [
    "Hey Pat,",
    "",
    "Would a 15-minute look at the workflow in South Florida be useful?",
    "",
    "Camilo | Automate305",
    "automate305.com",
  ].join("\n");
  const text = body + buildEmailFooter({ campaign: "hvac", environment: ON, unsubscribeUrl: LINK });

  assert.equal(hasVisibleLink(text), false);
  assert.doesNotMatch(text, /https?:\/\//i);
  assert.doesNotMatch(text, /<a\s/i);
  assert.doesNotMatch(text, /Sent by /);
  assert.doesNotMatch(text, /12864 Biscayne/);
  assert.doesNotMatch(text, /PMB #2203/);
  assert.doesNotMatch(text, /[—–]/);
  assert.match(text, /automate305\.com/);
  assert.ok(text.endsWith(EMAIL_FOOTER_TEXT));
  assert.equal(EMAIL_FOOTER_TEXT, 'Not interested? Just reply "unsubscribe" and I\'ll take you off the list.');
});

test("a default send body has no footer line", () => {
  const body = "Hey Pat,\n\nWould a short look be useful?\n\nCamilo | Automate305";
  const text = body + buildEmailFooter({ campaign: "aesthetic", environment: {} });

  assert.equal(text, body);
  assert.doesNotMatch(text, /unsubscribe/i);
  assert.doesNotMatch(text, /12864 Biscayne/);
});

test("the send handler appends the footer result and always sets list-unsubscribe headers", async () => {
  const source = await readFile(new URL("../pages/api/send.js", import.meta.url), "utf8");
  const footerAt = source.indexOf("buildEmailFooter({ campaign: item.campaign })");
  const headersAt = source.indexOf("buildListUnsubscribeHeaders(");
  const sendAt = source.indexOf("transporter.sendMail");
  const textAt = source.indexOf("text:    body + footer");
  const htmlAt = source.search(/^\s*html\s*:/m);

  assert.ok(headersAt !== -1 && headersAt < sendAt, "headers are built before send");
  assert.ok(footerAt !== -1 && footerAt < sendAt, "the footer is applied per campaign");
  assert.ok(sendAt !== -1 && textAt !== -1 && textAt > sendAt, "sendMail must set text: body + footer");
  assert.match(source, /headers: \{ \.\.\.listUnsubscribeHeaders, \.\.\.replyHeaders \}/);
  assert.equal(htmlAt, -1, "sendMail must not set an html part");
  assert.doesNotMatch(source, /body_html/);
  assert.doesNotMatch(source, /12864 Biscayne/);
  assert.doesNotMatch(source, /No sender postal address configured for this brand/);
});
