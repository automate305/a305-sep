import { createHash } from 'node:crypto'

import { isUsableEnvironmentValue } from '../services/smtp.js'
import { DEFAULT_ACTORS, LIMITS, capped } from './constants.js'
import { companyUrlFromSlug, linkedinCompanyUrl, linkedinProfileUrl } from './copy.js'
import { diffSnapshots } from './snapshots.js'

export function providerConfigured(provider, environment = process.env) {
  if (provider === 'getleads') return isUsableEnvironmentValue(environment.GETLEADS_API_KEY)
  if (provider === 'apify' || provider === 'snapshot') return isUsableEnvironmentValue(environment.APIFY_TOKEN)
  return false
}

function missingKey(provider) {
  if (provider === 'getleads') return 'GETLEADS_API_KEY is not set'
  return 'APIFY_TOKEN is not set'
}

function stableId(parts) {
  return createHash('sha256').update(parts.filter(Boolean).join('|')).digest('hex').slice(0, 32)
}

function asArray(body) {
  if (Array.isArray(body)) return body
  if (Array.isArray(body?.signals)) return body.signals
  if (Array.isArray(body?.data)) return body.data
  if (Array.isArray(body?.results)) return body.results
  if (Array.isArray(body?.items)) return body.items
  return []
}

function personName(item) {
  const actor = item?.actor && typeof item.actor === 'object' ? item.actor : item
  const full = actor?.fullName || actor?.name || actor?.person_name || ''
  const first = actor?.firstName || actor?.first_name || ''
  const last = actor?.lastName || actor?.last_name || ''
  return {
    first_name: first,
    full_name: full || [first, last].filter(Boolean).join(' '),
    last_name: last
  }
}

export function normalizeProfile(item) {
  const position = item?.currentPosition || item?.experience?.[0] || {}
  const names = personName(item)
  return {
    company_name: position.companyName || item?.companyName || item?.currentCompany || '',
    first_name: names.first_name,
    full_name: names.full_name,
    last_name: names.last_name,
    linkedin_url: linkedinProfileUrl(item?.linkedinUrl || item?.linkedin_url || item?.url || item?.profileUrl),
    title: item?.headline || position.position || position.title || item?.title || ''
  }
}

function normalizeEngager(item) {
  const actor = item?.actor && typeof item.actor === 'object' ? item.actor : item
  const names = personName(item)
  return {
    company_name: actor?.companyName || item?.company || '',
    first_name: names.first_name,
    full_name: names.full_name,
    geo: actor?.location || item?.location || '',
    last_name: names.last_name,
    linkedin_url: linkedinProfileUrl(actor?.linkedinUrl || actor?.profileUrl || item?.profileUrl || item?.linkedinUrl),
    title: actor?.position || actor?.headline || item?.headline || item?.title || ''
  }
}

export async function runApifyActor(actor, input, { fetchImpl = globalThis.fetch, timeoutSecs = 25, token }) {
  const id = encodeURIComponent(String(actor).replace('/', '~'))
  const response = await fetchImpl(
    `https://api.apify.com/v2/acts/${id}/run-sync-get-dataset-items?timeout=${timeoutSecs}&limit=25`,
    {
      body: JSON.stringify(input),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      method: 'POST',
      signal: AbortSignal.timeout((timeoutSecs + 8) * 1000)
    }
  )
  const text = await response.text()
  let parsed = []
  try {
    parsed = text ? JSON.parse(text) : []
  } catch {
    parsed = { error: 'Apify returned non-JSON' }
  }
  if (!response.ok || parsed?.error) {
    return { error: `Apify ${actor} failed`, items: [], ok: false }
  }
  return { items: Array.isArray(parsed) ? parsed : [], ok: true }
}

function parseMcpPayload(text) {
  const line = String(text || '').split('\n').map((row) => row.trim()).filter((row) => row.startsWith('data:')).pop()
  const raw = line ? line.slice(5).trim() : text
  return raw ? JSON.parse(raw) : {}
}

