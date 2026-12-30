import { dispatchClaims, unauthorized } from '../../../lib/claims/dispatch.js'

export const config = { maxDuration: 60 }

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  if (unauthorized(req)) return res.status(401).json({ error: 'Unauthorized' })
  const outcome = await dispatchClaims(req.query.action, {
    body: req.body,
    method: req.method
  })
  return res.status(outcome.status).json(outcome.body)
}
