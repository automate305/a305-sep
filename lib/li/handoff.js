import { HANDOFF_CONFIRM } from './constants.js'

export function buildOutboxEnrollment({ confirm, message, prospect, sequence }) {
  if (confirm !== HANDOFF_CONFIRM) {
    return {
      ok: false,
      error: `Refused. Pass confirm "${HANDOFF_CONFIRM}" to hand an approved email to Outbox. Nothing was enrolled.`
    }
  }
  if (!message || message.channel !== 'email') {
    return { ok: false, error: 'Only an approved email draft can move into Outbox.' }
  }
  if (message.status !== 'approved') {
    return { ok: false, error: 'Approve the email draft before handing it to Outbox.' }
  }
  const email = String(prospect?.email || '').trim().toLowerCase()
  if (!email || !email.includes('@')) {
    return { ok: false, error: 'This prospect has no email, so Outbox cannot enroll them.' }
  }
  const sequenceName = String(sequence || '').trim()
  if (!/^[a-z0-9_]+$/.test(sequenceName)) {
    return { ok: false, error: 'sequence is required and must be an existing Outbox sequence name.' }
  }

  return {
    ok: true,
    body: {
      approval_required: true,
      contacts: [{
        city: prospect.geo || undefined,
        company: prospect.company_name || undefined,
        email,
        first_name: prospect.first_name || undefined,
        last_name: prospect.last_name || undefined,
        linkedin_url: prospect.linkedin_url || undefined,
        personalized_line: message.body,
        source: 'linkedin_intent',
        title: prospect.title || undefined
      }],
      sequence: sequenceName
    }
  }
}
