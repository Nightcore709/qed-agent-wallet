/**
 * The Message port's guard (R17 CUSTODY lane, from docs/legal/messages.md on claude/r17-drafts, draft 0.1 of 10 Dec 2026: NEEDS LEGAL REVIEW). It wraps any `MessagePort` (the email, text
 * and web push adapters) and refuses, BEFORE the provider is called:
 *   1. a `purpose` that is not in the closed list of section 3 (every mode);
 *   2. a channel a purpose does not use (`terms-changed` is email only);
 *   3. in LIVE, an SMS whose purpose is not registered on the operators' ledger (TRAI DLT in India, 10DLC in the US: the owner registers; nothing is registered today, so live SMS is
 *      refused) or whose body is not exactly that purpose's template (variables are the only free parts, each of a fixed shape);
 *   4. a send to an address whose consent record (the RISK lane's) shows STOP: never, for any purpose, any channel; and, on sms and push, a send where there is no consent
 *      record, except the purposes in CONSENT_EXEMPT_PURPOSES. Email in the service stream needs no consent record (section 4.2) but is blocked once withdrawn.
 * NOT VERIFIED (counsel): that a one-time code the person has just asked for (`verify-phone`, `verify-email`) may be sent with no prior consent record; whether a service-stream STOP
 * may stop security codes too (section 3.6 leaves it to counsel: this guard stops them, the safe reading). The consent record's real form is the RISK lane's (4.4); `ConsentLookup`
 * is the one question this guard asks of it.
 */
import { CallFailure, type Keyed } from './ports/common.ts'
import type { MessagePort, MessageReceipt, MessageRecord, MessageRequest } from './ports/message.ts'
import type { MoneyMode } from './mode.ts'

export type ConsentStatus = 'granted' | 'withdrawn' | 'none'
export interface ConsentLookup { status(to: string, channel: MessageRequest['channel'], stream: 'service'): ConsentStatus }

const T = {
  'verify-phone': 'QED: Confirm this phone number for your QED account. Valid {mins} minutes. Do not share this code. Code: {code}',
  'verify-email': 'Confirm your email for QED. Use this code, or open the link below. Valid {mins} minutes. Do not share it. Code: {code}',
  'recovery-contact-code': 'QED: {first_name} is recovering their QED account and asked for your code. Only give it to them if you spoke to them yourself. Do not share it with anyone else. Code: {code}',
  'approval-code': 'QED: Approve payment of {currency} {amount} to {merchant} from account ending {last4}. Valid {mins} minutes. Do not share this code. Code: {code}',
  'new-device-sign-in': 'QED: New sign-in to your account on {device} at {time}. If this was not you, open {domain}/security now.',
  'passkey-added': 'QED: A passkey was added to your account ({device}, {time}). If this was not you, open {domain}/security now.',
  'passkey-removed': 'QED: A passkey was removed from your account ({time}). If this was not you, open {domain}/security now.',
  'recovery-started': 'QED: Someone started recovering your account at {time}. It completes after {wait}. If this was not you, open {domain}/security to stop it.',
  'sign-in-failed-limit': 'QED: Sign-in to your account was locked after repeated failed tries at {time}. If this was not you, open {domain}/security.',
  'payment-made': 'QED: {currency} {amount} paid to {merchant} on {date}. Receipt: {domain}/activity',
  'payment-refused': 'QED: A payment of {currency} {amount} to {merchant} was not made: {reason}. Details: {domain}/activity',
  'payment-held': 'QED: A payment of {currency} {amount} to {merchant} is on hold until {time}: {reason}. You can cancel it at {domain}/activity',
  'instruction-ran': 'QED: Your instruction "{name}" ran on {date}. Details: {domain}/activity',
  'instruction-refused': 'QED: Your instruction "{name}" did not run: {reason}. Details: {domain}/activity',
  'floor-warning': 'QED: This would take you below your floor. Nothing was done. Details: {domain}/safeguards',
  'bill-due': 'QED: {name} of {currency} {amount} is due on {date}.',
  'contact-changed': 'QED: The phone number or email on your QED account was changed at {time}. Payments wait {hours} hours after a change. If this was not you, open {domain}/security.',
  'deletion-requested': 'QED: You asked to delete your QED account at {time}. It will be deleted on {date}. You can cancel before then at {domain}/your-data',
  'deletion-cancelled': 'QED: Deleting your QED account was cancelled at {time}.',
} as const
/** The closed list: section 3's purpose names (and 3.4's, 3.5's section names), plus `terms-changed`, which is email only and has no SMS template. */
export const PURPOSES: ReadonlySet<string> = new Set([...Object.keys(T), 'terms-changed'])
/** The one-time codes a person has just asked for: sent with no prior consent record (NOT VERIFIED as legally exempt: counsel). STOP still wins. */
export const CONSENT_EXEMPT_PURPOSES: ReadonlySet<string> = new Set(['verify-phone', 'verify-email'])

