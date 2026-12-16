/**
 * A payment that waits for an operator (R17 RISK lane, RR-7.1 outcome "hold for an operator"). The money is set aside (an ordinary hold on the bank account,
 * exactly as a payment waiting for its new-payee time), the approval is spent, the household is told in the same neutral words whatever fired, and nothing is
 * sent until two operators release it (four eyes). One operator may DECLINE it alone: declining only reduces what can move (lead decision O-22). Left alone for
 * seven days it is cancelled, with nothing sent and the money free again.
 *
 * These functions are the "named hook" of server/execute.ts: execute.ts calls `holdForOperator` where it holds a repeat payment, and `operatorWaiting` where it
 * releases a held one; the state changes go through execute.ts's own `save`, so the action's record, events and receipt are written as for any other.
 */
import { AppError, audit } from '../core.ts'
import { type FourEyesProof, requireFourEyes } from '../cases/four-eyes.ts'
import { appendEvidence } from '../cases/cases.ts'
import { getAction, notice, resolveNotices, save } from '../execute.ts'
import { placeHold, releaseHold } from '../ledger.ts'
import { homeMoneyExact } from '../../shared/home-money.ts'
import type { ActionRow, Ctx, Decision, PaymentParams } from '../types.ts'
import { PAYMENT_CHECK_WORDS } from './assess.ts'

export const OPERATOR_HOLD_MS = 7 * 24 * 3_600_000
const big = (s: string | undefined | null): bigint => BigInt(s ?? '0')

/** Put a payment into the wait: the money set aside, the approval spent, the person told. Mirrors a repeat payment's wait (execute.ts holdRepeat). */
export function holdForOperator(ctx: Ctx, a: ActionRow, d: Decision): ActionRow {
  const { db } = ctx
  const now = ctx.clock.now()
  const p = a.params as PaymentParams
  const total = big(p.amount) + big(p.charge)
  return db.tx(() => {
    const current = getAction(db, a.id)!
    if (current.state !== a.state) return current
    placeHold(db, a.user_id, 'bank', total, `Payment to ${p.payeeName}, waiting for a check`, `act:${a.id}`, now)
    if (a.approval_id) db.run('UPDATE approvals SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL', now, a.approval_id)
    const waiting: Decision = { ...d, checks: d.checks.map((c) => (c.name === 'new-payee-wait' ? { ...c, ok: true } : c)) }
    const s = save(ctx, a, { state: 'held', policy: waiting, time: 'held', result: { heldFor: { since: now, expiresAt: now + OPERATOR_HOLD_MS } } })
    notice(db, a.user_id, { level: 'info', kind: 'payment-held', title: `${homeMoneyExact(total)} to ${p.payeeName} is waiting`, body: PAYMENT_CHECK_WORDS, subject: a.id, dedupe: `held:${a.id}` }, now)
    audit(db, now, a.user_id, 'engine', 'action.held', a.id, { awaitingCheck: true })
    return s
  })
}

/**
 * For execute.ts `release()`: a payment waiting for an operator is NOT released by time. Returns the action to hand back (still waiting, or cancelled at seven
 * days), or null when it is not waiting for an operator (or an operator has released it) and the ordinary release goes on.
 */
export function operatorWaiting(ctx: Ctx, a: ActionRow): ActionRow | null {
  const w = a.result.heldFor as { expiresAt: number } | undefined
  if (!w || typeof a.result.heldReleasedAt === 'number') return null
  const now = ctx.clock.now()
  if (now < w.expiresAt) return a
  return ctx.db.tx(() => {
    releaseHold(ctx.db, a.user_id, `act:${a.id}`, now)
    const closed = save(ctx, a, { state: 'cancelled', error: 'It was not cleared in time, so it was not sent. Nothing left your bank for it, and the money set aside for it is free again.', time: 'finished' })
    ctx.db.run(`UPDATE actions SET recon_state = 'not_applicable' WHERE id = ?`, a.id)
    resolveNotices(ctx.db, a.user_id, `held:${a.id}`, now)
    audit(ctx.db, now, a.user_id, 'engine', 'action.cancel', a.id, { operatorHoldExpired: true })
    return closed
  })
}

/** Read INSIDE the write transaction, as it is now: a payment the household cancelled since the operators looked is no longer waiting, and nothing here revives it (review M5). */
const waitingAction = (ctx: Ctx, id: string): ActionRow => {
  const a = getAction(ctx.db, id)
  if (!a) throw new AppError(404, 'not_found', 'No such payment.')
  if (a.state !== 'held' || !a.result.heldFor) throw new AppError(409, 'not_waiting', 'That payment is not waiting for an operator.')
  return a
}
const caseOf = (ctx: Ctx, a: ActionRow): string | undefined => ctx.db.get<{ id: string }>(`SELECT id FROM cases WHERE user_id = ? AND subject_kind = 'payment' AND subject_id = ? AND kind = 'suspicion'`, a.user_id, a.id)?.id

/** Release it: two different operators over the hash of exactly this release. The engine sends it at its next step, deciding it again first. The operators are written in the case, never in the payment's record. */
export function releasePayment(ctx: Ctx, actionId: string, proof: FourEyesProof): ActionRow {
  return ctx.db.tx(() => {
    const a = waitingAction(ctx, actionId)
    const by = requireFourEyes(proof, 'payment.release', actionId, a.user_id, ctx.db)
    const now = ctx.clock.now()
    const s = save(ctx, a, { result: { heldReleasedAt: now } })
    const c = caseOf(ctx, a)
    if (c) appendEvidence(ctx.db, c, { kind: 'note', ref: actionId, summary: { released: true, by } }, now)
    audit(ctx.db, now, null, 'system', 'payment.operator-release', actionId, { by })
    return s
  })
}

/** Decline it: one operator is enough, because it only reduces what can move. Nothing is sent and the money is free again. */
export function declinePayment(ctx: Ctx, actionId: string, operatorId: string): ActionRow {
  return ctx.db.tx(() => {
    const a = waitingAction(ctx, actionId)
    if (!operatorId || operatorId === a.user_id) throw new AppError(403, 'not_allowed', 'An operator cannot act on their own household.')
    const now = ctx.clock.now()
    releaseHold(ctx.db, a.user_id, `act:${a.id}`, now)
    const s = save(ctx, a, { state: 'cancelled', error: 'It was not sent. Nothing left your bank for it, and the money set aside for it is free again.', time: 'finished' })
    ctx.db.run(`UPDATE actions SET recon_state = 'not_applicable' WHERE id = ?`, a.id)
    resolveNotices(ctx.db, a.user_id, `held:${a.id}`, now)
    const c = caseOf(ctx, a)
    if (c) appendEvidence(ctx.db, c, { kind: 'note', ref: actionId, summary: { declined: true, by: operatorId } }, now)
    audit(ctx.db, now, null, 'system', 'payment.operator-decline', actionId, { by: operatorId })
    return s
  })
}
