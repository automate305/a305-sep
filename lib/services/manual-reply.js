// Manual prospect reply from the Outbox thread view. A person must click
// Send. This never runs from a cron. It uses the mailbox that already
// owns the thread and writes the sent body to send_log.
import { replySubject } from './email-render.js'
import { formatMessageId, threadHeaders } from './send-thread.js'
import { createSmtpTransporter, isUsableEnvironmentValue, resolveSmtpPassword } from './smtp.js'

/**
 * @param {object} supabase
 * @param {{
 *   body?: string,
 *   contactId?: string,
 *   createTransport?: Function,
 *   environment?: NodeJS.ProcessEnv,
 *   mailbox?: string,
 *   subject?: string,
 *   threadMessageId?: string | null
 * }} [options]
 */
export async function sendManualReply(supabase, {
  body,
  contactId,
  createTransport = createSmtpTransporter,
  environment = process.env,
  mailbox,
  subject,
  threadMessageId,
} = {}) {
  const text = String(body || '').trim()
  if (!contactId || !mailbox || !text) {
    return { message: 'Choose a contact, mailbox, and reply text.', ok: false }
  }
  if (text.length > 10000) return { message: 'Keep the reply under 10,000 characters.', ok: false }

  const { data: contact, error: contactError } = await supabase
    .from('contacts')
    .select('id,email,unsubscribed,bounced')
    .eq('id', contactId)
    .maybeSingle()
  if (contactError || !contact?.email) return { message: 'That contact is no longer in Outbox.', ok: false }
  if (contact.unsubscribed || contact.bounced) {
    return { message: 'This contact is unsubscribed or bounced. No email was sent.', ok: false }
  }

  const { data: sender, error: senderError } = await supabase
    .from('senders')
    .select('*')
    .eq('email', mailbox)
    .maybeSingle()
  if (senderError || !sender) return { message: 'That mailbox is not configured in Outbox.', ok: false }

  const { password } = resolveSmtpPassword(sender.email, environment)
  if (!isUsableEnvironmentValue(password)) {
    return { message: 'That mailbox has no usable SMTP credential. No email was sent.', ok: false }
  }

  const finalSubject = replySubject(subject)
  const headers = threadHeaders(threadMessageId)
  const transporter = createTransport(sender, environment)
  let sentInfo
  try {
    sentInfo = await transporter.sendMail({
      from: `"${sender.name}" <${sender.email}>`,
      headers,
      replyTo: sender.reply_to || sender.email,
      subject: finalSubject,
      text,
      to: contact.email,
    })
  } catch (error) {
    return { message: error?.message || 'SMTP send failed.', ok: false }
  } finally {
    transporter.close?.()
  }

  const logRow = {
    body: text,
    contact_id: contact.id,
    message_id: formatMessageId(sentInfo?.messageId) || sentInfo?.messageId || null,
    sender_id: sender.id,
    status: 'sent',
    step: 0,
    subject: finalSubject,
  }
  const inserted = await supabase.from('send_log').insert(logRow)
  if (inserted.error && /body|message_id/.test(inserted.error.message || '')) {
    const fallback = { ...logRow }
    if (/body/.test(inserted.error.message || '')) delete fallback.body
    if (/message_id/.test(inserted.error.message || '')) delete fallback.message_id
    await supabase.from('send_log').insert(fallback)
  }

  await supabase
    .from('senders')
    .update({ sends_today: Number(sender.sends_today || 0) + 1 })
    .eq('id', sender.id)

  return { message: `Reply sent to ${contact.email} from ${sender.email}.`, ok: true }
}
