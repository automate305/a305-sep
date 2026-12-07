import assert from "node:assert/strict";
import test from "node:test";
import nodemailer from "nodemailer";

import { buildEmailFooter } from "../lib/services/email-footer.js";
import {
  buildListUnsubscribeHeaders,
  httpsOrigin,
  resolveUnsubscribeOrigin,
} from "../lib/services/list-unsubscribe.js";
import { readUnsubscribeToken } from "../lib/services/suppression.js";

const ENVIRONMENT = {
  PUBLIC_BASE_URL: "https://outbox.automate305.com/",
  UNSUBSCRIBE_SECRET: "a-real-unsubscribe-signing-secret",
};

const SAMPLE_BODY = [
  "Hey Pat,",
  "",
  "Would a 15-minute look at the workflow in South Florida be useful?",
  "",
  "Camilo | Automate305",
].join("\n");

async function compileMessage({ environment = ENVIRONMENT, campaign = "aesthetic", origin } = {}) {
  const headers = buildListUnsubscribeHeaders({
    email: "Pat@Example.com",
    environment,
    mailtoAddress: "cam@automate305.com",
    origin: origin === undefined ? resolveUnsubscribeOrigin(environment) : origin,
  });
  const text = SAMPLE_BODY + buildEmailFooter({ campaign, environment });
  const transport = nodemailer.createTransport({ jsonTransport: true });
  const info = await transport.sendMail({
    from: '"Camilo" <cam@automate305.com>',
    headers,
    replyTo: "cam@automate305.com",
    subject: "quick question about dispatch",
    text,
    to: "pat@example.com",
  });
  const rendered = JSON.parse(info.message);

  return { headers: rendered.headers, raw: info.message, text: rendered.text };
}

test("an https origin is required, and a request host is not one of the candidates", () => {
  assert.equal(httpsOrigin("https://outbox.automate305.com/"), "https://outbox.automate305.com");
  assert.equal(httpsOrigin("outbox.automate305.com"), "https://outbox.automate305.com");
  assert.equal(httpsOrigin("http://localhost:3000"), null);
  assert.equal(httpsOrigin("http://a305-sep.vercel.app"), null);
  assert.equal(httpsOrigin("your-public-url"), null);
  assert.equal(
    resolveUnsubscribeOrigin({
      host: "evil.example",
      OUTBOX_PUBLIC_URL: "https://outbox.automate305.com",
      PUBLIC_BASE_URL: "https://links.example",
      UNSUBSCRIBE_SECRET: "signing-secret",
      WEBHOOK_URL: "https://a305-sep.vercel.app",
    }),
    "https://links.example",
  );
  assert.equal(
    resolveUnsubscribeOrigin({
      UNSUBSCRIBE_SECRET: "signing-secret",
      VERCEL_PROJECT_PRODUCTION_URL: "outbox.automate305.com",
      host: "evil.example",
    }),
    "https://outbox.automate305.com",
  );
  assert.equal(resolveUnsubscribeOrigin({ WEBHOOK_URL: "https://outbox.automate305.com" }), null);
});

test("a rendered sequence message carries one-click and mailto headers and no footer", async () => {
  const { headers, raw, text } = await compileMessage();
  const listUnsubscribe = headers["List-Unsubscribe"];

  assert.equal(headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  assert.match(listUnsubscribe, /<mailto:cam@automate305\.com\?subject=unsubscribe>/);
  const urlMatch = listUnsubscribe.match(/<(https:\/\/outbox\.automate305\.com\/api\/unsubscribe\?token=[^>]+)>/);
  assert.ok(urlMatch, listUnsubscribe);
  assert.deepEqual(readUnsubscribeToken(decodeURIComponent(urlMatch[1].split("token=")[1]), ENVIRONMENT), {
    email: "pat@example.com",
    valid: true,
  });
  assert.equal(text, SAMPLE_BODY);
  assert.doesNotMatch(raw, /12864 Biscayne/);
  assert.doesNotMatch(text, /unsubscribe/i);
});

test("without an https origin the rendered message is mailto only", async () => {
  const { headers, raw } = await compileMessage({
    environment: { WEBHOOK_SECRET: "the-send-webhook-secret" },
    origin: null,
  });

  assert.equal(headers["List-Unsubscribe"], "<mailto:cam@automate305.com?subject=unsubscribe>");
  assert.equal(headers["List-Unsubscribe-Post"], undefined);
  assert.doesNotMatch(raw, /https:\/\//);
  assert.doesNotMatch(raw, /the-send-webhook-secret/);
});

test("an enabled footer still leaves the https link out of the body", async () => {
  const { headers, text } = await compileMessage({
    campaign: "hvac",
    environment: { ...ENVIRONMENT, EMAIL_FOOTER_CAMPAIGNS: "hvac" },
  });

  assert.match(text, /Just reply "unsubscribe"/);
  assert.doesNotMatch(text, /https?:\/\//);
  assert.match(headers["List-Unsubscribe"], /<https:\/\/outbox\.automate305\.com\/api\/unsubscribe\?token=/);
  assert.equal(headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
});
