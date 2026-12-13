import { HANDOFF_CONFIRM, MARK_SENT_CONFIRM, SETTABLE_PROSPECT_STATUSES } from './constants.js'
import { linkedinProfileUrl, sanitizeOutreach } from './copy.js'
import { draftForProspect, factSheet } from './draft.js'
import { buildOutboxEnrollment } from './handoff.js'
import { completer } from './llm.js'
import { findEmployees, runProvider } from './providers.js'
import { markMessageSent, reviewMessage } from './queue.js'
import { blendScore, scoreProspect } from './score.js'
import { createLiClient, createSupabaseStore } from './store.js'

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SCAN_BUDGET_MS = 50_000

function result(status, body) {
  return { status, body }
}

async function storeOf(options) {
  if (options.store) return options.store
  const client = createLiClient(options.env || process.env)
  if (!client) {
    const error = new Error('Supabase is not configured')
    error.status = 503
    throw error
  }
  return createSupabaseStore(client)
}

function publicOrigin(environment = process.env) {
  const raw = String(environment.OUTBOX_PUBLIC_URL || environment.WEBHOOK_URL || environment.OUTBOX_URL || '').trim()
  if (!raw) return null
  try {
    return new URL(raw.includes('://') ? raw : `https://${raw}`).origin
  } catch {
    return null
  }
}

export function prospectFromSignal(signal, icpId) {
  const url = linkedinProfileUrl(signal.linkedin_url)
  const named = signal.person_name || signal.full_name || ''
  if (!url && !named) return null
  const email = String(signal.email || '').trim().toLowerCase()
  const [first, ...rest] = named.split(/\s+/).filter(Boolean)
  const personTitle = signal.kind === 'post_engagement' || signal.kind === 'job_change'
  return {
    company_linkedin_url: signal.company_linkedin_url || null,
    company_name: signal.company_name || '',
    email: email.includes('@') ? email : null,
    employee_count: Number.isFinite(signal.employee_count) ? signal.employee_count : null,
    first_name: signal.first_name || first || '',
    full_name: named,
    geo: signal.geo || '',
    icp_id: icpId,
    identity_key: url || (email.includes('@') ? email : `signal:${signal.external_id}`),
    last_name: signal.last_name || rest.join(' '),
    linkedin_url: url,
    source_signal_id: signal.id,
    status: 'new',
    title: personTitle ? (signal.title || '') : ''
  }
}

function scoreInput(prospect, signal) {
  return {
    company_name: prospect.company_name,
    employee_count: prospect.employee_count,
    geo: prospect.geo,
    industry: signal?.payload?.industry || signal?.payload?.company_industry || '',
    signal_text: `${signal?.kind || ''} ${signal?.title || ''} ${signal?.company_name || ''}`,
    title: prospect.title
  }
}

async function scoreOne(icp, prospect, signal, complete) {
  const base = scoreProspect(icp, scoreInput(prospect, signal))
  if (!complete) return base
  let raw = ''
  try {
    raw = await complete(
      'Score how well this person fits the ICP from 0 to 100 using only the facts. Do not invent numbers or facts. Return JSON {"score": number, "reason": "one sentence"}.',
      factSheet({ icp, prospect, signal })
    )
  } catch {
    return base
  }
  let parsed = null
  try {
    parsed = JSON.parse(String(raw || '').replace(/^```(?:json)?/i, '').replace(/```$/, '').trim())
  } catch {
    parsed = null
  }
  const score = blendScore(base.score, parsed?.score)
  const reason = sanitizeOutreach(parsed?.reason || '', '') || base.reason
  return {
    qualified: score > 0 && (icp.score_min == null || score >= Number(icp.score_min)),
    reason,
    score,
    source: parsed ? 'rules+llm' : 'rules'
  }
}

async function resolveIcps(store, { client_slug: clientSlug, icp_id: icpId } = {}) {
  if (icpId) {
    if (!ID.test(String(icpId))) return []
    const icp = await store.getIcp(icpId)
    return icp ? [icp] : []
  }
  return store.listIcps({ activeOnly: true, clientSlug: clientSlug || undefined })
}

