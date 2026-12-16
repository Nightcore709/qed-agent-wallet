/**
 * R17 K-EXAMPLE (the owner, 16 Dec 2026: "have it like someone used it properly end to end for 6 months"): the example household's
 * months before today, written when it opens, so that Home, Grow, Activity, the statement, the tax statement and Ask read a
 * household that has used QED for EXAMPLE_MONTHS months.
 *
 * What it holds, from its opening EXAMPLE_MONTHS months ago, each record dated when it happened and only before now:
 *  - the paper bank's own events as server/bank.ts books them: the salary on its day; both loan instalments on theirs (interest on
 *    what is owed, the rest off the loan); on the 1st, last month's card interest and savings interest on the average balances;
 *  - card spending on the card, and the card paid in full each month by the household's own payment, approved as the example's;
 *    a payment to Meera Nair each month, the same way;
 *  - rent, electricity, phone and internet paid as bills by its bills instruction, signed at the opening;
 *  - monthly investing instructions into five funds, signed at the opening, each buying at the NAV of its own NAV day (the fund
 *    desk's rule: venues.ts navEntitlement and allotmentNav, valuation.ts fundStamp), and into three shares, signed over the months,
 *    each buying whole shares at the close recorded for the day of its run (a run on a day the exchange is closed is refused);
 *  - the goal "Holiday in Kerala", signed at the opening, its monthly share set aside on each of its days.
 * Each instruction is drafted, signed as the example's and put in force through programs.ts at the time it was made, and its next run
 * is set after now in the same step, so the engine never sees a past run to make. Each payment the household made itself is prepared
 * and approved through owner.ts previewAction and the example's own approval at its time. Each past run, action, venue order, ledger
 * entry, tax lot and receipt is written with its own time through the functions the engine's own records go through (ledger.ts,
 * receipts.ts), and says it is the example's history (example: true). A price not on record for its day buys nothing, said in the
 * audit. Nothing is dated after now.
 */
import { audit, type Db, addDays, istInstant, j, newId } from './core.ts'
import { averageDailyBalance } from './bank.ts'
import { getApproval } from './approvals.ts'
import { readApprovalDocument } from './document-versions.ts'
import { getProfile, zoneOf } from './household.ts'
import { balance, ensureAccount, openLot, post } from './ledger.ts'
import { paperBankLeg } from './movements.ts'
import { previewAction } from './owner.ts'
import { activateProgram, programEvent, requestProgramApproval, saveDraft } from './programs.ts'
import { issueReceipt } from './receipts.ts'
import { instrument, type Instrument, term } from './registry.ts'
import { firstDue, nextDue } from './schedule.ts'
import { securityCosts } from './securities.ts'
import { ensureGoalAccount, goalAccount, SETASIDE_HANDLE } from './setaside.ts'
import type { Ctx, Schedule } from './types.ts'
import { fundStamp } from './valuation.ts'
import { allotmentNav, FUND_PAY_IN_MS, navEntitlement, recordedClose } from './venues.ts'
import { mulDiv, notional, parseDec, parsePrice, pow10, quantityFor } from '../shared/fixed.ts'
import { homeMoneyExact } from '../shared/home-money.ts'
import { zonedInstant, zonedParts } from '../shared/zone.ts'

/** How many months of life the example opens with. */
export const EXAMPLE_MONTHS = 6
const DAY = 86_400_000
const p2 = (n: number): string => String(n).padStart(2, '0')

/** The example's opening: 10:00 on today's day of the month EXAMPLE_MONTHS months back (the month's last day where it has fewer), in its zone. */
export function exampleOpening(now: number, zone: string): number {
  const t = zonedParts(now, zone)
  const i = t.y * 12 + (t.m - 1) - EXAMPLE_MONTHS
  const y = Math.floor(i / 12), m = (i % 12) + 1
  const len = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return zonedInstant(`${y}-${p2(m)}-${p2(Math.min(t.d, len))}`, '10:00', zone)
}

/** The payees the example pays, each added at its opening and known to the paper bank's name check (name-check.ts). */
export const EXAMPLE_PAYEES: readonly { name: string; handle: string; category: string }[] = [
  { name: 'BESCOM Electricity', handle: 'bescom.power@okaxis', category: 'utilities' },
  { name: 'Sunrise Apartments', handle: 'sunrise.rent@okhdfc', category: 'rent' },
  { name: 'Meera Nair', handle: 'meera.nair@upi', category: 'family' },
  { name: 'Airtel Postpaid', handle: 'airtel.postpaid@okicici', category: 'utilities' },
  { name: 'ACT Fibernet', handle: 'act.fibernet@okaxis', category: 'utilities' },
]
/** The example's bills, in paise: each month's amount is the k-th of its list (repeating). `day` null: the electricity bill's own day (see billDays). */
export const EXAMPLE_BILLS: readonly { handle: string; day: number | null; hm: string; memo: string; amounts: readonly number[] }[] = [
  { handle: 'sunrise.rent@okhdfc', day: 2, hm: '10:00', memo: 'Rent', amounts: [2_500_000] },
  { handle: 'airtel.postpaid@okicici', day: 12, hm: '11:00', memo: 'Phone', amounts: [79_900] },
  { handle: 'act.fibernet@okaxis', day: 15, hm: '11:00', memo: 'Internet', amounts: [117_900] },
  { handle: 'bescom.power@okaxis', day: null, hm: '11:00', memo: 'Electricity', amounts: [231_000, 268_000, 294_000, 252_000, 219_000, 205_000] },
]
/** The bill on record when the example opens, due in three days (example-account.ts livedIn): electricity, this month's. */
export const EXAMPLE_BILL_NOW = { handle: 'bescom.power@okaxis', amount: 245_000, inDays: 3, memo: 'Electricity, this month' } as const
/** Card spending each month, in paise. */
export const EXAMPLE_CARD: readonly { day: number; hm: string; label: string; merchant: string; amounts: readonly number[] }[] = [
  { day: 4, hm: '19:10', label: 'Groceries', merchant: 'Fresh Mart', amounts: [412_000, 386_500, 455_000, 398_000, 421_500, 437_000] },
  { day: 9, hm: '13:40', label: 'Fuel', merchant: 'Indian Oil', amounts: [300_000, 250_000, 320_000, 280_000, 300_000, 260_000] },
  { day: 14, hm: '20:30', label: 'Dinner out', merchant: 'Coastal Kitchen', amounts: [185_000, 242_000, 128_000, 310_000, 196_000, 224_000] },
  { day: 18, hm: '21:15', label: 'Online shopping', merchant: 'Online store', amounts: [299_900, 149_900, 529_900, 89_900, 349_900, 199_900] },
  { day: 23, hm: '18:05', label: 'Medicines', merchant: 'City Pharmacy', amounts: [64_000, 92_000, 48_000, 115_000, 71_000, 58_000] },
]
/** The day the household pays its card in full, and the payment to Meera Nair it makes each month. */
export const EXAMPLE_CARD_PAID = { day: 26, hm: '10:00' } as const
export const EXAMPLE_FAMILY = { handle: 'meera.nair@upi', day: 20, hm: '19:00', amount: 500_000, memo: 'For the month' } as const
/**
 * The investing instructions. Five funds, each monthly, signed at the opening: together 5,000 rupees a month, so that with the goal's
 * monthly share they fit what the example has to spare each month (its income less its everyday spending, instalments and bills due).
 * Three shares, each bought once, by a one-time instruction signed the day before, in a later month (month index from the opening):
 * shares bought over the months from savings, so they add nothing to what leaves each month.
 */
