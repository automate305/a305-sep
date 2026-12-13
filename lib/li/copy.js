// Copy rules for anything a person might send.
// The model is told these rules. This pass enforces them anyway.

const DASHES = /[\u2012\u2013\u2014\u2015]/g
const URLS = /\b(?:https?:\/\/|www\.)\S+/gi
const PROMISE = /\b(?:guarantees?|guaranteed|i promise|we promise)\b/i

export function numbersIn(text) {
  return new Set(String(text || '').match(/\d+(?:\.\d+)?/g) || [])
}

function sentencesOf(text) {
  return String(text || '')
    .split(/\n+|(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean)
}

export function sanitizeOutreach(text, allowedFacts = '') {
  const allowed = numbersIn(allowedFacts)
  const stripped = String(text || '')
    .replace(DASHES, ', ')
    .replace(URLS, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+,/g, ',')
    .trim()

  const kept = []
  for (const sentence of sentencesOf(stripped)) {
    if (PROMISE.test(sentence)) continue
    const numbers = sentence.match(/\d+(?:\.\d+)?/g) || []
    if (numbers.some((number) => !allowed.has(number))) continue
    const clean = sentence.replace(DASHES, ', ').replace(URLS, '').replace(/\s{2,}/g, ' ').trim()
    if (clean) kept.push(clean)
  }

  return kept.join(' ').replace(/\s+,/g, ',').replace(/,\s*,/g, ',').replace(/\s{2,}/g, ' ').trim()
}

export function limitLength(text, max) {
  const value = String(text || '').trim()
  if (value.length <= max) return value
  const cut = value.slice(0, max)
  const lastSpace = cut.lastIndexOf(' ')
  const shortened = (lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trim()
  return shortened.replace(/[,:;]\s*$/, '').trim()
}

export function linkedinProfileUrl(value) {
  return linkedinUrl(value, /^\/in\/[A-Za-z0-9\-_%]+\/?$/)
}

export function linkedinCompanyUrl(value) {
  return linkedinUrl(value, /^\/company\/[A-Za-z0-9\-_%]+\/?$/)
}

export function linkedinPostUrl(value) {
  try {
    const url = new URL(String(value || '').trim())
    if (url.protocol !== 'https:') return null
    const host = url.hostname.toLowerCase()
    if (host !== 'linkedin.com' && !host.endsWith('.linkedin.com')) return null
    const path = url.pathname
    if (!path.startsWith('/posts/') && !path.startsWith('/feed/') && !path.startsWith('/pulse/')) return null
    url.search = ''
    url.hash = ''
    url.username = ''
    url.password = ''
    return url.toString()
  } catch {
    return null
  }
}

function linkedinUrl(value, pathPattern) {
  try {
    const url = new URL(String(value || '').trim())
    if (url.protocol !== 'https:') return null
    if (!/(^|\.)linkedin\.com$/i.test(url.hostname)) return null
    if (!pathPattern.test(url.pathname)) return null
    url.search = ''
    url.hash = ''
    return url.toString().replace(/\/$/, '')
  } catch {
    return null
  }
}

export function companyUrlFromSlug(slug) {
  const value = String(slug || '').trim().toLowerCase()
  if (!/^[a-z0-9][a-z0-9-]{1,120}$/.test(value)) return null
  return `https://www.linkedin.com/company/${value}`
}
