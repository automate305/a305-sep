// ============================================================
// Automate305 SEP · lib/services/sender-gate.js
//
// The single server-side guard that decides whether a mailbox is
// allowed to send. Every send route goes through it, so there is one
// place — not one per route — that answers "may this sender send?".
//
// A sender passes only when it is active, warmed, inside its daily
// limit, has a usable SMTP credential, and authenticates against its
// provider. When no sender passes, the refusal names each blocked
// mailbox and the reason, so an operator can see which mailbox is
// still warming rather than a bare "no sender available".
// ============================================================

import { checkDomainAuthentication, domainAuthenticates } from './domain-auth.js'
import { effectiveDailyCap } from './send-ramp.js'
import {
  getSmtpTransportSettings,
  getSmtpVerificationError,
  isUsableEnvironmentValue,
  resolveSmtpPassword,
  senderHasCapacity,
  verifySmtpSender
} from './smtp.js'

export const SENDER_BLOCK_CODES = {
  CREDENTIAL_MISSING: 'SMTP_CREDENTIAL_MISSING',
  DAILY_LIMIT_REACHED: 'SENDER_DAILY_LIMIT_REACHED',
  DOMAIN_NOT_AUTHENTICATED: 'DOMAIN_NOT_AUTHENTICATED',
  INACTIVE: 'SENDER_INACTIVE',
  NOT_WARMED: 'SENDER_NOT_WARMED'
}

export const NO_ELIGIBLE_SENDER = 'NO_ELIGIBLE_SENDER'

// ── STATIC CHECKS ────────────────────────────────────────────
// Everything that can be decided without touching the network, split
// into two questions the routes ask separately:
//
//   permitted — is this mailbox allowed to send at all?
//               (active, warmed, credentialed) · asked by /api/readiness
//   capacity  — does it have room left today?
//               (sends_today < daily_limit) · asked by the send path
//
// They are separate because a mailbox that already used today's cap is
// still allowed to send in general. Readiness asks "permitted". The
// weekday cron resets counters before that check; the cap itself is not
// a readiness failure. A mailbox that is still warming is ignored by
// readiness and by sender selection whenever a warmed mailbox exists.
//
// Checks are reported together, not short-circuited, so a mailbox that
// is both unwarmed and uncredentialed reports both.
export function describeSenderState(sender, environment = process.env) {
  const { password, variable: passwordEnvironmentVariable } = resolveSmtpPassword(sender.email, environment)
  const credentialConfigured = isUsableEnvironmentValue(password)
  const hasCapacity = senderHasCapacity(sender)
  const blockedBy = []

  if (!sender.active) {
    blockedBy.push({
      code: SENDER_BLOCK_CODES.INACTIVE,
      message: `${sender.email} is not active`
    })
  }

  if (!sender.warmed) {
    blockedBy.push({
      code: SENDER_BLOCK_CODES.NOT_WARMED,
      message: `${sender.email} is not warmed`
    })
  }

  if (!credentialConfigured) {
    blockedBy.push({
      code: SENDER_BLOCK_CODES.CREDENTIAL_MISSING,
      message: `${sender.email} has no usable ${passwordEnvironmentVariable}`
    })
  }

  const dailyCap = effectiveDailyCap(sender)
  const sendsToday = Number(sender.sends_today || 0)
  const runLimit = sender.run_limit == null ? null : Number(sender.run_limit)
  const atWindowCap = Number.isFinite(runLimit) && sendsToday < dailyCap
  const capacityBlock = hasCapacity ? [] : [{
    code: SENDER_BLOCK_CODES.DAILY_LIMIT_REACHED,
    message: atWindowCap
      ? `${sender.email} has reached its send window cap (${sendsToday}/${runLimit}, daily ${dailyCap})`
      : `${sender.email} has reached its daily limit (${sendsToday}/${dailyCap})`
  }]

  return {
    blockedBy: [...blockedBy, ...capacityBlock],
    campaign: sender.campaign,
    credentialConfigured,
    email: sender.email,
    hasCapacity,
    // Permitted ignores the daily budget; sendable is permitted AND in budget.
    permittedBlockedBy: blockedBy,
    permittedStatically: blockedBy.length === 0,
    provider: getSmtpTransportSettings(sender).provider,
    sendableStatically: blockedBy.length === 0 && hasCapacity,
    warmed: Boolean(sender.warmed)
  }
}

// Warming mailboxes do not fail a campaign. Ready means at least one
// warmed mailbox is permitted to send.
export function campaignReadyFromVerdicts(senderResults) {
  const ignoredWarming = []
  const readySenders = []

  for (const sender of senderResults || []) {
    if (!sender.warmed) {
      ignoredWarming.push(sender.email)
      continue
    }
    if (sender.permitted) readySenders.push(sender.email)
  }

  return {
    ignoredWarming,
    ready: readySenders.length > 0,
    readySenderCount: readySenders.length
  }
}

// True when every warmed mailbox in the refusal is out of today's cap and
// nothing else is wrong with it. The send loop then stops instead of
// writing a failed row for each leftover enrollment.
export function senderPoolAtCapacity(error) {
  if (!error || error.code !== NO_ELIGIBLE_SENDER) return false
  const warmed = (error.blockedSenders || []).filter((sender) => sender.warmed)
  if (warmed.length === 0) return false

  return warmed.every((sender) => {
    const codes = (sender.blockedBy || []).map((reason) => reason.code)
    return codes.includes(SENDER_BLOCK_CODES.DAILY_LIMIT_REACHED) &&
      codes.every((code) => code === SENDER_BLOCK_CODES.DAILY_LIMIT_REACHED)
  })
}

