// Shared phrases and caps for the LinkedIn intent module.
// Send-like tools refuse to run unless confirm matches exactly.

export const MARK_SENT_CONFIRM = 'mark-linkedin-sent'
export const HANDOFF_CONFIRM = 'handoff-to-outbox'

export const MESSAGE_CHANNELS = ['linkedin_invite', 'linkedin_dm', 'email']
export const MESSAGE_STATUSES = ['draft', 'approved', 'rejected', 'sent']
export const PROSPECT_STATUSES = ['new', 'scored', 'drafted', 'rejected', 'approved', 'handed_off', 'sent']
export const SETTABLE_PROSPECT_STATUSES = ['new', 'scored', 'drafted', 'rejected', 'approved']

export const LIMITS = {
  posts: 3,
  postsToExpand: 2,
  reactionsPerPost: 5,
  commentsPerPost: 5,
  jobs: 12,
  jobsPerGroup: 3,
  jobGroups: 5,
  profiles: 8,
  employees: 8,
  companies: 3,
  funding: 10
}

export const DEFAULT_ACTORS = {
  hiring: 'curious_coder/linkedin-jobs-scraper',
  post_search: 'harvestapi/linkedin-post-search',
  post_reactions: 'harvestapi/linkedin-post-reactions',
  post_comments: 'harvestapi/linkedin-post-comments',
  profile: 'harvestapi/linkedin-profile-scraper',
  employees: 'harvestapi/linkedin-company-employees'
}

export function capped(requested, cap) {
  const number = Number(requested)
  if (!Number.isFinite(number) || number <= 0) return cap
  return Math.min(Math.floor(number), cap)
}
