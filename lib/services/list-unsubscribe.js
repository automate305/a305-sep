// List-Unsubscribe headers for sequence mail (RFC 2369 + RFC 8058).
//
// The https one-click URL is signed per recipient. It is never written into
// the message body. A mailto to the mailbox that receives replies is always
// included, with the subject "unsubscribe", so a client that cannot POST
// still has an opt-out the inbox reader can see.
//
// List-Unsubscribe-Post is sent only with an https URI. A mailto-only header
// must not claim one-click, or Gmail shows no native unsubscribe control.

import { isUsableEnvironmentValue } from './smtp.js'
import { buildUnsubscribeUrl, getUnsubscribeSigningKey } from './suppression.js'

function unwrap(value) {
  return String(value || '')
    .trim()
    .replace(/^(["'`])(.*)\1$/, '$2')
    .trim()
}

// https origin only. http, localhost, and placeholder values are refused so
// a one-click header is never pointed at a host that cannot serve it.
export function httpsOrigin(value) {
  const raw = unwrap(value).replace(/\/+$/, '')
  if (!isUsableEnvironmentValue(raw) || raw.startsWith('//')) return null

  let withScheme = raw
  if (!/^[a-z][a-z0-9+.-]*:/i.test(raw)) {
    if (!/^[a-z0-9.-]+(?::\d+)?$/i.test(raw) || !raw.includes('.') || raw.includes('..')) return null
    withScheme = `https://${raw}`
  }

  try {
    const url = new URL(withScheme)
    if (url.protocol !== 'https:' || !url.hostname.includes('.')) return null
    return url.origin
  } catch {
    return null
  }
}

// Same public origins the send cron already trusts. PUBLIC_BASE_URL is an
// optional override for the link host. The request Host is not used.
export function resolveUnsubscribeOrigin(environment = process.env) {
  if (!getUnsubscribeSigningKey(environment)) return null

  const candidates = [
    environment.PUBLIC_BASE_URL,
    environment.OUTBOX_PUBLIC_URL,
    environment.WEBHOOK_URL,
    environment.VERCEL_PROJECT_PRODUCTION_URL
  ]

  for (const candidate of candidates) {
    const origin = httpsOrigin(candidate)
    if (origin) return origin
  }

  return null
}

export function buildListUnsubscribeHeaders({
  email,
  environment = process.env,
  mailtoAddress,
  origin
} = {}) {
  const mailbox = String(mailtoAddress || '').trim()
  const mailto = `mailto:${mailbox}?subject=unsubscribe`
  const https = httpsOrigin(origin)
  const canSign = Boolean(getUnsubscribeSigningKey(environment))

  if (https && canSign) {
    const unsubUrl = buildUnsubscribeUrl(email, https, environment)

    return {
      'List-Unsubscribe': `<${unsubUrl}>, <${mailto}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
    }
  }

  return { 'List-Unsubscribe': `<${mailto}>` }
}