/** What each variable may be: a run of digits of a length, or (any other name) one to 120 characters on one line. */
const SHAPE: Readonly<Record<string, { digits: boolean; min: number; max: number }>> = {
  code: { digits: true, min: 4, max: 10 }, mins: { digits: true, min: 1, max: 3 }, last4: { digits: true, min: 4, max: 4 }, hours: { digits: true, min: 1, max: 3 },
}
const FREE = { digits: false, min: 1, max: 120 } as const
type Piece = { literal: string } | { name: string }
/** A template as pieces: the literal text between `{name}` markers. Plain string work, no pattern built from text. */
const piecesOf = (t: string): Piece[] => t.split(/(\{[a-z_0-9]+\})/).filter((p) => p !== '').map((p) => (p.startsWith('{') && p.endsWith('}') ? { name: p.slice(1, -1) } : { literal: p }))
const isDigits = (s: string): boolean => { for (const c of s) if (c < '0' || c > '9') return false; return true }
/** True when the body is exactly the template with each variable filled in its own shape (the whole body, never a part). */
function matches(pieces: readonly Piece[], body: string, k = 0, at = 0): boolean {
  const p = pieces[k]
  if (p === undefined) return at === body.length
  if ('literal' in p) return body.startsWith(p.literal, at) && matches(pieces, body, k + 1, at + p.literal.length)
  const shape = SHAPE[p.name] ?? FREE
  for (let n = shape.min; n <= shape.max && at + n <= body.length; n++) {
    const part = body.slice(at, at + n)
    if (shape.digits ? !isDigits(part) : part.includes('\n')) break // a longer run only contains this one
    if (matches(pieces, body, k + 1, at + n)) return true
  }
  return false
}
const TEMPLATES = new Map<string, Piece[]>(Object.entries(T).map(([k, v]) => [k, piecesOf(v)]))

const refuse = (code: string, message: string): CallFailure => new CallFailure('refused', message, { code })

export function guardMessages(inner: MessagePort, o: { mode: MoneyMode; consent: ConsentLookup; registeredPurposes: ReadonlySet<string> }): MessagePort {
  return {
    lookup: (r: string): Promise<MessageRecord | null> => inner.lookup(r),
    async send(req: Keyed<MessageRequest>): Promise<MessageReceipt> {
      if (!PURPOSES.has(req.purpose)) throw refuse('unknown_purpose', 'This message has no purpose QED sends for: nothing was sent.')
      if (req.purpose === 'terms-changed' && req.channel !== 'email') throw refuse('wrong_channel', 'This notice goes by email only.')
      if (o.mode === 'live' && req.channel === 'sms') {
        if (!o.registeredPurposes.has(req.purpose)) throw refuse('not_registered', 'Live texts are sent only for purposes registered with the sender\'s header and template ids: this one is not.')
        if (!matches(TEMPLATES.get(req.purpose) ?? [{ literal: '\0' }], req.body)) throw refuse('template_mismatch', 'The text is not the registered template for its purpose.')
      }
      const status = o.consent.status(req.to, req.channel, 'service')
      if (status === 'withdrawn') throw refuse('consent_withdrawn', 'This address asked to stop: nothing was sent.')
      if (status === 'none' && req.channel !== 'email' && !CONSENT_EXEMPT_PURPOSES.has(req.purpose)) throw refuse('no_consent', 'There is no consent on record for this address: nothing was sent.')
      return inner.send(req)
    },
  }
}
