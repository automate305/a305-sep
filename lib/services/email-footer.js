// Visible footer: reply-only opt-out. No URL, no company line, no postal
// address. The List-Unsubscribe header stays in pages/api/send.js and is
// not part of the body. The /api/unsubscribe endpoint stays working for
// one-click header unsubscribes.
export const EMAIL_FOOTER_TEXT =
  'Not interested? Just reply "unsubscribe" and I\'ll take you off the list.'

export function buildEmailFooter() {
  return `\n\n---\n${EMAIL_FOOTER_TEXT}`
}
