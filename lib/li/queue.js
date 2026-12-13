import { MARK_SENT_CONFIRM } from './constants.js'

const LINKEDIN_CHANNELS = new Set(['linkedin_invite', 'linkedin_dm'])

export function reviewMessage(message, { body, decision, editor } = {}) {
  if (!message) return { ok: false, error: 'Message not found.' }
  if (message.status !== 'draft') return { ok: false, error: 'Only a draft can be reviewed.' }
  if (!['approve', 'edit', 'reject'].includes(decision)) {
    return { ok: false, error: 'decision must be approve, edit, or reject.' }
  }
  if (decision === 'reject') {
    return { ok: true, message: { ...message, status: 'rejected' } }
  }
  if (decision === 'edit') {
    const nextBody = String(body || '').trim()
    if (!nextBody) return { ok: false, error: 'edit requires a body.' }
    return { ok: true, message: { ...message, body: nextBody, status: 'draft' } }
  }
  const nextBody = String(body || '').trim() || message.body
  return {
    ok: true,
    message: {
      ...message,
      approved_at: new Date().toISOString(),
      approved_by: editor || 'reviewer',
      body: nextBody,
      status: 'approved'
    }
  }
}

export function markMessageSent(message, { confirm } = {}) {
  if (confirm !== MARK_SENT_CONFIRM) {
    return {
      linkedin_api_called: false,
      ok: false,
      error: `Refused. Pass confirm "${MARK_SENT_CONFIRM}" to record a hand-sent LinkedIn message. Nothing was sent.`
    }
  }
  if (!message) return { linkedin_api_called: false, ok: false, error: 'Message not found.' }
  if (message.channel === 'email') {
    return {
      linkedin_api_called: false,
      ok: false,
      error: 'Email is not marked sent here. Hand it to Outbox after approval.'
    }
  }
  if (!LINKEDIN_CHANNELS.has(message.channel)) {
    return { linkedin_api_called: false, ok: false, error: 'Only LinkedIn invite notes and DMs can be marked sent.' }
  }
  if (message.status !== 'approved') {
    return { linkedin_api_called: false, ok: false, error: 'Approve the message before marking it sent.' }
  }
  return {
    linkedin_api_called: false,
    ok: true,
    message: { ...message, sent_at: new Date().toISOString(), status: 'sent' }
  }
}

export function humanSummary(signal) {
  if (!signal) return ''
  if (signal.kind === 'funding') return 'Noticed a recent funding update.'
  if (signal.kind === 'hiring') return 'Noticed a new role opening.'
  if (signal.kind === 'job_change') return 'Noticed a recent job change.'
  if (signal.kind === 'post_engagement') return 'Noticed recent engagement on a LinkedIn post.'
  return ''
}

export function assembleQueue({ clientSlug, icps = [], messages = [], prospects = [], signals = [] } = {}) {
  const icpById = new Map(icps.map((icp) => [icp.id, icp]))
  const signalById = new Map(signals.map((signal) => [signal.id, signal]))
  const prospectById = new Map(prospects.map((prospect) => [prospect.id, prospect]))
  const groups = new Map()

  for (const message of messages) {
    if (!['approved', 'draft'].includes(message.status)) continue
    const prospect = prospectById.get(message.prospect_id)
    if (!prospect) continue
    const icp = icpById.get(prospect.icp_id)
    if (clientSlug && icp?.client_slug !== clientSlug) continue
    if (!groups.has(prospect.id)) {
      const signal = signalById.get(prospect.source_signal_id)
      const name = prospect.full_name
        || [prospect.first_name, prospect.last_name].filter(Boolean).join(' ')
        || 'Unknown'
      groups.set(prospect.id, {
        client_slug: icp?.client_slug || '',
        company: prospect.company_name || '',
        email: prospect.email || '',
        icp_name: icp?.name || '',
        linkedin_url: prospect.linkedin_url || '',
        messages: [],
        name,
        prospect_id: prospect.id,
        score: prospect.score,
        score_reason: prospect.score_reason || '',
        signal: humanSummary(signal),
        status: prospect.status,
        title: prospect.title || ''
      })
    }
    groups.get(prospect.id).messages.push({
      body: message.body,
      channel: message.channel,
      id: message.id,
      status: message.status,
      subject: message.subject || null
    })
  }

  return [...groups.values()]
}
