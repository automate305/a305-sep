import { isUsableEnvironmentValue } from '../../../lib/services/smtp.js'
import { linkedInScan } from '../../../lib/li/actions.js'

export const config = { maxDuration: 60 }

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }
  const cronSecret = process.env.CRON_SECRET
  if (!isUsableEnvironmentValue(cronSecret) || req.headers.authorization !== `Bearer ${cronSecret}`) {
    return res.status(401).json({ error: 'Unauthorized' })
  }
  const outcome = await linkedInScan({})
  return res.status(outcome.status).json(outcome.body)
}
