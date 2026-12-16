import { createHash } from 'node:crypto'

import { easternDate } from './campaign-launch.js'
import {
  bounceReason,
  classifyInbound,
  isBounceSender,
  isOwnDomain,
  messageIdVariants,
  oooResumeDays,
  resumeOnFor
} from './inbound-classify.js'
import { pauseContactForOoo } from './ooo-pause.js'
import { formatMessageId } from './send-thread.js'
import { selectInChunks } from '../utils/supabase-in.js'
import {
  getSmtpTransportSettings,
  isUsableEnvironmentValue,
  resolveSmtpPassword
} from './smtp.js'
import { imapHostForSmtpHost, isProspectReply, seedRecipients } from './reply-match.js'
import { normalizeEmail } from './suppression.js'
import { stopContactForBounce, stopContactForReply, stopContactForUnsubscribe } from './stop-contact.js'

const LOOKBACK_MS = 14 * 24 * 60 * 60 * 1000
const MAX_MESSAGES = 200

export function mailboxesForSenders(senders, environment = process.env) {
  const mailboxes = []
  const seen = new Map()

  for (const sender of senders || []) {
    const settings = getSmtpTransportSettings(sender)
    const host = imapHostForSmtpHost(settings.host)

    if (!host) continue

    const resolved = resolveSmtpPassword(sender.email, environment)

    if (!isUsableEnvironmentValue(resolved.password)) continue

    const key = `${host}|${resolved.user}`

    if (seen.has(key)) {
      if (sender.campaign) seen.get(key).campaigns.add(sender.campaign)
      continue
    }

    const mailbox = {
      campaigns: new Set(sender.campaign ? [sender.campaign] : []),
      host,
      password: resolved.password,
      user: resolved.user
    }
    seen.set(key, mailbox)
    mailboxes.push(mailbox)
  }

  return mailboxes.map((mailbox) => ({
    ...mailbox,
    campaigns: [...mailbox.campaigns]
  }))
}

// A mailbox that cannot be read blocks only the campaigns that send from it.
// A campaign with no readable inbox is blocked. Other campaigns continue.
export function campaignsBlockedByReplyFailure(campaigns, mailboxes, errors) {
  const failed = new Set((errors || []).map((entry) => entry.mailbox))
  const blocked = []

  for (const campaign of campaigns || []) {
    const own = (mailboxes || []).filter((mailbox) => (mailbox.campaigns || []).includes(campaign))
    if (own.length === 0 || own.some((mailbox) => failed.has(mailbox.user))) blocked.push(campaign)
  }

  return blocked
}

const BODY_CAP = 100
// Consumer mailbox domains. A different address at one of these says
// nothing about which company replied, so the same-domain fallback skips them.
const FREE_MAIL_DOMAINS = new Set([
  'aol.com', 'att.net', 'bellsouth.net', 'comcast.net', 'gmail.com', 'gmx.com', 'googlemail.com',
  'hotmail.com', 'icloud.com', 'live.com', 'mac.com', 'me.com', 'msn.com', 'outlook.com',
  'proton.me', 'protonmail.com', 'verizon.net', 'yahoo.com', 'ymail.com'
])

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

function validDate(value) {
  const date = value instanceof Date ? value : (value ? new Date(value) : null)
  return date && !Number.isNaN(date.getTime()) ? date : null
}

