import { isUsableEnvironmentValue } from '../services/smtp.js'

export function llmConfigured(environment = process.env) {
  return isUsableEnvironmentValue(environment.LI_LLM_API_KEY)
}

export function llmBaseUrl(environment = process.env) {
  const raw = String(environment.LI_LLM_BASE_URL || 'https://api.openai.com/v1').trim()
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password) return null
    const path = url.pathname.replace(/\/$/, '')
    return `${url.origin}${path}`
  } catch {
    return null
  }
}

export async function completeChat({ environment = process.env, fetchImpl = globalThis.fetch, system, user }) {
  if (!llmConfigured(environment)) {
    return { skipped: true, text: '', reason: 'LI_LLM_API_KEY is not set' }
  }
  const base = llmBaseUrl(environment)
  if (!base) return { skipped: true, text: '', reason: 'LI_LLM_BASE_URL must be an https URL' }
  const model = environment.LI_LLM_MODEL || 'gpt-4o-mini'
  const response = await fetchImpl(`${base}/chat/completions`, {
    body: JSON.stringify({
      messages: [
        { content: system, role: 'system' },
        { content: user, role: 'user' }
      ],
      temperature: 0.4,
      model
    }),
    headers: {
      Authorization: `Bearer ${environment.LI_LLM_API_KEY}`,
      'Content-Type': 'application/json'
    },
    method: 'POST',
    signal: AbortSignal.timeout(20000)
  })
  const text = await response.text()
  let parsed = {}
  try {
    parsed = text ? JSON.parse(text) : {}
  } catch {
    return { skipped: false, text: '', reason: 'The model returned non-JSON' }
  }
  if (!response.ok) {
    return { skipped: false, text: '', reason: 'The model request failed' }
  }
  return { skipped: false, text: parsed.choices?.[0]?.message?.content || '' }
}

export function completer(environment = process.env, fetchImpl = globalThis.fetch) {
  if (!llmConfigured(environment)) return null
  return async (system, user) => {
    const result = await completeChat({ environment, fetchImpl, system, user })
    return result.text || ''
  }
}
