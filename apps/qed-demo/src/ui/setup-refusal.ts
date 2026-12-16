/**
 * R17 DELTA-G D-01 (Major): household set-up's refusal for empty fields follows the form as the person fills it. Each field's
 * message and red border go once it is filled, and the message by the button counts and names only what is still empty; once
 * nothing is, nothing is said (pressing "Open the household" then opens it). Any other refusal is kept as it came.
 */
import { missingSetupFields, setupMissingErrors, setupMissingMessage, setupUnreadMessage, type SetupField } from '../../shared/setup-fields.ts'
import { entryFormat, readEntry } from '../lib/money-entry.ts'

/** R17 K-FIX (QA-MONEY F5): what is wrong with a figure that was typed but cannot be read as an amount of the currency. */
export function typedWhy(raw: string, currency: string): string {
  if (/^\s*[-−–]/.test(raw)) return 'It cannot be below zero. Type 0 if there is nothing.'
  const r = readEntry(raw, currency)
  if (r.ok) return 'Enter an amount QED can read.'
  if (r.reason === 'too-many-decimals') { const p = entryFormat(currency).places; return p === 0 ? 'Type a whole number, with no decimals.' : `Type at most ${p} decimal places.` }
  if (r.reason === 'other-currency') return 'That sign is another currency\'s: type the amount in your home currency.'
  return /^[\s\d,.]+$/.test(raw) ? 'That is more than QED takes for one figure.' : 'Type the amount in digits, such as 150000.'
}

export interface SetupRefusal { message: string; fields: Record<string, string> }

export function liveSetupRefusal(error: { code: string; message: string; fields: Record<string, string> } | null, given: Partial<Record<SetupField, unknown>>, fields: readonly SetupField[], typed: Partial<Record<string, string>> = {}, currency = 'INR'): SetupRefusal | null {
  if (!error) return null
  if (error.code !== 'missing_fields') return { message: error.message, fields: error.fields }
  const missing = missingSetupFields(given, fields)
  // R17 K-FIX (QA-MONEY F5): a figure typed but not readable is named as such, apart from an empty one
  const unread = missing.filter((k) => (typed[k] ?? '').trim() !== ''), empty = missing.filter((k) => !unread.includes(k))
  if (!missing.length) return null
  const message = [empty.length ? setupMissingMessage(empty) : '', setupUnreadMessage(unread)].filter(Boolean).join(' ')
  return { message, fields: { ...setupMissingErrors(empty), ...Object.fromEntries(unread.map((k) => [k, typedWhy(typed[k]!, currency)])) } }
}
