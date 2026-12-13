#!/usr/bin/env node
// Stdio MCP for Outbox (a305-sep). Talks only to the existing HTTP API.
// OUTBOX_URL is the deployed origin. OUTBOX_SECRET is the x-a305-secret value.
// Neither value is printed.

import { PROTOCOL, TOOLS, callTool, toolResult } from './tools.mjs'

function send(message) {
  const payload = Buffer.from(JSON.stringify(message), 'utf8')
  process.stdout.write(`Content-Length: ${payload.length}\r\n\r\n`)
  process.stdout.write(payload)
}

async function handle(message) {
  if (!message || message.jsonrpc !== '2.0') return
  if (message.id === undefined) return
  if (message.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion: PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: 'outbox', version: '1.0.0' }
      }
    })
    return
  }
  if (message.method === 'ping') {
    send({ jsonrpc: '2.0', id: message.id, result: {} })
    return
  }
  if (message.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: message.id, result: { tools: TOOLS } })
    return
  }
  if (message.method === 'tools/call') {
    try {
      const result = await callTool(message.params?.name, message.params?.arguments || {})
      send({ jsonrpc: '2.0', id: message.id, result })
    } catch (error) {
      send({
        jsonrpc: '2.0',
        id: message.id,
        result: toolResult(JSON.stringify({ error: error.message || 'Outbox call failed' }), true)
      })
    }
    return
  }
  send({
    jsonrpc: '2.0',
    id: message.id,
    error: { code: -32601, message: `Method not found: ${message.method}` }
  })
}

function start() {
  let buffer = Buffer.alloc(0)
  process.stdin.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    while (true) {
      const headerEnd = buffer.indexOf('\r\n\r\n')
      if (headerEnd === -1) return
      const header = buffer.slice(0, headerEnd).toString('utf8')
      const match = header.match(/Content-Length:\s*(\d+)/i)
      if (!match) {
        buffer = buffer.slice(headerEnd + 4)
        continue
      }
      const length = Number(match[1])
      const startAt = headerEnd + 4
      if (buffer.length < startAt + length) return
      const raw = buffer.slice(startAt, startAt + length).toString('utf8')
      buffer = buffer.slice(startAt + length)
      try {
        handle(JSON.parse(raw))
      } catch (error) {
        send({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: error.message || 'Parse error' }
        })
      }
    }
  })
}

start()
