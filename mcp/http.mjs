import { createHash, timingSafeEqual } from 'node:crypto'

import { dispatchLi } from '../lib/li/dispatch.js'
import { isUsableEnvironmentValue } from '../lib/services/smtp.js'
import { TOOLS, callTool, outbox } from './tools.mjs'

const SUPPORTED = new Set(['2024-11-05', '2025-03-26', '2025-06-18'])

function bearer(req) {
  const header = String(req.headers?.authorization || req.headers?.Authorization || '')
  if (header.length > 4096) return ''
  const space = header.indexOf(' ')
  if (space <= 0 || header.slice(0, space).toLowerCase() !== 'bearer') return ''
  const token = header.slice(space + 1).trim()
  if (!token || token.includes(' ')) return ''
  return token
}

function tokenMatches(provided, expected) {
  if (!provided || !expected) return false
  const left = createHash('sha256').update(provided).digest()
  const right = createHash('sha256').update(expected).digest()
  return timingSafeEqual(left, right)
}

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID')
  res.setHeader('Access-Control-Allow-Methods', 'POST, DELETE, OPTIONS')
  res.setHeader('Cache-Control', 'no-store')
}

function wantsEvents(req) {
  return String(req.headers?.accept || req.headers?.Accept || '').includes('text/event-stream')
}

function sendRpc(req, res, status, payload) {
  cors(res)
  if (status === 202) {
    res.status(202).end()
    return
  }
  if (wantsEvents(req) && payload) {
    res.status(status)
    res.setHeader('Content-Type', 'text/event-stream')
    res.write(`event: message\ndata: ${JSON.stringify(payload)}\n\n`)
    res.end()
    return
  }
  res.status(status).json(payload)
}

async function localRequest(path, options = {}) {
  if (path.startsWith('/api/li')) {
    const url = new URL(path, 'http://outbox.local')
    const action = url.pathname.split('/').filter(Boolean).pop()
    const query = Object.fromEntries(url.searchParams.entries())
    const outcome = await dispatchLi(action, {
      body: options.body,
      method: options.method || 'GET',
      query
    })
    return { ok: outcome.status < 400, status: outcome.status, body: outcome.body }
  }
  const env = {
    ...process.env,
    OUTBOX_SECRET: process.env.OUTBOX_SECRET || process.env.WEBHOOK_SECRET,
    OUTBOX_URL: process.env.OUTBOX_URL || process.env.OUTBOX_PUBLIC_URL || process.env.WEBHOOK_URL
  }
  return outbox(path, { ...options, env })
}

export async function handleMcpHttp(req, res) {
  cors(res)
  if (req.method === 'OPTIONS') {
    res.status(204).end()
    return
  }
  if (req.method === 'GET' || req.method === 'DELETE') {
    res.setHeader('Allow', 'POST, OPTIONS')
    res.status(405).json({ error: 'This MCP server is stateless. POST JSON-RPC messages to this URL.' })
    return
  }
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' })
    return
  }

  const expected = process.env.MCP_BEARER_TOKEN
  if (!isUsableEnvironmentValue(expected) || !tokenMatches(bearer(req), expected)) {
    res.setHeader('WWW-Authenticate', 'Bearer realm="outbox"')
    res.status(401).json({ error: 'Unauthorized' })
    return
  }

  const message = typeof req.body === 'string' ? JSON.parse(req.body) : req.body
  if (!message || message.jsonrpc !== '2.0' || Array.isArray(message)) {
    sendRpc(req, res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid JSON-RPC request' } })
    return
  }
  if (message.id === undefined) {
    sendRpc(req, res, 202, null)
    return
  }

  if (message.method === 'initialize') {
    const requested = message.params?.protocolVersion
    sendRpc(req, res, 200, {
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion: SUPPORTED.has(requested) ? requested : '2025-03-26',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'outbox', version: '1.0.0' }
      }
    })
    return
  }
  if (message.method === 'ping') {
    sendRpc(req, res, 200, { jsonrpc: '2.0', id: message.id, result: {} })
    return
  }
  if (message.method === 'tools/list') {
    sendRpc(req, res, 200, { jsonrpc: '2.0', id: message.id, result: { tools: TOOLS } })
    return
  }
  if (message.method === 'tools/call') {
    try {
      const result = await callTool(message.params?.name, message.params?.arguments || {}, { request: localRequest })
      sendRpc(req, res, 200, { jsonrpc: '2.0', id: message.id, result })
    } catch (error) {
      sendRpc(req, res, 200, {
        jsonrpc: '2.0',
        id: message.id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ error: error.message || 'MCP call failed' }) }],
          isError: true
        }
      })
    }
    return
  }
  sendRpc(req, res, 200, {
    jsonrpc: '2.0',
    id: message.id,
    error: { code: -32601, message: `Method not found: ${message.method}` }
  })
}
