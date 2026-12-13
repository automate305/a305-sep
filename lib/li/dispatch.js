import { isUsableEnvironmentValue } from '../services/smtp.js'
import {
  linkedInDailyReport,
  linkedInDraft,
  linkedInFindProspects,
  linkedInMarkSent,
  linkedInReview,
  linkedInReviewQueue,
  linkedInScan,
  linkedInScore,
  linkedInSetStatus,
  linkedInToOutbox
} from './actions.js'

export function unauthorized(req) {
  const configured = process.env.WEBHOOK_SECRET
  if (!isUsableEnvironmentValue(configured) || req.headers['x-a305-secret'] !== configured) {
    return true
  }
  return false
}

const COMMAND_FIELDS = ['body', 'client_slug', 'confirm', 'decision', 'editor', 'icp_id', 'message_id', 'prospect_id', 'sequence', 'status', 'subject']

// Request fields only. env, fetch, and store stay on the server.
export function linkedInCommand(source = {}) {
  const input = {}
  for (const key of COMMAND_FIELDS) {
    if (typeof source[key] === 'string') input[key] = source[key].slice(0, 8000)
  }
  if (source.dry_run === true || source.dry_run === 'true') input.dry_run = true
  return input
}

export async function dispatchLi(action, { body = {}, method = 'GET', query = {} } = {}) {
  const input = linkedInCommand({ ...(query || {}), ...(body || {}) })
  if (action === 'scan') {
    if (method !== 'POST') return { status: 405, body: { error: 'Method not allowed' } }
    return linkedInScan(input)
  }
  if (action === 'prospects') {
    if (method !== 'POST') return { status: 405, body: { error: 'Method not allowed' } }
    return linkedInFindProspects(input)
  }
  if (action === 'score') {
    if (method !== 'POST') return { status: 405, body: { error: 'Method not allowed' } }
    return linkedInScore(input)
  }
  if (action === 'draft') {
    if (method !== 'POST') return { status: 405, body: { error: 'Method not allowed' } }
    return linkedInDraft(input)
  }
  if (action === 'review') {
    if (method === 'GET') return linkedInReviewQueue(input)
    if (method === 'POST') return linkedInReview(input)
    return { status: 405, body: { error: 'Method not allowed' } }
  }
  if (action === 'mark-sent') {
    if (method !== 'POST') return { status: 405, body: { error: 'Method not allowed' } }
    return linkedInMarkSent(input)
  }
  if (action === 'status') {
    if (method !== 'POST') return { status: 405, body: { error: 'Method not allowed' } }
    return linkedInSetStatus(input)
  }
  if (action === 'handoff') {
    if (method !== 'POST') return { status: 405, body: { error: 'Method not allowed' } }
    return linkedInToOutbox(input)
  }
  if (action === 'report') {
    if (method !== 'GET') return { status: 405, body: { error: 'Method not allowed' } }
    return linkedInDailyReport(input)
  }
  return { status: 404, body: { error: 'Unknown LinkedIn route' } }
}
