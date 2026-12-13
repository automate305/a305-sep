import { limitLength, sanitizeOutreach } from './copy.js'
import { humanSummary } from './queue.js'

export const DRAFT_RULES = [
  'Do not use em dashes or en dashes.',
  'Do not include links or URLs.',
  'Do not include numbers.',
  'Do not make guarantees or promises.',
  'Do not invent clients, metrics, results, or facts that are not in the facts.',
  'Sound like a person, not a pitch.'
]

const CHANNELS = [
  ['linkedin_invite', 280],
  ['linkedin_dm', 500],
  ['email', 900]
]

export function draftSystemPrompt() {
  return [
    'You write short outreach that a person will review and send by hand.',
    'LinkedIn messages are never sent by software.',
    ...DRAFT_RULES,
    'The LinkedIn invite note must be under 280 characters.',
    'Return JSON only with keys linkedin_invite, linkedin_dm, email_subject, and email.'
  ].join(' ')
}

export function factSheet({ icp, prospect, signal }) {
  const lines = [
    `Client: ${icp?.name || 'Unknown'}`,
    `Who they sell to: ${icp?.summary || ''}`,
    `Person: ${[prospect?.first_name, prospect?.last_name].filter(Boolean).join(' ') || prospect?.full_name || ''}`.trim(),
    `Title: ${prospect?.title || ''}`,
    `Company: ${prospect?.company_name || ''}`,
    `Location: ${prospect?.geo || ''}`,
    `Why they are here: ${humanSummary(signal)}`
  ]
  return lines.filter((line) => !line.endsWith(': ')).join('\n')
}

function fallbackBody(channel, { prospect, signal }) {
  const first = String(prospect?.first_name || '').trim()
  const company = String(prospect?.company_name || '').trim()
  const hello = first ? `Hi ${first}` : 'Hi'
  const place = company ? ` I saw your work at ${company}.` : ''
  const why = humanSummary(signal)
  const note = why ? ` ${why}` : ''
  if (channel === 'linkedin_invite') {
    return `${hello},${place}${note} Open to comparing notes?`.replace(/\s+/g, ' ').trim()
  }
  if (channel === 'linkedin_dm') {
    return `${hello},${place}${note} Would you be open to a short conversation?`.replace(/\s+/g, ' ').trim()
  }
  return `${hello},${place}${note}\n\nI would like to hear what you are seeing, if a short note is welcome.\n\nThanks`.replace(/[ ]{2,}/g, ' ').trim()
}

function parseJsonObject(text) {
  const raw = String(text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

export async function draftForProspect({ complete, icp, prospect, signal }) {
  const facts = factSheet({ icp, prospect, signal })
  const context = { ...prospect, icp_name: icp?.name }
  const fallback = {
    email: fallbackBody('email', { prospect: context, signal }),
    email_subject: `Note for ${prospect?.first_name || prospect?.company_name || 'you'}`,
    linkedin_dm: fallbackBody('linkedin_dm', { prospect: context, signal }),
    linkedin_invite: fallbackBody('linkedin_invite', { prospect: context, signal })
  }

  let source = 'template'
  let parsed = null
  if (typeof complete === 'function') {
    const text = await complete(draftSystemPrompt(), facts)
    parsed = parseJsonObject(text)
    if (parsed) source = 'llm'
  }

  const messages = CHANNELS.map(([channel, max]) => {
    const rawBody = channel === 'email' ? parsed?.email : parsed?.[channel]
    const cleaned = sanitizeOutreach(rawBody || '', facts)
    const body = limitLength(cleaned || sanitizeOutreach(fallback[channel], facts), max)
    const rawSubject = channel === 'email' ? (parsed?.email_subject || fallback.email_subject) : ''
    const subject = channel === 'email'
      ? limitLength(sanitizeOutreach(rawSubject, facts) || sanitizeOutreach(fallback.email_subject, facts), 80)
      : null
    return { body, channel, source, subject }
  }).filter((message) => message.body)

  return { messages, source }
}
