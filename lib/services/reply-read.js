import { classifyInbound } from './inbound-classify.js'
import { isProspectReply, seedRecipients } from './reply-match.js'
import { mailboxesForSenders } from './reply-sync.js'
import { resolveSmtpPassword } from './smtp.js'
import { normalizeEmail } from './suppression.js'

const TEXT_LIMIT = 8000
const SCAN_LIMIT = 1000
const BODY_CAP = 100
const QUOTE_MARKERS = [
  /^on .+ wrote:\s*$/i,
  /^-{2,}\s*original message\s*-{2,}\s*$/i,
  /^begin forwarded message:\s*$/i,
  /^_{10,}\s*$/
]

function clampInt(value, fallback, min, max) {
  if (value == null || value === '') return fallback
  const parsed = typeof value === 'number' ? value : Number(String(value).trim())
  if (!Number.isInteger(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

function flagOff(value) {
  return value === false || value === 0 || value === 'false' || value === '0'
}

export function normalizeReadOptions(input = {}) {
  const campaign = String(input.campaign || 'aesthetic').trim() || 'aesthetic'
  if (!/^[a-z0-9_]+$/.test(campaign)) {
    const error = new Error('Invalid campaign filter')
    error.status = 400
    throw error
  }

  const sequence = input.sequence == null ? '' : String(input.sequence).trim()
  if (sequence && !/^[a-z0-9_]+$/.test(sequence)) {
    const error = new Error('Invalid sequence filter')
    error.status = 400
    throw error
  }

  return {
    campaign,
    includeBodies: !(flagOff(input.includeBodies) || flagOff(input.include_bodies)),
    limit: clampInt(input.limit, 20, 1, 50),
    sequence: sequence || null,
    sinceHours: clampInt(input.sinceHours ?? input.since_hours, 72, 1, 336)
  }
}

export function headerMap(headerText) {
  const headers = {}
  const unfolded = headerText.replace(/\r?\n[ \t]+/g, ' ')
  for (const line of unfolded.split(/\r?\n/)) {
    const index = line.indexOf(':')
    if (index === -1) continue
    const name = line.slice(0, index).trim().toLowerCase()
    if (!headers[name]) headers[name] = line.slice(index + 1).trim()
  }
  return headers
}

export function splitHeaderBody(raw) {
  const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw || '')
  const match = /\r?\n\r?\n/.exec(text)
  if (!match) return { body: text, headers: {}, separated: false }
  return {
    body: text.slice(match.index + match[0].length),
    headers: headerMap(text.slice(0, match.index)),
    separated: true
  }
}

function decodeBuffer(buffer, charset) {
  const name = String(charset || 'utf-8').trim().toLowerCase() || 'utf-8'
  try {
    return new TextDecoder(name).decode(buffer)
  } catch {
    return buffer.toString('utf8')
  }
}

function decodeQuotedPrintable(input) {
  const soft = String(input || '').replace(/=\r?\n/g, '')
  const bytes = []
  for (let index = 0; index < soft.length; index += 1) {
    if (soft[index] === '=' && /^[0-9A-Fa-f]{2}$/.test(soft.slice(index + 1, index + 3))) {
      bytes.push(parseInt(soft.slice(index + 1, index + 3), 16))
      index += 2
      continue
    }
    bytes.push(soft.charCodeAt(index) & 0xff)
  }
  return Buffer.from(bytes)
}

function decodeTransfer(body, encoding, contentType) {
  const charset = /charset\*?=(?:utf-8''|"?)([^";]+)/i.exec(contentType || '')?.[1] || 'utf-8'
  if (/base64/i.test(encoding)) {
    return decodeBuffer(Buffer.from(String(body).replace(/\s/g, ''), 'base64'), charset)
  }
  if (/quoted-printable/i.test(encoding)) {
    return decodeBuffer(decodeQuotedPrintable(body), charset)
  }
  return String(body || '').replace(/\r\n/g, '\n')
}

const HTML_ENTITIES = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  nbsp: ' ',
  quot: '"'
}

