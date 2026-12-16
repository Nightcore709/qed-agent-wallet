/**
 * Claims and disputes, with each market's clocks (R17 OPS; RR-8.3, RR-8.4; docs/handoff/r17/ops-console.md, "Claims and their clocks").
 *
 * The claims are today's disputes (`disputes`: a household reports that a settled payment went wrong). The console shows, for the market of
 * the household's country, the DUTIES that run from the report and when each falls due; it never decides liability (the bank or issuer
 * does: IN-032, US-013) and it moves no money. A step an operator records (passed to the partner, a provisional credit the partner gave, the
 * partner's decision, how the claim is classified, a note) is a row of the operators' audit chain and nothing else.
 *
 * What changes a claim's clocks needs a second operator (four eyes, server/ops/four-eyes.ts), never the operator concerned and never a member
 * of the household: reclassifying a claim (`claim-reclassify`) and marking a duty met (`claim-duty-met`, with the partner's reference). An
 * operator alone records only what touches no clock: that the claim was passed to the partner, and a note. A reclassification never takes a
 * clock away: the duties of the kind first reported (unauthorised) stay, and those of any kind it is called are added.
 *
 * How days are counted. A duty counts from the day AFTER the report (RBI para 8; 12 CFR 1005.11 "after receiving notice"), in the household's
 * time zone. A business or working day is any day but Sunday, so the date shown falls on or before the legal one for any partner closed on
 * Sundays (Indian banks work some Saturdays; most banks elsewhere none): an operator is warned early, never late. Public holidays are not
 * counted out yet; they arrive with the Calendar port (BANKING lane).
 *
 * Every figure below cites the official page it was read on, on 10 Dec 2026 (the OPS lane's reading, by WebFetch, of the pages the
 * launch-requirements studies name). Nothing here is legal advice.
 */
import { AppError, bad, type Db, notFound, parse } from '../core.ts'
import { getProfile, householdZone, jurisdictionOf } from '../household.ts'
import { householdHome, withHome } from '../home-currency.ts'
import { homeMoneyExact } from '../../shared/home-money.ts'
import { appendOps, opsRowsAbout } from './audit-chain.ts'
import { concerned, type Operator, requireDoes, requireSees } from './access.ts'
import type { KindDeps, KindHandler } from './kinds.ts'
import { reasonOf } from './reason.ts'
import { KINDS, rolesOf } from './roles.ts'

export type Market = 'IN' | 'US' | 'UK' | 'EU'
export type ClaimKind = 'unauthorised' | 'incorrect' | 'app-scam'
export type Unit = 'working' | 'business' | 'calendar'
export interface Source { ref: string; url: string; readOn: '2026-12-10'; status: 'Verified' | 'NOT VERIFIED' }
export interface Clock {
  id: string; market: Market; kinds: readonly ClaimKind[]
  /** What must be done, by whom (the partner's duty; QED's console only warns). */
  duty: string; days: number; unit: Unit
  /** The steps that discharge it. */
  metBy: readonly Step[]
  source: Source
  /** "needs legal review", where the launch requirements say so or the text could not be read. */
  legalReview: boolean
  note?: string
}

const RBI: Omit<Source, 'ref'> = { url: 'https://www.rbi.org.in/Scripts/NotificationUser.aspx?Id=11040', readOn: '2026-12-10', status: 'Verified' }
const REG_E_11: Omit<Source, 'ref'> = { url: 'https://www.consumerfinance.gov/rules-policy/regulations/1005/11/', readOn: '2026-12-10', status: 'Verified' }
const PSRS: Omit<Source, 'ref'> = { url: 'https://www.legislation.gov.uk/uksi/2017/752/regulation/76', readOn: '2026-12-10', status: 'NOT VERIFIED' }
const PSR_APP: Omit<Source, 'ref'> = { url: 'https://www.psr.org.uk/information-for-consumers/app-fraud-reimbursement-protections/', readOn: '2026-12-10', status: 'Verified' }
const PSD2: Omit<Source, 'ref'> = { url: 'https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32015L2366', readOn: '2026-12-10', status: 'Verified' }

export const STEPS = ['classified', 'passed-to-partner', 'provisional-credit', 'decided-refund', 'decided-upheld', 'note'] as const
export type Step = typeof STEPS[number]
const DECIDED: readonly Step[] = ['decided-refund', 'decided-upheld']

