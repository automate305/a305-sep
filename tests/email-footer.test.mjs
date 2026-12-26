import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { EMAIL_FOOTER_TEXT, SENDER_POSTAL_ADDRESS, buildEmailFooter } from "../lib/services/email-footer.js";

const LINK = "https://outbox.automate305.com/api/unsubscribe?token=abc";
const FOOTER = `\n\n---\n${EMAIL_FOOTER_TEXT}\n${SENDER_POSTAL_ADDRESS}`;

function hasVisibleLink(text) {
  return /https?:\/\//i.test(text) || /<a\s/i.test(text);
}

test("the footer is the reply-unsubscribe line and the postal address", () => {
  assert.equal(EMAIL_FOOTER_TEXT, 'Not interested? Just reply "unsubscribe" and I\'ll take you off the list.');
  assert.equal(SENDER_POSTAL_ADDRESS, "Automate305, 12864 Biscayne Blvd, PMB #2203, North Miami, FL 33181");
  assert.equal(buildEmailFooter(), FOOTER);
  // Leftover arguments from the old link-and-address API must not come back.
  assert.equal(buildEmailFooter({ campaign: "hvac", unsubscribeUrl: LINK }), FOOTER);
  assert.equal(buildEmailFooter({ campaign: "unknown", unsubscribeUrl: LINK }), FOOTER);
  assert.equal(buildEmailFooter({ campaign: undefined, unsubscribeUrl: null }), FOOTER);
});

test("generated email bodies carry the postal address and no URL or HTML link", () => {
  const body = [
    "Hey Pat,",
    "",
    "Would a 15-minute look at the workflow in South Florida be useful?",
    "",
    "Camilo | Automate305",
    "automate305.com",
  ].join("\n");
  const text = body + buildEmailFooter();

  assert.equal(hasVisibleLink(text), false);
  assert.doesNotMatch(text, /https?:\/\//i);
  assert.doesNotMatch(text, /<a\s/i);
  assert.doesNotMatch(text, /Sent by /);
  assert.match(text, /12864 Biscayne Blvd, PMB #2203, North Miami, FL 33181/);
  assert.doesNotMatch(text, /[—–]/);
  // A bare domain in the signature is allowed. A scheme or anchor tag is not.
  assert.match(text, /automate305\.com/);
  assert.ok(text.endsWith(SENDER_POSTAL_ADDRESS));
  assert.match(text, /\n---\nNot interested\? Just reply "unsubscribe".*\nAutomate305, 12864 Biscayne/);
});

test("the send handler appends the footer and sends a text-only body", async () => {
  const source = await readFile(new URL("../pages/api/send.js", import.meta.url), "utf8");
  const footerAt = source.indexOf("buildEmailFooter(");
  const sendAt = source.indexOf("transporter.sendMail");
  const textAt = source.indexOf("text:    body + footer");
  const htmlAt = source.search(/^\s*html\s*:/m);

  assert.ok(footerAt !== -1, "the send path must build the footer");
  assert.ok(sendAt !== -1 && textAt !== -1 && textAt > sendAt, "sendMail must set text: body + footer");
  assert.equal(htmlAt, -1, "sendMail must not set an html part");
  assert.doesNotMatch(source, /body_html/);
  assert.doesNotMatch(source, /No sender postal address configured for this brand/);
  assert.match(source, /'List-Unsubscribe'/);
  assert.match(source, /'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'/);
  assert.match(source, /buildUnsubscribeUrl\(item\.email, unsubscribeOrigin\)/);
});
