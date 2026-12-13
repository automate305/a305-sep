import nodemailer from 'nodemailer'

const SMTP_PROVIDER_BY_DOMAIN = {
  'aestheticdevicepro.com': {
    host: 'smtp.hostinger.com',
    port: 465,
    provider: 'hostinger',
    secure: true
  },
  'automate305.com': {
    host: 'smtp.gmail.com',
    port: 465,
    provider: 'google-workspace',
    secure: true
  },
  'mail.automate305.com': {
    host: 'smtp.azurecomm.net',
    port: 587,
    provider: 'azure-acs',
    secure: false,
    requireTLS: true
  },
  'mail.aestheticdevicepro.com': {
    host: 'smtp.azurecomm.net',
    port: 587,
    provider: 'azure-acs',
    secure: false,
    requireTLS: true
  }
}

const PLACEHOLDER_PATTERNS = [
  /^your-/i,
  /-here$/i,
  /your-project-id/i
]

function normalizedEnvironmentValue(value) {
  return String(value || '')
    .trim()
    .replace(/^(["'`])(.*)\1$/, '$2')
    .trim()
}

export function isUsableEnvironmentValue(value) {
  const normalizedValue = normalizedEnvironmentValue(value)

  return Boolean(normalizedValue) && !PLACEHOLDER_PATTERNS.some(
    (placeholderPattern) => placeholderPattern.test(normalizedValue)
  )
}

// The original two domains keep SMTP_PASS_<LOCAL> (SMTP_PASS_CAM, and so on).
// Any other domain gets SMTP_PASS_<LOCAL>_<DOMAIN>. cam@fusionauth.io must
// not reuse the Google app password stored for cam@automate305.com.
const PASSWORD_BY_LOCAL_PART_DOMAINS = new Set([
  'aestheticdevicepro.com',
  'automate305.com'
])

export function getSmtpPasswordEnvironmentVariable(email) {
  const [mailbox = '', domain = ''] = String(email).split('@')
  const mailboxName = mailbox.toUpperCase().replace(/[^A-Z0-9]/g, '_')
  if (PASSWORD_BY_LOCAL_PART_DOMAINS.has(domain.toLowerCase())) {
    return `SMTP_PASS_${mailboxName}`
  }

  const domainName = domain.toUpperCase().replace(/[^A-Z0-9]/g, '_')
  return `SMTP_PASS_${mailboxName}_${domainName}`
}

// Google Workspace aliases (hello@, info@) share the primary account's app
// password AND its login. Gmail SMTP only accepts the real account name as the
// login; an alias is valid only in the From header. When SMTP_PASS_HELLO is not
// set, fall back to the domain's primary credential and log in as that account.
const GOOGLE_WORKSPACE_PRIMARY = {
  'automate305.com': { passwordVariable: 'SMTP_PASS_CAM', user: 'cam@automate305.com' }
}

// Azure ACS uses a single Entra service-principal credential for all senders.
// Username: <ResourceName>.<AppID>.<TenantID>  Password: Entra client secret.
function resolveAzureAcsCredential(environment = process.env) {
  const resource = normalizedEnvironmentValue(environment.AZURE_ACS_RESOURCE)
  const appId = normalizedEnvironmentValue(environment.AZURE_ACS_APP_ID)
  const tenantId = normalizedEnvironmentValue(environment.AZURE_ACS_TENANT_ID)
  const secret = environment.AZURE_ACS_CLIENT_SECRET

  if (!resource || !appId || !tenantId || !isUsableEnvironmentValue(secret)) {
    return { password: undefined, user: undefined, variable: 'AZURE_ACS_CLIENT_SECRET' }
  }

  return {
    password: secret,
    user: `${resource}.${appId}.${tenantId}`,
    variable: 'AZURE_ACS_CLIENT_SECRET'
  }
}

export function resolveSmtpPassword(email, environment = process.env) {
  const domain = email.split('@')[1]?.toLowerCase()
  const provider = SMTP_PROVIDER_BY_DOMAIN[domain]

  if (provider?.provider === 'azure-acs') {
    return resolveAzureAcsCredential(environment)
  }

  const directVariable = getSmtpPasswordEnvironmentVariable(email)
  if (isUsableEnvironmentValue(environment[directVariable])) {
    return { password: environment[directVariable], user: email, variable: directVariable }
  }

  const primary = GOOGLE_WORKSPACE_PRIMARY[domain]
  if (primary && isUsableEnvironmentValue(environment[primary.passwordVariable])) {
    return { password: environment[primary.passwordVariable], user: primary.user, variable: primary.passwordVariable }
  }

  return { password: undefined, user: email, variable: directVariable }
}

export function getSmtpTransportSettings(sender) {
  const senderDomain = sender.email.split('@')[1]?.toLowerCase()
  const configuredProvider = SMTP_PROVIDER_BY_DOMAIN[senderDomain]
  const port = configuredProvider?.port || sender.port || 465

  const settings = {
    host: configuredProvider?.host || sender.host || 'smtp.hostinger.com',
    port,
    provider: configuredProvider?.provider || 'custom',
    secure: configuredProvider?.secure ?? port === 465
  }

  if (configuredProvider?.requireTLS) {
    settings.requireTLS = true
  }

  return settings
}

export function senderHasCapacity(sender) {
  const stored = Number(sender.daily_limit || 0)
  const rampCap = sender.ramp_cap == null ? stored : Number(sender.ramp_cap)
  const dailyLimit = Math.min(stored, rampCap)
  const sendsToday = Number(sender.sends_today || 0)
  if (!(dailyLimit > 0 && sendsToday < dailyLimit)) return false
  if (sender.run_limit == null) return true
  const runLimit = Number(sender.run_limit)
  return Number.isFinite(runLimit) && sendsToday < runLimit
}

// NOTE: the composite "may this sender send?" decision deliberately does
// not live here. It lives in lib/services/sender-gate.js, which is the
// one guard every send route calls. This module stays the low-level
// SMTP toolkit the gate is built from.

// Gmail can accept a message and then take longer than 15s to answer the final
// DATA command. A short idle timeout then reports a delivered message as failed,
// which risks a duplicate send on retry. Sending connections wait longer; the
// login check keeps the short timeout so a bad credential still fails fast.
export const SEND_SOCKET_TIMEOUT_MS = 60000
export const VERIFY_SOCKET_TIMEOUT_MS = 15000

export function createSmtpTransporter(sender, environment = process.env, { socketTimeout = SEND_SOCKET_TIMEOUT_MS } = {}) {
  const { password, user, variable: passwordEnvironmentVariable } = resolveSmtpPassword(sender.email, environment)

  if (!isUsableEnvironmentValue(password)) {
    const credentialError = new Error(
      `Missing usable SMTP credential: ${passwordEnvironmentVariable}`
    )
    credentialError.code = 'SMTP_CREDENTIAL_MISSING'
    throw credentialError
  }

  const transportSettings = getSmtpTransportSettings(sender)

  const transportConfig = {
    host: transportSettings.host,
    port: transportSettings.port,
    secure: transportSettings.secure,
    auth: {
      user,
      pass: password
    },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout
  }

  if (transportSettings.requireTLS) {
    transportConfig.requireTLS = true
  }

  return nodemailer.createTransport(transportConfig)
}

export function getSmtpVerificationError(error) {
  const errorCode = typeof error === 'object' && error && 'code' in error
    ? String(error.code)
    : 'SMTP_VERIFY_FAILED'

  if (errorCode === 'EAUTH') {
    return { code: errorCode, message: 'SMTP authentication failed' }
  }

  if (errorCode === 'ETIMEDOUT' || errorCode === 'ESOCKET') {
    return { code: errorCode, message: 'SMTP connection timed out' }
  }

  if (errorCode === 'SMTP_CREDENTIAL_MISSING') {
    return { code: errorCode, message: 'SMTP credential is missing or still a placeholder' }
  }

  return { code: errorCode, message: 'SMTP verification failed' }
}

export async function verifySmtpSender(sender, environment = process.env) {
  const transporter = createSmtpTransporter(sender, environment, { socketTimeout: VERIFY_SOCKET_TIMEOUT_MS })

  try {
    await transporter.verify()
  } finally {
    transporter.close()
  }
}