function decodeHtmlEntity(body) {
  const named = HTML_ENTITIES[body.toLowerCase()]
  if (named) return named
  const numeric = /^#(?:x([0-9a-f]+)|([0-9]+))$/i.exec(body)
  if (!numeric) return null
  const code = numeric[1] ? parseInt(numeric[1], 16) : parseInt(numeric[2], 10)
  if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff) return null
  return String.fromCodePoint(code)
}

function skipHtmlElement(source, from, name) {
  const lower = source.toLowerCase()
  const marker = `</${name}`
  let cursor = from
  while (cursor < source.length) {
    const found = lower.indexOf(marker, cursor)
    if (found === -1) return source.length
    let end = found + marker.length
    while (end < source.length && /\s/.test(source[end])) end += 1
    if (source[end] === '>') return end + 1
    cursor = found + 1
  }
  return source.length
}

// One pass over the markup. Each entity is decoded once, so &amp;lt; stays &lt;.
// script and style elements, including a spaced closing tag, are dropped whole.
function htmlToText(html) {
  const source = String(html || '')
  let text = ''
  let index = 0

  while (index < source.length) {
    const char = source[index]
    if (char === '<') {
      const end = source.indexOf('>', index + 1)
      if (end === -1) {
        text += source.slice(index + 1)
        break
      }
      const rawTag = source.slice(index + 1, end).trim()
      const closing = rawTag.startsWith('/')
      const name = rawTag.replace(/^\/+/, '').split(/[\s/]/)[0].toLowerCase()
      if ((name === 'script' || name === 'style') && !closing) {
        index = skipHtmlElement(source, end + 1, name)
        continue
      }
      if (name === 'br') text += '\n'
      else if (name === 'p' && closing) text += '\n\n'
      index = end + 1
      continue
    }

    if (char === '&') {
      const end = source.indexOf(';', index + 1)
      if (end !== -1 && end - index <= 16) {
        const decoded = decodeHtmlEntity(source.slice(index + 1, end))
        if (decoded != null) {
          text += decoded
          index = end + 1
          continue
        }
      }
    }

    text += char
    index += 1
  }

  return text.split('\r\n').join('\n')
}

function collectText(raw, top) {
  const { body, headers, separated } = splitHeaderBody(raw)
  if (!separated) return top ? { html: '', plain: String(body || '') } : { html: '', plain: '' }

  const type = headers['content-type'] || (top ? 'text/plain' : '')
  const encoding = headers['content-transfer-encoding'] || ''
  const disposition = headers['content-disposition'] || ''
  if (/attachment/i.test(disposition)) return { html: '', plain: '' }

  if (/multipart\//i.test(type)) {
    const boundary = /boundary="?([^";]+)"?/i.exec(type)?.[1]
    if (!boundary) return { html: '', plain: '' }
    let plain = ''
    let html = ''
    for (const chunk of body.split(`--${boundary}`)) {
      const piece = chunk.replace(/^\r?\n/, '').replace(/\r?\n$/, '')
      if (!piece || piece.startsWith('--')) continue
      const inner = collectText(piece, false)
      if (!plain && inner.plain) plain = inner.plain
      if (!html && inner.html) html = inner.html
    }
    return { html, plain }
  }

  if (!type) return { html: '', plain: '' }
  const decoded = decodeTransfer(body, encoding, type)
  if (/text\/html/i.test(type)) return { html: decoded, plain: '' }
  if (/text\/plain/i.test(type)) return { html: '', plain: decoded }
  return { html: '', plain: '' }
}

export function trimReplyText(value) {
  const text = String(value || '').split('\u0000').join('').trim()
  return text.length <= TEXT_LIMIT ? text : text.slice(0, TEXT_LIMIT)
}