async function getleadsFunding({ config, environment, fetchImpl }) {
  const limit = capped(config.max_items, LIMITS.funding)
  const params = new URLSearchParams({ limit: String(limit) })
  if (config.region) params.set('region', String(config.region))
  if (config.since) params.set('since', String(config.since))
  const response = await fetchImpl(`https://app.getleads.io/api/v1/funding/signals?${params}`, {
    headers: { Authorization: `Bearer ${environment.GETLEADS_API_KEY}`, Accept: 'application/json' },
    method: 'GET',
    signal: AbortSignal.timeout(20000)
  })
  const text = await response.text()
  let body = {}
  try {
    body = text ? JSON.parse(text) : {}
  } catch {
    return { error: 'GetLeads funding returned non-JSON', signals: [] }
  }
  if (!response.ok) return { error: 'GetLeads funding request failed', signals: [] }
  const signals = asArray(body).slice(0, limit).map((row) => ({
    company_linkedin_url: linkedinCompanyUrl(row.company_linkedin_url) || companyUrlFromSlug(row.company_linkedin_slug || row.linkedin_slug),
    company_name: row.company || row.company_name || '',
    external_id: String(row.id || stableId([row.company || row.company_name, row.round || row.funding_type, row.date || row.announced_at])),
    geo: row.region || row.location || '',
    kind: 'funding',
    occurred_at: row.date || row.announced_at || null,
    payload: row,
    provider: 'getleads',
    title: row.round || row.funding_type || 'Funding'
  }))
  return { signals }
}

async function getleadsJobs({ config, environment, fetchImpl, icp }) {
  const groups = Array.isArray(config.title_keyword_groups) && config.title_keyword_groups.length
    ? config.title_keyword_groups.slice(0, LIMITS.jobGroups)
    : [config.title_keywords || null]
  const functions = config.job_functions || null
  let remaining = capped(config.max_items, LIMITS.jobs)
  const signals = []
  const searches = functions ? [null] : groups
  for (const group of searches) {
    if (remaining <= 0) break
    const limit = Math.min(LIMITS.jobsPerGroup, remaining)
    const arguments_ = {
      limit,
      status: 'open'
    }
    if (functions) arguments_.job_functions = functions
    if (Array.isArray(group) && group.length) arguments_.title_keywords = group.map(String)
    if (config.country) arguments_.country = config.country
    if (icp?.geos?.[0] && !arguments_.country) arguments_.city = icp.geos[0]
    const found = await getleadsTool('search_jobs', arguments_, { environment, fetchImpl })
    if (found.error) return { error: found.error, signals }
    for (const row of found.rows) {
      const slug = row.company_linkedin_slug || row.linkedin_slug
      signals.push({
        company_linkedin_url: linkedinCompanyUrl(row.company_linkedin_url) || companyUrlFromSlug(slug),
        company_name: row.company_name || row.company || '',
        external_id: String(row.id || row.linkedin_job_url || stableId([row.company_name, row.title, row.posted_at])),
        geo: row.location || '',
        kind: 'hiring',
        occurred_at: row.posted_at || null,
        payload: row,
        provider: 'getleads',
        title: row.title || (Array.isArray(group) ? group.join(' ') : 'Hiring')
      })
    }
    remaining -= found.rows.length
    if (functions) break
  }
  return { signals }
}

