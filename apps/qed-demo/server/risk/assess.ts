/**
 * The payment monitoring hook (R17 RISK lane, RR-7.1): what `decide()` (server/policy.ts) asks of this lane, and what the planning step writes down.
 *
 *   riskChecks   READ ONLY: the checks to add to a payment's decision. It adds nothing when no rule fired.
 *   recordRisk   WRITES, in the planning step only. In a SANDBOX or LIVE store: the session's device, one append-only assessment row, and a case at the operator and refuse tiers. In a PAPER store
 *                (today's production, real people's data, no partner and no legal purpose for a suspicion record): NOTHING is kept (review B2). The rules still answer, and the neutral check on the payment's
 *                own record (which goes with the household when it is erased) is all there is.
 *
 * ONE NEUTRAL NAME AND ONE FIXED SENTENCE (review B1). A debit hold, an operator hold and a refusal are all the check `payment-check` with the sentence PAYMENT_CHECK_WORDS. Whatever a household can read
 * (the decision on a payment, its receipt, its notice, its record) shows that and nothing of why. The operator tier is told apart from the refusal by `wantsOperatorHold`, which no household reads.
 *
 * THE OPERATOR TIER (review M1, B2). It exists only where two operators can answer: a console is connected (four eyes) AND the store is not paper. Anywhere else an operator outcome REFUSES AT ONCE, with
 * the same sentence; a payment is never held for seven days only to be cancelled.
 *
 * ROUND 2 (M3): no step-up tier (every owner payment already needs a passkey). The "new place" signal is NOT BUILT until the interface sends the device's time zone.
 */
import { type Db, j, newId } from '../core.ts'
import { openCase, appendEvidence } from '../cases/cases.ts'
import { DEBIT_HOLD_WORDS, refusesDebit } from '../cases/debit-hold.ts'
import { fourEyesAvailable } from '../cases/four-eyes.ts'
import { storeMode } from '../mode.ts'
import { isThirdParty } from '../new-payee.ts'
import type { ActionRow, Check, PaymentParams } from '../types.ts'
import { deviceOfSession, isNewDevice, observeSession, placeChanged } from './devices.ts'
import { evaluate, type Evaluation } from './rules.ts'
import { factsFor, isMonitored } from './signals.ts'
import { RISK_TABLE_SHA256, RISK_TABLE_VERSION } from './table.ts'

/** The only name a household ever reads for any of the three outcomes. */
export const PAYMENT_CHECK_NAME = 'payment-check'
/** The only sentence a household ever reads for any of the three outcomes. */
export const PAYMENT_CHECK_WORDS = DEBIT_HOLD_WORDS

let forced: boolean | null = null
/** Test seam only: open (true) or close (false) the operator tier whatever the console and the store say; null returns to the rule. */
export const __forceOperatorTier = (v: boolean | null): void => { forced = v }
/** Whether an operator can answer a hold here: a console is connected and the store keeps cases (not paper). */
export const operatorTierOpen = (db: Db): boolean => forced ?? (fourEyesAvailable() && storeMode(db) !== 'paper')

/** The evaluation of a payment now, or null for a payment the rules do not look at. */
export function evaluatePayment(db: Db, a: ActionRow, now: number): Evaluation | null {
  if (a.kind !== 'payment') return null
  const p = a.params as PaymentParams
  return isMonitored(p) ? evaluate(factsFor(db, a, p, now)) : null
}

/** The checks to add to a payment's decision. Read only. */
export function riskChecks(db: Db, a: ActionRow, now: number): Check[] {
  if (a.kind !== 'payment') return []
  const p = a.params as PaymentParams
  // a debit hold refuses outward movement to anyone else, for every purpose except a set-aside into the household's own goal
  if (isThirdParty(p.payeeHandle) && p.purpose !== 'goal' && refusesDebit(db, a.user_id)) return [{ name: PAYMENT_CHECK_NAME, ok: false, detail: PAYMENT_CHECK_WORDS }]
  const ev = evaluatePayment(db, a, now)
  if (!ev || ev.outcome === 'allow') return []
  if (ev.outcome === 'operator' && operatorTierOpen(db) && typeof a.result.heldReleasedAt === 'number') return [] // two operators released it
  return [{ name: PAYMENT_CHECK_NAME, ok: false, detail: PAYMENT_CHECK_WORDS }]
}

