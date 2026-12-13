import { describeSenderState, SENDER_BLOCK_CODES } from './sender-gate.js'

// A mailbox that is not in the operating pool (inactive, or a zero daily
// limit) and has no usable SMTP credential. Readiness lists it as
// "needs credentials" and the campaign decision ignores it the same way
// it ignores a mailbox that is still warming.
export function needsCredentialsReadinessRow(sender) {
  return {
    blockedBy: [{
      code: SENDER_BLOCK_CODES.CREDENTIAL_MISSING,
      message: 'needs credentials'
    }],
    campaign: sender.campaign,
    credentialConfigured: false,
    email: sender.email,
    error: {
      code: SENDER_BLOCK_CODES.CREDENTIAL_MISSING,
      message: 'needs credentials'
    },
    ignored: !sender.warmed,
    permitted: false,
    provider: null,
    smtpAuthenticated: null,
    status: 'needs credentials',
    warmed: Boolean(sender.warmed)
  }
}

export function isOperatingSender(sender) {
  return Boolean(sender.active) && Number(sender.daily_limit) > 0
}

export function isParkedWithoutCredential(sender, environment = process.env) {
  if (isOperatingSender(sender)) return false
  return !describeSenderState(sender, environment).credentialConfigured
}
