// Prints List-Unsubscribe headers on a rendered sequence message.
// Uses nodemailer's JSON transport, which never opens a socket.
// No SMTP connection, no Supabase call, no mail sent.
//
//   node scripts/render-list-unsubscribe.mjs
//
// PUBLIC_BASE_URL or OUTBOX_PUBLIC_URL, when set in the environment, is the
// https origin. Otherwise the sample uses https://outbox.automate305.com.
// A signing key already in the environment is used and never printed. When
// none is set, the token is signed with a local dry-run key.

import nodemailer from "nodemailer";

import { buildEmailFooter } from "../lib/services/email-footer.js";
import {
  buildListUnsubscribeHeaders,
  resolveUnsubscribeOrigin,
} from "../lib/services/list-unsubscribe.js";

const usingProductionKey = Boolean(process.env.UNSUBSCRIBE_SECRET || process.env.WEBHOOK_SECRET);
const environment = {
  ...process.env,
  PUBLIC_BASE_URL: process.env.PUBLIC_BASE_URL
    || process.env.OUTBOX_PUBLIC_URL
    || "https://outbox.automate305.com",
  UNSUBSCRIBE_SECRET: process.env.UNSUBSCRIBE_SECRET
    || process.env.WEBHOOK_SECRET
    || "dry-run-not-a-production-secret",
};

const campaign = "aesthetic";
const body = [
  "Hey Pat,",
  "",
  "Would a 15-minute look at the workflow in South Florida be useful?",
  "",
  "Camilo | Automate305",
].join("\n");
const footer = buildEmailFooter({ campaign, environment });
const origin = resolveUnsubscribeOrigin(environment);
const headers = buildListUnsubscribeHeaders({
  email: "pat@example.com",
  environment,
  mailtoAddress: "cam@automate305.com",
  origin,
});

const transport = nodemailer.createTransport({ jsonTransport: true });
const info = await transport.sendMail({
  from: '"Camilo" <cam@automate305.com>',
  headers,
  replyTo: "cam@automate305.com",
  subject: "quick question about dispatch",
  text: body + footer,
  to: "pat@example.com",
});

const rendered = JSON.parse(info.message);

console.log("Rendered sequence message. No email was sent.");
console.log(`Campaign: ${campaign}`);
console.log(`Visible footer: ${footer ? "on" : "off"}`);
console.log(`One-click origin: ${origin || "(none — mailto only)"}`);
console.log(`Signing key: ${usingProductionKey ? "environment (value not printed)" : "local dry-run key"}`);
console.log("");
console.log(`Subject: ${rendered.subject}`);
console.log(`Reply-To: ${rendered.replyTo.map((entry) => entry.address).join(", ")}`);
console.log(`List-Unsubscribe: ${rendered.headers["List-Unsubscribe"]}`);
if (rendered.headers["List-Unsubscribe-Post"]) {
  console.log(`List-Unsubscribe-Post: ${rendered.headers["List-Unsubscribe-Post"]}`);
}
console.log("");
console.log("--- body ---");
console.log(rendered.text);