/** The duties that run from a report, per market and kind of claim. */
export const CLOCKS: readonly Clock[] = [
  { id: 'in-shadow-credit', market: 'IN', kinds: ['unauthorised'], duty: 'The bank credits the disputed amount (a shadow reversal, value-dated to the transaction)', days: 10, unit: 'working', metBy: ['provisional-credit', ...DECIDED], source: { ...RBI, ref: 'RBI/2017-18/15, 6 Jul 2017, para 9' }, legalReview: false },
  { id: 'in-resolve', market: 'IN', kinds: ['unauthorised'], duty: 'The bank resolves the complaint and establishes liability', days: 90, unit: 'calendar', metBy: DECIDED, source: { ...RBI, ref: 'RBI/2017-18/15, para 10' }, legalReview: false, note: 'The circular says "days", unqualified: counted as calendar days, the earlier reading.' },
  { id: 'us-decide', market: 'US', kinds: ['unauthorised', 'incorrect'], duty: 'The institution investigates and decides', days: 10, unit: 'business', metBy: ['provisional-credit', ...DECIDED], source: { ...REG_E_11, ref: '12 CFR 1005.11(c)(1)' }, legalReview: false, note: 'Or within 45 days if it gives a provisional credit within the 10 business days (1005.11(c)(2)); 20 business days for an account in its first 30 days (1005.11(c)(3)).' },
  { id: 'us-decide-after-credit', market: 'US', kinds: ['unauthorised', 'incorrect'], duty: 'After a provisional credit: the institution decides', days: 45, unit: 'calendar', metBy: DECIDED, source: { ...REG_E_11, ref: '12 CFR 1005.11(c)(2)' }, legalReview: false, note: '90 days for a new account, a point-of-sale debit or a transfer not initiated within a state (1005.11(c)(3)).' },
  { id: 'uk-refund', market: 'UK', kinds: ['unauthorised'], duty: 'The payment firm refunds an unauthorised payment', days: 1, unit: 'business', metBy: ['provisional-credit', ...DECIDED], source: { ...PSRS, ref: 'Payment Services Regulations 2017, reg 76' }, legalReview: true, note: 'The regulation\'s text could not be read on 10 Dec 2026 (legislation.gov.uk gave no readable text): needs legal review.' },
  { id: 'uk-app-reimburse', market: 'UK', kinds: ['app-scam'], duty: 'An authorised push payment scam: the sending firm reimburses', days: 5, unit: 'business', metBy: ['provisional-credit', ...DECIDED], source: { ...PSR_APP, ref: 'Payment Systems Regulator, APP fraud reimbursement (consumer guidance)' }, legalReview: false, note: 'Up to 35 business days if the firm stops the clock; up to £85,000 a claim; claims within 13 months; an excess of up to £100, never for a vulnerable customer.' },
  { id: 'uk-app-outcome', market: 'UK', kinds: ['app-scam'], duty: 'With "stop the clock": the outcome at the latest', days: 35, unit: 'business', metBy: DECIDED, source: { ...PSR_APP, ref: 'Payment Systems Regulator, APP fraud reimbursement (consumer guidance)' }, legalReview: false },
  { id: 'eu-refund', market: 'EU', kinds: ['unauthorised'], duty: 'The payment provider refunds an unauthorised payment', days: 1, unit: 'business', metBy: ['provisional-credit', ...DECIDED], source: { ...PSD2, ref: 'Directive (EU) 2015/2366, art. 73(1)' }, legalReview: false, note: 'Read in the text as published in 2015; whether the 2025 consolidation changed it is NOT VERIFIED.' },
  { id: 'eu-complaint', market: 'EU', kinds: ['unauthorised', 'incorrect'], duty: 'The payment provider answers the complaint', days: 15, unit: 'business', metBy: DECIDED, source: { ...PSD2, ref: 'Directive (EU) 2015/2366, art. 101(2)' }, legalReview: false, note: 'In exceptional cases a holding reply, and the final answer within 35 business days.' },
]

/** The customer's own windows, shown beside the duties and never used to decide anything. */
export const WINDOWS: Readonly<Record<Market, string>> = {
  IN: 'Zero liability when reported within 3 working days of the bank\'s message; limited liability from 4 to 7 (RBI/2017-18/15, paras 6 and 7).',
  US: 'Liability is capped at $50 when the institution is told within 2 business days of learning of the loss (12 CFR 1005.6(b)); errors are reported within 60 days of the statement (1005.11(b)).',
  UK: 'Unauthorised payments are reported within 13 months (Payment Services Regulations 2017, reg 74: NOT VERIFIED, needs legal review); scam claims within 13 months of the payment (PSR).',
  EU: 'Unauthorised payments are reported within 13 months of the debit (PSD2 art. 71(1)); the payer\'s liability is capped at €50 (art. 74(1)).',
}

