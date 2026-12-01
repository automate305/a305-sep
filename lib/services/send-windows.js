import { effectiveDailyCap } from './send-ramp.js'

// Weekday send windows in America/New_York wall time: 9 AM, 11 AM, and 4 PM.
// vercel.json fires these at 14:00, 16:00, and 21:00 UTC, which match in
// Eastern Standard Time. In daylight time the crons run one hour later.
export const SEND_WINDOW_HOURS_ET = [9, 11, 16]

function easternMinutes(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    hourCycle: 'h23',
    minute: 'numeric',
    timeZone: 'America/New_York'
  }).formatToParts(now)
  const hour = Number(parts.find((part) => part.type === 'hour')?.value) % 24
  const minute = Number(parts.find((part) => part.type === 'minute')?.value) || 0

  return hour * 60 + minute
}

// Before 11 AM ET there are three windows left, from 11 AM until 4 PM two,
// and from 4 PM onward one. A missed morning run therefore shares the day
// across the two remaining windows.
export function runsLeftToday(now = new Date()) {
  const minutes = easternMinutes(now)
  if (minutes < SEND_WINDOW_HOURS_ET[1] * 60) return 3
  if (minutes < SEND_WINDOW_HOURS_ET[2] * 60) return 2
  return 1
}

export function runAllowance(sender, now = new Date()) {
  const dailyLimit = effectiveDailyCap(sender)
  const sendsToday = Number(sender?.sends_today || 0)
  const remaining = Math.max(0, dailyLimit - sendsToday)
  const runsLeft = runsLeftToday(now)
  const perRunCap = remaining === 0 ? 0 : Math.ceil(remaining / runsLeft)

  return {
    dailyLimit,
    perRunCap,
    remaining,
    runLimit: sendsToday + perRunCap,
    runsLeft
  }
}

// Freeze each mailbox's run cap the first time it is seen in this request,
// so later picks that reread sends_today do not recompute a larger cap.
export function createRunLimitBook(now = new Date()) {
  const runLimitByKey = new Map()

  function attach(sender) {
    const key = sender?.id || sender?.email
    if (!key) return sender
    if (!runLimitByKey.has(key)) {
      runLimitByKey.set(key, runAllowance(sender, now).runLimit)
    }
    return { ...sender, run_limit: runLimitByKey.get(key) }
  }

  return attach
}
