#!/usr/bin/env node
// Import a private knowledge pack into the claims tables.
// Usage: node scripts/import-claims-pack.mjs --file /secure/path/knowledge-pack.json --imported-by Cam
// Prints counts only. Never prints pack text.

import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { importKnowledgePack } from '../lib/claims/service.js'

function argValue(flag) {
  const index = process.argv.indexOf(flag)
  if (index === -1) return ''
  return process.argv[index + 1] || ''
}

const file = argValue('--file')
const importedBy = argValue('--imported-by') || 'operator'

if (!file) {
  console.error('Pass --file with the private knowledge pack path.')
  process.exit(1)
}

const raw = await readFile(resolve(file), 'utf8')
let parsed
try {
  parsed = JSON.parse(raw)
} catch {
  console.error('The knowledge pack is not valid JSON.')
  process.exit(1)
}

const outcome = await importKnowledgePack(parsed, { importedBy })
if (outcome.status !== 200) {
  console.error(outcome.body.error || 'Import failed.')
  process.exit(1)
}

console.log(JSON.stringify({
  answers: outcome.body.answers,
  campaign: outcome.body.campaign,
  claims: outcome.body.claims,
  sources: outcome.body.sources,
  version: outcome.body.version
}))
