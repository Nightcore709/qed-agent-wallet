/**
 * "This was not me" (R17 RISK lane, RR-7.1 and IN-076: a way to mark a transaction as fraud in the app). Said by the person about ONE payment or order of theirs.
 *
 * What it does, all of it reducing what can move (so it needs no more than the emergency stop needs, lead decision O-22):
 *   - everything QED does on its own is paused, with protective selling still running (the same stop as POST /api/stop with keepProtective; never a protective sale held);
 *   - the payment or order is cancelled if it has not been sent yet (its money set aside is free again);
 *   - a case of kind 'fraud-claim' is opened with the payment as evidence, for an operator to see. It is the person's OWN claim, so it is told to them as such.
 * What it does not do: it does not say or imply that any suspicious-activity case exists (that kind is never told), it does not refund anything (a payment already sent
 * is raised as a problem from its record, server/disputes), and it does not change any limit, payee or sign-in.
 */
import { AppError, audit, type Db, newId } from '../core.ts'
import { appendEvidence, openCase } from '../cases/cases.ts'
import { cancelAction, getAction } from '../execute.ts'
import { storeMode } from '../mode.ts'
import { setStop } from '../runner.ts'
import type { Ctx } from '../types.ts'

export interface NotMeResult { ok: true; paused: true; cancelled: boolean; words: string }

export function reportNotMe(ctx: Ctx, userId: string, actionId: unknown, now: number): NotMeResult {
  const { db } = ctx
  if (typeof actionId !== 'string' || !actionId) throw new AppError(400, 'invalid', 'Say which payment or order it was.')
  const a = getAction(db, actionId)
  if (!a || a.user_id !== userId) throw new AppError(404, 'not_found', 'That payment or order was not found.')
  setStop(ctx, userId, 'Paused by you', true)
  let cancelled = false
  const protectiveSale = a.kind === 'order' && (a.params as { protective?: boolean; side?: string }).protective === true && (a.params as { side?: string }).side === 'sell'
  if (!protectiveSale && ['planned', 'held', 'awaiting_approval'].includes(a.state)) { try { cancelAction(ctx, userId, a.id); cancelled = true } catch { /* it moved on while we looked: it is raised as a problem below */ } }
  db.tx(() => {
    const have = db.get<{ id: string }>(`SELECT id FROM risk_not_me WHERE user_id = ? AND subject_kind = 'action' AND subject_id = ?`, userId, a.id)
    if (have) return
    // O-25 (round 3): a paper store keeps no operator-only case about a real person; the person's own claim (risk_not_me) is theirs and is kept either way
    const c = storeMode(db) === 'paper' ? null : openCase(db, { userId, kind: 'fraud-claim', ruleIds: ['not-me'], subject: { kind: 'action', id: a.id }, openedBy: 'person', now })
    if (c) appendEvidence(db, c.id, { kind: 'payment', ref: a.id, summary: { kind: a.kind, state: a.state, origin: a.origin, cancelled } }, now)
    db.run('INSERT INTO risk_not_me (id, user_id, subject_kind, subject_id, said_at, case_id) VALUES (?, ?, ?, ?, ?, ?)', newId('nme', now), userId, 'action', a.id, now, c?.id ?? null)
    audit(db, now, userId, 'owner', 'risk.not-me', a.id, { cancelled })
  })
  const sent = !cancelled && ['submitting', 'working', 'done', 'partial'].includes(a.state)
  return { ok: true, paused: true, cancelled, words: `Everything QED does on its own is paused, and protective selling keeps running. ${cancelled ? 'This payment was cancelled before it was sent, and the money set aside for it is free again.' : sent ? 'This payment has already been sent. Open it and report a problem so it is looked into; a payment that has gone cannot be called back from here.' : 'Nothing more is going out for it.'} Sign-ins and passkeys were not changed: if someone else has your sign-in, end the other sessions under Security and recovery.` }
}
