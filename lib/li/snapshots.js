function norm(value) {
  return String(value || '').trim().toLowerCase()
}

// The first snapshot is a baseline. A later title or company change is the signal.
export function diffSnapshots(previous, next) {
  if (!previous) return { baseline: true, changed: false }
  const titleChanged = norm(previous.title) !== norm(next.title) && norm(next.title)
  const companyChanged = norm(previous.company_name) !== norm(next.company_name) && norm(next.company_name)
  if (!titleChanged && !companyChanged) return { baseline: false, changed: false }
  return {
    baseline: false,
    changed: true,
    from_company: previous.company_name || '',
    from_title: previous.title || '',
    kind: 'job_change',
    to_company: next.company_name || '',
    to_title: next.title || ''
  }
}