export const EXAMPLE_SIPS: readonly { instrumentId: string; amount: number; day: number; at: string; month: number; once?: true }[] = [
  { instrumentId: 'amfi:120716', amount: 150_000, day: 7, at: '10:00', month: 0 }, // an index fund (UTI Nifty 50)
  { instrumentId: 'amfi:122639', amount: 150_000, day: 7, at: '10:00', month: 0 }, // a flexi-cap fund (Parag Parikh)
  { instrumentId: 'amfi:148381', amount: 100_000, day: 7, at: '10:00', month: 0 }, // an international fund (Motilal Oswal S&P 500)
  { instrumentId: 'amfi:119788', amount: 50_000, day: 7, at: '10:00', month: 0 }, // a gold fund (SBI Gold)
  { instrumentId: 'amfi:118701', amount: 50_000, day: 7, at: '10:00', month: 0 }, // a liquid fund (Nippon India Liquid)
  { instrumentId: 'xchg:RELIANCE', amount: 1_000_000, day: 8, at: '15:15', month: 1, once: true },
  { instrumentId: 'xchg:HDFCBANK', amount: 1_500_000, day: 8, at: '15:15', month: 2, once: true },
  { instrumentId: 'xchg:TCS', amount: 1_200_000, day: 8, at: '15:15', month: 3, once: true },
]
/** The goal, signed at the opening: its monthly share is QED's own figure for it (goals.ts). */
export const EXAMPLE_GOAL = { name: 'Holiday in Kerala', target: 12_000_000, days: 365 } as const
/** The bills instruction, signed at the opening. */
export const EXAMPLE_BILLS_RULE = { capPerBill: 3_000_000, maxPerMonth: 3_500_000 } as const

const EXAMPLE_NOTE = 'The example household\'s history: written when it opened, dated when it happened, on paper money.'

type Approve = (db: Db, personId: string, userId: string, approvalId: string, docHash: string, sessionHash: string | undefined, now: number) => unknown
interface Signed { programId: string; title: string; kind: string; version: number; contentHash: string; schedule: Schedule | null; params: Record<string, unknown> }
interface Done { actions: number; runs: number; entries: number; skipped: { what: string; why: string }[] }

/** A context whose clock reads `t`: what the household did then is prepared, signed and put in force as it was then. */
const at = (ctx: Ctx, t: number): Ctx => ({ ...ctx, clock: { now: () => t } })

/** The close recorded for an instrument on a day (venues.ts recordedClose, the price boundary's listed reader); undefined when none is. */
const closeOn = (db: Db, id: string, date: string): string | undefined => recordedClose(db, id, date)
const nextWeekday = (date: string): string => { let d = addDays(date, 1); for (;;) { const w = new Date(`${d}T00:00:00Z`).getUTCDay(); if (w !== 0 && w !== 6) return d; d = addDays(d, 1) } }
const weekday = (date: string): boolean => { const w = new Date(`${date}T00:00:00Z`).getUTCDay(); return w !== 0 && w !== 6 }

/** Draft, sign as the example's and put in force an instruction at time t, its next run set after now in the same step. */
function sign(ctx: Ctx, personId: string, t: number, now: number, approve: Approve, input: { kind: string; params: unknown; authority: unknown }): Signed {
  const c = at(ctx, t)
  const draft = saveDraft(c, personId, input)
  const asked = requestProgramApproval(c, personId, draft.programId)
  approve(ctx.db, personId, personId, asked.approvalId, asked.draft.contentHash, undefined, t)
  return ctx.db.tx(() => {
    activateProgram(c, personId, draft.programId, asked.approvalId)
    const row = ctx.db.get<{ title: string; kind: string; live_version: number }>('SELECT title, kind, live_version FROM programs WHERE id = ?', draft.programId)!
    const v = ctx.db.get<{ params_json: string; content_hash: string }>('SELECT params_json, content_hash FROM program_versions WHERE program_id = ? AND version = ?', draft.programId, row.live_version)!
    const params = JSON.parse(v.params_json) as Record<string, unknown>
    const schedule = (params.schedule as Schedule | undefined) ?? null
    // the runs before now are written below as they happened; the engine makes the next one, after now
    if (schedule) ctx.db.run('UPDATE programs SET next_due_at = ? WHERE id = ?', nextDue(schedule, now), draft.programId)
    return { programId: draft.programId, title: row.title, kind: row.kind, version: row.live_version, contentHash: v.content_hash, schedule, params }
  })
}

/** The runs of a schedule from its signing until `until`, oldest first. */
function dues(s: Schedule, from: number, until: number): number[] {
  const out: number[] = []
  for (let t = firstDue(s, from), i = 0; t !== null && t <= until && i < 400; t = nextDue(s, t), i++) out.push(t)
  return out
}

