// Out-of-office pause and resume. A paused enrollment keeps its
// current_step (the next unsent step), so resuming sends that step and
// never repeats one. todays_queue only lists status 'active', so the
// daily send skips a paused enrollment until it is resumed here.
import { easternDate } from './campaign-launch.js'
import { chunkValues } from '../utils/supabase-in.js'

export const OOO_PAUSE_REASON = 'ooo'

// Pauses the contact's active enrollments, or moves the resume date of an
// existing out-of-office pause. Held steps are left alone so an approval
// is never skipped. Returns the number of enrollments paused.
export async function pauseContactForOoo(supabase, contactId, { now = new Date(), resumeOn }) {
  if (!contactId || !resumeOn) return { paused: 0 }
  const { data, error } = await supabase
    .from('enrollments')
    .select('id,status,next_send_date,pause_reason')
    .eq('contact_id', contactId)
    .in('status', ['active', 'paused'])
  if (error) throw new Error(`Enrollment lookup failed: ${error.message}`)

  const targets = (data || []).filter((row) => row.status === 'active' || row.pause_reason === OOO_PAUSE_REASON)
  for (const row of targets) {
    const nextSend = row.next_send_date && row.next_send_date > resumeOn ? row.next_send_date : resumeOn
    const { error: updateError } = await supabase
      .from('enrollments')
      .update({
        next_send_date: nextSend,
        pause_reason: OOO_PAUSE_REASON,
        paused_at: now.toISOString(),
        resume_on: resumeOn,
        status: 'paused'
      })
      .eq('id', row.id)
      .in('status', ['active', 'paused'])
    if (updateError) throw new Error(`Enrollment pause failed: ${updateError.message}`)
  }
  return { paused: targets.length }
}

// Puts every out-of-office pause whose resume date has arrived (ET) back
// to active. next_send_date was already moved to the resume date or later,
// so the step goes out through the normal send path: suppression check,
// mailbox daily caps and the ramp all still apply.
export async function resumeDueOooEnrollments(supabase, { now = new Date() } = {}) {
  const today = easternDate(now)
  const { data, error } = await supabase
    .from('enrollments')
    .select('id')
    .eq('status', 'paused')
    .eq('pause_reason', OOO_PAUSE_REASON)
    .lte('resume_on', today)
  if (error) return { error: error.message, ok: false, resumed: 0, today }

  const ids = (data || []).map((row) => row.id)
  let resumed = 0
  for (const chunk of chunkValues(ids)) {
    const { error: updateError } = await supabase
      .from('enrollments')
      .update({ pause_reason: null, paused_at: null, resume_on: null, status: 'active' })
      .in('id', chunk)
      .eq('status', 'paused')
      .eq('pause_reason', OOO_PAUSE_REASON)
    if (updateError) return { error: updateError.message, ok: false, resumed, today }
    resumed += chunk.length
  }
  return { ok: true, resumed, today }
}
