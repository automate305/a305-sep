// Chronological contact thread for the Outbox dashboard. Reads send_log,
// inbound_events, contacts, senders, enrollments, and templates. Reconstructs
// a missing outbound body from the same merge logic used at send time.
// Does not send mail or write rows.
import { resolveSentBody } from './email-render.js'
import { formatInboxEastern } from './replies-inbox.js'

const EVENT_META = {
  auto_reply: { label: 'Auto-reply', tone: 'auto_reply', word: 'PAUSED' },
  bounce_hard: { label: 'Hard bounce', tone: 'problem', word: 'BOUNCE' },
  bounce_soft: { label: 'Soft bounce', tone: 'problem', word: 'BOUNCE' },
  human_reply: { label: 'Human reply', tone: 'reply', word: 'REPLY' },
  review: { label: 'Needs review', tone: 'review', word: 'REVIEW' },
}

function single(value) {
  return Array.isArray(value) ? value[0] || null : value || null
}

async function selectMaybeBody(queryWithBody, queryWithoutBody) {
  const first = await queryWithBody()
  if (first.error && /body/.test(first.error.message || '')) return queryWithoutBody()
  return first
}

export async function loadContactThread(supabase, contactId) {
  if (!contactId) return { available: false, contact: null, items: [], mailbox: null }

  const contactResult = await supabase
    .from('contacts')
    .select('id,email,first_name,last_name,company,practice_name,personalized_line,personalized_paragraph,pain_point,area,city,website_observation')
    .eq('id', contactId)
    .maybeSingle()
  if (contactResult.error || !contactResult.data) {
    return { available: false, contact: null, items: [], mailbox: null }
  }
  const contact = contactResult.data

  const [sends, events, enrollments] = await Promise.all([
    selectMaybeBody(
      () => supabase.from('send_log')
        .select('id,step,status,subject,body,sent_at,message_id,template_id,enrollment_id,sender:senders(id,email,name,signature,campaign),template:templates(id,body_text,subject)')
        .eq('contact_id', contactId)
        .in('status', ['sent', 'bounced', 'failed'])
        .order('sent_at', { ascending: true })
        .limit(200),
      () => supabase.from('send_log')
        .select('id,step,status,subject,sent_at,message_id,template_id,enrollment_id,sender:senders(id,email,name,signature,campaign),template:templates(id,body_text,subject)')
        .eq('contact_id', contactId)
        .in('status', ['sent', 'bounced', 'failed'])
        .order('sent_at', { ascending: true })
        .limit(200),
    ),
    selectMaybeBody(
      () => supabase.from('inbound_events')
        .select('id,kind,mailbox,from_email,received_at,subject,detail,body,message_key')
        .eq('contact_id', contactId)
        .order('received_at', { ascending: true })
        .limit(200),
      () => supabase.from('inbound_events')
        .select('id,kind,mailbox,from_email,received_at,subject,detail,message_key')
        .eq('contact_id', contactId)
        .order('received_at', { ascending: true })
        .limit(200),
    ),
    supabase.from('enrollments')
      .select('id,sequence_id,current_step,status,sequence:sequences(name,campaign)')
      .eq('contact_id', contactId)
      .limit(20),
  ])

  const enrollmentRows = enrollments.data || []
  const sequenceIds = [...new Set(enrollmentRows.map((row) => row.sequence_id).filter(Boolean))]
  const templates = sequenceIds.length === 0
    ? { data: [] }
    : await supabase.from('templates').select('id,sequence_id,step,body_text,subject').in('sequence_id', sequenceIds)

  const templateBySequenceStep = new Map(
    (templates.data || []).map((row) => [`${row.sequence_id}:${row.step}`, row]),
  )
  const enrollmentById = new Map(enrollmentRows.map((row) => [row.id, row]))
  const campaign = single(enrollmentRows[0]?.sequence)?.campaign || null

  const items = []
  for (const row of sends.data || []) {
    const sender = single(row.sender)
    const enrollment = enrollmentById.get(row.enrollment_id)
    const template = single(row.template) || templateBySequenceStep.get(`${enrollment?.sequence_id}:${row.step}`)
    const resolved = resolveSentBody({
      contact: { ...contact, campaign: sender?.campaign || campaign },
      sender: sender || { name: 'Sender', signature: null },
      storedBody: row.body || null,
      templateBody: template?.body_text || null,
    })
    const failed = row.status !== 'sent'
    items.push({
      body: resolved.body,
      bodyNote: resolved.reconstructed ? 'Reconstructed from the sequence template. The original send did not store a body.' : null,
      id: `send:${row.id}`,
      kind: failed ? 'problem' : 'sent',
      label: failed ? (row.status === 'bounced' ? 'Send bounced' : 'Send failed') : (row.step === 0 ? 'Manual reply' : `Sent step ${row.step}`),
      mailbox: sender?.email || null,
      messageId: row.message_id || null,
      occurredAt: row.sent_at,
      occurredAtEt: formatInboxEastern(row.sent_at),
      subject: row.subject || template?.subject || null,
      tone: failed ? 'problem' : 'sent',
      word: failed ? 'ISSUE' : 'SENT',
    })
  }

  for (const row of events.data || []) {
    const meta = EVENT_META[row.kind] || { label: row.kind, tone: 'problem', word: 'ISSUE' }
    const detail = row.detail || {}
    let body = row.body || null
    let bodyNote = null
    if (!body) {
      if (row.kind === 'bounce_hard' || row.kind === 'bounce_soft') {
        body = [detail.smtp_code, detail.status, detail.diagnostic].filter(Boolean).join(' ') || null
      }
      if (!body) bodyNote = 'Reply text was not stored for this message. New replies keep the body after the body-column migration is applied.'
    }
    items.push({
      body,
      bodyNote,
      id: `event:${row.id}`,
      kind: row.kind,
      label: meta.label,
      mailbox: row.mailbox || null,
      messageId: row.message_key && !String(row.message_key).startsWith('hash:') ? row.message_key : null,
      occurredAt: row.received_at,
      occurredAtEt: formatInboxEastern(row.received_at),
      subject: row.subject || null,
      tone: meta.tone,
      word: meta.word,
    })
  }

  items.sort((left, right) => String(left.occurredAt || '').localeCompare(String(right.occurredAt || '')))
  const lastInbound = [...items].reverse().find((item) => item.kind !== 'sent' && item.kind !== 'problem')
  const lastSend = [...items].reverse().find((item) => item.kind === 'sent')
  const mailbox = lastInbound?.mailbox || lastSend?.mailbox || null
  const name = [contact.first_name, contact.last_name].filter(Boolean).join(' ').trim() || contact.email

  return {
    available: true,
    contact: {
      company: contact.company || contact.practice_name || null,
      email: contact.email,
      id: contact.id,
      name,
    },
    items,
    lastInboundMessageId: lastInbound?.messageId || lastSend?.messageId || null,
    lastSubject: lastInbound?.subject || lastSend?.subject || null,
    mailbox,
  }
}
