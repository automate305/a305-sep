import { UNKNOWN_ANSWER } from './constants.js'
import { sanitizeCitations } from './citations.js'

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'how', 'in',
  'is', 'it', 'of', 'on', 'or', 'that', 'the', 'to', 'what', 'when', 'where',
  'which', 'who', 'why', 'with'
])

export function tokens(text) {
  return String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 2 && !STOP_WORDS.has(token))
}

function overlapScore(queryTokens, text) {
  if (queryTokens.length === 0) return 0
  const haystack = new Set(tokens(text))
  let hits = 0
  for (const token of queryTokens) {
    if (haystack.has(token)) hits += 1
  }
  return hits
}

function passagesFromSource(source, queryTokens) {
  const chunks = String(source.text || '')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
  const ranked = chunks
    .map((chunk) => ({ chunk, score: overlapScore(queryTokens, chunk) }))
    .filter((row) => row.score > 0)
    .sort((left, right) => right.score - left.score)
  return ranked.slice(0, 2).map((row) => ({
    quote: row.chunk,
    score: row.score,
    source_id: source.id
  }))
}

export function fallbackAnswer({ answers = [], pack, question }) {
  const queryTokens = tokens(question)
  const stored = (answers || [])
    .map((item) => ({
      item,
      score: overlapScore(queryTokens, `${item.payload?.question || ''} ${item.payload?.answer || ''}`)
    }))
    .filter((row) => row.score > 0)
    .sort((left, right) => right.score - left.score)

  const passages = []
  for (const source of pack?.sources || []) {
    passages.push(...passagesFromSource(source, queryTokens))
  }
  passages.sort((left, right) => right.score - left.score)
  const topPassages = passages.slice(0, 3)

  if (stored.length === 0 && topPassages.length === 0) {
    return {
      answer: UNKNOWN_ANSWER,
      basis: 'unknown',
      citations: [],
      mode: 'fallback'
    }
  }

  const citations = sanitizeCitations(
    [
      ...(stored[0]?.item?.payload?.citations || []),
      ...topPassages.map((passage) => ({ quote: passage.quote, source_id: passage.source_id }))
    ],
    pack
  ).kept

  if (citations.length === 0) {
    return {
      answer: UNKNOWN_ANSWER,
      basis: 'unknown',
      citations: [],
      mode: 'fallback'
    }
  }

  if (stored[0]) {
    return {
      answer: stored[0].item.payload.answer || UNKNOWN_ANSWER,
      basis: stored[0].item.payload.basis === 'recommendation' ? 'recommendation' : 'sourced',
      citations,
      matched_answer_id: stored[0].item.id,
      mode: 'fallback'
    }
  }

  return {
    answer: topPassages.map((passage) => passage.quote).join(' '),
    basis: 'sourced',
    citations,
    mode: 'fallback'
  }
}