// ------------------------------------------------------------------------------------------------ counting days

const DAY_MS = 86_400_000
/** The calendar date (YYYY-MM-DD) of an instant in a time zone. */
export const localDate = (ms: number, zone: string): string => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms))
/**
 * The date by which a duty falls due: `days` counted from the day after `fromMs`, in the zone. Working and business days are every day but
 * Sunday (see the file's note: the date falls on or before the legal one).
 */
export function dueDate(fromMs: number, zone: string, days: number, unit: Unit): string {
  const start = localDate(fromMs, zone)
  let d = Date.parse(`${start}T12:00:00Z`), n = 0
  while (n < days) { d += DAY_MS; if (unit === 'calendar' || new Date(d).getUTCDay() !== 0) n++ }
  return new Date(d).toISOString().slice(0, 10)
}
/** Whole days from today (in the zone) to a date: negative once it has passed. */
const daysLeft = (due: string, now: number, zone: string): number => Math.round((Date.parse(`${due}T12:00:00Z`) - Date.parse(`${localDate(now, zone)}T12:00:00Z`)) / DAY_MS)

// ------------------------------------------------------------------------------------------------ the claims

interface DisputeRow { id: string; user_id: string; action_id: string; state: string; reason: string; created_at: number; updated_at: number; resolution: string | null }
export interface ClockView { id: string; duty: string; due: string; daysLeft: number; status: 'met' | 'running' | 'overdue'; legalReview: boolean; source: Source; note: string | null }
export interface StepView { at: number; step: Step; by: string; kind: ClaimKind | null; why: string; partnerRef: string | null }
export interface ClaimSummary {
  id: string; household: string; market: Market | null; country: string; currency: string; /** null for a role that does not see amounts (support) */ amount: string | null; openedAt: number; state: string
  kind: ClaimKind; clocks: ClockView[]; window: string | null; steps: number
}

const MARKETS: readonly string[] = ['IN', 'US', 'UK', 'EU']
const marketOf = (country: string): Market | null => (MARKETS.includes(country) ? (country as Market) : null)

function stepsOf(db: Pick<Db, 'all'>, disputeId: string): StepView[] {
  return opsRowsAbout(db, `dispute:${disputeId}`, 'ops.claim.step').map((r) => ({ at: r.ts, step: String(r.data.step) as Step, by: r.who, kind: (r.data.kind as ClaimKind | undefined) ?? null, why: r.why, partnerRef: typeof r.data.partnerRef === 'string' && r.data.partnerRef.trim() ? r.data.partnerRef : null }))
}
/** The kind first reported: today's disputes are all reports of an unauthorised payment. */
const REPORTED: ClaimKind = 'unauthorised'
/** A step discharges a duty only when it carries the partner's reference (the steps a duty can be met by are the partner's own). */
const counts = (s: StepView): boolean => s.step === 'note' || s.step === 'passed-to-partner' || s.step === 'classified' ? false : s.partnerRef !== null
/** Amounts are for finance and compliance (ops-console.md, "Roles"): support sees the claim and its clocks, not the sum. */
const seesAmount = (op: Operator): boolean => op.roles.includes('finance') || op.roles.includes('compliance')

function summaryOf(db: Db, d: DisputeRow, now: number, withAmount: boolean): ClaimSummary {
  const country = jurisdictionOf(getProfile(db, d.user_id)), market = marketOf(country), zone = householdZone(db, d.user_id)
  const steps = stepsOf(db, d.id)
  const kind = [...steps].reverse().find((s) => s.step === 'classified' && s.kind)?.kind ?? REPORTED
  // the clocks of the kind reported stay whatever the claim is later called; each kind it was called adds its own
  const kinds = new Set<ClaimKind>([REPORTED, ...steps.filter((s) => s.step === 'classified' && s.kind).map((s) => s.kind!)])
  const a = db.get<{ params_json: string }>('SELECT params_json FROM actions WHERE id = ? AND user_id = ?', d.action_id, d.user_id)
  const p = parse<{ amount?: string }>(a?.params_json, {})
  const amount = !withAmount ? null : p.amount !== undefined ? withHome(db, d.user_id, () => homeMoneyExact(Number(p.amount))) : 'not on record'
  const decided = d.state !== 'open'
  const clocks: ClockView[] = market === null ? [] : CLOCKS.filter((c) => c.market === market && c.kinds.some((x) => kinds.has(x))).map((c) => {
    const due = dueDate(d.created_at, zone, c.days, c.unit), left = daysLeft(due, now, zone)
    const met = (decided && c.metBy.some((m) => DECIDED.includes(m))) || steps.some((s) => counts(s) && c.metBy.includes(s.step))
    return { id: c.id, duty: c.duty, due, daysLeft: left, status: met ? 'met' : left < 0 ? 'overdue' : 'running', legalReview: c.legalReview, source: c.source, note: c.note ?? null }
  })
  return { id: d.id, household: d.user_id, market, country, currency: householdHome(db, d.user_id), amount, openedAt: d.created_at, state: d.state, kind, clocks, window: market ? WINDOWS[market] : null, steps: steps.length }
}

