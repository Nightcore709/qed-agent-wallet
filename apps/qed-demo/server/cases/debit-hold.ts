/**
 * The debit hold (R17 RISK lane, RR-7.5): a state of a household that refuses OUTWARD movement to anyone else and nothing more. It is the state the RBI's KYC
 * Directions call a "Debit Hold" on a suspected mule account (research row IN-077, RBI Commercial Banks KYC Directions 2025 as updated 27 Nov 2026, paragraphs
 * 5(2)(via), 5(2)(viia), 50(1A); read by the compliance lane on 10 Dec 2026; the conditions for placing and lifting one were NOT VERIFIED there; "needs legal
 * review", LQ-03). The bank decides and lifts a hold; QED mirrors it and may place its own on a rule, as a precaution.
 *
 *   - Debits only. Credits still land. The household's own movements between its own accounts, a protective sale, the floor and the emergency stop are not
 *     outward movement to someone else and are never held (`refusesDebit` is asked only by the paths that pay someone outside the household).
 *   - A ledger state, not a flag (ADR-2): a row that says who placed it and why, which can never be edited, and which ends only by a row written under
 *     four eyes (two different operators, server/cases/four-eyes.ts). One active hold per household (a unique index).
 *   - Placing one only reduces what can move, so it needs no more than the emergency stop needs (lead decision O-22): the rule places it alone, and an operator
 *     places it alone. Releasing one does not reduce, and needs two.
 *   - ONE sentence for the household, whatever the reason or the source (NO TIPPING OFF): `DEBIT_HOLD_WORDS`. A test walks every household-facing text.
 *   - Records of a hold are kept five years (the same Directions): the table has no delete.
 */
import { AppError, audit, type Db, j, newId } from '../core.ts'
import { appendEvidence } from './cases.ts'
import { type FourEyesProof, requireFourEyes } from './four-eyes.ts'

/** The one sentence a household reads for a debit hold, an operator hold and a refusal, from every source (review B1). It names no reason and says nothing of suspicion, a case or a report. */
export const DEBIT_HOLD_WORDS = 'This payment cannot be sent right now. Nothing has left your bank for it, and money coming in is not affected. If it is waiting, you can cancel it. Write to support.'

export interface DebitHoldRow { id: string; user_id: string; placed_at: number; placed_by: string; source: 'rule' | 'partner' | 'operator'; reason_code: string; case_id: string | null; partner_ref: string | null; released_at: number | null; released_by_json: string | null }

export const activeHold = (db: Db, userId: string): DebitHoldRow | undefined => db.get<DebitHoldRow>('SELECT * FROM debit_holds WHERE user_id = ? AND released_at IS NULL', userId)

/** The one question an outward path asks: null when the household may pay someone else, else the sentence it is given. */
export const refusesDebit = (db: Db, userId: string): string | null => (activeHold(db, userId) ? DEBIT_HOLD_WORDS : null)

/** Place a hold (idempotent: a second call returns the active one). Needs no four eyes: it only reduces what can move. */
export function placeDebitHold(db: Db, o: { userId: string; source: DebitHoldRow['source']; by: string; reasonCode: string; caseId?: string | null; partnerRef?: string | null; now: number }): DebitHoldRow {
  return db.tx(() => {
    const have = activeHold(db, o.userId)
    if (have) return have
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(o.reasonCode)) throw new AppError(400, 'invalid', 'A reason is a short code, not a sentence.')
    const id = newId('dhold', o.now)
    db.run('INSERT INTO debit_holds (id, user_id, placed_at, placed_by, source, reason_code, case_id, partner_ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, o.userId, o.now, o.by, o.source, o.reasonCode, o.caseId ?? null, o.partnerRef ?? null)
    if (o.caseId) appendEvidence(db, o.caseId, { kind: 'debit-hold', ref: id, summary: { source: o.source, reason: o.reasonCode } }, o.now)
    audit(db, o.now, null, 'system', 'debit-hold.placed', id, { source: o.source, reason: o.reasonCode })
    return db.get<DebitHoldRow>('SELECT * FROM debit_holds WHERE id = ?', id)!
  })
}

/** Release the household's hold: two different operators over the hash of exactly this release. */
export function releaseDebitHold(db: Db, userId: string, proof: FourEyesProof, now: number): DebitHoldRow {
  const h = activeHold(db, userId)
  if (!h) throw new AppError(409, 'no_hold', 'This household has no debit hold.')
  const by = requireFourEyes(proof, 'debit-hold.release', h.id, userId, db)
  db.tx(() => {
    db.run('UPDATE debit_holds SET released_at = ?, released_by_json = ? WHERE id = ? AND released_at IS NULL', now, j({ ...by, hash: proof.actionHash }), h.id)
    if (h.case_id) appendEvidence(db, h.case_id, { kind: 'debit-hold', ref: h.id, summary: { released: true, by } }, now)
    audit(db, now, null, 'system', 'debit-hold.released', h.id, { by })
  })
  return db.get<DebitHoldRow>('SELECT * FROM debit_holds WHERE id = ?', h.id)!
}