export function plainTextFromSource(source) {
  if (source == null || source === '') return ''
  const collected = collectText(source, true)
  const plain = collected.plain || (collected.html ? htmlToText(collected.html) : '')
  return plain.replace(/\r\n/g, '\n')
}

function isQuoteMarker(line) {
  const trimmed = line.trim()
  return QUOTE_MARKERS.some((pattern) => pattern.test(trimmed)) || trimmed.startsWith('>')
}

export function splitQuotedReply(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n')
  const cut = lines.findIndex((line) => isQuoteMarker(line))
  const end = cut === -1 ? lines.length : cut
  const quoted = lines.slice(end)
    .filter((line) => !QUOTE_MARKERS.some((pattern) => pattern.test(line.trim())))
    .map((line) => line.replace(/^>\s?/, ''))
    .join('\n')
  return {
    quoted: trimReplyText(quoted),
    reply: trimReplyText(lines.slice(0, end).join('\n'))
  }
}

export function easternTimestamp(date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
    minute: '2-digit',
    month: '2-digit',
    second: '2-digit',
    timeZone: 'America/New_York',
    year: 'numeric'
  }).formatToParts(date)
  const value = (type) => parts.find((part) => part.type === type)?.value || '00'
  let hour = value('hour')
  if (hour === '24') hour = '00'
  const wall = Date.UTC(
    Number(value('year')),
    Number(value('month')) - 1,
    Number(value('day')),
    Number(hour),
    Number(value('minute')),
    Number(value('second'))
  )
  const offsetMinutes = Math.round((wall - date.getTime()) / 60000)
  const sign = offsetMinutes >= 0 ? '+' : '-'
  const absolute = Math.abs(offsetMinutes)
  const offset = `${sign}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}`
  return `${value('year')}-${value('month')}-${value('day')}T${hour}:${value('minute')}:${value('second')}${offset}`
}

async function defaultImapClient({ host, password, user }) {
  const { ImapFlow } = await import('imapflow')
  return new ImapFlow({
    auth: { pass: password, user },
    host,
    logger: false,
    port: 993,
    secure: true
  })
}

function envelopeRow(message) {
  const from = message.envelope?.from?.[0]
  const received = message.envelope?.date
  return {
    from: from?.address || '',
    fromName: from?.name || null,
    inReplyTo: String(message.envelope?.inReplyTo || '').trim() || null,
    messageId: String(message.envelope?.messageId || '').trim() || null,
    receivedAt: received instanceof Date && !Number.isNaN(received.getTime()) ? received : null,
    subject: message.envelope?.subject || '',
    uid: message.uid
  }
}

// Opens with EXAMINE (readOnly). imapflow compiles `source: true` to
// BODY.PEEK[], which does not mark the message read. Nothing is deleted,
// moved, or sent.
export async function listReplyMessages({
  createClient = defaultImapClient,
  host,
  includeBodies = true,
  password,
  seeds,
  since,
  user
}) {
  const client = await createClient({ host, password, user })
  await client.connect()

  try {
    const lock = await client.getMailboxLock('INBOX', { readOnly: true })
    try {
      const uids = await client.search({ since }, { uid: true })
      const limited = Array.isArray(uids) ? uids.slice(-SCAN_LIMIT) : []
      if (limited.length === 0) return []

      const envelopes = []
      for await (const message of client.fetch(limited, { envelope: true }, { uid: true })) {
        const row = envelopeRow(message)
        if (!isProspectReply(row.from, { seeds })) continue
        envelopes.push(row)
      }

      envelopes.sort((left, right) => {
        const leftTime = left.receivedAt ? left.receivedAt.getTime() : 0
        const rightTime = right.receivedAt ? right.receivedAt.getTime() : 0
        if (rightTime !== leftTime) return rightTime - leftTime
        return (right.uid || 0) - (left.uid || 0)
      })
      const kept = envelopes.slice(0, BODY_CAP)
      if (!includeBodies || kept.length === 0) return kept

      const byUid = new Map(kept.map((row) => [row.uid, row]))
      for await (const message of client.fetch([...byUid.keys()], { envelope: true, source: true }, { uid: true })) {
        const row = byUid.get(message.uid)
        if (row) row.source = message.source
      }
      return kept
    } finally {
      lock.release()
    }
  } finally {
    try {
      await client.logout()
    } catch {
      // Closing the socket does not change the mailbox.
    }
  }
}

