import { dispatchLi, unauthorized } from '../../../lib/li/dispatch.js'

export const config = { maxDuration: 60 }

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  if (unauthorized(req)) return res.status(401).json({ error: 'Unauthorized' })
  const outcome = await dispatchLi(req.query.action, {
    body: req.body,
    method: req.method,
    query: req.query
  })
  return res.status(outcome.status).json(outcome.body)
}
