// The bell. Items are derived from tables Outbox already writes:
// inbound_events (replies, out-of-office, bounces, review), send_log rows
// that did not send, and outbox_run_log runs that blocked a campaign or
// errored. notification_reads only remembers which item keys were read.
import { chunkValues, selectInChunks } from '../utils/supabase-in.js'

export const NOTIFICATION_WINDOW_DAYS = 14
const ITEM_LIMIT = 60
const SOURCE_LIMIT = 150
// Run outcomes that are not problems: a probe, or a quiet window.
const IGNORED_STOP_REASONS = new Set(['Method not allowed', 'Nothing in queue today', 'Unauthorized'])

const EVENT_LABELS = {
  auto_reply: { category: 'auto_reply', label: 'Out of office' },
  bounce_hard: { category: 'problem', label: 'Hard bounce' },
  bounce_soft: { category: 'problem', label: 'Soft bounce' },
  human_reply: { category: 'reply', label: 'Reply' },
  review: { category: 'review', label: 'Needs review' }
}

function single(value) {
  return Array.isArray(value) ? value[0] || null : value || null
}

export function formatEastern(value) {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return `${new Intl.DateTimeFormat('en-US', {
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    month: 'short',
    timeZone: 'America/New_York'
  }).format(date)} ET`
}

function formatResume(isoDate) {
  if (!isoDate) return null
  return new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'short', timeZone: 'UTC', weekday: 'short' })
    .format(new Date(`${isoDate}T12:00:00Z`))
}

function contactLabel(contact, fallbackEmail) {
  const name = [contact?.first_name, contact?.last_name].filter(Boolean).join(' ').trim()
  const email = contact?.email || fallbackEmail || null
  return { email, name: name || email || null }
}

function contactHref(email) {
  return email ? `/contacts?q=${encodeURIComponent(email)}` : '/contacts'
}

function replyHref(kind, id) {
  if (kind === 'human_reply' || kind === 'auto_reply' || kind === 'review') {
    return `/replies?id=${encodeURIComponent(id)}`
  }
  return null
}

export function eventItem(row) {
  const meta = EVENT_LABELS[row.kind] || { category: 'problem', label: row.kind }
  const detail = row.detail || {}
  const contact = contactLabel(single(row.contact), row.from_email)
  let reason = row.subject || null
  if (row.kind === 'auto_reply') {
    reason = detail.resume_on ? `Sequence paused until ${formatResume(detail.resume_on)}` : 'Sequence paused'
  } else if (row.kind === 'bounce_hard' || row.kind === 'bounce_soft') {
    reason = [detail.smtp_code, detail.status, detail.diagnostic].filter(Boolean).join(' ') || 'Delivery failed'
    if (row.kind === 'bounce_hard') reason = `${reason}. Contact marked bounced, sequence stopped.`
  } else if (row.kind === 'review') {
    reason = `Reply from ${row.from_email} at a contact's company. Sequence not stopped.`
  } else if (row.kind === 'human_reply' && detail.matched_by === 'thread') {
    reason = `Replied from ${row.from_email} (matched by thread). Sequence stopped.`
  } else if (row.kind === 'human_reply') {
    reason = 'Sequence stopped.'
  }
  return {
    category: meta.category,
    contact: contact.name,
    contactEmail: contact.email,
    href: replyHref(row.kind, row.id) || contactHref(contact.email),
    key: `event:${row.id}`,
    label: meta.label,
    mailbox: row.mailbox || null,
    occurredAt: row.received_at,
    occurredAtEt: formatEastern(row.received_at),
    reason,
    resumeOn: detail.resume_on || null
  }
}

export function sendItem(row) {
  const contact = contactLabel(single(row.contact))
  const sender = single(row.sender)
  return {
    category: 'problem',
    contact: contact.name,
    contactEmail: contact.email,
    href: '/activity',
    key: `send:${row.id}`,
    label: row.status === 'bounced' ? 'Bounced on send' : 'Send failed',
    mailbox: sender?.email || null,
    occurredAt: row.sent_at,
    occurredAtEt: formatEastern(row.sent_at),
    reason: `Step ${row.step}: ${row.error_message || row.status}`,
    resumeOn: null
  }
}

function readinessReason(readiness) {
  if (!readiness || typeof readiness !== 'object') return null
  if (readiness.error) return String(readiness.error)
  if (readiness.reason) return String(readiness.reason)
  const failing = (readiness.senders || []).filter((sender) => sender && sender.status && sender.status !== 'ready')
  if (failing.length > 0) return `Readiness failed: ${failing.map((sender) => `${sender.email} ${sender.error || sender.status}`).join('; ')}`
  return 'Readiness check failed'
}