export async function linkedInScan(options = {}) {
  if ((options.env || process.env).LI_SCAN_ENABLED === 'false' || options.env?.LI_SCAN_ENABLED === 'false') {
    return result(200, { message: 'LinkedIn scan is off (LI_SCAN_ENABLED=false). Nothing was fetched or sent.', skipped: true })
  }
  let store
  try {
    store = await storeOf(options)
  } catch (error) {
    return result(error.status || 503, { error: error.message })
  }
  if (options.dry_run) {
    const icps = await resolveIcps(store, options)
    const sources = []
    for (const icp of icps) {
      for (const source of await store.listSources(icp.id)) {
        sources.push({
          configured: source.enabled !== false,
          icp: icp.name,
          kind: source.kind,
          provider: source.provider
        })
      }
    }
    return result(200, { dry_run: true, sources })
  }

  const environment = options.env || process.env
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const complete = options.complete === undefined ? completer(environment, fetchImpl) : options.complete
  const started = Date.now()
  const summary = { drafted: 0, errors: [], icps: 0, message: 'Scan finished. Nothing was sent.', prospects: 0, scored: 0, signals: 0, sources: [] }
  let icps
  try {
    icps = await resolveIcps(store, options)
  } catch (error) {
    return result(error.status || 503, { error: error.message, message: 'Nothing was sent.' })
  }
  summary.icps = icps.length

  try {
  for (const icp of icps) {
    const sources = (await store.listSources(icp.id)).filter((source) => source.enabled !== false)
    for (const source of sources) {
      if (Date.now() - started > SCAN_BUDGET_MS) {
        summary.sources.push({ icp: icp.name, kind: source.kind, provider: source.provider, skipped: true, reason: 'Scan time budget reached' })
        continue
      }
      const outcome = await runProvider({
        config: source.config || {},
        environment,
        fetchImpl,
        icp,
        kind: source.kind,
        provider: source.provider,
        store
      })
      summary.sources.push({
        count: (outcome.signals || []).length,
        error: outcome.error || null,
        icp: icp.name,
        kind: source.kind,
        provider: source.provider,
        reason: outcome.reason || null,
        skipped: Boolean(outcome.skipped)
      })
      if (outcome.error) summary.errors.push(`${icp.name} ${source.kind}: ${outcome.error}`)
      await store.markSourceRun(source.id, outcome)
      const savedSignals = await store.upsertSignals((outcome.signals || []).map((signal) => ({
        ...signal,
        icp_id: icp.id,
        payload: signal.payload || {},
        source_id: source.id
      })))
      summary.signals += savedSignals.length
      const prospectRows = savedSignals.map((signal) => prospectFromSignal(signal, icp.id)).filter(Boolean)
      const created = await store.insertProspects(prospectRows)
      summary.prospects += created.length
    }

    const open = await store.listProspects({ icpId: icp.id })
    for (const prospect of open) {
      if (prospect.status !== 'new') continue
      const signal = await store.signalsForProspect(prospect)
      const scored = await scoreOne(icp, prospect, signal, complete)
      await store.updateProspect(prospect.id, {
        score: scored.score,
        score_reason: scored.reason,
        status: 'scored'
      })
      summary.scored += 1
      if (!scored.qualified) continue
      const existing = await store.listMessages(prospect.id)
      if (existing.length) continue
      const drafted = await draftForProspect({ complete, icp, prospect, signal })
      await store.insertMessages(drafted.messages.map((message) => ({
        body: message.body,
        channel: message.channel,
        prospect_id: prospect.id,
        status: 'draft',
        subject: message.subject
      })))
      await store.updateProspect(prospect.id, { status: 'drafted' })
      await store.addEvent({ kind: 'drafted', payload: { source: drafted.source }, prospect_id: prospect.id })
      summary.drafted += 1
    }
  }
  } catch (error) {
    return result(error.status || 503, { error: error.message, message: 'Nothing was sent.', ...summary })
  }

  return result(200, summary)
}

export async function linkedInFindProspects(options = {}) {
  let store
  try {
    store = await storeOf(options)
  } catch (error) {
    return result(error.status || 503, { error: error.message })
  }
  const icps = await resolveIcps(store, options)
  if (!icps.length) return result(404, { error: 'ICP not found' })
  const environment = options.env || process.env
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const found = []
  for (const icp of icps) {
    const signals = await store.listCompanySignals(icp.id)
    const companies = signals.map((signal) => signal.company_linkedin_url).filter(Boolean)
    const employees = await findEmployees({
      companies,
      environment,
      fetchImpl,
      icp
    })
    if (employees.skipped || employees.error) {
      found.push({ error: employees.error || null, icp: icp.name, reason: employees.reason || null, skipped: Boolean(employees.skipped) })
      continue
    }
    const sourceSignal = signals[0]
    const rows = employees.prospects.map((person) => prospectFromSignal({
      ...person,
      company_linkedin_url: person.company_linkedin_url,
      company_name: person.company_name || sourceSignal?.company_name,
      external_id: person.linkedin_url,
      full_name: person.full_name,
      id: sourceSignal?.id,
      kind: 'post_engagement',
      linkedin_url: person.linkedin_url,
      person_name: person.full_name,
      title: person.title
    }, icp.id)).filter(Boolean).map((row) => ({ ...row, source_signal_id: sourceSignal?.id || null }))
    const created = await store.insertProspects(rows)
    found.push({ created: created.length, icp: icp.name })
  }
  return result(200, { message: 'Prospect search finished. Nothing was sent.', results: found })
}

