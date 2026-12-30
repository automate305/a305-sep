import { HANDOFF_CONFIRM, MARK_SENT_CONFIRM } from '../lib/li/constants.js'

const PROTOCOL = '2024-11-05'
const SEND_CONFIRM = 'send-approved-queue'

export const TOOLS = [
  {
    name: 'outbox_health',
    description: 'Public Outbox health. Booleans only, no secret values.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'outbox_readiness',
    description: 'Check which active mailboxes can authenticate. Sends no mail.',
    inputSchema: {
      type: 'object',
      properties: {
        campaign: { type: 'string', description: 'Optional campaign slug, such as hvac.' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'outbox_overview',
    description: 'Sequences, sender caps, pipeline counts, and up to 25 held first touches.',
    inputSchema: {
      type: 'object',
      properties: {
        campaign: { type: 'string', description: 'Optional campaign slug.' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'outbox_read_replies',
    description: 'Read recent prospect replies from the active sending inboxes. Does not mark mail read, move it, send anything, or change contact status.',
    inputSchema: {
      type: 'object',
      properties: {
        campaign: { type: 'string', description: 'Campaign slug. Defaults to aesthetic.' },
        sequence: {
          type: 'string',
          description: 'Optional sequence name, such as dp4, dp4_b, clearview, or clearview_b.'
        },
        since_hours: {
          type: 'integer',
          minimum: 1,
          maximum: 336,
          description: 'How far back to read. Defaults to 72. Maximum 336 (14 days).'
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'Maximum replies to return. Defaults to 20. Maximum 50.'
        },
        include_bodies: {
          type: 'boolean',
          description: 'Include the reply text and the quoted original. Defaults to true.'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'outbox_enroll',
    description: 'Add contacts to a sequence. First touches stay held until a person approves them. This does not send mail.',
    inputSchema: {
      type: 'object',
      properties: {
        sequence: { type: 'string' },
        start_date: { type: 'string', description: 'YYYY-MM-DD. Defaults to today on the server.' },
        contacts: {
          type: 'array',
          maxItems: 50,
          items: {
            type: 'object',
            properties: {
              email: { type: 'string' },
              first_name: { type: 'string' },
              last_name: { type: 'string' },
              company: { type: 'string' },
              title: { type: 'string' },
              phone: { type: 'string' },
              city: { type: 'string' },
              state: { type: 'string' },
              practice_name: { type: 'string' },
              source: { type: 'string' }
            },
            required: ['email'],
            additionalProperties: true
          }
        }
      },
      required: ['sequence', 'contacts'],
      additionalProperties: false
    }
  },
  {
    name: 'outbox_review_hold',
    description: 'Approve or skip one held enrollment. Approve makes it eligible for the next send run. Skip pauses it.',
    inputSchema: {
      type: 'object',
      properties: {
        enrollment_id: { type: 'string' },
        decision: { type: 'string', enum: ['approve', 'skip'] }
      },
      required: ['enrollment_id', 'decision'],
      additionalProperties: false
    }
  },
  {
    name: 'outbox_set_contact_status',
    description: 'Stop or pause a contact. replied, bounced, and unsubscribed suppress them.',
    inputSchema: {
      type: 'object',
      properties: {
        email: { type: 'string' },
        status: {
          type: 'string',
          enum: ['replied', 'bounced', 'unsubscribed', 'paused', 'held', 'active']
        },
        hold_reason: { type: 'string' }
      },
      required: ['email', 'status'],
      additionalProperties: false
    }
  },
  {
    name: 'outbox_send_approved',
    description: 'Process the already-approved queue. Held first touches are not included. Requires confirm set to send-approved-queue. Optional campaign limits the run to one campaign, which still has to have its automation switch on.',
    inputSchema: {
      type: 'object',
      properties: {
        confirm: { type: 'string' },
        campaign: { type: 'string', description: 'Optional campaign slug, such as aesthetic or hvac.' }
      },
      required: ['confirm'],
      additionalProperties: false
    }
  },
  {
    name: 'linkedin_signals_scan',
    description: 'Scan configured LinkedIn signal sources for the ICP rows. Missing API keys skip that provider. Nothing is sent. dry_run lists sources without calling them.',
    inputSchema: {
      type: 'object',
      properties: {
        icp_id: { type: 'string' },
        client_slug: { type: 'string' },
        dry_run: { type: 'boolean' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'linkedin_find_prospects',
    description: 'Turn company-level hiring or funding signals into people, using the ICP titles. Caps the scrape. Nothing is sent.',
    inputSchema: {
      type: 'object',
      properties: {
        icp_id: { type: 'string' },
        client_slug: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'linkedin_score_icp',
    description: 'Score prospects against an ICP row. Employee thresholds apply only when that row has them. Nothing is sent.',
    inputSchema: {
      type: 'object',
      properties: {
        prospect_id: { type: 'string' },
        icp_id: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'linkedin_draft_messages',
    description: 'Draft a LinkedIn invite note, a LinkedIn DM, and an email for review. Nothing is sent.',
    inputSchema: {
      type: 'object',
      properties: {
        prospect_id: { type: 'string' },
        icp_id: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'linkedin_review_queue',
    description: 'List LinkedIn and email drafts waiting for a person to approve, edit, or reject them.',
    inputSchema: {
      type: 'object',
      properties: {
        client_slug: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'linkedin_mark_sent',
    description: 'Record that a person already sent an approved LinkedIn invite or DM by hand. Requires confirm set to mark-linkedin-sent. Does not call LinkedIn.',
    inputSchema: {
      type: 'object',
      properties: {
        message_id: { type: 'string' },
        confirm: { type: 'string' }
      },
      required: ['message_id', 'confirm'],
      additionalProperties: false
    }
  },
  {
    name: 'linkedin_set_status',
    description: 'Approve, reject, or edit a draft, or set a prospect status. Cannot mark sent or hand off to Outbox. Nothing is sent.',
    inputSchema: {
      type: 'object',
      properties: {
        message_id: { type: 'string' },
        prospect_id: { type: 'string' },
        status: { type: 'string' },
        body: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'linkedin_to_outbox',
    description: 'Hand an approved email draft to Outbox enroll. Requires confirm set to handoff-to-outbox. approval_required is forced on, so the first touch stays held. No email is sent by this tool.',
    inputSchema: {
      type: 'object',
      properties: {
        prospect_id: { type: 'string' },
        sequence: { type: 'string' },
        confirm: { type: 'string' }
      },
      required: ['prospect_id', 'sequence', 'confirm'],
      additionalProperties: false
    }
  },
  {
    name: 'linkedin_daily_report',
    description: 'Counts of ICPs, signals, prospects, messages, and open reviews. Sends nothing.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'outbox_claims_list',
    description: 'Read aesthetic campaign claims and answers with citations and review status. Does not approve, send, enroll, or change templates.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'outbox_claims_ask',
    description: 'Ask a claims or operating question. The answer is stored as pending approval. Does not approve, send, enroll, or change templates.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'The product-claim or operating question.' }
      },
      required: ['question'],
      additionalProperties: false
    }
  }
]

const LINKEDIN_ROUTES = {
  linkedin_signals_scan: { method: 'POST', path: '/api/li/scan' },
  linkedin_find_prospects: { method: 'POST', path: '/api/li/prospects' },
  linkedin_score_icp: { method: 'POST', path: '/api/li/score' },
  linkedin_draft_messages: { method: 'POST', path: '/api/li/draft' },
  linkedin_review_queue: { method: 'GET', path: '/api/li/review' },
  linkedin_mark_sent: { method: 'POST', path: '/api/li/mark-sent', confirm: MARK_SENT_CONFIRM },
  linkedin_set_status: { method: 'POST', path: '/api/li/status' },
  linkedin_to_outbox: { method: 'POST', path: '/api/li/handoff', confirm: HANDOFF_CONFIRM },
  linkedin_daily_report: { method: 'GET', path: '/api/li/report' }
}

export function toolResult(text, isError = false) {
  return {
    content: [{ type: 'text', text }],
    isError
  }
}

export async function outbox(path, { method = 'GET', body, authed = true, env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const base = (env.OUTBOX_URL || '').replace(/\/$/, '')
  if (!base) {
    return { ok: false, status: 0, body: { error: 'OUTBOX_URL is not set' } }
  }
  const headers = { Accept: 'application/json' }
  if (authed) {
    if (!env.OUTBOX_SECRET) {
      return { ok: false, status: 0, body: { error: 'OUTBOX_SECRET is not set' } }
    }
    headers['x-a305-secret'] = env.OUTBOX_SECRET
  }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await fetchImpl(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const text = await response.text()
  let parsed = {}
  if (text) {
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = { error: 'Outbox returned a non-JSON response', status: response.status }
    }
  }
  return { ok: response.ok, status: response.status, body: parsed }
}

export async function callTool(name, args = {}, context = {}) {
  const request = context.request || ((path, options) => outbox(path, options))
  if (name === 'outbox_health') {
    const result = await request('/api/health', { authed: false })
    return toolResult(JSON.stringify(result.body), !result.ok && result.status !== 200)
  }
  if (name === 'outbox_readiness') {
    const campaign = args.campaign ? `?campaign=${encodeURIComponent(args.campaign)}` : ''
    const result = await request(`/api/readiness${campaign}`)
    return toolResult(JSON.stringify(result.body), !result.ok)
  }
  if (name === 'outbox_overview') {
    const campaign = args.campaign ? `?campaign=${encodeURIComponent(args.campaign)}` : ''
    const result = await request(`/api/overview${campaign}`)
    return toolResult(JSON.stringify(result.body), !result.ok)
  }
  if (name === 'outbox_read_replies') {
    const campaign = typeof args.campaign === 'string' && args.campaign.trim()
      ? args.campaign.trim()
      : 'aesthetic'
    if (!/^[a-z0-9_]+$/.test(campaign)) {
      return toolResult(JSON.stringify({ error: 'Invalid campaign filter' }), true)
    }
    const params = new URLSearchParams({ campaign })
    if (typeof args.sequence === 'string' && args.sequence.trim()) {
      const sequence = args.sequence.trim()
      if (!/^[a-z0-9_]+$/.test(sequence)) {
        return toolResult(JSON.stringify({ error: 'Invalid sequence filter' }), true)
      }
      params.set('sequence', sequence)
    }
    if (args.since_hours != null && args.since_hours !== '') params.set('since_hours', String(args.since_hours))
    if (args.limit != null && args.limit !== '') params.set('limit', String(args.limit))
    if (args.include_bodies === false) params.set('include_bodies', 'false')
    const result = await request(`/api/replies?${params}`)
    return toolResult(JSON.stringify(result.body), !result.ok)
  }
  if (name === 'outbox_enroll') {
    if (!Array.isArray(args.contacts) || args.contacts.length === 0 || args.contacts.length > 50) {
      return toolResult(JSON.stringify({ error: 'contacts must contain 1 to 50 rows' }), true)
    }
    const result = await request('/api/enroll', {
      method: 'POST',
      body: {
        approval_required: true,
        contacts: args.contacts,
        sequence: args.sequence,
        start_date: args.start_date
      }
    })
    return toolResult(JSON.stringify(result.body), !result.ok)
  }
  if (name === 'outbox_review_hold') {
    const result = await request('/api/review', {
      method: 'POST',
      body: { decision: args.decision, enrollment_id: args.enrollment_id }
    })
    return toolResult(JSON.stringify(result.body), !result.ok)
  }
  if (name === 'outbox_set_contact_status') {
    const result = await request('/api/update-status', {
      method: 'POST',
      body: { email: args.email, hold_reason: args.hold_reason, status: args.status }
    })
    return toolResult(JSON.stringify(result.body), !result.ok)
  }
  if (name === 'outbox_claims_list') {
    const result = await request('/api/claims/list')
    return toolResult(JSON.stringify(result.body), !result.ok)
  }
  if (name === 'outbox_claims_ask') {
    const question = typeof args.question === 'string' ? args.question.trim() : ''
    if (!question) return toolResult(JSON.stringify({ error: 'question is required' }), true)
    const result = await request('/api/claims/ask', { method: 'POST', body: { question } })
    return toolResult(JSON.stringify(result.body), !result.ok)
  }
  if (name === 'outbox_claims_review' || name === 'outbox_claims_approve' || name === 'outbox_claims_reject') {
    return toolResult(JSON.stringify({ error: 'Approval is only possible in the dashboard.' }), true)
  }
  if (name === 'outbox_send_approved') {
    if (args.confirm !== SEND_CONFIRM) {
      return toolResult(JSON.stringify({
        error: `Refused. Pass confirm "${SEND_CONFIRM}" to process the approved queue.`
      }), true)
    }
    const campaign = typeof args.campaign === 'string' && /^[a-z0-9_]+$/.test(args.campaign)
      ? `?campaign=${encodeURIComponent(args.campaign)}`
      : ''
    if (args.campaign && !campaign) {
      return toolResult(JSON.stringify({ error: 'Invalid campaign filter' }), true)
    }
    const result = await request(`/api/send${campaign}`, { method: 'POST', body: { campaign: args.campaign || undefined } })
    return toolResult(JSON.stringify(result.body), !result.ok)
  }

  const linkedin = LINKEDIN_ROUTES[name]
  if (linkedin) {
    if (linkedin.confirm && args.confirm !== linkedin.confirm) {
      return toolResult(JSON.stringify({
        error: `Refused. Pass confirm "${linkedin.confirm}". Nothing was sent.`
      }), true)
    }
    const path = linkedin.method === 'GET'
      ? `${linkedin.path}${queryString(args)}`
      : linkedin.path
    const result = await request(path, linkedin.method === 'GET' ? {} : { method: 'POST', body: args })
    return toolResult(JSON.stringify(result.body), !result.ok)
  }
  return toolResult(JSON.stringify({ error: `Unknown tool ${name}` }), true)
}

function queryString(args) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(args || {})) {
    if (value != null && value !== '') params.set(key, String(value))
  }
  const text = params.toString()
  return text ? `?${text}` : ''
}

export { PROTOCOL, SEND_CONFIRM }
