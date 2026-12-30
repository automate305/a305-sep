import { randomUUID } from 'node:crypto'

import {
  CLAIMS_CAMPAIGN,
  MAX_QUESTION_LENGTH,
  MAX_REVIEWER_LENGTH,
  NOTHING_CHANGED,
  PENDING_STATUS,
  REVIEW_DECISIONS
} from './constants.js'
import { answerQuestion } from './agent.js'
import { sanitizeCitations, sanitizeClaimQuote } from './citations.js'
import { validateKnowledgePack } from './schema.js'
import { createClaimsClient, createSupabaseStore } from './store.js'

function result(status, body) {
  return { status, body }
}

export async function storeOf(options = {}) {
  if (options.store) return options.store
  const client = createClaimsClient(options.environment || process.env)
  if (!client) {
    const error = new Error('Supabase is not configured')
    error.status = 503
    throw error
  }
  return createSupabaseStore(client)
}

function publicItem(item, pack) {
  const payload = { ...(item.payload || {}) }
  if (item.kind === 'claim' && pack) {
    const sanitized = sanitizeClaimQuote(payload, pack)
    payload.quote = sanitized.quote
    payload.source_id = sanitized.source_id
    payload.citation_ok = Boolean(sanitized.quote)
  }
  if (item.kind === 'answer' && pack) {
    const sanitized = sanitizeCitations(payload.citations || [], pack)
    payload.citations = sanitized.kept
    payload.dropped_citations = sanitized.dropped.length
  }
  return {
    campaign: item.campaign,
    created_at: item.created_at,
    id: item.id,
    kind: item.kind,
    origin: item.origin,
    payload,
    reviewed_at: item.reviewed_at,
    reviewed_by: item.reviewed_by,
    status: item.status
  }
}

function importedRows(pack) {
  const createdAt = new Date().toISOString()
  const claims = pack.claims.map((claim) => ({
    campaign: CLAIMS_CAMPAIGN,
    created_at: createdAt,
    id: claim.id,
    kind: 'claim',
    origin: 'imported',
    payload: sanitizeClaimQuote(claim, pack),
    reviewed_at: null,
    reviewed_by: null,
    status: PENDING_STATUS
  }))
  const answers = pack.answers.map((answer) => ({
    campaign: CLAIMS_CAMPAIGN,
    created_at: createdAt,
    id: answer.id,
    kind: 'answer',
    origin: 'imported',
    payload: {
      ...answer,
      citations: sanitizeCitations(answer.citations, pack).kept,
      status: PENDING_STATUS
    },
    reviewed_at: null,
    reviewed_by: null,
    status: PENDING_STATUS
  }))
  return [...claims, ...answers]
}

export async function loadClaimsBoard(options = {}) {
  try {
    const store = await storeOf(options)
    const packRow = await store.getPack(CLAIMS_CAMPAIGN)
    const items = packRow ? await store.listItems(CLAIMS_CAMPAIGN) : []
    const pack = packRow?.pack || null
    return result(200, {
      answers: items.filter((item) => item.kind === 'answer').map((item) => publicItem(item, pack)),
      campaign: CLAIMS_CAMPAIGN,
      claims: items.filter((item) => item.kind === 'claim').map((item) => publicItem(item, pack)),
      error: null,
      pack: packRow ? {
        imported_at: packRow.imported_at,
        imported_by: packRow.imported_by,
        source_count: pack.sources.length,
        version: packRow.version
      } : null
    })
  } catch (error) {
    return result(error.status || 503, {
      answers: [],
      campaign: CLAIMS_CAMPAIGN,
      claims: [],
      error: error.message || 'Claims store is unavailable. Apply the claims migration.',
      pack: null
    })
  }
}

export async function importKnowledgePack(input, options = {}) {
  const validated = validateKnowledgePack(input)
  if (!validated.ok) return result(400, { error: validated.error })
  const importedBy = String(options.importedBy || '').trim().slice(0, MAX_REVIEWER_LENGTH)
  if (!importedBy) return result(400, { error: 'Importer name is required.' })

  try {
    const store = await storeOf(options)
    await store.savePack({
      campaign: CLAIMS_CAMPAIGN,
      importedBy,
      pack: validated.pack
    })
    await store.upsertImportedItems(importedRows(validated.pack))
    return result(200, {
      answers: validated.pack.answers.length,
      campaign: CLAIMS_CAMPAIGN,
      claims: validated.pack.claims.length,
      message: `Imported pack ${validated.pack.version}. ${NOTHING_CHANGED}`,
      sources: validated.pack.sources.length,
      version: validated.pack.version
    })
  } catch (error) {
    return result(error.status || 503, { error: error.message || 'Import failed.' })
  }
}

export async function askClaimsQuestion(input, options = {}) {
  const question = String(input?.question || '').trim().slice(0, MAX_QUESTION_LENGTH)
  if (!question) return result(400, { error: 'Question is required.' })

  try {
    const store = await storeOf(options)
    const packRow = await store.getPack(CLAIMS_CAMPAIGN)
    if (!packRow?.pack) return result(409, { error: 'Import a knowledge pack before asking a question.' })
    const items = await store.listItems(CLAIMS_CAMPAIGN)
    const drafted = await answerQuestion({
      completeChat: options.completeChat,
      environment: options.environment || process.env,
      items,
      pack: packRow.pack,
      question
    })
    const item = await store.insertAskedAnswer({
      campaign: CLAIMS_CAMPAIGN,
      created_at: new Date().toISOString(),
      id: `asked-${randomUUID()}`,
      kind: 'answer',
      origin: 'asked',
      payload: {
        answer: drafted.answer,
        basis: drafted.basis,
        citations: drafted.citations,
        mode: drafted.mode,
        question,
        status: PENDING_STATUS
      },
      reviewed_at: null,
      reviewed_by: null,
      status: PENDING_STATUS
    })
    return result(200, {
      item: publicItem(item, packRow.pack),
      message: `Saved as pending approval. ${NOTHING_CHANGED}`
    })
  } catch (error) {
    return result(error.status || 503, { error: error.message || 'Question failed.' })
  }
}

export async function reviewClaimsItem(input, options = {}) {
  const id = String(input?.id || '').trim()
  const decision = String(input?.decision || '').trim()
  const reviewedBy = String(input?.reviewedBy || '').trim().slice(0, MAX_REVIEWER_LENGTH)
  if (!id) return result(400, { error: 'Item id is required.' })
  if (!REVIEW_DECISIONS.includes(decision)) return result(400, { error: 'Decision must be approve or reject.' })
  if (!reviewedBy) return result(400, { error: 'Reviewer name is required.' })

  try {
    const store = await storeOf(options)
    const current = await store.getItem(id)
    if (!current) return result(404, { error: 'Item not found.' })
    if (current.status !== PENDING_STATUS) {
      return result(409, { error: 'That item was already reviewed.', item: current })
    }
    const item = await store.reviewItem({ decision, id, reviewedBy })
    return result(200, {
      item,
      message: `${decision === 'approve' ? 'Approved' : 'Rejected'} by ${reviewedBy}. ${NOTHING_CHANGED}`
    })
  } catch (error) {
    return result(error.status || 503, { error: error.message || 'Review failed.' })
  }
}

export async function listClaimsForMcp(options = {}) {
  const board = await loadClaimsBoard(options)
  if (board.status !== 200) return board
  return result(200, {
    answers: board.body.answers,
    campaign: board.body.campaign,
    claims: board.body.claims,
    pack: board.body.pack
  })
}
