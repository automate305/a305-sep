// ============================================================
// Automate305 SEP · /api/health.js
// Unauthenticated health + config check. Returns 200 always.
// Reports which required env vars contain usable-looking values
// (booleans only — never the values). Known .env.example placeholders
// are treated as missing. Safe to be public.
// ============================================================

import { isUsableEnvironmentValue } from '../../lib/services/smtp.js'

export default function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  // Never cache — a stale ready:false after you fix the env would send you
  // chasing a ghost (Vercel caches edge responses aggressively otherwise).
  res.setHeader('Cache-Control', 'no-store')

  const present = (name) => isUsableEnvironmentValue(process.env[name])

  const env = {
    supabase_url:         present('SUPABASE_URL'),
    supabase_service_key: present('SUPABASE_SERVICE_KEY'),
    webhook_secret:       present('WEBHOOK_SECRET'),
    webhook_url:          present('WEBHOOK_URL'),
    smtp_pass_cam:        present('SMTP_PASS_CAM')
  }

  const ready = Object.values(env).every(Boolean)
  const linkedin = {
    apify: present('APIFY_TOKEN'),
    getleads: present('GETLEADS_API_KEY'),
    llm: present('LI_LLM_API_KEY'),
    mcp: present('MCP_BEARER_TOKEN')
  }

  res.status(200).json({
    status:  'ok',
    service: 'a305-sep',
    time:    new Date().toISOString(),
    ready,
    env,
    linkedin
  })
}
