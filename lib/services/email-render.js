// Shared campaign-email rendering. Send uses this, and the dashboard uses
// the same merge when a past send_log row has no stored body.
import { buildEmailFooter } from './email-footer.js'

export function mergeTemplate(text, contact, sender) {
  const area = contact.area || contact.city || 'South Florida'
  const fallbackPersonalizedParagraph = contact.campaign === 'aesthetic'
    ? `I came across ${contact.practice_name || 'your practice'} while reviewing local aesthetics teams.`
    : 'I came across your company while looking at HVAC shops in the area.'
  return (text || '')
    .replace(/{{first_name}}/g, contact.first_name || 'there')
    .replace(/{{last_name}}/g, contact.last_name || '')
    .replace(/{{practice_name}}/g, contact.practice_name || 'your practice')
    .replace(/{{company}}/g, contact.company || contact.practice_name || 'your company')
    .replace(/{{sender_name}}/g, sender.name)
    .replace(/{{signature}}/g, sender.signature || sender.name)
    .replace(/{{personalized_line}}/g, contact.personalized_line ||
      'I came across your company while looking at HVAC shops in the area.')
    .replace(/{{personalized_paragraph}}/g, contact.personalized_paragraph ||
      contact.personalized_line ||
      fallbackPersonalizedParagraph)
    .replace(/{{pain_point}}/g, contact.pain_point || 'scheduling and dispatch')
    .replace(/{{area}}/g, area)
    .replace(/{{website_observation}}/g, contact.website_observation ||
      'There are a few quick wins that could help it convert more visitors into booked calls.')
}

export function renderCampaignEmail(templateBody, contact, sender) {
  return `${mergeTemplate(templateBody, contact, sender)}${buildEmailFooter()}`
}

export function resolveSentBody({ storedBody, templateBody, contact, sender }) {
  if (storedBody) return { body: storedBody, reconstructed: false }
  if (!templateBody || !contact || !sender) return { body: null, reconstructed: false }
  return { body: renderCampaignEmail(templateBody, contact, sender), reconstructed: true }
}

export function replySubject(subject) {
  const value = String(subject || '').trim() || 'your note'
  return /^re:/i.test(value) ? value : `Re: ${value}`
}
