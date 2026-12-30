import { CLAIMS_CAMPAIGN } from './constants.js'

export function createMemoryStore(seed = {}) {
  const state = {
    items: [...(seed.items || [])],
    pack: seed.pack || null,
    packMeta: seed.packMeta || null
  }

  return {
    state,
    async getPack(campaign = CLAIMS_CAMPAIGN) {
      if (!state.pack || (state.packMeta && state.packMeta.campaign !== campaign)) return null
      return {
        campaign,
        imported_at: state.packMeta?.imported_at || null,
        imported_by: state.packMeta?.imported_by || null,
        pack: state.pack,
        version: state.pack.version
      }
    },
    async savePack({ campaign = CLAIMS_CAMPAIGN, importedBy, pack }) {
      state.pack = pack
      state.packMeta = {
        campaign,
        imported_at: new Date().toISOString(),
        imported_by: importedBy,
        version: pack.version
      }
      return state.packMeta
    },
    async listItems(campaign = CLAIMS_CAMPAIGN) {
      return state.items.filter((item) => item.campaign === campaign)
    },
    async getItem(id) {
      return state.items.find((item) => item.id === id) || null
    },
    async upsertImportedItems(items) {
      for (const item of items) {
        const index = state.items.findIndex((row) => row.id === item.id)
        if (index === -1) {
          state.items.push(item)
          continue
        }
        const current = state.items[index]
        if (current.status !== 'pending_cam_approval') continue
        state.items[index] = { ...current, ...item, status: current.status }
      }
      return state.items
    },
    async insertAskedAnswer(item) {
      state.items.push(item)
      return item
    },
    async reviewItem({ decision, id, reviewedBy }) {
      const item = state.items.find((row) => row.id === id)
      if (!item) return null
      if (item.status !== 'pending_cam_approval') return item
      item.status = decision === 'approve' ? 'approved' : 'rejected'
      item.reviewed_by = reviewedBy
      item.reviewed_at = new Date().toISOString()
      return item
    }
  }
}
