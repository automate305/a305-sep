// Dedicated Replies inbox. Reads inbound_events already written by the
// reply check, plus contacts, senders, enrollments, and notification_reads.
// Does not open mailboxes, send mail, or change contact status.
import { selectInChunks } from '../utils/supabase-in.js'

export const REPLY_INBOX_KINDS = ['human_reply', 'auto_reply', 'review']
const ITEM_LIMIT = 200
const LOOKBACK_DAYS = 90

const KIND_META = {
  auto_reply: { label: 'Auto-reply', tab: 'auto', word: 'PAUSED' },
  human_reply: { label: 'Human reply', tab: 'human', word: 'REPLY' },
  review: { label: 'Needs review', tab: 'review', word: 'REVIEW' },
}

function single(value) {
  return Array.isArray(value) ? value[0] || null : value || null
}

export function formatInboxEastern(value) {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return new Intl.DateTimeFormat('en-US', {
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    month: 'short',
    timeZone: 'America/New_York',
    timeZoneName: 'short',
    year: 'numeric',
  }).format(date)
}

export function replyTabForKind(kind) {
  return KIND_META[kind]?.tab || 'all'
}

function contactName(contact, fallbackEmail) {
  const name = [contact?.first_name, contact?.last_name].filter(Boolean).join(' ').trim()
  return name || contact?.email || fallbackEmail || 'Unknown sender'
}

function companyName(contact) {
  return contact?.company || contact?.practice_name || null
}

function previewFor(row) {
  const detail = row.detail || {}
  if (row.kind === 'auto_reply') {
    return detail.resume_on ? `Sequence paused until ${detail.resume_on}` : 'Sequence paused'
  }
  if (row.kind === 'review') {
    return `Reply from ${row.from_email} at a contact's company. Sequence not stopped.`
  }
  if (detail.matched_by === 'thread') {
    return `Replied from ${row.from_email} (matched by thread). Sequence stopped.`
  }
  return row.subject || 'Sequence stopped.'
}

function pickEnrollment(rows, campaign) {
  const list = [...(rows || [])]
  const matching = campaign && campaign !== 'general'
    ? list.filter((row) => single(row.sequence)?.campaign === campaign)
    : list
  const pool = matching.length > 0 ? matching : list
  const preferred = pool.filter((row) => row.status === 'replied' || row.status === 'paused')
  const ranked = (preferred.length > 0 ? preferred : pool).sort((left, right) =>
    String(right.completed_at || right.enrolled_at || '').localeCompare(String(left.completed_at || left.enrolled_at || '')),
  )
  return ranked[0] || null
}

export async function loadRepliesInbox(supabase, { days = LOOKBACK_DAYS, limit = ITEM_LIMIT, now = new Date() } = {}) {
  const since = new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString()
  let events = await supabase
    .from('inbound_events')
    .select('id,kind,mailbox,from_email,contact_id,received_at,subject,detail,body,contact:contacts(id,email,first_name,last_name,company,practice_name)')
    .in('kind', REPLY_INBOX_KINDS)
    .gte('received_at', since)
    .order('received_at', { ascending: false })
    .limit(limit)

  if (events.error && /body/.test(events.error.message || '')) {
    events = await supabase
      .from('inbound_events')
      .select('id,kind,mailbox,from_email,contact_id,received_at,subject,detail,contact:contacts(id,email,first_name,last_name,company,practice_name)')
      .in('kind', REPLY_INBOX_KINDS)
      .gte('received_at', since)
      .order('received_at', { ascending: false })
      .limit(limit)
  }
  if (events.error) {
    return { available: false, items: [], readStateAvailable: false, unread: 0, unreadHuman: 0 }
  }

  const rows = events.data || []
  const contactIds = [...new Set(rows.map((row) => row.contact_id || single(row.contact)?.id).filter(Boolean))]
  const mailboxes = [...new Set(rows.map((row) => row.mailbox).filter(Boolean))]

  const [senders, enrollments] = await Promise.all([
    mailboxes.length === 0
      ? Promise.resolve({ data: [], error: null })
      : selectInChunks(
        (chunk) => supabase.from('senders').select('email,campaign').in('email', chunk),
        mailboxes,
      ),
    contactIds.length === 0
      ? Promise.resolve({ data: [], error: null })
      : selectInChunks(
        (chunk) => supabase.from('enrollments').select('contact_id,status,enrolled_at,completed_at,sequence:sequences(name,campaign)').in('contact_id', chunk),
        contactIds,
      ),
  ])

  const campaignByMailbox = new Map((senders.data || []).map((sender) => [String(sender.email || '').toLowerCase(), sender.campaign || 'general']))
  const enrollmentsByContact = new Map()
  for (const row of enrollments.data || []) {
    const list = enrollmentsByContact.get(row.contact_id) || []
    list.push(row)
    enrollmentsByContact.set(row.contact_id, list)
  }

  let readKeys = new Set()
  let readStateAvailable = true
  if (rows.length > 0) {
    const { data, error } = await selectInChunks(
      (chunk) => supabase.from('notification_reads').select('item_key').in('item_key', chunk),
      rows.map((row) => `event:${row.id}`),
    )
    if (error) readStateAvailable = false
    else readKeys = new Set((data || []).map((row) => row.item_key))
  }

  const items = rows.map((row) => {
    const contact = single(row.contact)
    const contactId = row.contact_id || contact?.id || null
    const mailboxCampaign = campaignByMailbox.get(String(row.mailbox || '').toLowerCase())
    const enrollment = pickEnrollment(enrollmentsByContact.get(contactId), mailboxCampaign)
    const sequence = single(enrollment?.sequence)
    const meta = KIND_META[row.kind] || { label: row.kind, tab: 'all', word: 'REPLY' }
    const key = `event:${row.id}`
    return {
      campaign: mailboxCampaign || sequence?.campaign || 'general',
      company: companyName(contact),
      contactId,
      email: contact?.email || row.from_email || null,
      fromEmail: row.from_email || null,
      id: row.id,
      key,
      kind: row.kind,
      label: meta.label,
      mailbox: row.mailbox || null,
      name: contactName(contact, row.from_email),
      preview: row.body || previewFor(row),
      read: readKeys.has(key),
      receivedAt: row.received_at,
      receivedAtEt: formatInboxEastern(row.received_at),
      sequenceName: sequence?.name || null,
      subject: row.subject || null,
      tab: meta.tab,
      word: meta.word,
    }
  })

  return {
    available: true,
    items,
    readStateAvailable,
    unread: items.filter((item) => !item.read).length,
    unreadHuman: items.filter((item) => item.kind === 'human_reply' && !item.read).length,
  }
}

export function replyNotificationKeys(items) {
  return [...new Set((items || []).map((item) => item.key).filter(Boolean))]
}