async function getleadsTool(name, arguments_, { environment, fetchImpl }) {
  const headers = {
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${environment.GETLEADS_API_KEY}`,
    'Content-Type': 'application/json'
  }
  const opened = await fetchImpl('https://app.getleads.io/api/mcp', {
    body: JSON.stringify({
      id: 1,
      jsonrpc: '2.0',
      method: 'initialize',
      params: {
        capabilities: {},
        clientInfo: { name: 'outbox', version: '1.0.0' },
        protocolVersion: '2025-03-26'
      }
    }),
    headers,
    method: 'POST',
    signal: AbortSignal.timeout(20000)
  })
  const openedText = await opened.text()
  if (!opened.ok) return { error: 'GetLeads MCP initialize failed', rows: [] }
  const session = opened.headers?.get?.('mcp-session-id') || opened.headers?.get?.('Mcp-Session-Id')
  const sessionHeaders = session ? { ...headers, 'Mcp-Session-Id': session } : headers
  await fetchImpl('https://app.getleads.io/api/mcp', {
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    headers: sessionHeaders,
    method: 'POST',
    signal: AbortSignal.timeout(20000)
  }).catch(() => null)
  const called = await fetchImpl('https://app.getleads.io/api/mcp', {
    body: JSON.stringify({
      id: 2,
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { arguments: arguments_, name }
    }),
    headers: sessionHeaders,
    method: 'POST',
    signal: AbortSignal.timeout(25000)
  })
  const calledText = await called.text()
  let payload = {}
  try {
    payload = parseMcpPayload(calledText || openedText)
  } catch {
    return { error: 'GetLeads MCP returned non-JSON', rows: [] }
  }
  if (!called.ok || payload.error || payload.result?.isError) {
    return { error: 'GetLeads job search failed', rows: [] }
  }
  const text = payload.result?.content?.find((block) => block.type === 'text')?.text || payload.result?.content?.[0]?.text || ''
  let parsed = {}
  try {
    parsed = text ? JSON.parse(text) : payload.result || {}
  } catch {
    parsed = {}
  }
  return { rows: asArray(parsed).slice(0, arguments_.limit || LIMITS.jobs) }
}

async function apifyHiring({ config, environment, fetchImpl, icp }) {
  const limit = capped(config.max_items, LIMITS.jobsPerGroup)
  const keywords = (config.keywords || icp?.title_keywords || icp?.titles || []).slice(0, 3).join(' ')
  const run = await runApifyActor(config.actor || DEFAULT_ACTORS.hiring, {
    count: limit,
    keywords: keywords || undefined,
    limitPerSource: limit,
    location: (icp?.geos || [])[0] || config.location || undefined,
    scrapeCompany: false
  }, { fetchImpl, token: environment.APIFY_TOKEN })
  if (!run.ok) return { error: run.error, signals: [] }
  const signals = run.items.slice(0, limit).map((item) => ({
    company_linkedin_url: linkedinCompanyUrl(item.companyUrl || item.companyLinkedinUrl),
    company_name: item.companyName || item.company || '',
    external_id: String(item.id || item.jobUrl || item.link || stableId([item.companyName, item.title])),
    geo: item.location || '',
    kind: 'hiring',
    occurred_at: item.postedAt || item.listedAt || null,
    payload: item,
    provider: 'apify',
    title: item.title || ''
  }))
  return { signals }
}

export function postSearchInput(icp, config) {
  const queries = (config.keywords || icp?.keywords || []).map(String).filter(Boolean).slice(0, LIMITS.posts)
  return {
    maxPosts: capped(config.max_posts ?? config.max_items, LIMITS.posts),
    postedLimit: config.posted_limit || 'week',
    profileScraperMode: 'short',
    scrapeComments: false,
    scrapeReactions: false,
    searchQueries: queries
  }
}

async function apifyPosts({ config, environment, fetchImpl, icp }) {
  const input = postSearchInput(icp, config)
  if (!input.searchQueries.length) return { signals: [], skipped: true, reason: 'ICP has no keywords for post search' }
  const posts = await runApifyActor(config.actor || DEFAULT_ACTORS.post_search, input, {
    fetchImpl,
    token: environment.APIFY_TOKEN
  })
  if (!posts.ok) return { error: posts.error, signals: [] }
  const postUrls = posts.items
    .map((item) => item.postUrl || item.url || item.linkedinUrl)
    .filter((url) => typeof url === 'string' && url.includes('linkedin.com'))
    .slice(0, LIMITS.postsToExpand)
  const signals = []
  for (const postUrl of postUrls) {
    const reactions = await runApifyActor(DEFAULT_ACTORS.post_reactions, {
      maxItems: capped(config.max_reactions, LIMITS.reactionsPerPost),
      posts: [postUrl],
      profileScraperMode: 'short'
    }, { fetchImpl, token: environment.APIFY_TOKEN })
    const comments = await runApifyActor(DEFAULT_ACTORS.post_comments, {
      maxItems: capped(config.max_comments, LIMITS.commentsPerPost),
      posts: [postUrl],
      profileScraperMode: 'short'
    }, { fetchImpl, token: environment.APIFY_TOKEN })
    for (const item of [...(reactions.items || []), ...(comments.items || [])]) {
      const person = normalizeEngager(item)
      if (!person.linkedin_url && !person.full_name) continue
      signals.push({
        ...person,
        company_name: person.company_name,
        external_id: stableId([person.linkedin_url || person.full_name, postUrl, item.reactionType || item.id]),
        kind: 'post_engagement',
        linkedin_url: person.linkedin_url,
        payload: { postUrl },
        person_name: person.full_name,
        provider: 'apify',
        title: person.title
      })
    }
  }
  return { signals }
}

async function apifyJobChanges({ config, environment, fetchImpl, icp, store }) {
  const fromConfig = (config.profile_urls || []).map(linkedinProfileUrl).filter(Boolean)
  const fromProspects = store ? await store.listProfileUrls(icp.id) : []
  const urls = [...new Set([...fromConfig, ...fromProspects])].slice(0, capped(config.max_items, LIMITS.profiles))
  if (!urls.length) return { signals: [], skipped: true, reason: 'No profile URLs to snapshot yet' }
  const run = await runApifyActor(config.actor || DEFAULT_ACTORS.profile, {
    profileScraperMode: 'Profile details no email ($4 per 1k)',
    queries: urls
  }, { fetchImpl, token: environment.APIFY_TOKEN })
  if (!run.ok) return { error: run.error, signals: [] }
  const signals = []
  for (const item of run.items) {
    const person = normalizeProfile(item)
    if (!person.linkedin_url) continue
    const previous = store ? await store.latestSnapshot(person.linkedin_url) : null
    const diff = diffSnapshots(previous, { company_name: person.company_name, title: person.title })
    if (store) {
      await store.insertSnapshot({
        company_name: person.company_name,
        linkedin_url: person.linkedin_url,
        payload: { title: person.title },
        title: person.title
      })
    }
    if (!diff.changed) continue
    signals.push({
      company_name: person.company_name,
      external_id: stableId([person.linkedin_url, person.title, person.company_name, 'job_change']),
      first_name: person.first_name,
      kind: 'job_change',
      last_name: person.last_name,
      linkedin_url: person.linkedin_url,
      payload: diff,
      person_name: person.full_name,
      provider: 'apify',
      title: person.title
    })
  }
  return { signals }
}

export async function findEmployees({ companies, config = {}, environment, fetchImpl, icp }) {
  if (!providerConfigured('apify', environment)) {
    return { prospects: [], skipped: true, reason: missingKey('apify') }
  }
  const urls = [...new Set((companies || []).map(linkedinCompanyUrl).filter(Boolean))].slice(0, LIMITS.companies)
  if (!urls.length) return { prospects: [], skipped: true, reason: 'No company LinkedIn URLs on recent signals' }
  const titles = (icp?.titles || []).slice(0, 8)
  const run = await runApifyActor(config.actor || DEFAULT_ACTORS.employees, {
    companies: urls,
    companyBatchMode: 'all_at_once',
    jobTitles: titles,
    maxItems: capped(config.max_items, LIMITS.employees),
    profileScraperMode: 'Short ($4 per 1k)'
  }, { fetchImpl, token: environment.APIFY_TOKEN })
  if (!run.ok) return { error: run.error, prospects: [] }
  const prospects = run.items.slice(0, LIMITS.employees).map((item) => {
    const person = normalizeProfile(item)
    return person.linkedin_url ? person : null
  }).filter(Boolean)
  return { prospects }
}

export async function runProvider({ config = {}, environment = process.env, fetchImpl = globalThis.fetch, icp, kind, provider, store }) {
  if (!providerConfigured(provider, environment)) {
    return { signals: [], skipped: true, reason: missingKey(provider) }
  }
  try {
    if (provider === 'getleads' && kind === 'funding') return await getleadsFunding({ config, environment, fetchImpl })
    if (provider === 'getleads' && kind === 'hiring') return await getleadsJobs({ config, environment, fetchImpl, icp })
    if ((provider === 'apify' || provider === 'snapshot') && kind === 'hiring') {
      return await apifyHiring({ config, environment, fetchImpl, icp })
    }
    if (provider === 'apify' && kind === 'post_engagement') return await apifyPosts({ config, environment, fetchImpl, icp })
    if ((provider === 'apify' || provider === 'snapshot') && (kind === 'job_change' || provider === 'snapshot')) {
      return await apifyJobChanges({ config, environment, fetchImpl, icp, store })
    }
    return { signals: [], skipped: true, reason: `No provider for ${provider}/${kind}` }
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Provider failed', signals: [] }
  }
}
