import { sourceMap } from './schema.js'

export function quoteAppearsInSource(sourceText, quote) {
  const haystack = String(sourceText || '')
  const needle = String(quote || '')
  if (!needle.trim()) return false
  return haystack.includes(needle)
}

export function sanitizeCitations(citations, pack) {
  const sources = sourceMap(pack)
  const kept = []
  const dropped = []
  for (const citation of citations || []) {
    const sourceId = String(citation?.source_id || '').trim()
    const quote = String(citation?.quote || '')
    const source = sources.get(sourceId)
    if (!source || !quoteAppearsInSource(source.text, quote)) {
      dropped.push({ quote, source_id: sourceId })
      continue
    }
    kept.push({ quote, source_id: sourceId })
  }
  return { dropped, kept }
}

export function sanitizeClaimQuote(claim, pack) {
  const sources = sourceMap(pack)
  const source = sources.get(String(claim?.source_id || '').trim())
  const quote = String(claim?.quote || '')
  if (!source || !quoteAppearsInSource(source.text, quote)) {
    return { ...claim, quote: '', source_id: source ? claim.source_id : '' }
  }
  return claim
}
