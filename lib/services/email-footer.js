// Visible footer: reply-only opt-out plus the sender's postal address.
// CAN-SPAM requires a valid physical postal address in every commercial
// email. Automate305 operates the sending for every brand, so all sends use
// its mailbox address. No URL goes in the body: the https unsubscribe link
// stays in the List-Unsubscribe headers in pages/api/send.js, and the
// /api/unsubscribe endpoint keeps working for one-click header unsubscribes.
export const EMAIL_FOOTER_TEXT =
  'Not interested? Just reply "unsubscribe" and I\'ll take you off the list.'

export const SENDER_POSTAL_ADDRESS =
  'Automate305, 12864 Biscayne Blvd, PMB #2203, North Miami, FL 33181'

export function buildEmailFooter() {
  return `\n\n---\n${EMAIL_FOOTER_TEXT}\n${SENDER_POSTAL_ADDRESS}`
}
