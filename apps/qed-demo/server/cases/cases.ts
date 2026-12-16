/**
 * Suspicious-activity and fraud-claim cases (R17 RISK lane, RR-7.3). A rule (or the person, for "this was not me") opens a case with a DETECTION DATE, which
 * starts each market's clock (server/risk/clocks.ts), and an EVIDENCE BUNDLE: rows that point at what was seen (an assessment, a payment, a device, a hold) by
 * id, hash-chained so that none can be removed or changed without the chain failing (`verifyCase`). Evidence holds references and counts, never a name, an
 * address or a contact.
 *
 * NO TIPPING OFF. A case of kind 'suspicion' is invisible to the household: no route, notice, message, export or error of theirs may say or show that one exists
 * (server/cases/no-tipping-off.test.ts walks them all). The tables are 'secret' in server/records.ts, so the household's own data export leaves them out too.
 * Whether the law lets an access request leave them out is "needs legal review" (UK Proceeds of Crime Act 2002 s.333A and the confidentiality of a US SAR:
 * research rows UK-003 and US-005, read on 10 Dec 2026 by the compliance lane).
 *
 * The case is exported to the partner (server/cases/export.ts); QED does not file. Closing a case needs two operators (server/cases/four-eyes.ts).
 */
import { createHash } from 'node:crypto'
import { AppError, audit, type Db, j, newId, parse } from '../core.ts'
import { canonical } from '../../shared/sha256.ts'
import { jurisdictionOf, getProfile } from '../household.ts'
import { type FourEyesProof, requireFourEyes } from './four-eyes.ts'

export type CaseKind = 'suspicion' | 'fraud-claim'
export interface CaseRow { id: string; user_id: string; kind: CaseKind; state: 'open' | 'closed'; detected_at: number; market: string; rule_ids_json: string; subject_kind: string; subject_id: string; opened_by: string; closed_at: number | null; closed_by_json: string | null; export_path: string | null; export_head: string | null }
export interface EvidenceRow { case_id: string; seq: number; ts: number; kind: string; ref: string; summary_json: string; prev_hash: string; hash: string }

const GENESIS = '0'.repeat(64)
const evidenceHash = (caseId: string, seq: number, ts: number, kind: string, ref: string, summary: unknown, prev: string): string =>
  createHash('sha256').update(canonical({ caseId, seq, ts, kind, ref, summary, prev })).digest('hex')

/** The market whose clock applies: the household's declared country (India when it declared none, as everywhere in QED). */
export function marketOf(db: Db, userId: string): string {
  try { return jurisdictionOf(getProfile(db, userId)) } catch { return 'IN' }
}

export function getCase(db: Db, id: string): CaseRow | undefined { return db.get<CaseRow>('SELECT * FROM cases WHERE id = ?', id) }

export interface OpenCase { userId: string; kind: CaseKind; ruleIds: string[]; subject: { kind: string; id: string }; openedBy: string; now: number; detectedAt?: number }

/** Open a case, or return the one already open for the same household, kind and subject (idempotent). */
export function openCase(db: Db, o: OpenCase): CaseRow {
  return db.tx(() => {
    const have = db.get<CaseRow>('SELECT * FROM cases WHERE user_id = ? AND kind = ? AND subject_kind = ? AND subject_id = ?', o.userId, o.kind, o.subject.kind, o.subject.id)
    if (have) return have
    const id = newId('case', o.now)
    db.run('INSERT INTO cases (id, user_id, kind, state, detected_at, market, rule_ids_json, subject_kind, subject_id, opened_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, o.userId, o.kind, 'open', o.detectedAt ?? o.now, marketOf(db, o.userId), j([...o.ruleIds].sort()), o.subject.kind, o.subject.id, o.openedBy)
    // The audit row of a case carries NO household id (user_id null): every household-facing reader of `audit` selects by that id, so it never sees this.
    audit(db, o.now, null, 'system', 'case.opened', id, { kind: o.kind, market: marketOf(db, o.userId) })
    return db.get<CaseRow>('SELECT * FROM cases WHERE id = ?', id)!
  })
}

/** Append one row of evidence to the chain. References and counts only. */
export function appendEvidence(db: Db, caseId: string, e: { kind: string; ref: string; summary?: Record<string, unknown> }, now: number): EvidenceRow {
  return db.tx(() => {
    if (!getCase(db, caseId)) throw new AppError(404, 'not_found', 'No such case.')
    const last = db.get<EvidenceRow>('SELECT * FROM case_evidence WHERE case_id = ? ORDER BY seq DESC LIMIT 1', caseId)
    const seq = (last?.seq ?? 0) + 1, prev = last?.hash ?? GENESIS, summary = e.summary ?? {}
    const hash = evidenceHash(caseId, seq, now, e.kind, e.ref, summary, prev)
    db.run('INSERT INTO case_evidence (case_id, seq, ts, kind, ref, summary_json, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', caseId, seq, now, e.kind, e.ref, canonical(summary), prev, hash)
    return db.get<EvidenceRow>('SELECT * FROM case_evidence WHERE case_id = ? AND seq = ?', caseId, seq)!
  })
}

export const evidenceOf = (db: Db, caseId: string): EvidenceRow[] => db.all<EvidenceRow>('SELECT * FROM case_evidence WHERE case_id = ? ORDER BY seq', caseId)

/** Walk the chain: every row's hash recomputed, every link checked. */
export function verifyCase(db: Db, caseId: string): { ok: boolean; count: number; head: string; problem?: string } {
  let prev = GENESIS, n = 0
  for (const r of evidenceOf(db, caseId)) {
    n++
    if (r.seq !== n) return { ok: false, count: n, head: prev, problem: `evidence ${n} is missing (found ${r.seq})` }
    if (r.prev_hash !== prev) return { ok: false, count: n, head: prev, problem: `evidence ${r.seq} does not follow the one before it` }
    if (evidenceHash(caseId, r.seq, r.ts, r.kind, r.ref, parse(r.summary_json, {}), r.prev_hash) !== r.hash) return { ok: false, count: n, head: prev, problem: `evidence ${r.seq} was changed` }
    prev = r.hash
  }
  return { ok: true, count: n, head: prev }
}

/** Close a case: two different operators (four eyes). The household's own person can never be one of them. */
export function closeCase(db: Db, caseId: string, proof: FourEyesProof, now: number): CaseRow {
  const c = getCase(db, caseId)
  if (!c) throw new AppError(404, 'not_found', 'No such case.')
  if (c.state === 'closed') return c
  const by = requireFourEyes(proof, 'case.close', caseId, c.user_id, db)
  db.tx(() => {
    db.run(`UPDATE cases SET state = 'closed', closed_at = ?, closed_by_json = ? WHERE id = ? AND state = 'open'`, now, j(by), caseId)
    appendEvidence(db, caseId, { kind: 'note', ref: 'closed', summary: { by } }, now)
    audit(db, now, null, 'system', 'case.closed', caseId, { by })
  })
  return getCase(db, caseId)!
}
