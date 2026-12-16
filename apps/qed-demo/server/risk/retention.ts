/**
 * The retention schedule (R17 RISK lane, RR-7.6): one table of record classes with the period each market asks for and its source, the LONGEST applied per class,
 * a legal-hold flag that stops a purge, and a list of where QED's code keeps a record for less than its schedule says (a Conflict, kept in the open).
 *
 * What exists and is not touched: financial records kept 5 years under a pseudonymous id, a purge only by a named approver with a fresh passkey, the ledger and the
 * receipt chain verified before a purge (server/records.ts). What this adds: the schedule per class (not one number), `legalHoldReason` (the question records.ts
 * asks before it purges, the one-line hook), and `scheduleConflicts` (a class whose longest period is more than the code keeps it for).
 *
 * Sources are the research rows IN-073, IN-066, IN-077, US-005, US-036, UK-001 and EU-001 (docs/research/qed-fin-infra-compliance/20261210-r17-launch-requirements-*.md,
 * read by this lane on 10 Dec 2026; each period's own firmness is in the row). The final schedule is the owner's and counsel's (W23): NEEDS LEGAL REVIEW.
 */
import { AppError, type Db, newId } from '../core.ts'

/**
 * What QED's code keeps records for today: the figures of server/records.ts RETENTION, written again here and HELD EQUAL to them by server/risk/retention.test.ts. They are not
 * imported because records.ts imports this file (the legal-hold question before a purge), and a value read at load time across that import would be read before it exists.
 */
const RETENTION = { financialYears: 5, logDays: 365 } as const
export type Market = 'IN' | 'US' | 'UK' | 'EU'
interface Period { years?: number; days?: number; firmness: 'Verified' | 'Hypothesis' | 'NOT VERIFIED'; source: string }
export interface RecordClass { id: string; title: string; /** The period QED's own code keeps this class for today, or null where no code keeps it. */ codeKeeps: { years?: number; days?: number } | null; /** Whether the rule binds QED itself, or a partner QED works with (an open question: LQ-21). */ binds: 'qed' | 'partner' | 'open'; periods: Partial<Record<Market, Period>> }

export const SCHEDULE: readonly RecordClass[] = [
  { id: 'ledger-and-payments', title: 'Ledger entries, payments and receipts', codeKeeps: { years: RETENTION.financialYears }, binds: 'open', periods: {
    IN: { years: 5, firmness: 'Verified', source: 'IN-073: PMLA 2002 s.12 and RBI KYC Directions 2025 para 50' }, US: { years: 5, firmness: 'NOT VERIFIED', source: 'US-036: 31 CFR 1010.430 (BSA); Reg E is 2 years' },
    UK: { years: 5, firmness: 'NOT VERIFIED', source: 'UK-001' }, EU: { years: 5, firmness: 'NOT VERIFIED', source: 'EU-001' } } },
  { id: 'identity-records', title: 'Identity records (kept five years after the relationship ends)', codeKeeps: { years: RETENTION.financialYears }, binds: 'partner', periods: {
    IN: { years: 5, firmness: 'Verified', source: 'IN-073: RBI KYC Directions 2025 para 50' }, UK: { years: 5, firmness: 'NOT VERIFIED', source: 'UK-001' }, EU: { years: 5, firmness: 'NOT VERIFIED', source: 'EU-001' } } },
  { id: 'debit-hold-records', title: 'Debit-hold records', codeKeeps: { years: RETENTION.financialYears }, binds: 'partner', periods: { IN: { years: 5, firmness: 'Verified', source: 'IN-077: RBI KYC Directions para 50(1A), updated 27 Nov 2026' } } },
  { id: 'case-records', title: 'Suspicious-activity case copies and evidence', codeKeeps: { years: RETENTION.financialYears }, binds: 'open', periods: {
    US: { years: 5, firmness: 'Verified', source: 'US-005: FinCEN MSB SAR page, 5 years from filing' }, IN: { years: 5, firmness: 'Hypothesis', source: 'IN-075, IN-073: records of reports follow the 5-year rule (not stated for a case copy)' } } },
  { id: 'fund-platform-records', title: 'Mutual-fund platform records', codeKeeps: { years: RETENTION.financialYears }, binds: 'open', periods: { IN: { years: 8, firmness: 'Verified', source: 'IN-073: AMFI Category-1 Execution Only Platform guidelines (S34)' } } },
  { id: 'broker-order-trail', title: 'Broker order trail', codeKeeps: { years: RETENTION.financialYears }, binds: 'partner', periods: { IN: { years: 5, firmness: 'Verified', source: 'IN-073: NSE circular NSE/INVG/67858 (S25)' } } },
  { id: 'system-logs', title: 'System logs', codeKeeps: { days: RETENTION.logDays }, binds: 'qed', periods: { IN: { days: 180, firmness: 'Verified', source: 'IN-082: CERT-In Directions 28 Apr 2022, rolling 180 days, in India' } } },
  { id: 'personal-data-logs', title: 'Personal-data processing and access logs', codeKeeps: { days: RETENTION.logDays }, binds: 'qed', periods: { IN: { days: 365, firmness: 'Hypothesis', source: 'IN-073: DPDP Rules 2025 rule 8(3) (not yet in force; read 24 Nov 2026 by an earlier lane)' } } },
  { id: 'consent-records', title: 'Consent records and notice versions', codeKeeps: null, binds: 'open', periods: {} },
]

