import { createClient } from '@supabase/supabase-js'

import { outboxRunRecord, recordOutboxRun } from '../../../lib/services/outbox-run-log.js'
import { syncProspectReplies } from '../../../lib/services/reply-sync.js'
import { isUsableEnvironmentValue } from '../../../lib/services/smtp.js'

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')

  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  const cronSecret = process.env.CRON_SECRET
  if (!isUsableEnvironmentValue(cronSecret) || req.headers.authorization !== `Bearer ${cronSecret}`) {
    return res.status(401).json({ error: 'Unauthorized' })
  }

  const supabaseUrl = process.env.SUPABASE_URL
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_KEY
  if (!isUsableEnvironmentValue(supabaseUrl) || !isUsableEnvironmentValue(supabaseServiceKey)) {
    return res.status(503).json({ error: 'Reply check is not configured.' })
  }

  const supabase = createClient(supabaseUrl, supabaseServiceKey, {
    auth: { autoRefreshToken: false, persistSession: false }
  })

  try {
    const result = await syncProspectReplies(supabase)
    const failed = (result.errors || []).length > 0
    await recordOutboxRun(supabase, outboxRunRecord({
      counts: {
        autoReplies: result.autoReplies || 0,
        bouncesHard: result.bounces?.hard || 0,
        bouncesSoft: result.bounces?.soft || 0,
        paused: result.paused || 0,
        review: result.review || 0,
        stopped: result.stopped || 0
      },
      details: result,
      job: 'daily-replies',
      status: failed ? 'error' : 'ok',
      stopReason: failed ? 'Reply inbox could not be read' : null
    }))

    return res.status(200).json(result)
  } catch (error) {
    const message = error.message || 'Reply check failed.'
    await recordOutboxRun(supabase, outboxRunRecord({
      details: { error: message },
      job: 'daily-replies',
      status: 'error',
      stopReason: message
    }))
    return res.status(503).json({ error: message })
  }
}
