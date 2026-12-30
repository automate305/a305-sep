import { CLAIMS_CAMPAIGN, MAX_PACK_BYTES, PENDING_STATUS } from './constants.js'

function asString(value) {
  return typeof value === 'string' ? value : ''
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function packByteLength(pack) {
  return Buffer.byteLength(JSON.stringify(pack), 'utf8')
}

export function validateKnowledgePack(input) {
  if (!isObject(input)) return { ok: false, error: 'Knowledge pack must be a JSON object.' }
  if (packByteLength(input) > MAX_PACK_BYTES) {
    return { ok: false, error: 'Knowledge pack is larger than the import limit.' }
  }

  const version = asString(input.version).trim()
  if (!version) return { ok: false, error: 'Knowledge pack is missing version.' }

  if (!Array.isArray(input.sources) || input.sources.length === 0) {
    return { ok: false, error: 'Knowledge pack needs at least one source.' }
  }
  if (!Array.isArray(input.skills)) return { ok: false, error: 'Knowledge pack skills must be a list.' }
  if (!Array.isArray(input.claims)) return { ok: false, error: 'Knowledge pack claims must be a list.' }
  if (!Array.isArray(input.answers)) return { ok: false, error: 'Knowledge pack answers must be a list.' }

  const sources = []
  const sourceIds = new Set()
  for (const source of input.sources) {
    if (!isObject(source)) return { ok: false, error: 'Each source must be an object.' }
    const id = asString(source.id).trim()
    const text = asString(source.text)
    if (!id || !text) return { ok: false, error: 'Each source needs an id and text.' }
    if (sourceIds.has(id)) return { ok: false, error: 'Source ids must be unique.' }
    sourceIds.add(id)
    sources.push({
      date: asString(source.date),
      file: asString(source.file),
      id,
      text,
      tier: asString(source.tier),
      title: asString(source.title)
    })
  }

  const skills = []
  for (const skill of input.skills) {
    if (!isObject(skill)) return { ok: false, error: 'Each skill must be an object.' }
    const name = asString(skill.name).trim()
    const text = asString(skill.text)
    if (!name || !text) return { ok: false, error: 'Each skill needs a name and text.' }
    skills.push({ name, text })
  }

  const claims = []
  const claimIds = new Set()
  for (const claim of input.claims) {
    if (!isObject(claim)) return { ok: false, error: 'Each claim must be an object.' }
    const id = asString(claim.id).trim()
    if (!id) return { ok: false, error: 'Each claim needs an id.' }
    if (claimIds.has(id)) return { ok: false, error: 'Claim ids must be unique.' }
    claimIds.add(id)
    claims.push({
      claim: asString(claim.claim),
      id,
      product: asString(claim.product),
      proposed_wording: asString(claim.proposed_wording),
      quote: asString(claim.quote),
      reason: asString(claim.reason),
      recommendation: asString(claim.recommendation),
      risk: asString(claim.risk),
      source_id: asString(claim.source_id),
      status: PENDING_STATUS,
      topic: asString(claim.topic)
    })
  }

  const answers = []
  const answerIds = new Set()
  for (const answer of input.answers) {
    if (!isObject(answer)) return { ok: false, error: 'Each answer must be an object.' }
    const id = asString(answer.id).trim()
    if (!id) return { ok: false, error: 'Each answer needs an id.' }
    if (answerIds.has(id)) return { ok: false, error: 'Answer ids must be unique.' }
    answerIds.add(id)
    const citations = Array.isArray(answer.citations) ? answer.citations : []
    answers.push({
      answer: asString(answer.answer),
      basis: asString(answer.basis),
      citations: citations.filter(isObject).map((citation) => ({
        quote: asString(citation.quote),
        source_id: asString(citation.source_id)
      })),
      id,
      playbook_ref: asString(answer.playbook_ref),
      question: asString(answer.question),
      status: PENDING_STATUS
    })
  }

  return {
    ok: true,
    pack: {
      agent_instructions: asString(input.agent_instructions),
      answers,
      campaign: CLAIMS_CAMPAIGN,
      claims,
      skills,
      sources,
      version
    }
  }
}

export function sourceMap(pack) {
  const map = new Map()
  for (const source of pack?.sources || []) map.set(source.id, source)
  return map
}