export async function linkedInScore(options = {}) {
  let store
  try {
    store = await storeOf(options)
  } catch (error) {
    return result(error.status || 503, { error: error.message })
  }
  const environment = options.env || process.env
  const complete = options.complete === undefined ? completer(environment, options.fetchImpl) : options.complete
  const prospects = options.prospect_id
    ? [await store.getProspect(options.prospect_id)].filter(Boolean)
    : (await store.listProspects({ icpId: options.icp_id, status: options.prospect_id ? undefined : 'new' }))
  const scored = []
  for (const prospect of prospects) {
    const icp = await store.getIcp(prospect.icp_id)
    if (!icp) continue
    const signal = await store.signalsForProspect(prospect)
    const next = await scoreOne(icp, prospect, signal, complete)
    await store.updateProspect(prospect.id, { score: next.score, score_reason: next.reason, status: prospect.status === 'new' ? 'scored' : prospect.status })
    scored.push({ id: prospect.id, qualified: next.qualified, reason: next.reason, score: next.score })
  }
  return result(200, { scored })
}

export async function linkedInDraft(options = {}) {
  let store
  try {
    store = await storeOf(options)
  } catch (error) {
    return result(error.status || 503, { error: error.message })
  }
  const environment = options.env || process.env
  const complete = options.complete === undefined ? completer(environment, options.fetchImpl) : options.complete
  const prospects = options.prospect_id
    ? [await store.getProspect(options.prospect_id)].filter(Boolean)
    : await store.listProspects({ icpId: options.icp_id, status: 'scored' })
  const drafted = []
  for (const prospect of prospects) {
    const existing = await store.listMessages(prospect.id)
    if (existing.some((message) => message.status === 'draft' || message.status === 'approved')) {
      drafted.push({ id: prospect.id, skipped: true, reason: 'Drafts already exist' })
      continue
    }
    const icp = await store.getIcp(prospect.icp_id)
    const signal = await store.signalsForProspect(prospect)
    const pack = await draftForProspect({ complete, icp, prospect, signal })
    await store.insertMessages(pack.messages.map((message) => ({
      body: message.body,
      channel: message.channel,
      prospect_id: prospect.id,
      status: 'draft',
      subject: message.subject
    })))
    await store.updateProspect(prospect.id, { status: 'drafted' })
    drafted.push({ id: prospect.id, source: pack.source })
  }
  return result(200, { drafted, message: 'Drafts are in the review queue. Nothing was sent.' })
}

export async function linkedInReviewQueue(options = {}) {
  try {
    const store = await storeOf(options)
    const items = await store.reviewQueue({ clientSlug: options.client_slug || undefined })
    return result(200, { items })
  } catch (error) {
    return result(error.status || 503, { error: error.message, items: [] })
  }
}

export async function linkedInReview(options = {}) {
  let store
  try {
    store = await storeOf(options)
  } catch (error) {
    return result(error.status || 503, { error: error.message })
  }
  if (!ID.test(String(options.message_id || ''))) return result(400, { error: 'message_id is required' })
  const current = await store.getMessage(options.message_id)
  const reviewed = reviewMessage(current, {
    body: options.body,
    decision: options.decision,
    editor: options.editor || 'mcp'
  })
  if (!reviewed.ok) return result(409, { error: reviewed.error })
  const message = reviewed.message
  const saved = await store.updateMessage(message.id, {
    approved_at: message.approved_at || null,
    approved_by: message.approved_by || null,
    body: message.body,
    status: message.status,
    subject: options.subject === undefined ? message.subject : options.subject
  })
  if (message.status === 'approved') {
    await store.updateProspect(saved.prospect_id, { status: 'approved' })
  }
  await store.addEvent({
    kind: `review_${message.status}`,
    message_id: message.id,
    payload: { decision: options.decision },
    prospect_id: saved.prospect_id
  })
  return result(200, { message: saved, note: 'Nothing was sent.' })
}