/** Whether the failing check of this payment is one an operator may answer: the tier is open, no debit hold is on, and it has not been released. */
export function wantsOperatorHold(db: Db, a: ActionRow, now: number): boolean {
  if (a.kind !== 'payment' || typeof a.result.heldReleasedAt === 'number' || !operatorTierOpen(db)) return false
  const p = a.params as PaymentParams
  if (isThirdParty(p.payeeHandle) && p.purpose !== 'goal' && refusesDebit(db, a.user_id)) return false
  return evaluatePayment(db, a, now)?.outcome === 'operator'
}

/** Write what the rules saw at planning (sandbox and live only). Idempotent for one payment and outcome. Returns the evaluation either way. */
export function recordRisk(db: Db, a: ActionRow, now: number): Evaluation | null {
  if (a.kind !== 'payment') return null
  const p = a.params as PaymentParams
  if (!isMonitored(p)) return null
  if (storeMode(db) === 'paper') return evaluate(factsFor(db, a, p, now)) // review B2: no record about a real person in paper
  if (a.approval_id) {
    const sh = db.get<{ session_hash: string | null }>('SELECT session_hash FROM approvals WHERE id = ?', a.approval_id)?.session_hash
    if (sh) observeSession(db, sh, now)
  }
  const facts = factsFor(db, a, p, now)
  const ev = evaluate(facts)
  return db.tx(() => {
    const ins = db.run(`INSERT INTO risk_assessments (id, user_id, subject_kind, subject_id, table_version, table_sha256, currency, outcome, fired_json, facts_json, created_at) VALUES (?, ?, 'payment', ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      newId('rsk', now), a.user_id, a.id, RISK_TABLE_VERSION, RISK_TABLE_SHA256, facts.currency, ev.outcome, j(ev.fired.map((f) => f.id)),
      j({ amount: facts.amount.toString(), sumLastDay: facts.sumLastDay.toString(), paymentsLastDay: facts.paymentsLastDay, payeeNew: facts.payeeNew, newDevice: facts.newDevice, contactChanged: facts.contactChanged, origin: facts.origin }), now)
    if (ins.changes > 0 && ev.outcome !== 'allow') {
      const c = openCase(db, { userId: a.user_id, kind: 'suspicion', ruleIds: ev.fired.map((f) => f.id), subject: { kind: 'payment', id: a.id }, openedBy: 'rule', now })
      const row = db.get<{ id: string }>(`SELECT id FROM risk_assessments WHERE subject_kind = 'payment' AND subject_id = ? AND outcome = ?`, a.id, ev.outcome)!
      appendEvidence(db, c.id, { kind: 'assessment', ref: row.id, summary: { outcome: ev.outcome, rules: ev.fired.map((f) => f.id), currency: facts.currency, amount: facts.amount.toString(), table: RISK_TABLE_VERSION } }, now)
      appendEvidence(db, c.id, { kind: 'payment', ref: a.id, summary: { purpose: p.purpose, origin: a.origin } }, now)
    }
    return ev
  })
}

/**
 * What a payment about to be prepared would meet, for the approval sheet (the hook for server/owner.ts previewAction; the interface queue has it): the household is told BEFORE it signs.
 * An operator outcome reads as a refusal where no operator can answer. Nothing is written.
 */
export function previewRisk(db: Db, userId: string, p: PaymentParams, now: number, sessionHash: string | null = null): { outcome: Evaluation['outcome']; words: string | null } | null {
  if (!isMonitored(p)) return null
  const row = { id: 'preview', user_id: userId, origin: 'owner', approval_id: null, kind: 'payment', params: p, result: {}, created_at: now } as unknown as ActionRow
  const facts = factsFor(db, row, p, now)
  if (sessionHash) { const d = deviceOfSession(db, sessionHash); facts.newDevice = isNewDevice(d, now); facts.locationChanged = placeChanged(db, d, now) }
  const ev = evaluate(facts)
  const outcome = ev.outcome === 'operator' && !operatorTierOpen(db) ? 'refuse' : ev.outcome
  return { outcome, words: outcome === 'allow' ? null : PAYMENT_CHECK_WORDS }
}
