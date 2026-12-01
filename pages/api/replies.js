// Read-only prospect replies for the Outbox MCP. Opens inboxes; changes nothing.
import { createClient } from '@supabase/supabase-js'

import { readProspectReplies } from '../../lib/services/reply-read.js'
import { isUsableEnvironmentValue } from '../../lib/services/smtp.js'

function queryValue(value) {
  return Array.isArray(value) ? value[0] : value
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')

  const configured = process.env.WEBHOOK_SECRET
  if (!isUsableEnvironmentValue(configured) || req.headers['x-a305-secret'] !== configured) {
    return res.status(401).json({ error: 'Unauthorized' })
  }
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  const supabaseUrl = process.env.SUPABASE_URL
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_KEY
  if (!isUsableEnvironmentValue(supabaseUrl) || !isUsableEnvironmentValue(supabaseServiceKey)) {
    return res.status(503).json({ error: 'Supabase is not configured' })
  }

  const supabase = createClient(supabaseUrl, supabaseServiceKey, {
    auth: { autoRefreshToken: false, persistSession: false }
  })
  const query = req.query || {}

  try {
    const result = await readProspectReplies(supabase, {
      campaign: queryValue(query.campaign),
      include_bodies: queryValue(query.include_bodies),
      limit: queryValue(query.limit),
      sequence: queryValue(query.sequence),
      since_hours: queryValue(query.since_hours)
    })
    return res.status(200).json(result)
  } catch (error) {
    const status = error.status === 400 ? 400 : 503
    return res.status(status).json({
      error: status === 400 ? error.message : 'Reply read failed'
    })
  }
}