export class SenderGateError extends Error {
  constructor(message, { blockedSenders = [], campaign = null } = {}) {
    super(message)
    this.name = 'SenderGateError'
    this.code = NO_ELIGIBLE_SENDER
    this.blockedSenders = blockedSenders
    this.campaign = campaign
  }
}

function describeCampaign(campaign) {
  return campaign ? `campaign "${campaign}"` : 'any campaign'
}

// ── THE GATE ─────────────────────────────────────────────────
// One gate per request. SMTP verification is memoised per mailbox so a
// queue of fifty emails opens one connection per sender, not fifty.
// Domain authentication (SPF + DKIM + DMARC) joins the gate only when
// DNS_GATE_ENFORCED is exactly 'true'. It defaults off: the checks are new,
// and a bug in them must not be able to silently stop sending before they
// have been watched agreeing with reality. When off, no DNS lookup is made.
export function dnsGateEnforced(environment = process.env) {
  return environment.DNS_GATE_ENFORCED === 'true'
}

export function createSenderGate({
  checkDomain = checkDomainAuthentication,
  environment = process.env,
  verifySender = verifySmtpSender
} = {}) {
  const smtpResultByEmail = new Map()
  const domainResultByDomain = new Map()
  const enforceDns = dnsGateEnforced(environment)

  // One lookup per domain per gate, shared by every mailbox on it.
  async function domainBlockFor(sender) {
    if (!enforceDns) return []

    const domain = String(sender.email).split('@')[1]?.toLowerCase()
    if (!domainResultByDomain.has(domain)) {
      domainResultByDomain.set(domain, checkDomain(domain).catch(() => null))
    }

    const report = await domainResultByDomain.get(domain)
    if (domainAuthenticates(report)) return []

    const failing = report
      ? ['spf', 'dkim', 'dmarc']
          .filter((check) => report.results[check].status !== 'pass')
          .map((check) => `${check.toUpperCase()} ${report.results[check].status}`)
          .join(', ')
      : 'lookup failed'

    return [{
      code: SENDER_BLOCK_CODES.DOMAIN_NOT_AUTHENTICATED,
      message: `${sender.email}: ${domain} does not authenticate (${failing})`
    }]
  }

  async function verifyOnce(sender) {
    if (!smtpResultByEmail.has(sender.email)) {
      smtpResultByEmail.set(sender.email, (async () => {
        try {
          await verifySender(sender, environment)
          return { error: null, smtpAuthenticated: true }
        } catch (verificationError) {
          return {
            error: getSmtpVerificationError(verificationError),
            smtpAuthenticated: false
          }
        }
      })())
    }

    return smtpResultByEmail.get(sender.email)
  }

  // Full verdict for one sender, including the SMTP handshake.
  // Used by /api/readiness to report, and by selectSender to decide.
  //   permitted — allowed to send at all (ignores today's budget)
  //   sendable  — permitted AND has capacity left today
  async function inspectSender(sender) {
    const state = describeSenderState(sender, environment)

    if (!state.credentialConfigured) {
      return {
        ...state,
        error: {
          code: SENDER_BLOCK_CODES.CREDENTIAL_MISSING,
          message: 'SMTP credential is missing or still a placeholder'
        },
        permitted: false,
        sendable: false,
        smtpAuthenticated: false
      }
    }

    const [verification, domainBlock] = await Promise.all([
      verifyOnce(sender),
      domainBlockFor(sender)
    ])
    const smtpBlock = verification.smtpAuthenticated ? [] : [{
      code: verification.error.code,
      message: `${sender.email}: ${verification.error.message}`
    }]
    const networkBlocks = [...smtpBlock, ...domainBlock]
    const permitted = state.permittedStatically && networkBlocks.length === 0

    return {
      ...state,
      blockedBy: [...state.blockedBy, ...networkBlocks],
      domainAuthenticated: enforceDns ? domainBlock.length === 0 : null,
      error: verification.error,
      permitted,
      permittedBlockedBy: [...state.permittedBlockedBy, ...networkBlocks],
      sendable: permitted && state.hasCapacity,
      smtpAuthenticated: verification.smtpAuthenticated
    }
  }

  // Picks the least-used sender that clears every check.
  // Throws a SenderGateError naming each blocked mailbox when none do.
  async function selectSender(senders, campaign = null) {
    const candidates = [...(senders || [])].sort(
      (left, right) => Number(left.sends_today || 0) - Number(right.sends_today || 0)
    )

    if (candidates.length === 0) {
      throw new SenderGateError(
        `No sender is configured for ${describeCampaign(campaign)}`,
        { campaign }
      )
    }

    const blockedSenders = []

    for (const candidate of candidates) {
      const staticState = describeSenderState(candidate, environment)

      // Never open an SMTP connection for a mailbox that is already
      // disqualified — an unwarmed mailbox stays untouched.
      if (!staticState.sendableStatically) {
        blockedSenders.push({
          ...staticState,
          permitted: false,
          sendable: false,
          smtpAuthenticated: null
        })
        continue
      }

      const verdict = await inspectSender(candidate)
      if (verdict.sendable) return candidate

      blockedSenders.push(verdict)
    }

    const reasons = blockedSenders
      .flatMap((blocked) => blocked.blockedBy.map((reason) => reason.message))
      .join('; ')

    throw new SenderGateError(
      `No sender passed the send gate for ${describeCampaign(campaign)}: ${reasons}`,
      { blockedSenders, campaign }
    )
  }

  return { inspectSender, selectSender }
}