/** One run of an instruction, finished: told ahead where its terms tell first, then carried out. */
function runRow(db: Db, personId: string, p: Signed, occurrence: string, due: number, state: 'done' | 'blocked', finished: number, reason: string | null, notice: number): string {
  const id = newId('run', due - notice)
  db.tx(() => db.run(`INSERT INTO runs (id, user_id, program_id, version, occurrence, state, trigger_json, due_at, created_at, started_at, finished_at, deadline_at, reason, decision_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, personId, p.programId, p.version, occurrence, state, j({ scheduled: due, example: true }), due, due - notice, due, finished, notice ? due : null, reason, j({ example: true })))
  return id
}

interface ActionIn { id: string; personId: string; kind: 'payment' | 'order'; venue: string; origin: 'program' | 'owner'; economicId: string; params: Record<string, unknown>; created: number; done: number; runId?: string; program?: Signed; occurrence?: string; approvalId?: string | null; instrument?: Instrument; venueBody?: Record<string, unknown>; entries: { id: string; ref: string; seq: number }[]; what: string; result: Record<string, unknown> }
/** The finished action, its receipt and the action's link to it: as execute.ts records an action it has carried out and reconciled. */
function finished(db: Db, a: ActionIn): string {
  return db.tx(() => {
  const id = a.id
  const times = { created: a.created, decided: a.created, submitting: a.created, submitted: a.created, executed: a.done, reconciled: a.done }
  db.run(`INSERT INTO actions (id, user_id, run_id, program_id, origin, kind, venue, economic_id, state, params_json, policy_json, result_json, times_json, recon_state, approval_id, attempt, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'done', ?, ?, ?, ?, 'reconciled', ?, 1, ?, ?)`,
    id, a.personId, a.runId ?? null, a.program?.programId ?? null, a.origin, a.kind, a.venue, a.economicId, j(a.params), j({ decidedAt: a.created, checks: [], example: true }), j(a.result), j(times), a.approvalId ?? null, a.created, a.done)
  const ap = a.approvalId ? db.get<{ id: string; doc_hash: string; method: string | null; confirmed_at: number | null }>('SELECT id, doc_hash, method, confirmed_at FROM approvals WHERE id = ?', a.approvalId) : undefined
  const r = issueReceipt(db, a.personId, a.kind, id, {
    what: a.what, outcome: 'done', reason: null, origin: a.origin,
    program: a.program ? { id: a.program.programId, title: a.program.title, kind: a.program.kind, version: a.program.version, contentHash: a.program.contentHash, occurrence: a.occurrence ?? null, runId: a.runId ?? null } : null,
    approval: ap ? { id: ap.id, documentHash: ap.doc_hash, method: ap.method, confirmedAt: ap.confirmed_at } : null,
    decision: { decidedAt: a.created, checks: [] },
    ...(a.instrument ? { instrument: { id: a.instrument.id, name: a.instrument.name, unit: 'units', scale: a.instrument.baseScale } } : {}),
    venue: a.venueBody ?? { name: a.venue, state: 'done' }, ledgerEntries: a.entries.map((e) => e.seq), reconciliation: { state: 'reconciled', breaks: [], checkedAt: a.done },
    times, economicId: a.economicId, params: a.params, example: EXAMPLE_NOTE,
  }, a.done)
  db.run('UPDATE actions SET receipt_id = ? WHERE id = ?', r.id, id)
  if (a.approvalId) db.run('UPDATE approvals SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL', a.created, a.approvalId)
  return id
  })
}

/** The paper rail's reference of a past payment (its result and its settled entry say the same). */
const railRefOf = (economicId: string): string => `UPI${economicId.replace(/[^A-Za-z0-9]/g, '').slice(-12).toUpperCase()}`
/** What execute.ts settlePayment writes on a settled payment's result: the rail, its state and reference, and what moved. */
const paidResult = (params: Record<string, unknown>, economicId: string): Record<string, unknown> => ({
  rail: params.rail ?? 'upi', railState: 'settled', railReference: railRefOf(economicId), railReason: null,
  movedPaise: (BigInt(String(params.amount)) + BigInt(String(params.charge ?? '0'))).toString(), railNote: null,
})
/** A payment the rail carried and settled, with its two entries (execute.ts: the money set aside onto the rail, then settled). */
function payment(db: Db, a: { personId: string; actionId: string; economicId: string; params: Record<string, unknown>; at: number; settleMs: number; approvalId?: string | null; memo: string }): { id: string; ref: string; seq: number }[] {
  const amount = BigInt(String(a.params.amount)), purpose = String(a.params.purpose), goalId = typeof a.params.goalId === 'string' ? a.params.goalId : null
  const dest = purpose === 'card' ? 'card' : purpose === 'goal' && goalId ? goalAccount(goalId) : 'exp:spend'
  if (purpose === 'goal' && goalId) ensureGoalAccount(db, a.personId, goalId, String(a.params.payeeName))
  const railRef = railRefOf(a.economicId)
  const sent = post(db, { userId: a.personId, ts: a.at, kind: 'payment-sent', ref: `pay:${a.economicId}:out`, memo: purpose === 'goal' ? `Set aside for ${String(a.params.payeeName)}` : `To ${String(a.params.payeeName)}: ${a.memo}`, meta: { actionId: a.actionId, paper: true, example: true, payee: a.params.payeeHandle },
    movement: { at: 'opened', source: 'action', key: a.economicId, kind: 'payment', counterparty: 'paper-rail', rail: 'paper-rail', legs: { bank: 'paper-bank', 'clear:pay': 'transit:paper-rail' }, approvalId: a.approvalId ?? null, economicId: a.economicId },
    lines: [{ account: 'clear:pay', amount }, { account: 'bank', amount: -amount }] })
  const settled = post(db, { userId: a.personId, ts: a.at + a.settleMs, kind: 'payment-settled', ref: `pay:${a.economicId}:settle`, memo: purpose === 'goal' ? `Set aside for ${String(a.params.payeeName)}` : `Paid ${String(a.params.payeeName)}: ${a.memo}`, meta: { actionId: a.actionId, paper: true, example: true, payee: a.params.payeeHandle, purpose, rail: a.params.rail, railReference: railRef },
    movement: { at: 'booked', source: 'action', key: a.economicId, kind: 'payment', counterparty: 'paper-rail', rail: 'paper-rail', legs: { 'clear:pay': 'transit:paper-rail', ...paperBankLeg(dest) }, outsideRef: railRef },
    lines: [{ account: dest, amount }, { account: 'clear:pay', amount: -amount }] })
  return [{ id: sent.id, ref: `pay:${a.economicId}:out`, seq: sent.seq }, { id: settled.id, ref: `pay:${a.economicId}:settle`, seq: settled.seq }]
}

function position(db: Db, personId: string, inst: Instrument): string {
  ensureAccount(db, personId, `pos:${inst.id}`, 'asset', inst.base_asset, inst.name, true, { instrumentId: inst.id })
  ensureAccount(db, personId, `trade:${inst.base_asset}`, 'trading', inst.base_asset, `${inst.base_asset} exchanged for rupees`, false) // rupee-ok: the trading account of a rupee-quoted fund or share, named as execute.ts names it; the example is a rupee household
  return `pos:${inst.id}`
}

/** The venue's own order and fill rows (the registrar's and the exchange's books, which a later sale or redemption reads). */
function venueRows(db: Db, a: { venue: string; economicId: string; personId: string; inst: Instrument; type: string; amount: bigint; qty: bigint; price: string; gross: bigint; fee: bigint; tax: bigint; placed: number; filled: number; navDate: string | null; meta: Record<string, unknown>; note: string }): string {
  const orderId = newId('pvo', a.placed), fillId = newId('pvf', a.filled)
  db.tx(() => {
  db.run(`INSERT INTO pv_orders (id, venue, client_ref, user_id, instrument_id, side, type, qty, amount, limit_price, stop_price, max_slippage_bps, state, reject_reason, filled_qty, filled_amount, fees, taxes, created_at, updated_at, meta_json, funds_at) VALUES (?, ?, ?, ?, ?, 'buy', ?, NULL, ?, NULL, NULL, NULL, 'filled', NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
    orderId, a.venue, a.economicId, a.personId, a.inst.id, a.type, Number(a.amount), Number(a.qty), Number(a.gross), Number(a.fee), Number(a.tax), a.placed, a.filled, j({ ...a.meta, example: true }), a.venue === 'paper-mf' ? a.placed + FUND_PAY_IN_MS : null)
  db.run(`INSERT INTO pv_fills (id, order_id, user_id, instrument_id, side, ts, effective_date, qty, price, amount, fee, tax, cash_at, cash_done, snapshot_id, note) VALUES (?, ?, ?, ?, 'buy', ?, ?, ?, ?, ?, ?, ?, NULL, 1, NULL, ?)`,
    fillId, orderId, a.personId, a.inst.id, a.filled, a.navDate, Number(a.qty), a.price, Number(a.gross), Number(a.fee), Number(a.tax), a.note)
  })
  return fillId
}

