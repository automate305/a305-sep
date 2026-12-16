// Visible footer. Off unless a switch turns it on. No URL and no postal
// address in either state: the opt-out is the List-Unsubscribe header.
//
// EMAIL_FOOTER_ENABLED=false  forces the footer off for every campaign.
// EMAIL_FOOTER_ENABLED=true   shows the reply-only line on every campaign.
// EMAIL_FOOTER_CAMPAIGNS      comma-separated allow-list, used when the
//                             global switch is unset. aesthetic is off
//                             unless it is named there.
// Unset means no visible footer on any campaign, including aesthetic.

export const EMAIL_FOOTER_TEXT =
  'Not interested? Just reply "unsubscribe" and I\'ll take you off the list.'

function flag(value) {
  return String(value ?? '').trim().toLowerCase()
}

export function emailFooterEnabled(campaign, environment = process.env) {
  const global = flag(environment.EMAIL_FOOTER_ENABLED)
  if (global === 'false' || global === '0' || global === 'off' || global === 'no') return false
  if (global === 'true' || global === '1' || global === 'on' || global === 'yes') return true

  const listed = String(environment.EMAIL_FOOTER_CAMPAIGNS ?? '')
    .split(/[,\s]+/)
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean)

  if (listed.length === 0) return false

  return listed.includes(String(campaign || '').trim().toLowerCase())
}

export function buildEmailFooter(options = {}) {
  if (!emailFooterEnabled(options.campaign, options.environment)) return ''
  return `\n\n---\n${EMAIL_FOOTER_TEXT}`
}
