import { askClaimsQuestion, listClaimsForMcp } from './service.js'

function usable(value) {
  const normalized = String(value || '').trim()
  return Boolean(normalized) && !/^your-/i.test(normalized) && !/-here$/i.test(normalized)
}

export function unauthorized(req) {
  const configured = process.env.WEBHOOK_SECRET
  if (!usable(configured) || req.headers['x-a305-secret'] !== configured) {
    return true
  }
  return false
}

export async function dispatchClaims(action, { body = {}, method = 'GET' } = {}) {
  if (action === 'list') {
    if (method !== 'GET') return { status: 405, body: { error: 'Method not allowed' } }
    return listClaimsForMcp()
  }
  if (action === 'ask') {
    if (method !== 'POST') return { status: 405, body: { error: 'Method not allowed' } }
    const question = typeof body.question === 'string' ? body.question.slice(0, 2000) : ''
    return askClaimsQuestion({ question })
  }
  if (action === 'review' || action === 'approve' || action === 'reject') {
    return { status: 403, body: { error: 'Approval is only possible in the dashboard.' } }
  }
  return { status: 404, body: { error: 'Unknown claims action' } }
}