/** A fund bought at a run: paid to the fund house, then units allotted at the NAV of its NAV day, as the fund desk does. */
function fundRun(db: Db, personId: string, p: Signed, inst: Instrument, amount: bigint, due: number, now: number, runId: string, occurrence: string): { entries: number } | { why: string } {
  const placed = due, ent = navEntitlement(inst, 'buy', placed + FUND_PAY_IN_MS)
  const allotAt = Math.max(placed + FUND_PAY_IN_MS + 8_000, istInstant(nextWeekday(ent.minNavDate), '10:00'))
  if (allotAt >= now) return { why: 'Its units would be allotted after now.' }
  const nav = allotmentNav(db, inst.id, ent.minNavDate, zonedParts(allotAt, 'Asia/Kolkata').date)
  if (!nav) return { why: `No NAV on record for ${ent.minNavDate}.` }
  const economicId = `${p.programId}#${occurrence}#0`
  const stamp = fundStamp(db, amount, 'half'), net = amount - stamp
  const units = quantityFor(net, inst.quoteScale, parsePrice(nav.value), inst.baseScale, 'down')
  if (units <= 0n) return { why: 'The amount buys less than one thousandth of a unit.' }
  const pos = position(db, personId, inst)
  const actionId = newId('act', placed)
  const paid = post(db, { userId: personId, ts: placed, kind: 'fund-purchase-paid', ref: `mf:${economicId}:pay`, memo: `To buy ${inst.name}`, meta: { actionId, paper: true, example: true },
    movement: { at: 'opened', source: 'action', key: economicId, kind: 'fund-purchase', counterparty: 'paper-mf', rail: 'registrar', legs: { bank: 'paper-bank', 'clear:mf': 'transit:mf' }, economicId },
    lines: [{ account: 'clear:mf', amount }, { account: 'bank', amount: -amount }] })
  const fillId = venueRows(db, { venue: 'paper-mf', economicId, personId, inst, type: 'nav', amount, qty: units, price: nav.value, gross: net, fee: 0n, tax: stamp, placed, filled: allotAt, navDate: nav.value_date, meta: { ...ent }, note: 'Paper allotment at the published NAV; not processed by the fund house.' })
  const qtyText = (Number(units) / 10 ** inst.baseScale).toLocaleString('en-IN', { maximumFractionDigits: inst.baseScale })
  const allotted = post(db, { userId: personId, ts: allotAt, kind: 'fund-units-allotted', ref: `fill:${fillId}`, memo: `${qtyText} units of ${inst.name} at NAV ₹${nav.value} of ${nav.value_date}`, meta: { actionId, paper: true, example: true, fillId, price: nav.value, navDate: nav.value_date },
    movement: { at: 'booked', source: 'action', key: economicId, kind: 'fund-purchase', counterparty: 'paper-mf', rail: 'registrar', legs: { [pos]: 'paper-mf', 'clear:mf': 'transit:mf' }, outsideRef: fillId },
    lines: [{ account: pos, amount: units }, { account: `trade:${inst.base_asset}`, amount: -units }, { account: 'trade:INR', amount: net }, { account: 'exp:stamp', amount: stamp }, { account: 'clear:mf', amount: -amount }] })
  openLot(db, personId, inst.id, units, net + stamp, allotAt, allotted.id)
  finished(db, { id: actionId, personId, kind: 'order', venue: 'paper-mf', origin: 'program', economicId, params: { instrumentId: inst.id, side: 'buy', type: 'nav', amount: amount.toString() }, created: placed, done: allotAt, runId, program: p, occurrence, instrument: inst,
    venueBody: { name: 'paper-mf', clientRef: economicId, state: 'filled', fills: [{ id: fillId, executedAt: allotAt, navDate: nav.value_date, qty: units.toString(), price: nav.value, amount: net.toString(), fee: '0', tax: stamp.toString(), cashAt: null }] },
    entries: [{ id: paid.id, ref: `mf:${economicId}:pay`, seq: paid.seq }, { id: allotted.id, ref: `fill:${fillId}`, seq: allotted.seq }], what: `Buy ${homeMoneyExact(Number(amount))} of ${inst.name}`,
    result: { venueState: 'filled', filledQty: units.toString(), filledAmount: net.toString(), fees: '0', taxes: stamp.toString(), movedPaise: (net + stamp).toString(), fills: 1, rejectReason: null, navEntitledFrom: ent.minNavDate, venueNote: null, payoutAt: null,
      registrarAt: placed, fundsAt: placed + FUND_PAY_IN_MS, allottedAt: allotAt, navDate: nav.value_date, navPrice: nav.value, cutoff: ent.cutoff, beforeCutoff: ent.beforeCutoff } })
  return { entries: 2 }
}

