// Rule score anchored on the ICP row. Thresholds apply only when that
// row has them. A missing employee count is not a match and not a miss.

function text(value) {
  return String(value || '').toLowerCase()
}

function hits(haystack, needles) {
  const hay = text(haystack)
  const found = []
  for (const needle of needles || []) {
    const term = text(needle).trim()
    if (term && hay.includes(term) && !found.includes(needle)) found.push(needle)
  }
  return found
}

export function scoreProspect(icp, prospect) {
  const reasons = []
  let score = 0
  const titleHits = hits(
    `${prospect.title || ''} ${prospect.headline || ''}`,
    [...(icp.titles || []), ...(icp.title_keywords || [])]
  )
  if (titleHits.length) {
    score += 45
    reasons.push(`Title matches ${titleHits.slice(0, 3).join(', ')}`)
  }

  const companyHits = hits(
    `${prospect.company_name || ''} ${prospect.industry || ''} ${prospect.company_type || ''} ${prospect.signal_text || ''}`,
    [...(icp.company_types || []), ...(icp.industries || [])]
  )
  if (companyHits.length) {
    score += 25
    reasons.push(`Company fits ${companyHits.slice(0, 3).join(', ')}`)
  }

  if ((icp.geos || []).length) {
    const geoHits = hits(`${prospect.geo || ''} ${prospect.location || ''}`, icp.geos)
    if (geoHits.length) {
      score += 15
      reasons.push(`Location matches ${geoHits[0]}`)
    }
  }

  const keywordHits = hits(`${prospect.signal_text || ''} ${prospect.title || ''}`, icp.keywords || [])
  if (keywordHits.length) {
    score += 10
    reasons.push(`Signal mentions ${keywordHits.slice(0, 2).join(', ')}`)
  }

  if (icp.employee_min != null || icp.employee_max != null) {
    if (prospect.employee_count == null) {
      reasons.push('Employee count is unknown, so the size threshold was not applied')
    } else {
      const min = icp.employee_min ?? 0
      const max = icp.employee_max ?? Number.POSITIVE_INFINITY
      if (prospect.employee_count >= min && prospect.employee_count <= max) {
        score += 5
        reasons.push('Employee count is inside the configured range')
      } else {
        reasons.push('Employee count is outside the configured range')
      }
    }
  }

  score = Math.max(0, Math.min(100, score))
  const qualified = score > 0 && (icp.score_min == null || score >= Number(icp.score_min))
  return {
    qualified,
    reason: reasons.join('. ') || 'No ICP overlap in the fields we have',
    score,
    source: 'rules'
  }
}

// The model can nudge a rule score. It cannot turn a miss into a fit.
export function blendScore(ruleScore, llmScore) {
  const base = Math.max(0, Math.min(100, Number(ruleScore) || 0))
  const model = Number(llmScore)
  if (!Number.isFinite(model)) return base
  const clamped = Math.max(0, Math.min(100, model))
  const delta = Math.max(-15, Math.min(15, clamped - base))
  return Math.max(0, Math.min(100, base + delta))
}
