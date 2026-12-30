import { createClient } from '@supabase/supabase-js'

import { CLAIMS_CAMPAIGN } from './constants.js'

function usable(value) {
  const normalized = String(value || '').trim()
  return Boolean(normalized) && !/^your-/i.test(normalized) && !/-here$/i.test(normalized)
}

export function createClaimsClient(environment = process.env) {
  if (!usable(environment.SUPABASE_URL) || !usable(environment.SUPABASE_SERVICE_KEY)) {
    return null
  }
  return createClient(environment.SUPABASE_URL, environment.SUPABASE_SERVICE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false }
  })
}

function failed(error) {
  const wrapped = new Error(error?.message || 'Claims store request failed')
  wrapped.status = 503
  return wrapped
}

export function createSupabaseStore(client) {
  return {
    async getPack(campaign = CLAIMS_CAMPAIGN) {
      const result = await client.from('claims_knowledge_packs').select('*').eq('campaign', campaign).maybeSingle()
      if (result.error) throw failed(result.error)
      return result.data
    },
    async savePack({ campaign = CLAIMS_CAMPAIGN, importedBy, pack }) {
      const row = {
        campaign,
        imported_at: new Date().toISOString(),
        imported_by: importedBy,
        pack,
        version: pack.version
      }
      const result = await client.from('claims_knowledge_packs').upsert(row, { onConflict: 'campaign' }).select('*').maybeSingle()
      if (result.error) throw failed(result.error)
      return result.data
    },
    async listItems(campaign = CLAIMS_CAMPAIGN) {
      const result = await client.from('claims_items').select('*').eq('campaign', campaign).order('created_at', { ascending: false })
      if (result.error) throw failed(result.error)
      return result.data || []
    },
    async getItem(id) {
      const result = await client.from('claims_items').select('*').eq('id', id).maybeSingle()
      if (result.error) throw failed(result.error)
      return result.data
    },
    async upsertImportedItems(items) {
      if (items.length === 0) return []
      const existing = await this.listItems(items[0].campaign)
      const reviewed = new Set(existing.filter((item) => item.status !== 'pending_cam_approval').map((item) => item.id))
      const writable = items.filter((item) => !reviewed.has(item.id))
      if (writable.length === 0) return existing
      const result = await client.from('claims_items').upsert(writable, { onConflict: 'id' })
      if (result.error) throw failed(result.error)
      return this.listItems(items[0].campaign)
    },
    async insertAskedAnswer(item) {
      const result = await client.from('claims_items').insert(item).select('*').maybeSingle()
      if (result.error) throw failed(result.error)
      return result.data
    },
    async reviewItem({ decision, id, reviewedBy }) {
      const current = await this.getItem(id)
      if (!current) return null
      if (current.status !== 'pending_cam_approval') return current
      const result = await client.from('claims_items').update({
        reviewed_at: new Date().toISOString(),
        reviewed_by: reviewedBy,
        status: decision === 'approve' ? 'approved' : 'rejected'
      }).eq('id', id).eq('status', 'pending_cam_approval').select('*').maybeSingle()
      if (result.error) throw failed(result.error)
      return result.data
    }
  }
}