/** Shares bought at a run: whole shares at the day's recorded close, the price, fees and stamp duty out of the bank (execute.ts bookFill). */
function shareRun(db: Db, personId: string, p: Signed, inst: Instrument, amount: bigint, due: number, runId: string, occurrence: string, close: string): { entries: number } | { why: string } {
  const price = parsePrice(close)
  let qty = quantityFor(amount, inst.quoteScale, price, inst.baseScale, 'down')
  const costOf = (q: bigint) => { const gross = notional(q, inst.baseScale, price, inst.quoteScale, 'up'); const c = securityCosts(db, inst, 'buy', gross); return { gross, fee: c.fee, tax: c.tax } }
  while (qty > 0n && (() => { const c = costOf(qty); return c.gross + c.fee + c.tax > amount })()) qty -= 1n
  if (qty <= 0n) return { why: 'The amount buys less than one share at the day\'s close, with its costs.' }
  const { gross, fee, tax } = costOf(qty), cash = gross + fee + tax
  const economicId = `${p.programId}#${occurrence}#0`, filledAt = due + 30_000, actionId = newId('act', due)
  const pos = position(db, personId, inst)
  const fillId = venueRows(db, { venue: 'paper-exchange', economicId, personId, inst, type: 'market', amount, qty, price: close, gross, fee, tax, placed: due, filled: filledAt, navDate: zonedParts(due, 'Asia/Kolkata').date, meta: { closeOf: zonedParts(due, 'Asia/Kolkata').date }, note: 'The example household\'s history: bought at the close recorded for its day, on paper.' })
  const priceWords = `₹${Number(close).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
  const e = post(db, { userId: personId, ts: filledAt, kind: 'buy', ref: `fill:${fillId}`, memo: `Bought ${qty.toString()} shares of ${inst.name} at ${priceWords}`, meta: { actionId, paper: true, example: true, fillId, price: close },
    movement: { at: 'booked', source: 'action', kind: 'fill', counterparty: 'paper-exchange', rail: 'paper-exchange', legs: { [pos]: 'paper-exchange', bank: 'paper-bank' }, outsideRef: fillId, economicId },
    lines: [{ account: pos, amount: qty }, { account: `trade:${inst.base_asset}`, amount: -qty }, { account: 'trade:INR', amount: gross }, { account: 'exp:fees', amount: fee }, { account: 'exp:stamp', amount: tax }, { account: 'bank', amount: -cash }] })
  openLot(db, personId, inst.id, qty, cash, filledAt, e.id)
  finished(db, { id: actionId, personId, kind: 'order', venue: 'paper-exchange', origin: 'program', economicId, params: { instrumentId: inst.id, side: 'buy', type: 'market', amount: amount.toString() }, created: due, done: filledAt, runId, program: p, occurrence, instrument: inst,
    venueBody: { name: 'paper-exchange', clientRef: economicId, state: 'filled', fills: [{ id: fillId, executedAt: filledAt, navDate: null, qty: qty.toString(), price: close, amount: gross.toString(), fee: fee.toString(), tax: tax.toString(), cashAt: null }] },
    entries: [{ id: e.id, ref: `fill:${fillId}`, seq: e.seq }], what: `Buy ${homeMoneyExact(Number(amount))} of ${inst.name}`,
    result: { venueState: 'filled', filledQty: qty.toString(), filledAmount: gross.toString(), fees: fee.toString(), taxes: tax.toString(), movedPaise: cash.toString(), fills: 1, rejectReason: null, navEntitledFrom: null, venueNote: null, payoutAt: null } })
  return { entries: 1 }
}

/** The day of the month each bill falls due; the electricity bill on the day of the one on record now, so no month has two. */
function billDay(b: (typeof EXAMPLE_BILLS)[number], now: number, zone: string): number {
  return b.day ?? zonedParts(now + EXAMPLE_BILL_NOW.inDays * DAY, zone).d
}
/** The instant of a day of a month (the month's last day where it has fewer) at hm. */
function dayIn(y: number, m: number, day: number, hm: string, zone: string): number {
  const len = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return zonedInstant(`${y}-${p2(m)}-${p2(Math.min(day, len))}`, hm, zone)
}

type Ev = { at: number; order: number; run: () => Promise<void> | void }

/**
 * Write the example's months from its opening (`opened`) until now: see the header. Returns what was written and what was not, and why;
 * the audit says the same (example.months).
 */
export async function seedExampleMonths(ctx: Ctx, personId: string, opened: number, approve: Approve): Promise<Done> {
  const { db } = ctx
  const now = ctx.clock.now()
  const profile = getProfile(db, personId)
  const zone = zoneOf(profile)
  const done: Done = { actions: 0, runs: 0, entries: 0, skipped: [] }
  const payeeOf = (handle: string) => db.get<{ id: string; name: string }>('SELECT id, name FROM payees WHERE user_id = ? AND handle = ?', personId, handle)
  const evs: Ev[] = []
  const add = (t: number, order: number, run: Ev['run']): void => { if (t > opened && t < now) evs.push({ at: t, order, run }) }
  const o = zonedParts(opened, zone)
  const months: { y: number; m: number; k: number }[] = []
  for (let i = o.y * 12 + (o.m - 1), k = 0; ; i++, k++) {
    const y = Math.floor(i / 12), m = (i % 12) + 1
    if (zonedInstant(`${y}-${p2(m)}-01`, '00:00', zone) > now) break
    months.push({ y, m, k })
  }

  // the instructions signed at the opening (a minute apart) and those signed later, each at its own time
  const signed = new Map<string, Signed>()
  const signAt = (key: string, t: number, input: { kind: string; params: unknown; authority: unknown }): void => { signed.set(key, sign(ctx, personId, t, now, approve, input)) }
  const yearOn = (t: number) => t + 365 * DAY
  add(opened + 60_000, 0, () => signAt('bills', opened + 60_000, { kind: 'bills', params: { payeeHandles: EXAMPLE_BILLS.map((b) => b.handle), capPerBill: EXAMPLE_BILLS_RULE.capPerBill, leadMinutes: 0 }, authority: { expiresAt: yearOn(opened), runMode: 'notify', noticeSec: 3600, maxPerRun: EXAMPLE_BILLS_RULE.capPerBill, maxPerMonth: EXAMPLE_BILLS_RULE.maxPerMonth } }))
  add(opened + 120_000, 0, () => signAt('goal', opened + 120_000, { kind: 'goal', params: { name: EXAMPLE_GOAL.name, target: EXAMPLE_GOAL.target, date: zonedParts(opened + EXAMPLE_GOAL.days * DAY, zone).date }, authority: { expiresAt: yearOn(opened), runMode: 'notify', noticeSec: 3600 } }))
  for (const [n, s] of EXAMPLE_SIPS.entries()) {
    const mo = months[s.month]
    if (!mo) continue
    if (s.once) {
      // bought once, on the first weekday from its day, signed at 20:00 the evening before
      let date = zonedParts(dayIn(mo.y, mo.m, s.day, '12:00', zone), zone).date
      if (!weekday(date)) date = nextWeekday(date)
      const runAt = zonedInstant(date, s.at, zone), t = runAt - (zonedParts(runAt, zone).minutes - 20 * 60 + 24 * 60) * 60_000
      // signed only where its day's close is on record, so it is never left in force with a run that could not be made
      if (runAt >= now || !closeOn(db, s.instrumentId, date)) { done.skipped.push({ what: `${s.instrumentId} on ${date}`, why: 'No close on record for its day.' }); continue }
      add(t, 0, () => signAt(s.instrumentId, t, { kind: 'invest', params: { instrumentId: s.instrumentId, amount: s.amount, schedule: { type: 'once', at: runAt } }, authority: { expiresAt: yearOn(t), runMode: 'auto', noticeSec: 0, maxPerRun: s.amount, maxPerMonth: s.amount } }))
      continue
    }
    const t = opened + (3 + n) * 60_000
    add(t, 0, () => signAt(s.instrumentId, t, { kind: 'invest', params: { instrumentId: s.instrumentId, amount: s.amount, schedule: { type: 'monthly', day: s.day, at: s.at } }, authority: { expiresAt: yearOn(t), runMode: 'auto', noticeSec: 0, maxPerRun: s.amount, maxPerMonth: s.amount } }))
  }
  // runs of the scheduled instructions are added once each is signed (their schedules are their own): queued from the signing event
  const scheduleRuns = (key: string): void => {
    const p = signed.get(key)!
    if (!p.schedule) return
    const signedAt = db.get<{ t: number }>('SELECT approved_at t FROM program_versions WHERE program_id = ? AND version = ?', p.programId, p.version)!.t
    for (const due of dues(p.schedule, signedAt, now)) {
      const occurrence = p.schedule.type === 'once' ? 'once' : new Date(due).toISOString()
      if (p.kind === 'goal') {
        add(due, 2, () => {
          const amount = BigInt(Number(p.params.amount))
          db.tx(() => {
            const runId = runRow(db, personId, p, occurrence, due, 'done', due + 1_000, null, 3600_000)
            const economicId = `${p.programId}#${occurrence}#0`
            const params = { payeeHandle: SETASIDE_HANDLE, payeeName: String(p.params.name), amount: amount.toString(), rail: 'internal', purpose: 'goal', charge: '0', goalId: p.programId }
            const actionId = newId('act', due)
            const entries = payment(db, { personId, actionId, economicId, params, at: due, settleMs: 1_000, memo: String(p.params.name) })
            finished(db, { id: actionId, personId, kind: 'payment', venue: 'paper-rail', origin: 'program', economicId, params, created: due, done: due + 1_000, runId, program: p, occurrence, entries, what: `Set aside ${homeMoneyExact(Number(amount))} for ${String(p.params.name)}`, result: paidResult(params, economicId) })
            done.runs++; done.actions++; done.entries += entries.length
          })
        })
        continue
      }
      const inst = instrument(db, String(p.params.instrumentId))!
      add(due, 2, () => db.tx(() => {
        const amount = BigInt(Number(p.params.amount))
        if (inst.kind === 'mutual_fund') {
          // the run is written with its action in one step, or neither
          const runId = runRow(db, personId, p, occurrence, due, 'done', due, null, 0)
          const r = fundRun(db, personId, p, inst, amount, due, now, runId, occurrence)
          if ('why' in r) { db.run('DELETE FROM runs WHERE id = ?', runId); done.skipped.push({ what: `${inst.name} on ${zonedParts(due, zone).date}`, why: r.why }); return }
          done.runs++; done.actions++; done.entries += r.entries
          return
        }
        const date = zonedParts(due, zone).date
        if (!weekday(date)) {
          runRow(db, personId, p, occurrence, due, 'blocked', due, 'The exchange was closed on that day, so nothing was bought: a run on a day the exchange is closed is refused, not delayed.', 0)
          done.runs++
          return
        }
        const close = closeOn(db, inst.id, date)
        if (!close) { done.skipped.push({ what: `${inst.name} on ${date}`, why: 'No close on record for its day.' }); return }
        const runId = runRow(db, personId, p, occurrence, due, 'done', due + 30_000, null, 0)
        const r = shareRun(db, personId, p, inst, amount, due, runId, occurrence, close)
        if ('why' in r) { db.run('DELETE FROM runs WHERE id = ?', runId); done.skipped.push({ what: `${inst.name} on ${date}`, why: r.why }); return }
        done.runs++; done.actions++; done.entries += r.entries
        // a one-time instruction is complete once it has run (runner.ts)
        if (p.schedule?.type === 'once') {
          db.run(`UPDATE programs SET state = 'completed', next_due_at = NULL, updated_at = ? WHERE id = ?`, due + 30_000, p.programId)
          programEvent(db, p.programId, personId, 'completed', 'engine', { why: 'It was scheduled to run once.' }, due + 30_000)
        }
      }))
    }
  }
  for (const { y, m, k } of months) {
    const ym = `${y}-${p2(m)}`
    // the paper bank's own events (bank.ts): the salary on its day at 09:30, the instalments on theirs at 09:00, interest on the 1st
    add(dayIn(y, m, profile.incomeDay, '09:30', zone), 1, () => {
      const e = post(db, { userId: personId, ts: dayIn(y, m, profile.incomeDay, '09:30', zone), kind: 'income-salary', ref: `salary:${ym}`, memo: 'Salary (paper)', meta: { paper: true, example: true },
        movement: { at: 'booked', source: 'engine:bank', kind: 'salary', counterparty: 'paper-bank', rail: 'paper-bank', legs: { bank: 'paper-bank' } },
        lines: [{ account: 'bank', amount: BigInt(profile.income) }, { account: 'inc:salary', amount: -BigInt(profile.income) }] })
      if (!e.duplicate) done.entries++
    })
    const monthStart = zonedInstant(`${ym}-01`, '00:10', zone)
    add(monthStart, 1, () => {
      const prev = zonedParts(monthStart - DAY, zone), prevYm = `${prev.y}-${p2(prev.m)}`
      const from = Math.max(zonedInstant(`${prevYm}-01`, '00:00', zone), opened), to = zonedInstant(`${ym}-01`, '00:00', zone)
      const days = BigInt(Math.max(1, Math.round((to - from) / DAY)))
      const owed = -averageDailyBalance(db, personId, 'card', from, to)
      const cardInt = owed > 0n ? mulDiv(owed * days, parseDec(String(term(db, 'rate.card')?.value.apr ?? '0.43'), 12), pow10(12) * 365n, 'half') : 0n
      if (cardInt > 0n) {
        post(db, { userId: personId, ts: monthStart, kind: 'card-interest', ref: `cardint:${prevYm}`, memo: `Card interest for ${prevYm} (paper)`, meta: { paper: true, example: true, averageOwed: owed.toString(), days: Number(days), termId: 'rate.card' },
          movement: { at: 'booked', source: 'engine:bank', kind: 'card-interest', counterparty: 'paper-bank', rail: 'paper-bank', legs: {}, direction: 'out' },
          lines: [{ account: 'exp:interest', amount: cardInt }, { account: 'card', amount: -cardInt }] })
        done.entries++
      }
      const avg = averageDailyBalance(db, personId, 'bank', from, to)
      const savInt = avg > 0n ? mulDiv(avg * days, parseDec(String(term(db, 'rate.savings')?.value.apr ?? '0.0275'), 12), pow10(12) * 365n, 'half') : 0n
      if (savInt > 0n) {
        post(db, { userId: personId, ts: monthStart, kind: 'savings-interest', ref: `savint:${prevYm}`, memo: `Savings interest for ${prevYm} (paper)`, meta: { paper: true, example: true, averageBalance: avg.toString(), days: Number(days), termId: 'rate.savings' },
          movement: { at: 'booked', source: 'engine:bank', kind: 'savings-interest', counterparty: 'paper-bank', rail: 'paper-bank', legs: { bank: 'paper-bank' } },
          lines: [{ account: 'bank', amount: savInt }, { account: 'inc:interest', amount: -savInt }] })
        done.entries++
      }
    })
    for (const [code, emi, rateId, fallback, label] of [['loan:personal', profile.personalLoanEmi, 'rate.loan.personal', '0.14', 'Personal loan'], ['loan:home', profile.homeLoanEmi, 'rate.loan.home', '0.0875', 'Home loan']] as const) {
      const emiAt = dayIn(y, m, profile.emiDay, '09:00', zone)
      add(emiAt, 1, () => {
        const owed = balance(db, personId, code)
        if (emi <= 0 || owed <= 0n) return
        const interest = mulDiv(owed, parseDec(String(term(db, rateId)?.value.apr ?? fallback), 12), pow10(12) * 12n, 'half')
        let principal = BigInt(emi) - interest
        if (principal < 0n) principal = 0n
        if (principal > owed) principal = owed
        const total = principal + interest
        post(db, { userId: personId, ts: emiAt, kind: 'loan-instalment', ref: `emi:${code}:${ym}`, memo: `${label} instalment (paper)`, meta: { paper: true, example: true, principal: principal.toString(), interest: interest.toString() },
          movement: { at: 'booked', source: 'engine:bank', kind: 'instalment', counterparty: 'paper-bank', rail: 'paper-bank', legs: { bank: 'paper-bank' } },
          lines: [{ account: code, amount: principal }, { account: 'exp:interest', amount: interest }, { account: 'bank', amount: -total }] })
        done.entries++
      })
    }
    // card spending on the card (the card issuer's records, as the paper bank keeps them)
    for (const [n, c] of EXAMPLE_CARD.entries()) {
      const t = dayIn(y, m, c.day, c.hm, zone), amount = BigInt(c.amounts[k % c.amounts.length]!)
      add(t, 1, () => {
        post(db, { userId: personId, ts: t, kind: 'card-purchase', ref: `card:${ym}:${n}`, memo: `${c.label} at ${c.merchant}, on the card (paper)`, meta: { paper: true, example: true, merchant: c.merchant },
          movement: { at: 'booked', source: 'engine:bank', kind: 'payment', counterparty: 'paper-bank', rail: 'paper-bank', legs: {}, direction: 'out' },
          lines: [{ account: 'exp:spend', amount }, { account: 'card', amount: -amount }] })
        done.entries++
      })
    }
    // the bills, paid by the bills instruction an hour after it told the household (its terms: notify, an hour ahead)
    for (const b of EXAMPLE_BILLS) {
      const due = dayIn(y, m, billDay(b, now, zone), b.hm, zone), amount = b.amounts[k % b.amounts.length]!
      add(due, 2, () => db.tx(() => {
        const p = signed.get('bills'), payee = payeeOf(b.handle)
        if (!p || !payee) { done.skipped.push({ what: `${b.memo} of ${ym}`, why: 'Its instruction or payee is not on record.' }); return }
        const billId = newId('bil', due - 6 * DAY)
        db.run(`INSERT INTO bills (id, user_id, payee_id, amount, due_at, memo, state, action_id, created_at) VALUES (?, ?, ?, ?, ?, ?, 'paid', NULL, ?)`, billId, personId, payee.id, amount, due, `${b.memo}, ${ym}`, Math.max(opened, due - 6 * DAY))
        const occurrence = `bill:${billId}`
        const runId = runRow(db, personId, p, occurrence, due, 'done', due + 3_000, null, 3600_000)
        const economicId = `${p.programId}#${occurrence}#0`
        const params = { payeeHandle: b.handle, payeeName: payee.name, amount: String(amount), rail: 'upi', purpose: 'bill', charge: '0', billId, memo: `${b.memo}, ${ym}` }
        const actionId = newId('act', due)
        const entries = payment(db, { personId, actionId, economicId, params, at: due, settleMs: 3_000, memo: `${b.memo}, ${ym}` })
        const id = finished(db, { id: actionId, personId, kind: 'payment', venue: 'paper-rail', origin: 'program', economicId, params, created: due, done: due + 3_000, runId, program: p, occurrence, entries, what: `Pay ${homeMoneyExact(amount)} to ${payee.name}`, result: paidResult(params, economicId) })
        db.run(`UPDATE bills SET action_id = ? WHERE id = ?`, id, billId)
        done.runs++; done.actions++; done.entries += entries.length
      }))
    }
    // the household's own payments, prepared and approved as the example's at their time: Meera Nair each month, and the card in full
    const family = dayIn(y, m, EXAMPLE_FAMILY.day, EXAMPLE_FAMILY.hm, zone)
    add(family, 3, async () => {
      const payee = payeeOf(EXAMPLE_FAMILY.handle)
      if (!payee) return
      await ownPayment(ctx, personId, family, approve, { kind: 'payment', purpose: 'spend', payeeId: payee.id, amount: EXAMPLE_FAMILY.amount, memo: EXAMPLE_FAMILY.memo }, done, `Pay ${homeMoneyExact(EXAMPLE_FAMILY.amount)} to ${payee.name}`, EXAMPLE_FAMILY.memo)
    })
    const cardPaid = dayIn(y, m, EXAMPLE_CARD_PAID.day, EXAMPLE_CARD_PAID.hm, zone)
    add(cardPaid, 3, async () => {
      const owed = balance(db, personId, 'card')
      if (owed <= 0n) return
      await ownPayment(ctx, personId, cardPaid, approve, { kind: 'payment', purpose: 'card', amount: Number(owed) }, done, `Pay ${homeMoneyExact(Number(owed))} to your credit card`, 'the statement in full')
    })
  }

  // in time order: an instruction is signed before its first run; each event is posted in the order it happened
  const ran = new Set<string>()
  for (;;) {
    evs.sort((a, b) => a.at - b.at || a.order - b.order)
    const next = evs.shift()
    if (!next) break
    await next.run()
    for (const key of signed.keys()) if (!ran.has(key)) { ran.add(key); scheduleRuns(key) }
  }
  audit(db, now, personId, 'owner', 'example.months', personId, { opened, months: EXAMPLE_MONTHS, actions: done.actions, runs: done.runs, entries: done.entries, skipped: done.skipped })
  return done
}

