// Shared campaign-email rendering. Send uses this, and the dashboard uses
// the same merge when a past send_log row has no stored body.
import { buildEmailFooter } from './email-footer.js'

const REQUIRED_PERSONALIZATION = [
  ['personalized_line', '{{personalized_line}}'],
  ['personalized_paragraph', '{{personalized_paragraph}}'],
  ['website_observation', '{{website_observation}}'],
]

function filledText(value) {
  if (value == null) return ''
  return String(value).trim()
}

function personalizationValue(contact, field) {
  if (field === 'personalized_paragraph') {
    return filledText(contact.personalized_paragraph) || filledText(contact.personalized_line)
  }
  return filledText(contact[field])
}

export function mergeTemplate(text, contact, sender) {
  const area = contact.area || contact.city || 'South Florida'
  const personalizedLine = personalizationValue(contact, 'personalized_line')
  const personalizedParagraph = personalizationValue(contact, 'personalized_paragraph')
  const websiteObservation = personalizationValue(contact, 'website_observation')
  return (text || '')
    .replace(/{{first_name}}/g, contact.first_name || 'there')
    .replace(/{{last_name}}/g, contact.last_name || '')
    .replace(/{{practice_name}}/g, contact.practice_name || 'your practice')
    .replace(/{{company}}/g, contact.company || contact.practice_name || 'your company')
    .replace(/{{sender_name}}/g, sender.name)
    .replace(/{{signature}}/g, sender.signature || sender.name)
    .replace(/{{personalized_line}}/g, personalizedLine || '{{personalized_line}}')
    .replace(/{{personalized_paragraph}}/g, personalizedParagraph || '{{personalized_paragraph}}')
    .replace(/{{pain_point}}/g, contact.pain_point || 'scheduling and dispatch')
    .replace(/{{area}}/g, area)
    .replace(/{{website_observation}}/g, websiteObservation || '{{website_observation}}')
}

export function copySafeguardHoldReason({ subject, body, templates = [] } = {}) {
  const merged = `${subject || ''}\n${body || ''}`
  for (const [field, token] of REQUIRED_PERSONALIZATION) {
    const templateUsesField = templates.some((template) => String(template || '').includes(token))
    if (merged.includes(token) && (templateUsesField || templates.length === 0)) {
      return `Missing ${field}`
    }
  }

  const subjectWordCount = String(subject || '').split(/\s+/).filter(Boolean).length
  if (
    /{{[^}]+}}/.test(subject || '') ||
    /{{[^}]+}}/.test(body || '') ||
    String(body || '').includes('—') ||
    subjectWordCount < 3 ||
    subjectWordCount > 4
  ) {
    return 'Template failed copy safeguards'
  }
  return null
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
