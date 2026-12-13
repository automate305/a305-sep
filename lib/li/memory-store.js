import { randomUUID } from 'node:crypto'

import { assembleQueue } from './queue.js'

export function createMemoryStore(seed = {}) {
  const state = {
    events: [],
    icps: [...(seed.icps || [])],
    messages: [...(seed.messages || [])],
    prospects: [...(seed.prospects || [])],
    signals: [...(seed.signals || [])],
    snapshots: [...(seed.snapshots || [])],
    sources: [...(seed.sources || [])]
  }

  return {
    state,
    async addEvent(event) {
      state.events.push({ id: randomUUID(), created_at: new Date().toISOString(), ...event })
    },
    async getIcp(id) {
      return state.icps.find((icp) => icp.id === id) || null
    },
    async getMessage(id) {
      return state.messages.find((message) => message.id === id) || null
    },
    async getProspect(id) {
      return state.prospects.find((prospect) => prospect.id === id) || null
    },
    async insertMessages(rows) {
      const created = rows.map((row) => ({ id: randomUUID(), status: 'draft', created_at: new Date().toISOString(), ...row }))
      state.messages.push(...created)
      return created
    },
    async insertProspects(rows) {
      const created = []
      for (const row of rows) {
        const existing = state.prospects.find((prospect) => prospect.icp_id === row.icp_id && prospect.identity_key === row.identity_key)
        if (existing) continue
        const prospect = { id: randomUUID(), score: null, score_reason: null, status: 'new', created_at: new Date().toISOString(), ...row }
        state.prospects.push(prospect)
        created.push(prospect)
      }
      return created
    },
    async insertSnapshot(row) {
      const snapshot = { id: randomUUID(), captured_at: new Date().toISOString(), ...row }
      state.snapshots.push(snapshot)
      return snapshot
    },
    async latestSnapshot(linkedinUrl) {
      return [...state.snapshots].reverse().find((snapshot) => snapshot.linkedin_url === linkedinUrl) || null
    },
    async listCompanySignals(icpId) {
      return state.signals.filter((signal) => signal.icp_id === icpId && signal.company_linkedin_url && ['funding', 'hiring'].includes(signal.kind))
    },
    async listIcps({ activeOnly = true, clientSlug } = {}) {
      return state.icps
        .filter((icp) => (!activeOnly || icp.active !== false) && (!clientSlug || icp.client_slug === clientSlug))
        .sort((left, right) => (left.priority ?? 100) - (right.priority ?? 100))
    },
    async listMessages(prospectId) {
      return state.messages.filter((message) => message.prospect_id === prospectId)
    },
    async listProfileUrls(icpId) {
      return state.prospects
        .filter((prospect) => prospect.icp_id === icpId && prospect.linkedin_url)
        .map((prospect) => prospect.linkedin_url)
    },
    async listProspects({ icpId, status } = {}) {
      return state.prospects.filter((prospect) => (!icpId || prospect.icp_id === icpId) && (!status || prospect.status === status))
    },
    async listSources(icpId) {
      return state.sources.filter((source) => source.icp_id === icpId)
    },
    async markSourceRun(id, result) {
      const source = state.sources.find((row) => row.id === id)
      if (!source) return
      source.last_run_at = new Date().toISOString()
      source.last_status = result.skipped ? 'skipped' : result.error ? 'error' : 'ok'
      source.last_error = result.reason || result.error || null
    },
    async reviewQueue({ clientSlug } = {}) {
      return assembleQueue({
        clientSlug,
        icps: state.icps,
        messages: state.messages,
        prospects: state.prospects,
        signals: state.signals
      })
    },
    async report() {
      const countBy = (rows, key) => rows.reduce((counts, row) => {
        const value = row[key] || 'unknown'
        counts[value] = (counts[value] || 0) + 1
        return counts
      }, {})
      return {
        icps: state.icps.length,
        messages_by_status: countBy(state.messages, 'status'),
        prospects_by_status: countBy(state.prospects, 'status'),
        signals: state.signals.length
      }
    },
    async signalsForProspect(prospect) {
      return state.signals.find((signal) => signal.id === prospect.source_signal_id) || null
    },
    async updateMessage(id, patch) {
      const message = state.messages.find((row) => row.id === id)
      if (!message) return null
      Object.assign(message, patch, { updated_at: new Date().toISOString() })
      return message
    },
    async updateProspect(id, patch) {
      const prospect = state.prospects.find((row) => row.id === id)
      if (!prospect) return null
      Object.assign(prospect, patch, { updated_at: new Date().toISOString() })
      return prospect
    },
    async upsertSignals(rows) {
      const saved = []
      for (const row of rows) {
        let existing = state.signals.find((signal) => signal.provider === row.provider && signal.kind === row.kind && signal.external_id === row.external_id)
        if (!existing) {
          existing = { id: randomUUID(), ingested_at: new Date().toISOString(), ...row }
          state.signals.push(existing)
        }
        saved.push(existing)
      }
      return saved
    }
  }
}