async function loadRows(query, message) {
  const { data, error } = await query
  if (error) throw new Error(message)
  return data || []
}

function senderIdsByMailbox(senders, environment) {
  const groups = new Map()
  for (const sender of senders || []) {
    const user = resolveSmtpPassword(sender.email, environment).user
    if (!groups.has(user)) groups.set(user, new Set())
    if (sender.id) groups.get(user).add(sender.id)
  }
  return groups
}

function latestSend(sends, { contactId, receivedAt, senderIds }) {
  if (!contactId || !senderIds || senderIds.size === 0) return null
  const received = receivedAt instanceof Date && !Number.isNaN(receivedAt.getTime())
    ? receivedAt.getTime()
    : Date.now()
  let best = null
  let bestTime = -Infinity

  for (const row of sends) {
    if (row.contact_id !== contactId) continue
    if (row.status && row.status !== 'sent') continue
    if (!senderIds.has(row.sender_id)) continue
    const sent = new Date(row.sent_at).getTime()
    if (Number.isNaN(sent) || sent > received || sent < bestTime) continue
    best = row
    bestTime = sent
  }

  return best
}

function displayName(contact, fallback) {
  const named = [contact?.first_name, contact?.last_name].filter(Boolean).join(' ').trim()
  if (named) return named
  const envelope = String(fallback || '').trim()
  if (!envelope || envelope.includes('@')) return null
  return envelope
}

function sequenceName(sequencesById, enrollment) {
  if (!enrollment?.sequence_id) return null
  return sequencesById.get(enrollment.sequence_id)?.name || null
}

async function attachSends(supabase, messages, { includeBodies, senderIdsByUser }) {
  const emails = [...new Set(messages.map((message) => message.from).filter(Boolean))]
  if (emails.length === 0) return []

  const contacts = await loadRows(
    supabase.from('contacts').select('id,email,first_name,last_name').in('email', emails),
    'Reply contact lookup failed.'
  )
  const contactByEmail = new Map(contacts.map((contact) => [normalizeEmail(contact.email), contact]))
  const contactIds = contacts.map((contact) => contact.id).filter(Boolean)
  const sends = contactIds.length === 0
    ? []
    : await loadRows(
      supabase.from('send_log')
        .select('step,subject,sent_at,message_id,status,sender_id,enrollment_id,contact_id')
        .in('contact_id', contactIds)
        .eq('status', 'sent'),
      'Reply send lookup failed.'
    )
  const enrollmentIds = [...new Set(sends.map((row) => row.enrollment_id).filter(Boolean))]
  const enrollments = enrollmentIds.length === 0
    ? []
    : await loadRows(
      supabase.from('enrollments').select('id,sequence_id').in('id', enrollmentIds),
      'Reply enrollment lookup failed.'
    )
  const sequenceIds = [...new Set(enrollments.map((row) => row.sequence_id).filter(Boolean))]
  const sequences = sequenceIds.length === 0
    ? []
    : await loadRows(
      supabase.from('sequences').select('id,name,campaign').in('id', sequenceIds),
      'Reply enrollment lookup failed.'
    )
  const enrollmentById = new Map(enrollments.map((row) => [row.id, row]))
  const sequencesById = new Map(sequences.map((row) => [row.id, row]))

  return messages.map((message) => {
    const contact = contactByEmail.get(message.from) || null
    const send = latestSend(sends, {
      contactId: contact?.id,
      receivedAt: message.receivedAt,
      senderIds: senderIdsByUser.get(message.mailbox) || new Set()
    })
    const enrollment = send ? enrollmentById.get(send.enrollment_id) : null
    const thread = includeBodies && message.source != null
      ? splitQuotedReply(plainTextFromSource(message.source))
      : { quoted: null, reply: null }
    const received = message.receivedAt instanceof Date && !Number.isNaN(message.receivedAt.getTime())
      ? message.receivedAt
      : null

    return {
      // true for an out-of-office or other auto-reply, null without a body.
      auto_reply: message.source != null ? classifyInbound(message).kind === 'auto_reply' : null,
      in_reply_to: message.inReplyTo || null,
      mailbox: message.mailbox,
      message_id: message.messageId || null,
      prospect_email: message.from,
      prospect_name: displayName(contact, message.fromName),
      quoted_text: thread.quoted,
      received_at: received ? received.toISOString() : null,
      received_at_et: received ? easternTimestamp(received) : null,
      reply_text: thread.reply,
      // send_log stores the step and subject, not the outbound body.
      sent_body: send?.body || send?.body_text || null,
      sequence: sequenceName(sequencesById, enrollment),
      step: send ? send.step : null,
      subject: message.subject || null
    }
  })
}