// Read-only (EXAMINE). Lists prospect replies and bounce notices from the
// last two weeks. The raw source (BODY.PEEK[], which does not mark the
// message read) is fetched only for those, newest first, up to BODY_CAP,
// so auto-replies and bounces can be told apart from human replies.
export async function listRecentMessages({
  createClient = defaultImapClient,
  host,
  password,
  seeds = new Set(),
  since,
  user
}) {
  const client = await createClient({ host, password, user })
  await client.connect()

  try {
    const lock = await client.getMailboxLock('INBOX', { readOnly: true })
    try {
      const uids = await client.search({ since }, { uid: true })
      const limited = Array.isArray(uids) ? uids.slice(-MAX_MESSAGES) : []
      if (limited.length === 0) return []

      const rows = []
      for await (const message of client.fetch(limited, { envelope: true }, { uid: true })) {
        const sender = message.envelope?.from?.[0]
        const from = sender?.address || ''
        if (!from) continue
        if (!isBounceSender(from, sender?.name) && !isProspectReply(from, { seeds })) continue
        rows.push({
          from,
          fromName: sender?.name || null,
          inReplyTo: String(message.envelope?.inReplyTo || '').trim() || null,
          messageId: String(message.envelope?.messageId || '').trim() || null,
          receivedAt: validDate(message.envelope?.date),
          subject: message.envelope?.subject || '',
          uid: message.uid
        })
      }

      rows.sort((left, right) => (right.receivedAt?.getTime() || 0) - (left.receivedAt?.getTime() || 0))
      const byUid = new Map(rows.slice(0, BODY_CAP).map((row) => [row.uid, row]))
      if (byUid.size > 0) {
        for await (const message of client.fetch([...byUid.keys()], { source: true }, { uid: true })) {
          const row = byUid.get(message.uid)
          if (row) row.source = message.source
        }
      }
      return rows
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

// Kept for callers that still import the old name.
export const listRecentFromAddresses = listRecentMessages

export function inboundMessageKey(message, mailbox) {
  const id = formatMessageId(message.messageId)
  if (id) return id.toLowerCase()
  const received = validDate(message.receivedAt)
  const basis = [mailbox, normalizeEmail(message.from), received ? received.toISOString() : '', message.subject || ''].join('|')
  return `hash:${createHash('sha256').update(basis).digest('hex').slice(0, 40)}`
}

// One row per inbound message, keyed on its Message-ID. Returns isNew only
// the first time a message is seen, so a message still inside the 14-day
// window is not acted on twice (an out-of-office is not re-paused after
// its resume). `available` is false when the table is missing.
export async function recordInboundEvent(supabase, row) {
  try {
    const { data, error } = await supabase
      .from('inbound_events')
      .upsert(row, { ignoreDuplicates: true, onConflict: 'message_key' })
      .select('id')
    if (error) return { available: false, error: error.message, isNew: false }
    return { available: true, isNew: (data || []).length > 0 }
  } catch (error) {
    return { available: false, error: error?.message || 'inbound event insert failed', isNew: false }
  }
}

function eventRow(entry, kind, contact, detail = {}) {
  return {
    contact_id: contact?.id || null,
    detail,
    from_email: entry.from,
    kind,
    mailbox: entry.mailbox,
    message_key: entry.key,
    received_at: (entry.receivedAt || new Date()).toISOString(),
    subject: entry.subject ? String(entry.subject).slice(0, 300) : null
  }
}

function domainOf(email) {
  return String(email || '').split('@')[1] || ''
}

async function loadContacts(supabase, column, values) {
  if (values.length === 0) return []
  const { data, error } = await selectInChunks(
    (chunk) => supabase.from('contacts').select('id,email,bounced').in(column, chunk),
    values
  )
  if (error) throw new Error('Reply contact lookup failed. No email was sent.')
  return data || []
}

export async function syncProspectReplies(supabase, {
  campaigns = null,
  environment = process.env,
  listMessages = listRecentMessages,
  now = new Date(),
  pauseOoo = pauseContactForOoo,
  stopBounce = stopContactForBounce,
  stopReply = stopContactForReply,
  stopUnsubscribe = stopContactForUnsubscribe
} = {}) {
  const { data: senders, error } = await supabase
    .from('senders')
    .select('email,host,campaign')

  if (error) throw new Error('Sender lookup failed. No email was sent.')

  const scopedSenders = campaigns
    ? (senders || []).filter((sender) => campaigns.includes(sender.campaign))
    : senders
  const mailboxes = mailboxesForSenders(scopedSenders, environment)
  const seeds = seedRecipients(environment)
  const since = new Date(now.getTime() - LOOKBACK_MS)
  const resumeDays = oooResumeDays(environment)
  const errors = []
  const fromAddresses = new Set()
  const inbound = []
  const bounces = []

  for (const mailbox of mailboxes) {
    try {
      const messages = await listMessages({ ...mailbox, seeds, since })

      for (const message of messages || []) {
        const from = normalizeEmail(message.from)
        const receivedAt = validDate(message.receivedAt)
        const receivedOn = easternDate(receivedAt || now)
        const base = { from, key: inboundMessageKey(message, mailbox.user), mailbox: mailbox.user, receivedAt, receivedOn, subject: message.subject || '' }

        if (isBounceSender(from, message.fromName)) {
          if (message.source == null) continue
          const classified = classifyInbound(message, { receivedOn })
          bounces.push({ ...base, bounce: classified.bounce, threadIds: classified.threadIds })
          continue
        }
        if (!isProspectReply(from, { seeds })) continue

        fromAddresses.add(from)
        inbound.push({ ...base, ...classifyInbound(message, { receivedOn }) })
      }
    } catch {
      errors.push({ mailbox: mailbox.user, message: 'Inbox check failed' })
    }
  }

  const requestedCampaigns = campaigns || [
    ...new Set((scopedSenders || []).map((sender) => sender.campaign).filter(Boolean))
  ]
  const blockedCampaigns = campaignsBlockedByReplyFailure(requestedCampaigns, mailboxes, errors)

  // Thread match: In-Reply-To / References (and a bounce's quoted
  // Message-ID) against the Message-ID Outbox stored for each send.
  const threadIds = messageIdVariants([
    ...inbound.flatMap((entry) => entry.threadIds || []),
    ...bounces.flatMap((entry) => [...(entry.threadIds || []), ...(entry.bounce?.originalMessageIds || [])])
  ])
  const contactIdByMessageId = new Map()
  if (threadIds.length > 0) {
    const { data: sends, error: sendError } = await selectInChunks(
      (chunk) => supabase.from('send_log').select('contact_id,message_id').in('message_id', chunk),
      threadIds
    )
    if (sendError) throw new Error('Reply thread lookup failed. No email was sent.')
    for (const row of sends || []) {
      const id = formatMessageId(row.message_id)
      if (id && row.contact_id) contactIdByMessageId.set(id.toLowerCase(), row.contact_id)
    }
  }
  const threadContactId = (ids) => {
    for (const id of ids || []) {
      const found = contactIdByMessageId.get(String(formatMessageId(id) || '').toLowerCase())
      if (found) return found
    }
    return null
  }

  const emails = [...new Set([...fromAddresses, ...bounces.map((entry) => entry.bounce?.recipient).filter(Boolean)])]
  const contacts = await loadContacts(supabase, 'email', emails)
  const byEmail = new Map(contacts.map((contact) => [normalizeEmail(contact.email), contact]))
  const byId = new Map(contacts.filter((contact) => contact.id).map((contact) => [contact.id, contact]))
  const missingIds = [...new Set([...contactIdByMessageId.values()])].filter((id) => !byId.has(id))
  for (const contact of await loadContacts(supabase, 'id', missingIds)) byId.set(contact.id, contact)

  // Group prospect messages per contact. Anything left over may be a
  // colleague at the same company: flag it for review, never stop on it.
  const groups = new Map()
  const unmatched = []
  for (const entry of inbound) {
    let contact = byEmail.get(entry.from) || null
    let matchedBy = contact ? 'from' : null
    if (!contact) {
      const id = threadContactId(entry.threadIds)
      contact = id ? byId.get(id) || null : null
      if (contact) matchedBy = 'thread'
    }
    if (!contact) {
      unmatched.push(entry)
      continue
    }
    const key = contact.id || normalizeEmail(contact.email)
    if (!groups.has(key)) groups.set(key, { contact, entries: [] })
    groups.get(key).entries.push({ ...entry, matchedBy })
  }

  let stopped = 0
  let paused = 0
  let autoReplies = 0
  let optOuts = 0
  let eventLogAvailable = null
  const noteEvent = (result) => {
    if (eventLogAvailable !== false) eventLogAvailable = result.available
    return result
  }

  for (const { contact, entries } of groups.values()) {
    const humans = entries.filter((entry) => entry.kind === 'human')
    const autos = entries.filter((entry) => entry.kind === 'auto_reply')
    const optOutEntries = entries.filter((entry) => entry.kind === 'opt_out')
    autoReplies += autos.length

    for (const entry of optOutEntries) {
      noteEvent(await recordInboundEvent(supabase, eventRow(entry, 'human_reply', contact, {
        matched_by: entry.matchedBy,
        opt_out: true
      })))
    }
    for (const entry of humans) {
      noteEvent(await recordInboundEvent(supabase, eventRow(entry, 'human_reply', contact, { matched_by: entry.matchedBy })))
    }

    // Unsubscribe, remove, or stop wins over a sales reply and over an
    // out-of-office in the same window. The contact is marked unsubscribed.
    if (optOutEntries.length > 0) {
      const result = await stopUnsubscribe(
        supabase,
        contact.email,
        'Recipient asked to unsubscribe. Sequence stopped.'
      )
      if (result.contact_found) {
        stopped += 1
        optOuts += 1
      }
      continue
    }

    // A human reply always wins: the sequence stops as before.
    if (humans.length > 0) {
      const byThread = humans.every((entry) => entry.matchedBy === 'thread')
      const result = await stopReply(
        supabase,
        contact.email,
        byThread
          ? `Reply from ${humans[0].from} matched by thread. Sequence stopped.`
          : 'Reply seen in a sending inbox. Sequence stopped.'
      )
      if (result.contact_found) stopped += 1
      continue
    }

    if (autos.length === 0) continue
    autos.sort((left, right) => (right.receivedAt?.getTime() || 0) - (left.receivedAt?.getTime() || 0))
    const latest = autos[0]
    const resumeOn = resumeOnFor({ defaultDays: resumeDays, receivedOn: latest.receivedOn, returnDate: latest.returnDate })
    const recorded = noteEvent(await recordInboundEvent(supabase, eventRow(latest, 'auto_reply', contact, {
      matched_by: latest.matchedBy,
      reason: latest.autoReason,
      resume_on: resumeOn,
      return_date: latest.returnDate
    })))

    // Without the event log a pause could repeat every run, so fall back
    // to today's behavior: an auto-reply stops the sequence like a reply.
    if (!recorded.available || !contact.id) {
      const result = await stopReply(supabase, contact.email, 'Auto-reply seen; out-of-office pause unavailable. Sequence stopped.')
      if (result.contact_found) stopped += 1
      continue
    }
    if (!recorded.isNew) continue
    try {
      const result = await pauseOoo(supabase, contact.id, { now, resumeOn })
      paused += result.paused || 0
    } catch {
      const result = await stopReply(supabase, contact.email, 'Auto-reply seen; out-of-office pause failed. Sequence stopped.')
      if (result.contact_found) stopped += 1
    }
  }

  let review = 0
  const domainCache = new Map()
  for (const entry of unmatched) {
    const domain = domainOf(entry.from)
    if (!domain || FREE_MAIL_DOMAINS.has(domain) || isOwnDomain(entry.from)) continue
    if (!domainCache.has(domain)) {
      const { data, error: domainError } = await supabase
        .from('contacts')
        .select('id,email')
        .ilike('email', `%@${domain}`)
        .limit(3)
      domainCache.set(domain, domainError ? [] : data || [])
    }
    const colleagues = domainCache.get(domain)
    if (colleagues.length === 0) continue
    review += 1
    noteEvent(await recordInboundEvent(supabase, eventRow(entry, 'review', colleagues[0], {
      candidates: colleagues.map((row) => row.email),
      kind: entry.kind,
      matched_by: 'domain'
    })))
  }

  const bounceCounts = { hard: 0, soft: 0, unmatched: 0 }
  for (const entry of bounces) {
    const bounce = entry.bounce || {}
    let contact = bounce.recipient ? byEmail.get(bounce.recipient) || null : null
    if (!contact) {
      const id = threadContactId([...(bounce.originalMessageIds || []), ...(entry.threadIds || [])])
      contact = id ? byId.get(id) || null : null
    }
    if (!contact) {
      bounceCounts.unmatched += 1
      continue
    }
    noteEvent(await recordInboundEvent(supabase, eventRow(entry, bounce.hard ? 'bounce_hard' : 'bounce_soft', contact, {
      diagnostic: bounce.diagnostic,
      recipient: bounce.recipient || contact.email,
      smtp_code: bounce.smtpCode,
      status: bounce.status
    })))
    if (!bounce.hard) {
      bounceCounts.soft += 1
      continue
    }
    if (!contact.bounced) {
      await stopBounce(supabase, contact.email, bounceReason(bounce))
      contact.bounced = true
      bounceCounts.hard += 1
    }
  }

  return {
    autoReplies,
    blockedCampaigns,
    bounces: bounceCounts,
    errors,
    eventLog: eventLogAvailable === null ? 'unused' : (eventLogAvailable ? 'ok' : 'unavailable'),
    mailboxes: mailboxes.length,
    matched: fromAddresses.size,
    optOuts,
    paused,
    review,
    stopped
  }
}
