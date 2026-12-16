// Sorts an inbound message into one of: a human reply, an out-of-office or
// other auto-reply, or a bounce (delivery status notification). Pure
// functions only, so the rules can be tested without a mailbox.
import { plainTextFromSource, splitHeaderBody, splitQuotedReply } from './reply-read.js'
import { formatMessageId } from './send-thread.js'
import { normalizeEmail } from './suppression.js'

const OWN_DOMAINS = new Set(['aestheticdevicepro.com', 'automate305.com'])
const SHORT_BODY = 1500
const MAX_RETURN_DAYS = 90
export const MAX_RESUME_DAYS = 30
export const DEFAULT_RESUME_DAYS = 7

// Subject lines auto-responders use, in English, Spanish, French, German,
// Portuguese, Italian, Dutch and Swedish.
const AUTO_SUBJECT = [
  /\bout of (the )?office\b/i,
  /\bautomatic reply\b/i,
  /\bauto(matic)?[- ]?(reply|response|responder)\b/i,
  /\bautoreply\b/i,
  /\bon (vacation|holiday|leave|pto)\b/i,
  /\baway from (the )?office\b/i,
  /\bfuera de (la )?oficina\b/i,
  /\brespuesta autom[aá]tica\b/i,
  /\bausente\b/i,
  /\babsent(e)? du bureau\b/i,
  /\br[ée]ponse automatique\b/i,
  /\babwesenheit/i,
  /\bautomatische antwort\b/i,
  /\bnicht im b[üu]ro\b/i,
  /\bfora do escrit[óo]rio\b/i,
  /\bresposta autom[aá]tica\b/i,
  /\bfuori (dall')?ufficio\b/i,
  /\brisposta automatica\b/i,
  /\bafwezig\b/i,
  /\bautomatisch antwoord\b/i,
  /\bfr[åa]nvaro\b/i
]

// Body phrases. These only count on a short reply, so a real reply that
// mentions a trip ("I'm out of the office this week but interested") in a
// longer note is still treated as a human reply.
const AUTO_BODY = [
  /\bi(?: am|'m| will be|'ll be) (?:currently )?(?:out of (?:the )?office|away from (?:the )?office|on (?:vacation|holiday|annual leave|leave|pto|maternity leave|paternity leave)|travel(?:l)?ing with limited)/i,
  /\b(?:limited|no) access to (?:my )?e-?mail\b/i,
  /\bthis is an automat(?:ic|ed) (?:reply|response|message)\b/i,
  /\bestoy (?:fuera de la oficina|de vacaciones|ausente)\b/i,
  /\bje suis (?:absent|absente|en cong[ée]s?)\b/i,
  /\bich bin (?:bis .{1,40} )?(?:abwesend|nicht im b[üu]ro|im urlaub)\b/i,
  /\bestou (?:fora do escrit[óo]rio|de f[ée]rias|ausente)\b/i,
  /\bsono (?:fuori ufficio|in ferie|assente)\b/i,
  /\bik ben (?:afwezig|met vakantie)\b/i
]

export function isOwnDomain(email) {
  const domain = String(email || '').split('@')[1] || ''
  return OWN_DOMAINS.has(domain.toLowerCase())
}

export function isBounceSender(from, fromName = '') {
  const email = normalizeEmail(from)
  if (!email || !email.includes('@')) return false
  const local = email.split('@')[0]
  if (local === 'mailer-daemon' || local === 'postmaster' || local.startsWith('microsoftexchange')) return true
  return /^mail delivery (subsystem|system)$/i.test(String(fromName || '').trim())
}

function headerValue(headers, name) {
  return String(headers?.[name] || '').trim()
}

const SUBJECT_PREFIX = /^(?:(?:re|fw|fwd)\s*:\s*)+/i

// The whole subject or the whole new reply, not a longer sentence.
// "please stop by" is not an opt-out. "stop" on its own is.
const EXACT_OPT_OUT = /^(?:please\s+)?(?:un-?subscribe|opt[\s-]?out|remove(?:\s+me)?|stop(?:\s+(?:e-?mailing|contacting|sending))?)[.!]?$/i

const OPT_OUT_PHRASE = [
  /\bun-?subscribe\b/i,
  /\bopt[\s-]?out\b/i,
  /\bremove\s+(?:me|us|my\s+e-?mail|this\s+(?:e-?mail|address))\b/i,
  /\btake\s+(?:me|us)\s+off\b/i,
  /\bstop\s+(?:e-?mailing|contacting|sending|messaging)\b/i,
  /\b(?:do not|don't|dont)\s+(?:e-?mail|contact|message)\b/i
]

export function isOptOutRequest({ subject = '', text = '' } = {}) {
  const subjectText = String(subject || '').replace(SUBJECT_PREFIX, '').trim()
  if (subjectText && EXACT_OPT_OUT.test(subjectText)) return true

  const body = String(text || '').trim()
  if (!body) return false
  if (EXACT_OPT_OUT.test(body)) return true
  return OPT_OUT_PHRASE.some((pattern) => pattern.test(body))
}

export function detectAutoReply({ headers = {}, subject = '', text = '' } = {}) {
  const autoSubmitted = headerValue(headers, 'auto-submitted').toLowerCase()
  if (autoSubmitted && autoSubmitted !== 'no') return { auto: true, reason: `Auto-Submitted: ${autoSubmitted}` }
  if (headerValue(headers, 'x-autoreply')) return { auto: true, reason: 'X-Autoreply header' }
  if (headerValue(headers, 'x-autorespond')) return { auto: true, reason: 'X-Autorespond header' }
  if (/^auto[_-]reply$/i.test(headerValue(headers, 'precedence'))) return { auto: true, reason: 'Precedence: auto_reply' }

  const subjectText = String(subject || '')
  if (AUTO_SUBJECT.some((pattern) => pattern.test(subjectText))) return { auto: true, reason: 'Auto-reply subject' }

  const body = String(text || '').trim()
  if (body && body.length <= SHORT_BODY && AUTO_BODY.some((pattern) => pattern.test(body))) {
    return { auto: true, reason: 'Out-of-office wording' }
  }
  return { auto: false, reason: null }
}

// ── Return dates ─────────────────────────────────────────────
const MONTHS = {
  // English
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4, may: 5, june: 6, jun: 6,
  july: 7, jul: 7, august: 8, aug: 8, september: 9, sept: 9, sep: 9, october: 10, oct: 10,
  november: 11, nov: 11, december: 12, dec: 12,
  // Spanish
  enero: 1, ene: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8,
  septiembre: 9, setiembre: 9, octubre: 10, noviembre: 11, diciembre: 12, dic: 12,
  // French
  janvier: 1, 'février': 2, fevrier: 2, mars: 3, avril: 4, mai: 5, juin: 6, juillet: 7, 'août': 8, aout: 8,
  septembre: 9, octobre: 10, novembre: 11, 'décembre': 12, decembre: 12,
  // German
  januar: 1, februar: 2, 'märz': 3, maerz: 3, juni: 6, juli: 7, oktober: 10, dezember: 12,
  // Portuguese
  janeiro: 1, fevereiro: 2, 'março': 3, marco: 3, maio: 5, junho: 6, julho: 7, setembro: 9, outubro: 10,
  novembro: 11, dezembro: 12,
  // Italian
  gennaio: 1, febbraio: 2, aprile: 4, maggio: 5, giugno: 6, luglio: 7, settembre: 9, ottobre: 10, dicembre: 12
}
const MONTH_PATTERN = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|')
const NAME_FIRST = new RegExp(`(?<!\\p{L})(${MONTH_PATTERN})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)(?:,?\\s+(\\d{4}))?`, 'giu')
const DAY_FIRST = new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th|\\.|º)?\\s+(?:de\\s+)?(${MONTH_PATTERN})(?!\\p{L})\\.?(?:,?\\s+(?:de\\s+)?(\\d{4}))?`, 'giu')
const ISO_DATE = /(?<!\d)(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/g
const NUMERIC_DATE = /(?<![\d/.])(\d{1,2})([/.])(\d{1,2})(?:\2(\d{2}|\d{4}))?(?![\d/])/g

function isoDay(year, month, day) {
  if (!Number.isInteger(year) || month < 1 || month > 12 || day < 1 || day > 31) return null
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCMonth() !== month - 1) return null
  return date.toISOString().slice(0, 10)
}

export function addDays(isoDate, days) {
  const date = new Date(`${isoDate}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

function isWeekend(isoDate) {
  const day = new Date(`${isoDate}T00:00:00Z`).getUTCDay()
  return day === 0 || day === 6
}

export function nextBusinessDay(isoDate) {
  let next = addDays(isoDate, 1)
  while (isWeekend(next)) next = addDays(next, 1)
  return next
}

function withYear(year, month, day, receivedOn) {
  if (year) return isoDay(year < 100 ? 2000 + year : year, month, day)
  const receivedYear = Number(receivedOn.slice(0, 4))
  const sameYear = isoDay(receivedYear, month, day)
  if (!sameYear) return null
  // "Back Jan 5" written in late December means next year.
  return sameYear < addDays(receivedOn, -1) ? isoDay(receivedYear + 1, month, day) : sameYear
}

// Returns the latest plausible return date in the reply text (YYYY-MM-DD),
// or null. Plausible means on or after the day the reply came in and no
// more than 90 days later. "Out Dec 1 to Dec 8" therefore returns Dec 8.
// A slash date is read as US month/day; a dotted date as day.month.
export function parseReturnDate(text, receivedOn) {
  const source = String(text || '')
  if (!source || !/^\d{4}-\d{2}-\d{2}$/.test(String(receivedOn || ''))) return null
  const found = []

  for (const match of source.matchAll(NAME_FIRST)) {
    found.push(withYear(match[3] ? Number(match[3]) : null, MONTHS[match[1].toLowerCase()], Number(match[2]), receivedOn))
  }
  for (const match of source.matchAll(DAY_FIRST)) {
    found.push(withYear(match[3] ? Number(match[3]) : null, MONTHS[match[2].toLowerCase()], Number(match[1]), receivedOn))
  }
  for (const match of source.matchAll(ISO_DATE)) {
    found.push(isoDay(Number(match[1]), Number(match[2]), Number(match[3])))
  }
  for (const match of source.matchAll(NUMERIC_DATE)) {
    const first = Number(match[1])
    const second = Number(match[3])
    const year = match[4] ? Number(match[4]) : null
    let [month, day] = match[2] === '/' ? [first, second] : [second, first]
    if (month > 12 && day <= 12) [month, day] = [day, month]
    found.push(withYear(year, month, day, receivedOn))
  }

  const latest = addDays(receivedOn, MAX_RETURN_DAYS)
  const valid = found.filter((date) => date && date >= receivedOn && date <= latest).sort()
  return valid.length > 0 ? valid[valid.length - 1] : null
}

export function oooResumeDays(environment = process.env) {
  const parsed = Number(String(environment.OOO_RESUME_DAYS ?? '').trim())
  if (!Number.isInteger(parsed) || parsed < 1) return DEFAULT_RESUME_DAYS
  return Math.min(parsed, MAX_RESUME_DAYS)
}

// The ET date the sequence picks up again. With a return date: the next
// business day after it. Without one: `defaultDays` later, moved off a
// weekend. Never more than 30 days after the auto-reply arrived.
export function resumeOnFor({ defaultDays = DEFAULT_RESUME_DAYS, receivedOn, returnDate = null }) {
  let resume = returnDate ? nextBusinessDay(returnDate) : addDays(receivedOn, defaultDays)
  if (isWeekend(resume)) resume = nextBusinessDay(resume)
  const cap = addDays(receivedOn, MAX_RESUME_DAYS)
  if (resume > cap) resume = cap
  if (resume <= receivedOn) resume = nextBusinessDay(receivedOn)
  return resume
}

// ── Bounces ──────────────────────────────────────────────────
function firstMatch(pattern, text) {
  const match = pattern.exec(text)
  return match ? match[1].trim() : null
}

export function messageIdVariants(values) {
  const out = new Set()
  for (const value of values || []) {
    const formatted = formatMessageId(value)
    if (!formatted) continue
    out.add(formatted)
    out.add(formatted.slice(1, -1))
  }
  return [...out]
}

export function parseMessageIdList(value) {
  return [...String(value || '').matchAll(/<[^<>\s]+>/g)].map((match) => match[0])
}

// Reads a delivery status notification. Works on the raw source so the
// machine-readable message/delivery-status part is seen even when the
// human-readable part is HTML.
export function parseBounce(source, { headers = {}, text = '' } = {}) {
  const raw = Buffer.isBuffer(source) ? source.toString('utf8') : String(source || '')
  const haystack = `${raw}\n${text}`
  const recipient = normalizeEmail(
    firstMatch(/final-recipient:\s*rfc822;\s*<?([^\s<>;]+@[^\s<>;]+)>?/i, haystack) ||
    firstMatch(/original-recipient:\s*rfc822;\s*<?([^\s<>;]+@[^\s<>;]+)>?/i, haystack) ||
    headerValue(headers, 'x-failed-recipients').split(',')[0] ||
    ''
  ) || null
  const enhanced = firstMatch(/^status:\s*([245]\.\d{1,3}\.\d{1,3})/im, haystack) ||
    firstMatch(/\b[245]\d\d[ -]#?([245]\.\d{1,3}\.\d{1,3})\b/, haystack) ||
    firstMatch(/(?<![\d.])([45]\.\d{1,3}\.\d{1,3})(?![\d.])/, haystack)
  const smtpCode = firstMatch(/(?:diagnostic-code:\s*smtp;\s*|remote server returned\s*'?|\b)([45]\d\d)(?=[ -]#?[45]\.\d)/i, haystack)
  const diagnostic = firstMatch(/^diagnostic-code:\s*(?:smtp;\s*)?(.+)$/im, haystack)
  const statusClass = (enhanced || smtpCode || '').charAt(0)
  const embeddedIds = [...raw.matchAll(/^message-id:\s*(<[^<>\s]+>)/gim)].map((match) => match[1])
  const ownId = formatMessageId(headerValue(headers, 'message-id'))
  const originalMessageIds = [...new Set([
    ...embeddedIds.filter((id) => id !== ownId),
    ...parseMessageIdList(headerValue(headers, 'in-reply-to')),
    ...parseMessageIdList(headerValue(headers, 'references'))
  ])]

  return {
    diagnostic: diagnostic ? diagnostic.slice(0, 300) : null,
    hard: statusClass === '5',
    originalMessageIds,
    recipient,
    smtpCode: smtpCode || null,
    soft: statusClass !== '5',
    status: enhanced || null
  }
}

export function bounceReason(bounce) {
  const code = [bounce.smtpCode, bounce.status].filter(Boolean).join(' ')
  const kind = bounce.hard ? 'Hard bounce' : 'Soft bounce'
  return [kind, code, bounce.diagnostic].filter(Boolean).join(': ').slice(0, 400)
}

// Classifies one listed message. `message.source` is optional: a message
// with only an address (older listings, tests) is a human reply.
export function classifyInbound(message, { receivedOn = null } = {}) {
  const from = normalizeEmail(message.from)
  const parsed = message.source != null ? splitHeaderBody(message.source) : { headers: {} }
  const headers = { ...(message.headers || {}), ...parsed.headers }
  const fullText = message.source != null ? plainTextFromSource(message.source) : String(message.text || '')
  const threadIds = [...new Set([
    ...parseMessageIdList(message.inReplyTo || headers['in-reply-to']),
    ...parseMessageIdList(message.references || headers.references)
  ])]

  if (isBounceSender(from, message.fromName)) {
    return { bounce: parseBounce(message.source, { headers, text: fullText }), from, kind: 'bounce', threadIds }
  }

  const { reply } = splitQuotedReply(fullText)
  // The new text only. A quoted copy of our own old footer contains the
  // word "unsubscribe" and must not opt the sender out.
  if (isOptOutRequest({ subject: message.subject, text: reply })) {
    return { from, kind: 'opt_out', threadIds }
  }

  const auto = detectAutoReply({ headers, subject: message.subject, text: reply })
  if (!auto.auto) return { from, kind: 'human', threadIds }

  const day = receivedOn || null
  return {
    autoReason: auto.reason,
    from,
    kind: 'auto_reply',
    returnDate: day ? parseReturnDate(`${message.subject || ''}\n${reply}`, day) : null,
    threadIds
  }
}