export async function readProspectReplies(supabase, options = {}) {
  const settings = normalizeReadOptions(options)
  const environment = options.environment || process.env
  const now = options.now instanceof Date ? options.now : new Date()
  const since = new Date(now.getTime() - settings.sinceHours * 60 * 60 * 1000)
  const seeds = seedRecipients(environment)
  const senders = await loadRows(
    supabase.from('senders').select('id,email,host,campaign,active').eq('active', true).eq('campaign', settings.campaign),
    'Sender lookup failed.'
  )
  const mailboxes = mailboxesForSenders(senders, environment)
  const senderIdsByUser = senderIdsByMailbox(senders, environment)
  const readMailbox = options.listMessages || ((mailbox) => listReplyMessages({
    createClient: options.createClient,
    host: mailbox.host,
    includeBodies: settings.includeBodies,
    password: mailbox.password,
    seeds,
    since,
    user: mailbox.user
  }))
  const errors = []
  const collected = []

  for (const mailbox of mailboxes) {
    try {
      const listed = await readMailbox({
        host: mailbox.host,
        includeBodies: settings.includeBodies,
        password: mailbox.password,
        since,
        user: mailbox.user
      })
      for (const message of listed || []) {
        const from = normalizeEmail(message.from)
        if (!isProspectReply(from, { seeds })) continue
        const receivedAt = message.receivedAt instanceof Date
          ? message.receivedAt
          : (message.receivedAt ? new Date(message.receivedAt) : null)
        collected.push({
          from,
          fromName: message.fromName || null,
          inReplyTo: message.inReplyTo || null,
          mailbox: mailbox.user,
          messageId: message.messageId || null,
          receivedAt: receivedAt instanceof Date && !Number.isNaN(receivedAt.getTime()) ? receivedAt : null,
          source: message.source,
          subject: message.subject || ''
        })
      }
    } catch {
      errors.push({ mailbox: mailbox.user, message: 'Inbox check failed' })
    }
  }

  const joined = await attachSends(supabase, collected, {
    includeBodies: settings.includeBodies,
    senderIdsByUser
  })
  const filtered = settings.sequence
    ? joined.filter((row) => row.sequence === settings.sequence)
    : joined
  filtered.sort((left, right) => String(right.received_at || '').localeCompare(String(left.received_at || '')))

  return {
    campaign: settings.campaign,
    errors,
    limit: settings.limit,
    mailboxes: mailboxes.length,
    replies: filtered.slice(0, settings.limit),
    sequence: settings.sequence,
    since_hours: settings.sinceHours
  }
}