/** The claims, open ones first (support, finance, compliance). No reason text and no payee: those are in one claim's detail. */
export function claimsList(db: Db, op: Operator, now: number): ClaimSummary[] {
  requireSees(op, 'claims')
  const open = db.all<DisputeRow>(`SELECT * FROM disputes WHERE state = 'open' ORDER BY created_at, id LIMIT 200`)
  const rest = db.all<DisputeRow>(`SELECT * FROM disputes WHERE state <> 'open' AND updated_at >= ? ORDER BY updated_at DESC, id DESC LIMIT 100`, now - 90 * DAY_MS)
  const amounts = seesAmount(op)
  return [...open, ...rest].map((d) => summaryOf(db, d, now, amounts))
}

export interface ClaimDetail extends ClaimSummary { reason: string; payee: string | null; purpose: string | null; resolution: string | null; history: StepView[] }
/** One claim in full (support, compliance), with the reason the operator gives; recorded in the chain every time. */
export function claimDetail(db: Db, op: Operator, id: string, why: unknown, now: number, ip: string | null): ClaimDetail {
  requireSees(op, 'claim-detail')
  const reason = reasonOf(why)
  const d = db.get<DisputeRow>('SELECT * FROM disputes WHERE id = ?', id)
  if (!d) throw notFound('That claim')
  refuseOwn(db, op, d)
  appendOps(db, { who: op.personId, role: op.roles.filter((r) => r === 'support' || r === 'compliance').join('+'), action: 'claim.view', subject: `dispute:${d.id}`, why: reason, data: { household: d.user_id } }, now, ip)
  const a = db.get<{ params_json: string }>('SELECT params_json FROM actions WHERE id = ? AND user_id = ?', d.action_id, d.user_id)
  const p = parse<{ payeeName?: string; purpose?: string }>(a?.params_json, {})
  return { ...summaryOf(db, d, now, seesAmount(op)), reason: d.reason, payee: p.payeeName ?? null, purpose: p.purpose ?? null, resolution: d.resolution, history: stepsOf(db, d.id) }
}

const own = (): AppError => new AppError(403, 'concerned', 'An operator never acts on a household they belong to.')
const refuseOwn = (db: Pick<Db, 'get'>, op: Operator, d: DisputeRow): void => { if (concerned(db, op.personId, d.user_id)) throw own() }

/** The steps an operator records alone: they touch no clock and meet no duty. */
const ALONE: readonly Step[] = ['passed-to-partner', 'note']

/**
 * Records a step of a claim that touches no clock: passed to the partner, or a note. The partner pays and decides; this is the console's
 * record. A step that would change a clock (a classification) or meet a duty (a credit, a decision) is refused here and goes the four-eyes
 * way, with a second operator.
 */
export function recordClaimStep(db: Db, op: Operator, id: string, input: { step: unknown; kind?: unknown; why: unknown }, now: number, ip: string | null): ClaimSummary {
  requireDoes(op, 'claim-step')
  const reason = reasonOf(input.why)
  if (typeof input.step !== 'string' || !(STEPS as readonly string[]).includes(input.step)) throw bad(`A step is one of: ${STEPS.join(', ')}.`, { step: STEPS.join(', ') })
  const step = input.step as Step
  const d = db.get<DisputeRow>('SELECT * FROM disputes WHERE id = ?', id)
  if (!d) throw notFound('That claim')
  refuseOwn(db, op, d)
  if (!ALONE.includes(step)) throw new AppError(409, 'four_eyes_needed', `That step changes the claim's clocks, so it needs a second operator: propose it, and another operator approves it.`)
  appendOps(db, { who: op.personId, role: op.roles.join('+'), action: 'claim.step', subject: `dispute:${d.id}`, why: reason, data: { step, household: d.user_id } }, now, ip)
  return summaryOf(db, d, now, seesAmount(op))
}

// ------------------------------------------------------------------------------------------------ the two steps that need four eyes

