// PostgREST sends `.in()` lists in the URL query string. A long list (the
// aesthetic queue is ~670 contact ids, about 26 KB) is rejected with HTTP 400
// before it reaches Postgres, so large lookups must be split into batches.
export const IN_CHUNK_SIZE = 100

export function chunkValues(values, size = IN_CHUNK_SIZE) {
  const list = Array.isArray(values) ? values : []
  const chunks = []
  for (let index = 0; index < list.length; index += size) {
    chunks.push(list.slice(index, index + size))
  }
  return chunks
}

// Runs `buildQuery(chunk)` once per batch and joins the rows. It stops at the
// first error so callers can keep failing closed. `buildQuery` must return a
// Supabase query builder, e.g. (ids) => supabase.from('t').select('*').in('id', ids)
export async function selectInChunks(buildQuery, values, size = IN_CHUNK_SIZE) {
  const rows = []
  for (const chunk of chunkValues(values, size)) {
    const { data, error } = await buildQuery(chunk)
    if (error) return { data: null, error }
    if (data) rows.push(...data)
  }
  return { data: rows, error: null }
}