export async function linkedInMarkSent(options = {}) {
  if (options.confirm !== MARK_SENT_CONFIRM) {
    return result(400, {
      error: `Refused. Pass confirm "${MARK_SENT_CONFIRM}" to record a hand-sent LinkedIn message. Nothing was sent.`,
      linkedin_api_called: false
    })
  }
  let store
  try {
    store = await storeOf(options)
  } catch (error) {
    return result(error.status || 503, { error: error.message, linkedin_api_called: false })
  }
  const current = await store.getMessage(options.message_id)
  const marked = markMessageSent(current, { confirm: options.confirm })
  if (!marked.ok) return result(409, { error: marked.error, linkedin_api_called: false })
  const saved = await store.updateMessage(marked.message.id, {
    sent_at: marked.message.sent_at,
    status: 'sent'
  })
  await store.addEvent({
    kind: 'marked_sent',
    message_id: saved.id,
    payload: { by: 'human', linkedin_api_called: false },
    prospect_id: saved.prospect_id
  })
  const siblings = await store.listMessages(saved.prospect_id)
  const linkedin = siblings.filter((message) => message.channel !== 'email')
  if (linkedin.length && linkedin.every((message) => message.status === 'sent' || message.status === 'rejected')) {
    await store.updateProspect(saved.prospect_id, { status: 'sent' })
  }
  return result(200, {
    linkedin_api_called: false,
    message: 'Recorded as sent by hand. LinkedIn was not contacted.',
    row: saved
  })
}

export async function linkedInSetStatus(options = {}) {
  if (options.status === 'sent' || options.status === 'handed_off') {
    return result(400, { error: 'That status is send-like. Use linkedin_mark_sent or linkedin_to_outbox, with confirm. Nothing was sent.' })
  }
  let store
  try {
    store = await storeOf(options)
  } catch (error) {
    return result(error.status || 503, { error: error.message })
  }
  if (options.message_id) {
    const decision = options.status === 'approved' ? 'approve' : options.status === 'rejected' ? 'reject' : 'edit'
    return linkedInReview({ ...options, decision, store })
  }
  if (!SETTABLE_PROSPECT_STATUSES.includes(options.status)) {
    return result(400, { error: 'status is not a prospect status that can be set here.' })
  }
  if (!ID.test(String(options.prospect_id || ''))) return result(400, { error: 'prospect_id is required' })
  const saved = await store.updateProspect(options.prospect_id, { status: options.status })
  if (!saved) return result(404, { error: 'Prospect not found' })
  await store.addEvent({ kind: 'status', payload: { status: options.status }, prospect_id: saved.id })
  return result(200, { prospect: saved, note: 'Nothing was sent.' })
}

export async function linkedInToOutbox(options = {}) {
  if (options.confirm !== HANDOFF_CONFIRM) {
    return result(400, { error: `Refused. Pass confirm "${HANDOFF_CONFIRM}" to hand an approved email to Outbox. Nothing was enrolled.` })
  }
  let store
  try {
    store = await storeOf(options)
  } catch (error) {
    return result(error.status || 503, { error: error.message })
  }
  const prospect = await store.getProspect(options.prospect_id)
  if (!prospect) return result(404, { error: 'Prospect not found' })
  const messages = await store.listMessages(prospect.id)
  const message = messages.find((row) => row.channel === 'email' && row.status === 'approved')
    || messages.find((row) => row.channel === 'email')
  const built = buildOutboxEnrollment({
    confirm: options.confirm,
    message,
    prospect,
    sequence: options.sequence
  })
  if (!built.ok) return result(409, { error: built.error })
  const environment = options.env || process.env
  const origin = publicOrigin(environment)
  const secret = environment.WEBHOOK_SECRET
  if (!origin || !secret) return result(503, { error: 'WEBHOOK_URL or WEBHOOK_SECRET is not set. Nothing was enrolled.' })
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const response = await fetchImpl(`${origin}/api/enroll`, {
    body: JSON.stringify(built.body),
    headers: {
      'Content-Type': 'application/json',
      'x-a305-secret': secret
    },
    method: 'POST'
  })
  const text = await response.text()
  let payload = {}
  try {
    payload = text ? JSON.parse(text) : {}
  } catch {
    payload = { error: 'Outbox returned non-JSON' }
  }
  if (!response.ok) return result(response.status || 502, { error: payload.error || 'Outbox enroll failed', outbox: payload })
  await store.updateProspect(prospect.id, { status: 'handed_off' })
  await store.addEvent({
    kind: 'handed_off',
    message_id: message.id,
    payload: { approval_required: true, sequence: built.body.sequence },
    prospect_id: prospect.id
  })
  return result(200, {
    approval_required: true,
    message: 'Enrolled in Outbox with first-touch approval still required. No email was sent.',
    outbox: payload
  })
}

export async function linkedInDailyReport(options = {}) {
  try {
    const store = await storeOf(options)
    const report = await store.report()
    const items = await store.reviewQueue({})
    return result(200, {
      ...report,
      note: 'Nothing in this report was sent.',
      open_reviews: items.length
    })
  } catch (error) {
    return result(error.status || 503, { error: error.message })
  }
}