const disputeOf = (db: Pick<Db, 'get'>, target: string): DisputeRow => {
  const m = /^dispute:([A-Za-z0-9_.-]{1,80})$/.exec(target)
  if (!m) throw bad('Name the claim: dispute:<claim id>.', { target: 'dispute:<claim id>' })
  const d = db.get<DisputeRow>('SELECT * FROM disputes WHERE id = ?', m[1]!)
  if (!d) throw notFound('That claim')
  return d
}
/** What an approved proposal writes: a step row of the chain in the approver's name, naming the proposal and who proposed it. */
function signedStep(db: Db, deps: KindDeps, p: { id: string; target: string }, doc: { kind: 'claim-reclassify' | 'claim-duty-met'; data: Record<string, unknown>; summary: string }, now: number): void {
  const row = db.get<{ proposer_id: string; approver_id: string | null }>('SELECT proposer_id, approver_id FROM ops_proposals WHERE id = ?', p.id)
  if (!row?.approver_id) throw new AppError(409, 'not_open', 'That proposal has no approver.')
  const d = disputeOf(db, p.target)
  const role = rolesOf(db, deps.settings, row.approver_id).filter((r) => (KINDS[doc.kind].approves as readonly string[]).includes(r)).join('+') || 'support'
  appendOps(db, { who: row.approver_id, role, action: 'claim.step', subject: `dispute:${d.id}`, why: doc.summary, data: { ...doc.data, household: d.user_id, proposal: p.id, proposer: row.proposer_id } }, now, null)
}

const KINDS_OF_CLAIM: readonly ClaimKind[] = ['unauthorised', 'incorrect', 'app-scam']
export const CLAIM_RECLASSIFY: KindHandler = {
  available: () => null,
  validate(db, _deps, target, params) {
    const d = disputeOf(db, target)
    const kind = params.kind
    if (!KINDS_OF_CLAIM.includes(kind as ClaimKind)) throw bad('A claim is classified as unauthorised, incorrect or app-scam.', { kind: 'unauthorised, incorrect or app-scam' })
    if (kind === 'app-scam' && jurisdictionOf(getProfile(db, d.user_id)) !== 'UK') throw new AppError(409, 'not_this_market', 'The authorised push payment reimbursement scheme is the UK\'s; this household is not in the UK.')
    return { target: `dispute:${d.id}`, params: { kind }, summary: `Call claim ${d.id} ${kind}. The clocks of the kind first reported stay; this one's are added.`, concerned: d.user_id, about: null }
  },
  apply(db, deps, p, now) {
    const kind = String(p.params.kind)
    signedStep(db, deps, p, { kind: 'claim-reclassify', data: { step: 'classified', kind }, summary: `Reclassified as ${kind}, approved by a second operator` }, now)
    return `The claim is now classified as ${kind}. Its clocks were kept, and this kind's added.`
  },
}

const DUTY_STEPS: readonly Step[] = ['provisional-credit', 'decided-refund', 'decided-upheld']
const PARTNER_REF = /^[A-Za-z0-9][A-Za-z0-9 ._/:#-]{2,79}$/
export const CLAIM_DUTY_MET: KindHandler = {
  available: () => null,
  validate(db, _deps, target, params) {
    const d = disputeOf(db, target)
    const step = params.step
    if (!DUTY_STEPS.includes(step as Step)) throw bad(`A duty is met by one of: ${DUTY_STEPS.join(', ')}.`, { step: DUTY_STEPS.join(', ') })
    const ref = typeof params.partnerRef === 'string' ? params.partnerRef.trim() : ''
    if (!PARTNER_REF.test(ref)) throw bad('Give the partner\'s reference for it (3 to 80 letters, digits or . _ / : # -): a duty is met by what the partner did, never on an operator\'s word alone.', { partnerRef: 'The partner\'s reference.' })
    return { target: `dispute:${d.id}`, params: { step, partnerRef: ref }, summary: `Record that the partner ${step === 'provisional-credit' ? 'gave a provisional credit' : step === 'decided-refund' ? 'decided to refund' : 'decided the payment stands'} on claim ${d.id} (partner reference ${ref}). The duties it discharges show as met.`, concerned: d.user_id, about: null }
  },
  apply(db, deps, p, now) {
    signedStep(db, deps, p, { kind: 'claim-duty-met', data: { step: String(p.params.step), partnerRef: String(p.params.partnerRef) }, summary: `Partner's ${String(p.params.step)} recorded, reference ${String(p.params.partnerRef)}, approved by a second operator` }, now)
    return `Recorded with the partner's reference ${String(p.params.partnerRef)}.`
  },
}
