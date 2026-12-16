/**
 * The monitoring rules (R17 RISK lane, RR-7.1): velocity (count and amount in a period), a contact change and the takeover signals together (a new payee, a new device, a contact change,
 * a place the browser reports), read from FACTS and the risk table, and nothing else. A pure function: no clock, no database, no household. Where the facts come from is
 * server/risk/signals.ts; what an outcome does is server/risk/assess.ts.
 *
 * Three outcomes, never silent (the caller records them where they may be kept, and names the rules that fired):
 *   allow     no rule fired
 *   operator  the payment waits for an operator (the OPS console, four eyes); with no console, or in a paper store, it is refused at once instead (assess.ts)
 *   refuse    the payment is not made
 * The outcome of a payment is the strictest of the rules that fired.
 *
 * ROUND 2 (review M3). There is NO step-up tier: every owner payment already needs a passkey (server/approval-proof.ts), so asking again added nothing. A new device, a new payee and a new
 * place no longer ask for a signature by themselves; they count as TAKEOVER SIGNALS, and two of them together with a payment of size hold it for an operator. The "new place" signal is NOT BUILT
 * until the interface sends the device's time zone (no caller does, so it never fires).
 *
 * Never looser: a rule only holds or refuses more than QED did before. A purchase's payment (origin 'commerce') was authorised ahead by a signature, so the takeover-signal
 * rules (about who is at the keyboard) do not apply to it; the velocity rules do. A standing instruction's payment (origin 'program', a bill) meets neither (O-32): see `evaluate`.
 */
import type { Currency } from '../../shared/currency.ts'
import { RISK_COUNTS, riskRow, type RiskRow } from './table.ts'

export { riskRow, type RiskRow }
export type Outcome = 'allow' | 'operator' | 'refuse'
export const OUTCOME_ORDER: readonly Outcome[] = ['allow', 'operator', 'refuse']

export interface Facts {
  currency: Currency
  /** This payment's amount with its charge, in the home currency's smallest units. */
  amount: bigint
  origin: 'owner' | 'program' | 'commerce'
  /** The payee was added in the last 24 hours. */
  payeeNew: boolean
  /** Payments to third parties already asked for (not ended unsent) in the last hour and in the last 24 hours, and their sum, not counting this one. */
  paymentsLastHour: number
  paymentsLastDay: number
  sumLastDay: bigint
  /** The session that approved it is on a device first seen in the last 72 hours, and the person had another device before it. */
  newDevice: boolean
  /** An email or phone was changed, or the password changed or a recovery completed, in the last 12 hours. */
  contactChanged: boolean
  /** NOT BUILT: the browser reports a time zone it has not reported in 30 days (no caller sends one yet). */
  locationChanged: boolean
}

export interface Fired { id: string; outcome: Exclude<Outcome, 'allow'>; /** For operators and the record, never for the household. */ why: string }
export interface Evaluation { outcome: Outcome; fired: Fired[] }

const worse = (a: Outcome, b: Outcome): Outcome => (OUTCOME_ORDER.indexOf(b) > OUTCOME_ORDER.indexOf(a) ? b : a)

export function evaluate(f: Facts): Evaluation {
  const fired: Fired[] = []
  if (f.amount <= 0n) return { outcome: 'allow', fired }
  const row = riskRow(f.currency)
  const fire = (id: string, outcome: Fired['outcome'], why: string): void => { fired.push({ id, outcome, why }) }
  const owner = f.origin === 'owner'
  const sumWith = f.sumLastDay + f.amount
  const countDay = f.paymentsLastDay + 1

  if (owner && f.contactChanged && f.amount >= BigInt(row.contactLarge)) fire('contact-change-large', 'operator', `a contact or sign-in change in the last 12 hours, at or over ${row.contactLarge}`)
  const signals = [f.payeeNew, f.newDevice, f.contactChanged, f.locationChanged].filter(Boolean).length
  if (owner && signals >= 2 && f.amount >= BigInt(row.comboOperator)) fire('signals-together', 'operator', `${signals} takeover signals together, at or over ${row.comboOperator}`)

  // O-32 (round 3): a payment made by a signed standing instruction (origin 'program', a bill) is never held or refused by the count or amount tier: the household's passkey approved it in advance
  if (f.origin === 'program') return { outcome: 'allow', fired }
  if (countDay > RISK_COUNTS.perDayRefuse) fire('velocity-day-count', 'refuse', `${countDay} payments in 24 hours`)
  else if (countDay > RISK_COUNTS.perDayOperator) fire('velocity-day-count', 'operator', `${countDay} payments in 24 hours`)
  if (sumWith >= BigInt(row.sumRefuse)) fire('velocity-day-sum', 'refuse', `${sumWith} smallest units of ${f.currency} in 24 hours`)
  else if (sumWith >= BigInt(row.sumOperator)) fire('velocity-day-sum', 'operator', `${sumWith} in 24 hours`)

  return { outcome: fired.reduce<Outcome>((o, r) => worse(o, r.outcome), 'allow'), fired }
}