/** One payment the household made itself: its sheet at that time, the example's own approval, then carried out and settled on paper. */
async function ownPayment(ctx: Ctx, personId: string, t: number, approve: Approve, raw: Record<string, unknown>, done: Done, what: string, memo: string): Promise<void> {
  const { db } = ctx
  const pv = await previewAction(at(ctx, t), personId, raw)
  if (pv.refusal) { done.skipped.push({ what, why: pv.refusal }); return }
  approve(db, personId, personId, pv.approvalId, pv.docHash, undefined, t + 20_000)
  const sheet = getApproval(db, personId, pv.approvalId)
  // the action is the one its approved document states (owner.ts submitApprovedAction reads the same fields)
  const doc = sheet ? readApprovalDocument<{ economicId: string; action: { params: Record<string, unknown> } }>(sheet).doc : null
  if (!doc) { done.skipped.push({ what, why: 'Its approval was not kept.' }); return }
  const params = doc.action.params
  const economicId = doc.economicId
  const start = t + 30_000, settle = 3_000
  db.tx(() => {
    const actionId = newId('act', start)
    const entries = payment(db, { personId, actionId, economicId, params, at: start, settleMs: settle, approvalId: pv.approvalId, memo })
    finished(db, { id: actionId, personId, kind: 'payment', venue: 'paper-rail', origin: 'owner', economicId, params, created: start, done: start + settle, approvalId: pv.approvalId, entries, what, result: paidResult(params, economicId) })
    done.actions++; done.entries += entries.length
  })
}
