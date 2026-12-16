/**
 * Consumer Duty outcome monitoring (R17 RISK lane, RR-7.16). The FCA's Consumer Duty (PRIN 2A: open products from 31 Jul 2023, closed from 31 Jul 2024, with an
 * annual board report) asks a firm for data on outcomes: complaint rates, journey drop-offs, outcomes for vulnerable customers and fees paid (research row UK-029,
 * NOT VERIFIED; compliance lane, 10 Dec 2026). WHETHER IT APPLIES TO QED as agent or distributor is open: NEEDS LEGAL REVIEW (W45). The board report is the principal's.
 *
 * This file measures what QED holds and says plainly what it does not. `outcomeReport` gives AGGREGATE figures for a period and market (never a household id, so
 * it can be exported to the principal), and `outcomeChecks` turns them into plain-words checks against QED's own targets. The targets are QED's choice, NOT a rule.
 *
 * Vulnerability is NOT recorded by QED (UK-004's onboarding question is not built), so that measure says "not recorded" rather than a number: QED does not guess who
 * is vulnerable.
 */
import { type Db, parse } from '../core.ts'
import { fromAmountText } from '../../shared/amount-text.ts'
import { PAPER_CURRENCIES } from '../../shared/currency.ts'

export interface Measure { id: string; title: string; value: number | null; unit: string; basis: string }
export interface OutcomeReport { from: number; to: number; households: number; measures: Measure[] }

const m = (id: string, title: string, value: number | null, unit: string, basis: string): Measure => ({ id, title, value, unit, basis })
const FEE_ACCOUNTS = ['exp:fees', ...PAPER_CURRENCIES.map((c) => `exp:fees:${c}`)]

export function outcomeReport(db: Db, from: number, to: number): OutcomeReport {
  const households = db.get<{ n: number }>(`SELECT COUNT(*) n FROM users WHERE kind = 'person' AND created_at <= ?`, to)?.n ?? 0
  const sheets = db.all<{ confirmed_at: number | null }>('SELECT confirmed_at FROM approvals WHERE created_at >= ? AND created_at < ?', from, to)
  const signed = sheets.filter((s) => (s.confirmed_at ?? 0) > 0).length
  const disputes = db.all<{ state: string }>('SELECT state FROM disputes WHERE created_at >= ? AND created_at < ?', from, to)
  const complaints = disputes.length, upheld = disputes.filter((d) => d.state === 'resolved_refund').length
  const checks = db.all<{ outcome: string }>('SELECT outcome FROM risk_assessments WHERE created_at >= ? AND created_at < ?', from, to)
  const decided = checks.length, held = checks.filter((c) => c.outcome === 'operator' || c.outcome === 'refuse').length, refused = checks.filter((c) => c.outcome === 'refuse').length
  const waits = db.all<{ result_json: string }>('SELECT result_json FROM actions WHERE created_at >= ? AND created_at < ?', from, to)
    .map((r) => parse<{ heldReleasedAt?: number; heldFor?: { since?: number } }>(r.result_json, {}))
    .flatMap((r) => (typeof r.heldReleasedAt === 'number' && typeof r.heldFor?.since === 'number' ? [r.heldReleasedAt - r.heldFor.since] : []))
    .sort((a, b) => a - b)
  const feeRows = db.all<{ asset_id: string; t: string }>(`SELECT a.asset_id, p.amount_text t FROM postings p JOIN accounts a ON a.id = p.account_id JOIN entries e ON e.id = p.entry_id WHERE a.code IN (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) AND e.ts >= ? AND e.ts < ?`, ...FEE_ACCOUNTS, from, to)
  const fees = new Map<string, bigint>()
  for (const r of feeRows) fees.set(r.asset_id, (fees.get(r.asset_id) ?? 0n) + fromAmountText(r.t, 'a fee posting'))
  return {
    from, to, households,
    measures: [
      m('complaints-per-1000', 'Problems reported, for each 1,000 households', households ? Math.round((complaints / households) * 10_000) / 10 : null, 'per 1,000', 'disputes opened in the period over households that existed at its end'),
      m('complaints-upheld', 'Problems reported that ended in a refund', upheld, 'count', 'disputes opened in the period that were resolved with a refund'),
      m('sheet-drop-off', 'Approval sheets made and not signed', sheets.length ? Math.round(((sheets.length - signed) / sheets.length) * 1000) / 10 : null, 'percent', 'approvals made in the period with no confirmation (abandoned, cancelled or expired)'),
      m('payments-held-or-refused', 'Payments a check held or refused, of all payments checked', decided ? Math.round((held / decided) * 1000) / 10 : null, 'percent', 'payment checks (server/risk) at the operator or refuse tier'),
      m('payments-refused', 'Payments a check refused', refused, 'count', 'payment checks that refused'),
      m('operator-wait-median', 'Median wait of a payment held for a check, until released', waits.length ? waits[Math.floor(waits.length / 2)]! : null, 'milliseconds', 'released payments only: one still waiting is not in the median'),
      ...[...fees].sort(([a], [b]) => (a < b ? -1 : 1)).map(([asset, t]) => m(`fees-paid-${asset}`, `Fees paid in ${asset}`, Number(t), 'smallest units', 'postings to fee accounts in the period')),
      m('vulnerable-customers', 'Outcomes for customers in vulnerable circumstances', null, 'not recorded', 'QED records no vulnerability characteristic and does not guess one; the principal\'s own onboarding would (UK-004)'),
    ],
  }
}

export interface Targets { complaintsPer1000: number; sheetDropOffPercent: number; heldOrRefusedPercent: number; operatorWaitMs: number }
/** QED's own targets, not a rule: a payment waiting for a check is cleared within a day, and no more than a tenth are held or refused. NOT VERIFIED against PRIN 2A. */
export const TARGETS: Targets = { complaintsPer1000: 20, sheetDropOffPercent: 50, heldOrRefusedPercent: 10, operatorWaitMs: 24 * 3_600_000 }

export interface DutyCheck { id: string; ok: boolean; words: string }
/** Plain-words checks of a report against the targets. A measure with no value is "not enough data", never a pass. */
export function outcomeChecks(r: OutcomeReport, t: Targets = TARGETS): DutyCheck[] {
  const v = (id: string): number | null => r.measures.find((x) => x.id === id)?.value ?? null
  const chk = (id: string, value: number | null, limit: number, say: (x: number) => string, what: string): DutyCheck =>
    value === null ? { id, ok: false, words: `Not enough data yet to say ${what}.` } : { id, ok: value <= limit, words: say(value) }
  return [
    chk('complaints', v('complaints-per-1000'), t.complaintsPer1000, (x) => `${x} problems reported for each 1,000 households, against a target of ${t.complaintsPer1000} or fewer.`, 'how many problems are reported'),
    chk('sheet-drop-off', v('sheet-drop-off'), t.sheetDropOffPercent, (x) => `${x} percent of approval sheets were not signed, against a target of ${t.sheetDropOffPercent} or fewer.`, 'how many approval sheets are abandoned'),
    chk('held-or-refused', v('payments-held-or-refused'), t.heldOrRefusedPercent, (x) => `${x} percent of payments were held or refused for a check, against a target of ${t.heldOrRefusedPercent} or fewer.`, 'how many payments are held or refused'),
    chk('operator-wait', v('operator-wait-median'), t.operatorWaitMs, (x) => `A payment held for a check waited ${Math.round(x / 3_600_000 * 10) / 10} hours at the median, against a target of ${t.operatorWaitMs / 3_600_000} or fewer.`, 'how long a held payment waits'),
  ]
}
