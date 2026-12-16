/**
 * Where the monitoring rules' facts come from (R17 RISK lane, RR-7.1): the household's own recorded payments, its payee, its devices and its contact
 * history. Read only: nothing here writes, so `decide()` may call it as often as it is called.
 */
import { type Db, parse } from '../core.ts'
import { householdHome } from '../home-currency.ts'
import { isThirdParty, payeeByHandle } from '../new-payee.ts'
import type { ActionRow, PaymentParams } from '../types.ts'
import { deviceOfSession, isNewDevice, placeChanged } from './devices.ts'
import type { Facts } from './rules.ts'
import { RISK_WINDOWS } from './table.ts'

const big = (s: string | undefined | null): bigint => BigInt(s ?? '0')
/** Payments that ended without money leaving do not count (the same list as server/new-payee.ts). */
const ENDED = `('failed', 'cancelled', 'expired', 'blocked', 'rejected')`
/** The purposes the monitoring rules look at: money to someone else. A set-aside into the household's own goal, a loan prepayment and a deposit are not. */
export const MONITORED_PURPOSES: ReadonlySet<string> = new Set(['spend', 'bill', 'card'])

/** Whether a payment is one the rules look at: to a third party, for one of the monitored purposes. */
export const isMonitored = (p: PaymentParams): boolean => isThirdParty(p.payeeHandle) && MONITORED_PURPOSES.has(p.purpose)

/** The person whose sign-in and contact history counts: who signed the approval, or the household's own person. */
function personOf(db: Db, a: ActionRow): string {
  if (!a.approval_id) return a.user_id
  return db.get<{ approver_id: string | null }>('SELECT approver_id FROM approvals WHERE id = ?', a.approval_id)?.approver_id ?? a.user_id
}

/** Security-event kinds that mean sign-in or contact details changed. */
// a passkey added is not here: a new passkey already cannot approve for its first 24 hours (server/passkeys.ts COOL_OFF_MS), so asking again would hold the same thing twice
const CONTACT_EVENTS = ['password-changed', 'password-removed', 'recovery-completed', 'email-removed', 'phone-removed']

export function contactChangedRecently(db: Db, personId: string, now: number): boolean {
  const since = now - RISK_WINDOWS.contactChangeMs
  const ev = db.get<{ n: number }>(`SELECT COUNT(*) n FROM security_events WHERE person_id = ? AND ts >= ? AND kind IN (${CONTACT_EVENTS.map(() => '?').join(',')})`, personId, since, ...CONTACT_EVENTS)?.n ?? 0
  if (ev > 0) return true
  // an email or phone added when the person already had one of that kind: a change (the first one at sign-up is not)
  return (db.get<{ n: number }>(`SELECT COUNT(*) n FROM contact_points c WHERE c.person_id = ? AND c.created_at >= ? AND EXISTS (SELECT 1 FROM contact_points o WHERE o.person_id = c.person_id AND o.kind = c.kind AND o.id <> c.id AND o.created_at < c.created_at)`, personId, since)?.n ?? 0) > 0
}

export function factsFor(db: Db, a: ActionRow, p: PaymentParams, now: number): Facts {
  const currency = householdHome(db, a.user_id)
  const amount = big(p.amount) + big(p.charge)
  const payee = payeeByHandle(db, a.user_id, p.payeeHandle)
  const payeeNew = !!payee && now - payee.createdAt < RISK_WINDOWS.newPayeeMs
  // what the household has already asked to send in the last 24 hours: third-party spend, bill and card payments not ended unsent, not this one
  const recent = db.all<{ params_json: string; created_at: number }>(`SELECT params_json, created_at FROM actions WHERE user_id = ? AND kind = 'payment' AND id <> ? AND state NOT IN ${ENDED} AND created_at >= ? AND created_at <= ?`, a.user_id, a.id, now - RISK_WINDOWS.dayMs, now)
  let day = 0, hour = 0, sum = 0n
  for (const r of recent) {
    const q = parse<PaymentParams>(r.params_json, {} as PaymentParams)
    if (!q.payeeHandle || !isMonitored(q)) continue
    day++; sum += big(q.amount) + big(q.charge)
    if (r.created_at >= now - RISK_WINDOWS.hourMs) hour++
  }
  const sessionHash = a.approval_id ? db.get<{ session_hash: string | null }>('SELECT session_hash FROM approvals WHERE id = ?', a.approval_id)?.session_hash ?? null : null
  const device = deviceOfSession(db, sessionHash)
  return {
    currency, amount, origin: a.origin, payeeNew, paymentsLastHour: hour, paymentsLastDay: day, sumLastDay: sum,
    newDevice: a.origin === 'owner' && isNewDevice(device, now),
    contactChanged: a.origin === 'owner' && contactChangedRecently(db, personOf(db, a), now),
    locationChanged: a.origin === 'owner' && placeChanged(db, device, now),
  }
}