export function runItems(row) {
  const details = row.details || {}
  const base = {
    category: 'problem',
    contact: null,
    contactEmail: null,
    href: '/infrastructure',
    occurredAt: row.run_at,
    occurredAtEt: formatEastern(row.run_at),
    resumeOn: null
  }
  const blocked = Array.isArray(details.blockedCampaigns) ? details.blockedCampaigns : []
  if (blocked.length > 0) {
    return blocked.map((entry) => ({
      ...base,
      key: `run:${row.id}:${entry.campaign || 'all'}`,
      label: 'Campaign blocked',
      mailbox: entry.campaign ? `${entry.campaign} (${row.job})` : row.job,
      reason: entry.reason || readinessReason(entry.readiness) || row.stop_reason || 'Blocked'
    }))
  }
  if (row.status !== 'error' || IGNORED_STOP_REASONS.has(row.stop_reason)) return []
  return [{
    ...base,
    key: `run:${row.id}`,
    label: 'Run error',
    mailbox: row.campaign ? `${row.campaign} (${row.job})` : row.job,
    reason: row.stop_reason || details.error || 'The run stopped with an error'
  }]
}

// Every source fails soft: a missing table (before the migration) or a
// failed query only drops that source and is listed in `unavailable`.
export async function loadNotifications(supabase, { days = NOTIFICATION_WINDOW_DAYS, now = new Date() } = {}) {
  const since = new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString()
  const unavailable = []
  const items = []

  const [events, sends, runs] = await Promise.all([
    supabase.from('inbound_events')
      .select('id,kind,mailbox,from_email,received_at,subject,detail,contact:contacts(email,first_name,last_name)')
      .gte('received_at', since)
      .order('received_at', { ascending: false })
      .limit(SOURCE_LIMIT),
    supabase.from('send_log')
      .select('id,status,step,error_message,sent_at,contact:contacts(email,first_name,last_name),sender:senders(email)')
      .neq('status', 'sent')
      .gte('sent_at', since)
      .order('sent_at', { ascending: false })
      .limit(SOURCE_LIMIT),
    supabase.from('outbox_run_log')
      .select('id,run_at,job,campaign,status,stop_reason,details')
      .gte('run_at', since)
      .order('run_at', { ascending: false })
      .limit(SOURCE_LIMIT)
  ])

  if (events.error) unavailable.push('inbound_events')
  else items.push(...(events.data || []).map(eventItem))
  if (sends.error) unavailable.push('send_log')
  else items.push(...(sends.data || []).map(sendItem))
  if (runs.error) unavailable.push('outbox_run_log')
  else items.push(...(runs.data || []).flatMap(runItems))

  items.sort((left, right) => String(right.occurredAt || '').localeCompare(String(left.occurredAt || '')))
  const listed = items.slice(0, ITEM_LIMIT)

  let readKeys = new Set()
  let readStateAvailable = true
  if (listed.length > 0) {
    const { data, error } = await selectInChunks(
      (chunk) => supabase.from('notification_reads').select('item_key').in('item_key', chunk),
      listed.map((item) => item.key)
    )
    if (error) {
      readStateAvailable = false
      unavailable.push('notification_reads')
    } else {
      readKeys = new Set((data || []).map((row) => row.item_key))
    }
  }

  const withRead = listed.map((item) => ({ ...item, read: readKeys.has(item.key) }))
  return {
    items: withRead,
    readStateAvailable,
    unavailable,
    unread: withRead.filter((item) => !item.read).length
  }
}

export function validNotificationKeys(keys) {
  return [...new Set((Array.isArray(keys) ? keys : [])
    .map((key) => String(key || '').trim())
    .filter((key) => /^(event|send|run):[0-9a-zA-Z:_-]{1,120}$/.test(key)))]
}

export async function markNotificationsRead(supabase, keys, { now = new Date() } = {}) {
  const valid = validNotificationKeys(keys)
  for (const chunk of chunkValues(valid)) {
    const { error } = await supabase
      .from('notification_reads')
      .upsert(chunk.map((key) => ({ item_key: key, read_at: now.toISOString() })), { onConflict: 'item_key' })
    if (error) return { error: error.message, marked: 0, ok: false }
  }
  return { marked: valid.length, ok: true }
}
