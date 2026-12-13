import { createClient } from '@supabase/supabase-js'

import { isUsableEnvironmentValue } from '../services/smtp.js'
import { assembleQueue } from './queue.js'

export function createLiClient(environment = process.env) {
  if (!isUsableEnvironmentValue(environment.SUPABASE_URL) || !isUsableEnvironmentValue(environment.SUPABASE_SERVICE_KEY)) {
    return null
  }
  return createClient(environment.SUPABASE_URL, environment.SUPABASE_SERVICE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
    db: { schema: 'li' }
  })
}

function failed(error) {
  const wrapped = new Error(error?.message || 'LinkedIn store request failed')
  wrapped.status = 503
  return wrapped
}

function dataOf(result) {
  if (result.error) throw failed(result.error)
  return result.data || []
}

export function createSupabaseStore(client) {
  const table = (name) => client.from(name)

  return {
    async addEvent(event) {
      const result = await table('events').insert(event)
      if (result.error) throw failed(result.error)
    },
    async getIcp(id) {
      const result = await table('icps').select('*').eq('id', id).maybeSingle()
      if (result.error) throw failed(result.error)
      return result.data
    },
    async getMessage(id) {
      const result = await table('messages').select('*').eq('id', id).maybeSingle()
      if (result.error) throw failed(result.error)
      return result.data
    },
    async getProspect(id) {
      const result = await table('prospects').select('*').eq('id', id).maybeSingle()
      if (result.error) throw failed(result.error)
      return result.data
    },
    async insertMessages(rows) {
      if (!rows.length) return []
      return dataOf(await table('messages').insert(rows).select('*'))
    },
    async insertProspects(rows) {
      const created = []
      for (const row of rows) {
        const result = await table('prospects').insert(row).select('*').maybeSingle()
        if (result.error?.code === '23505') continue
        if (result.error) throw failed(result.error)
        if (result.data) created.push(result.data)
      }
      return created
    },
    async insertSnapshot(row) {
      const result = await table('profile_snapshots').insert(row).select('*').maybeSingle()
      if (result.error) throw failed(result.error)
      return result.data
    },
    async latestSnapshot(linkedinUrl) {
      const result = await table('profile_snapshots')
        .select('*')
        .eq('linkedin_url', linkedinUrl)
        .order('captured_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (result.error) throw failed(result.error)
      return result.data
    },
    async listCompanySignals(icpId) {
      const result = await table('signals')
        .select('*')
        .eq('icp_id', icpId)
        .in('kind', ['funding', 'hiring'])
        .not('company_linkedin_url', 'is', null)
        .order('ingested_at', { ascending: false })
        .limit(20)
      return dataOf(result)
    },
    async listIcps({ activeOnly = true, clientSlug } = {}) {
      let query = table('icps').select('*').order('priority', { ascending: true })
      if (activeOnly) query = query.eq('active', true)
      if (clientSlug) query = query.eq('client_slug', clientSlug)
      return dataOf(await query)
    },
    async listMessages(prospectId) {
      return dataOf(await table('messages').select('*').eq('prospect_id', prospectId))
    },
    async listProfileUrls(icpId) {
      const rows = dataOf(await table('prospects').select('linkedin_url').eq('icp_id', icpId).not('linkedin_url', 'is', null).limit(50))
      return rows.map((row) => row.linkedin_url).filter(Boolean)
    },
    async listProspects({ icpId, status } = {}) {
      let query = table('prospects').select('*').limit(200)
      if (icpId) query = query.eq('icp_id', icpId)
      if (status) query = query.eq('status', status)
      return dataOf(await query)
    },
    async listSources(icpId) {
      return dataOf(await table('signal_sources').select('*').eq('icp_id', icpId).order('kind'))
    },
    async markSourceRun(id, result) {
      const update = await table('signal_sources').update({
        last_error: result.reason || result.error || null,
        last_run_at: new Date().toISOString(),
        last_status: result.skipped ? 'skipped' : result.error ? 'error' : 'ok'
      }).eq('id', id)
      if (update.error) throw failed(update.error)
    },
    async reviewQueue({ clientSlug } = {}) {
      const [messages, prospects, icps, signals] = await Promise.all([
        table('messages').select('*').in('status', ['draft', 'approved']).order('created_at', { ascending: false }).limit(200),
        table('prospects').select('*').limit(500),
        table('icps').select('*'),
        table('signals').select('id, kind, title, company_name').limit(500)
      ])
      return assembleQueue({
        clientSlug,
        icps: dataOf(icps),
        messages: dataOf(messages),
        prospects: dataOf(prospects),
        signals: dataOf(signals)
      })
    },
    async report() {
      const [icps, signals, prospects, messages] = await Promise.all([
        table('icps').select('id'),
        table('signals').select('id'),
        table('prospects').select('status'),
        table('messages').select('status')
      ])
      const countBy = (rows) => (rows || []).reduce((counts, row) => {
        counts[row.status] = (counts[row.status] || 0) + 1
        return counts
      }, {})
      return {
        icps: dataOf(icps).length,
        messages_by_status: countBy(dataOf(messages)),
        prospects_by_status: countBy(dataOf(prospects)),
        signals: dataOf(signals).length
      }
    },
    async signalsForProspect(prospect) {
      if (!prospect?.source_signal_id) return null
      const result = await table('signals').select('*').eq('id', prospect.source_signal_id).maybeSingle()
      if (result.error) throw failed(result.error)
      return result.data
    },
    async updateMessage(id, patch) {
      const result = await table('messages').update(patch).eq('id', id).select('*').maybeSingle()
      if (result.error) throw failed(result.error)
      return result.data
    },
    async updateProspect(id, patch) {
      const result = await table('prospects').update(patch).eq('id', id).select('*').maybeSingle()
      if (result.error) throw failed(result.error)
      return result.data
    },
    async upsertSignals(rows) {
      if (!rows.length) return []
      return dataOf(await table('signals').upsert(rows, { onConflict: 'provider,kind,external_id' }).select('*'))
    }
  }
}
