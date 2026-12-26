#!/usr/bin/env node
// Stdio MCP for Outbox (a305-sep). Talks only to the existing HTTP API.
// OUTBOX_URL is the deployed origin. OUTBOX_SECRET is the x-a305-secret value.
// Neither value is printed.
// Replies are newline-delimited JSON-RPC. A Content-Length request switches
// replies to header framing for the rest of the process.

import { PROTOCOL, TOOLS, callTool, toolResult } from './tools.mjs'

let headerReplies = false

function send(message) {
  const json = JSON.stringify(message)
  if (!headerReplies) {
    process.stdout.write(json + '\n')
    return
  }
  const payload = Buffer.from(json, 'utf8')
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

function leadingWhitespace(buffer) {
  let index = 0
  while (index < buffer.length) {
    const byte = buffer[index]
    if (byte !== 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d && byte !== 0x0b && byte !== 0x0c) break
    index += 1
  }
  return index
}

function startsWithContentLength(buffer) {
  const prefix = 'content-length'
  if (buffer.length < prefix.length) return false
  return buffer.subarray(0, prefix.length).toString('ascii').toLowerCase() === prefix
}

function accept(raw) {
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

function start() {
  let buffer = Buffer.alloc(0)
  process.stdin.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    while (buffer.length > 0) {
      const skip = leadingWhitespace(buffer)
      if (skip === buffer.length) return
      const rest = buffer.subarray(skip)
      if (startsWithContentLength(rest)) {
        headerReplies = true
        const headerEnd = rest.indexOf('\r\n\r\n')
        if (headerEnd === -1) return
        const header = rest.subarray(0, headerEnd).toString('utf8')
        const match = header.match(/Content-Length:\s*(\d+)/i)
        if (!match) {
          buffer = Buffer.from(rest.subarray(headerEnd + 4))
          continue
        }
        const length = Number(match[1])
        const startAt = headerEnd + 4
        if (rest.length < startAt + length) return
        const raw = rest.subarray(startAt, startAt + length).toString('utf8')
        buffer = Buffer.from(rest.subarray(startAt + length))
        accept(raw)
        continue
      }
      const newline = rest.indexOf('\n')
      if (newline === -1) return
      const line = rest.subarray(0, newline).toString('utf8').trim()
      buffer = Buffer.from(rest.subarray(newline + 1))
      if (!line) continue
      accept(line)
    }
  })
}

start()