const DAY = 86_400_000
export const toDays = (p: { years?: number; days?: number }): number => (p.years ?? 0) * 365 + (p.days ?? 0)
/** The longest period any market asks for this class: the schedule's own answer. null where no market states one. */
export function longestFor(id: string, markets: readonly Market[] = ['IN', 'US', 'UK', 'EU']): { days: number; market: Market; source: string } | null {
  const c = SCHEDULE.find((x) => x.id === id)
  if (!c) throw new AppError(400, 'invalid', 'No such record class.')
  let best: { days: number; market: Market; source: string } | null = null
  for (const m of markets) { const p = c.periods[m]; if (p && (!best || toDays(p) > best.days)) best = { days: toDays(p), market: m, source: p.source } }
  return best
}
/** Classes whose longest period is longer than the code keeps the record. A Conflict, said out loud, not fixed here (the retention periods are records.ts's). */
export function scheduleConflicts(): { id: string; wantDays: number; haveDays: number; market: Market; source: string; binds: RecordClass['binds'] }[] {
  return SCHEDULE.flatMap((c) => { const l = longestFor(c.id); const have = c.codeKeeps ? toDays(c.codeKeeps) : 0; return l && l.days > have ? [{ id: c.id, wantDays: l.days, haveDays: have, market: l.market, source: l.source, binds: c.binds }] : [] })
}

// ------------------------------------------------------------------------------------------------ legal holds

export const placeLegalHold = (db: Db, personId: string, reasonCode: string, by: string, now: number): string => {
  if (!/^[a-z][a-z0-9-]{1,40}$/.test(reasonCode)) throw new AppError(400, 'invalid', 'A reason is a short code.')
  const id = newId('lh', now)
  db.tx(() => db.run('INSERT INTO legal_holds (id, person_id, reason_code, placed_by, placed_at) VALUES (?, ?, ?, ?, ?)', id, personId, reasonCode, by, now))
  return id
}
export const releaseLegalHold = (db: Db, id: string, by: string, now: number): void => {
  if (db.tx(() => db.run('UPDATE legal_holds SET released_at = ?, released_by = ? WHERE id = ? AND released_at IS NULL', now, by, id)).changes === 0) throw new AppError(409, 'not_held', 'That hold is not in force.')
}

/** How long an OPEN case may block a purge: a year from its detection. Past it the case no longer blocks, and `staleOpenCases` tells an operator it is still open (review B2: it must not block forever). */
export const OPEN_CASE_BLOCKS_MS = 365 * DAY
/** The operator alert: open cases past the period that blocks a purge. */
export const staleOpenCases = (db: Db, now: number): { caseId: string; detectedAt: number; ageMs: number }[] =>
  db.all<{ id: string; detected_at: number }>(`SELECT id, detected_at FROM cases WHERE state = 'open' AND detected_at <= ? ORDER BY detected_at`, now - OPEN_CASE_BLOCKS_MS).map((c) => ({ caseId: c.id, detectedAt: c.detected_at, ageMs: now - c.detected_at }))

/**
 * Remove a person's operator records (cases, evidence, assessments, debit holds, legal holds) in an APPROVED PURGE, after their retention period (the hook in server/records.ts runPurge). Their
 * delete triggers refuse every other delete; this opens them for the length of one transaction by a row in `meta` that the same transaction removes.
 */
export function purgeOperatorRecords(db: Db, personId: string): number {
  return db.tx(() => {
    db.run(`INSERT INTO meta (key, value) VALUES ('risk_purge_open', '1') ON CONFLICT DO NOTHING`)
    let n = 0
    n += db.run('DELETE FROM case_evidence WHERE case_id IN (SELECT id FROM cases WHERE user_id = ?)', personId).changes
    for (const sql of ['DELETE FROM cases WHERE user_id = ?', 'DELETE FROM risk_assessments WHERE user_id = ?', 'DELETE FROM debit_holds WHERE user_id = ?', 'DELETE FROM legal_holds WHERE person_id = ?']) n += db.run(sql, personId).changes
    db.run(`DELETE FROM meta WHERE key = 'risk_purge_open'`)
    return n
  })
}

/**
 * Why a person's records may NOT be purged now, or null. The one question server/records.ts asks before a purge (the hook): a legal hold in force, a case open,
 * a case closed less than five years ago, or a debit hold still in force. Never read by a household.
 */
export function legalHoldReason(db: Db, personId: string, now: number): string | null {
  if (db.get('SELECT 1 FROM legal_holds WHERE person_id = ? AND released_at IS NULL', personId)) return 'legal-hold'
  if (db.get(`SELECT 1 FROM cases WHERE user_id = ? AND state = 'open' AND detected_at > ?`, personId, now - OPEN_CASE_BLOCKS_MS)) return 'open-case' // only for the stated period; staleOpenCases alerts an operator after it
  if (db.get('SELECT 1 FROM cases WHERE user_id = ? AND closed_at > ?', personId, now - 5 * 365 * DAY)) return 'recent-case'
  if (db.get('SELECT 1 FROM debit_holds WHERE user_id = ? AND (released_at IS NULL OR released_at > ?)', personId, now - 5 * 365 * DAY)) return 'debit-hold-record'
  return null
}
