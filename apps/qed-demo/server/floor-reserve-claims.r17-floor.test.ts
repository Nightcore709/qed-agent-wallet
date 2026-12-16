/**
 * R17 FLOOR lane: each thing the code and the documents claim about the floor and the reserve, as one exact statement with the smallest
 * household that tests it. The owner's question (10 Dec 2026): does "the reserve looks 150 days ahead" hold once a household sets its own
 * floor? Report: docs/handoff/r17/floor-check.md. Same-model-family work, not an external audit. Every figure is SYNTHETIC paper money.
 *
 * How to read it. The first pass of this lane (commit 73b16b3d) changed no source: a plain test pinned what the build did, in numbers,
 * and a test marked `fails` stated each claim that was not true. The lead then ruled that each be fixed (P1 to P8 in the report). Each
 * of the six claims that was marked `fails` is kept below with its body unchanged and the marker removed ("... claim ... (failed until
 * R17; Pn)"), and passes. The plain test beside each now pins the figures as they are after the fix, and names the figure each replaced
 * in a comment ("until R17: ..."). No test in this file is marked `fails`.
 *
 *   A  what "150 days" is in the code, and its edges
 *   B  the floor's own look-ahead, and what it now shares with the reserve's (P2, P3, P4, P8)
 *   C  K1: a registered bill that the floor's 30 days do not hold, paid by hand (P1)
 *   D  how the floor and the reserve combine, whether a floor is used as set, and what counts as loosening it (P7)
 *   E  other ways bank money leaves, and what each is held to (P5, P6)
 *   F  the second floor check on its own: who must pass it, what it never refuses, what the screens are given (P8)
 *   W  a sentence QED wrote that named the wrong look-ahead
 */
import { describe, expect, it } from 'vitest'
import { addAbroadPayee, payAbroad, prepareAbroad } from './abroad.ts'
import { buildContext } from './ai.ts'
import { recordsTiming } from './ask-timing.ts'
import { bankTick } from './bank.ts'
import { maxOrder } from './capacity.ts'
import { cnhkCapacity } from './cn-hk-api.ts'
import { CnhkDesk, type OrderTermsIn } from './cn-hk-desk.ts'
import { CNHK_PROVIDER, type CnhkQuote, type PriceFeed } from './cn-hk-prices.ts'
import { AppError, istInstant } from './core.ts'
import { getAction, stepAllActions } from './execute.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { withHome } from './home-currency.ts'
import { DEFAULT_OPENING, DEFAULT_PROFILE, defaultsFor, getProfile, openHousehold, type Profile, saveProfile, validateProfile, zoneOf } from './household.ts'
import { available, balance, verifyLedger } from './ledger.ts'
import { HORIZON_DAYS, liquidity, staysLiquid } from './liquidity.ts'
import { changeProfile, pendingBillRemoval, requestBillRemoval } from './loosening.ts'
import { cancelBill, previewAction, recordMoneyIn, submitApprovedAction } from './owner.ts'
import { applyDueChanges, PROTECTION_DELAY_MS } from './passkeys.ts'
import { FLOOR_LATER_CHECK } from './policy.ts'
import { investigate } from './ideas.ts'
import { activateProgram, buildDraft, requestProgramApproval, saveDraft } from './programs.ts'
import { runTick, schedulerTick, triggerTick } from './runner.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { type Kit, makeKit } from './testkit.ts'
import type { Authority, OrderParams, PaymentParams } from './types.ts'
import { billCounted, buyAtRisk, commitments, dueLater, floorDues, overview, worstCase } from './valuation.ts'
import { ZONE as HK_ZONE } from '../shared/cnhk/calendar.ts'
import { LISTINGS } from '../shared/cnhk/identity.ts'
import { parsePx } from '../shared/cnhk/market-rules.ts'
import { zonedInstant } from '../shared/zone.ts'
import { reserveBasisWords } from '../src/lib/reserve.ts'

const DAY = 86_400_000
/** Wednesday 18 November 2026, 10:30 India time: the exchange is open. */
const T0 = istInstant('2026-11-18', '10:30')
const FUND = 'amfi:120716', ETF = 'xchg:NIFTYBEES'
/** A household with nothing but a bank balance and a floor: no debts, no salary, no spending figure, so every figure below is one sum. */
const plain = (bank: number, line: number, profile: Partial<Profile> = {}, start = T0): Kit => makeKit({ start, opening: { bank, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, profile: { income: 0, spending: 0, personalLoanEmi: 0, homeLoanEmi: 0, lateDays: 0, lostSalaries: 0, line, ...profile } })
/** A payee the household has had for a month (these tests are not about a new payee's first day), and a bill of theirs on record. */
const payee = (k: Kit, handle = 'school@upi', name = 'School fees'): string => { const id = `pay_${handle.replace(/\W/g, '')}`; k.db.run('INSERT INTO payees (id, user_id, name, handle, category, created_at, verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, k.userId, name, handle, 'education', k.clock.now() - 30 * DAY, k.clock.now()); return id }
const bill = (k: Kit, payeeId: string, amount: number, dueAt: number): string => { const id = `bill_${amount}_${dueAt}`; k.db.run("INSERT INTO bills (id, user_id, payee_id, amount, due_at, memo, state, created_at) VALUES (?, ?, ?, ?, ?, ?, 'due', ?)", id, k.userId, payeeId, amount, dueAt, 'Term fees', k.clock.now()); return id }
const worst = (k: Kit, now = k.clock.now()) => withHome(k.db, k.userId, () => worstCase(k.db, k.market, k.userId, now, undefined, getProfile(k.db, k.userId)))
const liq = (k: Kit, now = k.clock.now()) => withHome(k.db, k.userId, () => liquidity(k.db, k.userId, now))
/** What is on record to fall due after the worst case's 30 days and inside the reserve's view: what the second floor check counts (R17, P8). */
const later = (k: Kit, now = k.clock.now()) => withHome(k.db, k.userId, () => dueLater(k.db, k.userId, now))
const overviewOf = (k: Kit, now = k.clock.now()) => withHome(k.db, k.userId, () => overview(k.db, k.market, k.userId, now))
/** What a call threw, as its status, code and words; or 'returned'. */
const thrown = (f: () => unknown): { status?: number; code?: string; message: string } => { try { f(); return { message: 'returned' } } catch (e) { const x = e as AppError; return { status: x.status, code: x.code, message: x.message } } }
/** The engine and the desks, a few rounds (two seconds each: the paper rail answers in two). */
async function settle(k: Kit, rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    schedulerTick(k.ctx); triggerTick(k.ctx); runTick(k.ctx)
    await stepAllActions(k.ctx); await k.venues.rail.tick(); await k.venues.funds.tick(); await k.venues.exchange!.tick(); await stepAllActions(k.ctx); runTick(k.ctx)
    k.clock.advance(2100)
  }
}
const checks = (k: Kit, id: string) => getAction(k.db, id)!.policy.checks ?? []
const check = (k: Kit, id: string, name: string) => checks(k, id).find((c) => c.name === name)
/** An owner's action by the real sheet, signed whatever it says. */
async function bySheet(k: Kit, raw: Record<string, unknown>) {
  const pv = await previewAction(k.ctx, k.userId, raw)
  approveWithPasskey(k.db, k.userId, pv.approvalId, k.clock.now())
  const a = submitApprovedAction(k.ctx, k.userId, pv.approvalId)
  return { pv, a, acknowledged: (JSON.parse(pv.document) as { acknowledged: { belowFloor: boolean; intoReserve: boolean; belowFloorWithLaterDues?: true } }).acknowledged }
}
/** An instruction that runs by itself, signed with the passkey as the owner would. */
function instruction(k: Kit, kind: string, params: unknown, authority: Partial<Authority> = {}): string {
  const d = saveDraft(k.ctx, k.userId, { kind, params, authority: { expiresAt: k.clock.now() + 60 * DAY, runMode: 'auto', ...authority } })
  const req = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
  approveWithPasskey(k.db, k.userId, req.approvalId, k.clock.now())
  activateProgram(k.ctx, k.userId, d.programId, req.approvalId)
  return d.programId
}

// ================================================================================================ A: what "150 days" is

describe('A. "It looks 150 days ahead": where the figure comes from and what it covers', () => {
  it('A1. the look-ahead is one constant, 150, and every sentence that states it reads it from the reserve\'s own record', () => {
    expect(HORIZON_DAYS).toBe(150)
    const l = liq(makeKit())
    expect(l.horizonDays).toBe(150)
    // the sentence under every reserve figure (src/lib/reserve.ts), and the reserve's own list of what it does not count
    expect(reserveBasisWords(l, (p) => `₹${p / 100}`)).toBe('Counted: the bills and loan instalments on record, everyday spending of ₹70000 a month, less income certain to arrive, over the next 150 days. Allowed for: a salary up to 5 days late, and 1 salary lost.')
    expect(l.notCounted.at(-1)).toBe('Anything due more than 150 days from now. The look-ahead moves forward a day each day, so a large payment further off than that is not yet being kept for')
  })

  it('A2. the edge, to the minute: "150 days ahead" is today and the next 149 days. A bill due at 23:59 on day 149 is kept for; one due at 00:00 on day 150 is not, until tomorrow', () => {
    const k = plain(100_000_000, 0)
    const p = payee(k)
    // 18 November + 149 days = 16 April 2027; + 150 days = 17 April 2027
    const inside = bill(k, p, 30_000_000, istInstant('2027-04-16', '23:59'))
    expect(liq(k).need).toBe(30_000_000)
    expect(liq(k).binding).toMatchObject({ date: '2027-04-16', step: 149 })
    k.db.run("UPDATE bills SET state = 'cancelled' WHERE id = ?", inside)
    bill(k, p, 30_000_000, istInstant('2027-04-17', '00:00'))
    expect(liq(k).need).toBe(0)                                  // 150 days from today, to the minute: not in view
    expect(liq(k).free).toBe(100_000_000)                        // all of the bank reads "free to use" today
    expect(liq(k, T0 + DAY).need).toBe(30_000_000)               // and tomorrow ₹3,00,000 of it must stay
  })

  it('A3. past the edge: an instruction may spend today what a bill 150 days out will need, and the bank is short of it tomorrow (the stated limit RISK-042, here in numbers)', async () => {
    // ₹6,00,000 in the bank; a bill of ₹5,00,000 due in 150 days; nothing else. Today nothing must stay, so an instruction's ₹4,00,000
    // purchase is allowed by both checks. Tomorrow the bill is in view: ₹5,00,000 must stay and ₹2,00,000 is there.
    const k = plain(60_000_000, 0)
    bill(k, payee(k), 50_000_000, istInstant('2027-04-17', '09:00'))
    k.nav(FUND, '2026-11-17', '205.0000')
    const id = instruction(k, 'invest', { instrumentId: FUND, amount: 40_000_000, schedule: { type: 'every', minutes: 1 } }, { maxPerRun: 40_000_000, maxPerMonth: 40_000_000 })
    k.clock.advance(61_000); await settle(k, 2)
    const act = k.db.get<{ id: string; state: string }>('SELECT id, state FROM actions WHERE program_id = ?', id)!
    expect(check(k, act.id, 'stays-liquid')).toMatchObject({ ok: true })
    expect(check(k, act.id, 'stays-liquid')!.detail).toMatch(/nothing is due before income arrives/)
    expect(Number(balance(k.db, k.userId, 'bank'))).toBe(20_000_000)
    const next = liq(k, T0 + DAY)
    expect([next.need, next.available, next.short]).toEqual([50_000_000, 20_000_000, 30_000_000])
    expect(next.binding!.step).toBe(149)
    expect(next.sustainable).toBe(false) // "More may be needed than this": the hardest day is where the look-ahead stops
  })

  it('A4. an instalment schedule longer than 150 days: the instalments in the 150 days are kept for, the later ones are not, and the figure says it is still rising', () => {
    // a home loan with ₹20,000 instalments on the 5th and no salary on record: 5 December to 5 April are in view (five), 5 May is not
    const k = makeKit({ start: T0, opening: { bank: 50_000_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 200_000_000 }, profile: { income: 0, spending: 0, personalLoanEmi: 0, homeLoanEmi: 2_000_000, emiDay: 5, line: 0 } })
    const l = liq(k)
    expect(l.need).toBe(5 * 2_000_000)
    expect(l.binding).toMatchObject({ date: '2027-04-05', step: 138 })
    expect(l.binding!.items.map((d) => d.date)).toEqual(['2026-12-05', '2027-01-05', '2027-02-05', '2027-03-05', '2027-04-05'])
    expect(l.sustainable).toBe(false)
  })

  it('A5. the chart draws 120 of the 150 days: a hardest day after day 119 is in the figure and not on the line', () => {
    const k = plain(100_000_000, 0)
    bill(k, payee(k), 30_000_000, T0 + 130 * DAY)
    const l = liq(k)
    expect(l.path).toHaveLength(120)
    expect(l.binding!.step).toBe(130)
    expect(Math.min(...l.path.map((p) => p.low))).toBe(100_000_000) // the line never shows the ₹3,00,000 the figure keeps
    expect(l.free).toBe(70_000_000)
  })

  it('A6. what is in the figure: everyday spending is; money set aside for a waiting order is not (it is out of the bank the figure is compared with)', async () => {
    const k = makeKit({ start: T0, opening: { bank: 50_000_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, profile: { income: 0, spending: 3_000_000, personalLoanEmi: 0, homeLoanEmi: 0, line: 0 } })
    const before = liq(k)
    // ₹30,000 a month of everyday spending, by the day, over 150 days: 13 days of November at 1,000.00, then 31, 31, 28, 31 and 16 days
    expect(before.need).toBe(13 * 100_000 + 31 * 96_775 + 31 * 96_775 + 28 * 107_143 + 31 * 96_775 + 16 * 100_000)
    k.quote(ETF, 'bid', '99.95'); k.quote(ETF, 'ask', '100.00')
    k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(ETF).venue, economicId: 'a6', params: { type: 'limit', purpose: 'manual', instrumentId: ETF, side: 'buy', amount: '10000000', limitPrice: '98.00', validity: { kind: 'gtc' } } as OrderParams })
    await stepAllActions(k.ctx)
    const resting = liq(k)
    expect(resting.need).toBe(before.need)                               // what must stay: unchanged by the order
    expect(resting.available).toBe(before.available - 10_000_000)        // the bank it is compared with: less the ₹1,00,000 set aside
    expect(resting.free).toBe(before.free - 10_000_000)
  })
})

// ================================================================================================ B: what the floor does not share

describe('B. the floor\'s own look-ahead, and what it now shares with the reserve\'s (P2, P3, P4, P8)', () => {
  it('B1. two horizons: the reserve keeps for a bill anywhere in 150 days; the worst case subtracts it only in its last 30 days (to the hour)', () => {
    const k = plain(100_000_000, 60_000_000)
    bill(k, payee(k), 50_000_000, T0 + 45 * DAY)
    expect(liq(k).need).toBe(50_000_000)
    expect(worst(k)).toMatchObject({ gHat: 100_000_000, reserves: 0, cushion: 40_000_000 })
    expect(worst(k, T0 + 15 * DAY - 1).reserves).toBe(0)                       // 30 days and a millisecond before it is due
    expect(worst(k, T0 + 15 * DAY)).toMatchObject({ gHat: 50_000_000, reserves: 50_000_000, cushion: -10_000_000 })
    // what each counts: everyday spending and income are the reserve's alone; the card is the floor's alone
    const d = makeKit({ start: T0 })
    const w = worst(d), l = liq(d)
    expect(w.reserves).toBe(3_000_000)                                           // the instalments of 5 December; no everyday spending
    expect(w.card).toBe(12_000_000)
    expect(l.binding!.parts.map((p) => p.kind)).toEqual(['emi', 'living'])       // no card: the paper bank asks for no minimum payment
  })

  it('B2. (P8) the floor holds over the reserve\'s view for what QED buys: the purchase that passed both checks on day 0, and left this household ₹2,00,015.15 below its floor on day 15, is refused by the second floor check', async () => {
    // ₹10,00,000 in the bank, nothing owed, a floor of ₹6,00,000 that the household set, and school fees of ₹5,00,000 on record, due in 45 days.
    const k = plain(100_000_000, 60_000_000)
    bill(k, payee(k), 50_000_000, T0 + 45 * DAY)
    k.nav(FUND, '2026-11-17', '205.0000')
    const before = worst(k)
    expect([before.gHat, before.line, before.cushion]).toEqual([100_000_000, 60_000_000, 40_000_000])   // the worst case shown is as it was
    expect([liq(k).need, liq(k).free]).toEqual([50_000_000, 50_000_000])
    expect(later(k)).toMatchObject({ total: 50_000_000, through: '2027-04-16' })                        // the fees: after the 30 days, inside the 150
    // QED's own instruction asks for ₹4,00,000 of an equity fund (25% allowed for): ₹1,00,015.17 at risk
    const id = instruction(k, 'invest', { instrumentId: FUND, amount: 40_000_000, schedule: { type: 'every', minutes: 1 } }, { maxPerRun: 40_000_000, maxPerMonth: 40_000_000 })
    k.clock.advance(61_000); await settle(k, 2)
    const act = k.db.get<{ id: string; state: string }>('SELECT id, state FROM actions WHERE program_id = ? ORDER BY created_at LIMIT 1', id)!
    expect(act.state).toBe('blocked')                                              // until R17: allowed, bought, and the household ₹2,00,015.15 below its floor on day 15
    expect(checks(k, act.id).filter((c) => !c.ok).map((c) => c.name)).toEqual([FLOOR_LATER_CHECK])
    expect(check(k, act.id, 'worst-case-stays-above-floor')).toMatchObject({ ok: true, detail: 'Worst case ₹10,00,000.00, floor ₹6,00,000.00; buying ₹4,00,000.00 of UTI Nifty 50 Index Fund (Direct, Growth) puts ₹1,00,015.17 at risk (₹20.22 of charges and ₹0.00 of spread in full, the rest after its limit); after: ₹8,99,984.83.' })
    expect(check(k, act.id, FLOOR_LATER_CHECK)!.detail).toBe('Counting the ₹5,00,000.00 on record that falls due after the next 30 days and within the 150 days QED looks ahead, your worst case is ₹5,00,000.00, floor ₹6,00,000.00; buying ₹4,00,000.00 of UTI Nifty 50 Index Fund (Direct, Growth) puts ₹1,00,015.17 at risk (₹20.22 of charges and ₹0.00 of spread in full, the rest after its limit); after: ₹3,99,984.83. QED\'s own actions must leave you at or above your floor with that counted too.')
    expect(check(k, act.id, 'stays-liquid')!.detail).toMatch(/leaving ₹6,00,000; ₹5,00,000 must stay for what is due by 2 Jan 2027, so what is left covers it/)
    // nothing was bought. On day 15 the fees come into the worst case's 30 days: the household is ₹1,00,000 below its floor by its own bill
    // (the line the screens are given said so on day 0: ₹5,00,000 with the fees counted, against a floor of ₹6,00,000); QED added nothing to it.
    expect(overviewOf(k).floorLater).toMatchObject({ due: 50_000_000, worst: 50_000_000, above: -10_000_000 })
    k.clock.set(T0 + 15 * DAY + 60_000)
    expect(balance(k.db, k.userId, `pos:${FUND}`)).toBe(0n)
    expect(worst(k)).toMatchObject({ gHat: 50_000_000, reserves: 50_000_000, cushion: -10_000_000 })
    expect(verifyLedger(k.db, k.userId)).toEqual([])
  })

  it('B2a. (P8) what QED may still buy is sized by the smaller room, and what it buys leaves the household at or above its floor on every day of the reserve\'s view, nothing else changing', async () => {
    // the same household with its floor at ₹4,00,000: ₹6,00,000 of room above the floor as shown, ₹1,00,000 once the fees are counted
    const k = plain(100_000_000, 40_000_000)
    bill(k, payee(k), 50_000_000, T0 + 45 * DAY)
    k.nav(FUND, '2026-11-17', '205.0000')
    const cap = await withHome(k.db, k.userId, () => maxOrder(k.ctx, k.userId, FUND, 'buy', T0))
    expect(cap).toMatchObject({ max: '39993934', binding: { check: FLOOR_LATER_CHECK } })               // the capacity line follows the binding check of the two
    expect(cap.text).toBe('You can put up to ₹3,99,939.34 into UTI Nifty 50 Index Fund (Direct, Growth) today: more would take your worst case below your floor of ₹4,00,000.00 once the ₹5,00,000.00 on record that falls due after the next 30 days is counted (QED counts 25% of this fund as at risk, and its charges and the spread in full).')
    const id = instruction(k, 'invest', { instrumentId: FUND, amount: 39_990_000, schedule: { type: 'every', minutes: 1 } }, { maxPerRun: 40_000_000, maxPerMonth: 40_000_000 })
    k.clock.advance(61_000); await settle(k, 2)
    const act = k.db.get<{ id: string; state: string }>('SELECT id, state FROM actions WHERE program_id = ? ORDER BY created_at LIMIT 1', id)!
    expect(checks(k, act.id).filter((c) => !c.ok)).toEqual([])
    expect(check(k, act.id, FLOOR_LATER_CHECK)!.detail).toBe('Counting the ₹5,00,000.00 on record that falls due after the next 30 days and within the 150 days QED looks ahead, your worst case is ₹5,00,000.00, floor ₹4,00,000.00; buying ₹3,99,900.00 of UTI Nifty 50 Index Fund (Direct, Growth) puts ₹99,990.17 at risk (₹20.22 of charges and ₹0.00 of spread in full, the rest after its limit); after: ₹4,00,009.83.')
    // the units are allotted at the same NAV; then the same NAV is published each day and nothing else is done
    k.clock.set(istInstant('2026-11-19', '10:00')); k.nav(FUND, '2026-11-18', '205.0000'); await settle(k, 2)
    expect(getAction(k.db, act.id)!.state).toBe('done')
    expect(balance(k.db, k.userId, `pos:${FUND}`)).toBe(1_950_634n)
    k.clock.set(T0 + 15 * DAY + 60_000); k.nav(FUND, '2026-12-02', '205.0000')
    expect(worst(k)).toMatchObject({ gHat: 40_000_998, reserves: 50_000_000, cushion: 998 })           // the fees inside the 30 days: ₹9.98 above the floor
    let least = Infinity
    for (let d = 1; d < HORIZON_DAYS; d++) { const t = T0 + d * DAY + 60_000; k.nav(FUND, new Date(t - DAY).toISOString().slice(0, 10), '205.0000'); least = Math.min(least, worst(k, t).cushion) }
    expect(least).toBe(998)                                                                             // never below the floor on any day in view
    expect(verifyLedger(k.db, k.userId)).toEqual([])
  })

  it('B2b. (P8) the same household with a floor-holding instruction: nothing QED bought has to be sold on day 15, and the floor-holder still acts on the worst case shown, never on the second figure', async () => {
    const k = plain(100_000_000, 40_000_000)
    bill(k, payee(k), 50_000_000, T0 + 45 * DAY)
    k.nav(FUND, '2026-11-17', '205.0000')
    instruction(k, 'invest', { instrumentId: FUND, amount: 39_990_000, schedule: { type: 'every', minutes: 1 } }, { maxPerRun: 40_000_000, maxPerMonth: 40_000_000 })
    k.clock.advance(61_000); await settle(k, 2)
    k.clock.set(istInstant('2026-11-19', '10:00')); k.nav(FUND, '2026-11-18', '205.0000'); await settle(k, 2)
    expect(balance(k.db, k.userId, `pos:${FUND}`)).toBe(1_950_634n)
    const holder = instruction(k, 'floor', { buffer: 0 }, { maxPerRun: 100_000_000_000, maxPerMonth: 100_000_000_000, maxSlippageBps: 200 })
    await settle(k, 2)
    expect(k.db.all('SELECT 1 FROM runs WHERE program_id = ?', holder)).toHaveLength(0)
    // day 15: the fees come into the worst case's 30 days. Until R17 QED had bought ₹4,00,000 here and the floor-holder sold every unit of it on this day.
    k.clock.set(T0 + 15 * DAY + 60_000); k.nav(FUND, '2026-12-02', '205.0000')
    expect(worst(k).cushion).toBe(998)
    await settle(k, 3)
    expect(k.db.all('SELECT 1 FROM actions WHERE program_id = ?', holder)).toHaveLength(0)
    // a new bill 60 days out takes the SECOND figure ₹99,990.02 below the floor. The worst case shown is where it was, so nothing is sold:
    // no automatic sale comes from the second check.
    bill(k, 'pay_schoolupi', 10_000_000, k.clock.now() + 60 * DAY)
    expect(worst(k).cushion).toBe(998)
    expect(overviewOf(k).floorLater.above).toBe(998 - 10_000_000)
    await settle(k, 3)
    expect(k.db.all('SELECT 1 FROM actions WHERE program_id = ?', holder)).toHaveLength(0)
    expect(balance(k.db, k.userId, `pos:${FUND}`)).toBe(1_950_634n)
    expect(verifyLedger(k.db, k.userId)).toEqual([])
  })

  it('B3. (P2) an instalment that fell due and was not taken is counted in the worst case until the bank takes it, as an overdue bill is', () => {
    // ₹10,000 in the bank; a ₹30,000 instalment falls due on 5 December and cannot be taken. On the 6th the reserve says ₹60,000 must
    // stay by 5 January (the one not taken, and January's), and the worst case now subtracts the same two.
    const k = makeKit({ start: T0, opening: { bank: 1_000_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 200_000_000 }, profile: { income: 0, spending: 0, personalLoanEmi: 0, homeLoanEmi: 3_000_000, emiDay: 5, line: 0 } })
    k.clock.set(istInstant('2026-12-06', '10:00')); bankTick(k.ctx)
    expect(k.db.all(`SELECT 1 FROM notices WHERE kind = 'emi-unpaid'`)).toHaveLength(1)
    const l = liq(k), w = worst(k)
    expect(l.binding!.items.filter((d) => d.step === 0).map((d) => d.amount)).toEqual([3_000_000])   // owed today in the reserve, as it was
    expect(w.reserves).toBe(6_000_000)                                                               // until R17: 3,000,000, January's alone
    expect(w.gHat).toBe(w.cash - 6_000_000)                                                          // (the bank holds ₹10,000 and a few rupees of interest)
    expect(commitments(k.db, k.userId, k.clock.now(), 30 * DAY).map((c) => [c.kind, c.amount, c.dueAt])).toEqual([['emi', 3_000_000, istInstant('2026-12-05', '09:00')], ['emi', 3_000_000, istInstant('2027-01-05', '09:00')]])
    // money arrives; the bank takes December's at its next pass, and it leaves the worst case with the money
    withHome(k.db, k.userId, () => recordMoneyIn(k.ctx, k.userId, { amount: 5_000_000, kind: 'topup' }))
    k.clock.advance(60_000); bankTick(k.ctx)
    expect(k.db.all<{ ref: string }>('SELECT ref FROM entries WHERE user_id = ?', k.userId).filter((r) => r.ref.startsWith('emi:'))).toEqual([{ ref: 'emi:loan:home:2026-12' }])
    expect(worst(k).reserves).toBe(3_000_000)
  })
  // The claim as the check wrote it, body unchanged; it was marked `fails` (commit 9b5f412a) until P2 made it true.
  it('B3 claim: "everything due in the next 30 days" counts an instalment that fell due and was not taken, as it counts an overdue bill (failed until R17; P2)', () => {
    const k = makeKit({ start: T0, opening: { bank: 1_000_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 200_000_000 }, profile: { income: 0, spending: 0, personalLoanEmi: 0, homeLoanEmi: 3_000_000, emiDay: 5, line: 0 } })
    k.clock.set(istInstant('2026-12-06', '10:00')); bankTick(k.ctx)
    expect(worst(k).reserves).toBe(6_000_000)
  })
  it('B3b. (P2) a loan\'s last instalment is counted once: the untaken instalment that repays the loan is counted, and the next instalment day, which the bank will never ask for, is not counted beside it', () => {
    // a personal loan with ₹10,000 left and an instalment figure of ₹20,000 on the 5th; ₹1,000 in the bank, so 5 December's cannot be taken
    const k = makeKit({ start: T0, opening: { bank: 100_000, fd: 0, card: 0, personalLoan: 1_000_000, homeLoan: 0 }, profile: { income: 0, spending: 0, personalLoanEmi: 2_000_000, homeLoanEmi: 0, emiDay: 5, line: 0 } })
    k.clock.set(istInstant('2026-12-06', '10:00')); bankTick(k.ctx)
    expect(k.db.all(`SELECT 1 FROM notices WHERE kind = 'emi-unpaid'`)).toHaveLength(1)
    // the bank will take ₹10,116.67 when it can (the ₹10,000 and a month's interest at 14%, rounded up), and nothing after: the loan is repaid
    expect(liq(k).binding!.items.filter((d) => d.kind === 'emi').map((d) => d.amount)).toEqual([1_011_667])
    // the worst case counts that one, at the instalment figure (P3), once. The first draft of P2 also counted 5 January beside it, ₹40,000
    // for a loan that can ask ₹10,116.67 (found by the property, seed 20261210)
    expect(worst(k).reserves).toBe(2_000_000)
    expect(commitments(k.db, k.userId, k.clock.now(), 30 * DAY).filter((c) => c.kind === 'emi').map((c) => [c.amount, c.dueAt])).toEqual([[2_000_000, istInstant('2026-12-05', '09:00')]])
    expect(later(k).items).toEqual([])                     // and nothing falls due later: the bank's schedule ends with it
  })

  it('B4. (P3) the worst case subtracts the larger of the instalment figure and what the paper bank will take: never less than the figure', () => {
    // a home loan of ₹40,00,000 at 8.75% a year costs ₹29,166.67 a month in interest; the household entered an instalment of ₹20,000
    const k = makeKit({ start: T0, opening: { bank: 50_000_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 400_000_000 }, profile: { income: 0, spending: 0, personalLoanEmi: 0, homeLoanEmi: 2_000_000, emiDay: 5, line: 0 } })
    expect(worst(k).reserves).toBe(2_916_667)                                       // until R17: 2,000,000, the figure
    expect(liq(k).binding!.items[0]).toMatchObject({ date: '2026-12-05', amount: 2_916_667 })
    expect(later(k).items.map((i) => i.amount)).toEqual([2_916_667, 2_916_667, 2_916_667, 2_916_667])   // and the four that fall due later
    k.clock.set(istInstant('2026-12-04', '12:00')); bankTick(k.ctx)                 // (the 1st's savings interest is posted here, apart)
    const bank = Number(balance(k.db, k.userId, 'bank'))
    k.clock.set(istInstant('2026-12-05', '09:05')); bankTick(k.ctx)
    expect(bank - Number(balance(k.db, k.userId, 'bank'))).toBe(2_916_667)          // what the bank took
    // a loan's last, smaller instalment: the bank will take ₹5,036.46, and the worst case keeps the figure, ₹20,000. (Counting what the
    // bank will take alone would have loosened this household's floor: not done.)
    const s = makeKit({ start: T0, opening: { bank: 50_000_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 500_000 }, profile: { income: 0, spending: 0, personalLoanEmi: 0, homeLoanEmi: 2_000_000, emiDay: 5, line: 0 } })
    expect(liq(s).binding!.items.map((i) => i.amount)).toEqual([503_646])
    expect(worst(s).reserves).toBe(2_000_000)
    // the example household: the interest is below the figure on both of its loans, so its worst case is the figure it always was
    expect(worst(makeKit({ start: T0 }))).toMatchObject({ reserves: 3_000_000, gHat: 65_000_000 })
  })
  // The claim as the check wrote it, body unchanged; it was marked `fails` (commit 9b5f412a) until P3 made it true.
  it('B4 claim: the instalment the worst case subtracts is what the paper bank will take (failed until R17 when the month\'s interest is more than the figure; P3)', () => {
    const k = makeKit({ start: T0, opening: { bank: 50_000_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 400_000_000 }, profile: { income: 0, spending: 0, personalLoanEmi: 0, homeLoanEmi: 2_000_000, emiDay: 5, line: 0 } })
    expect(worst(k).reserves).toBe(2_916_667)
  })

  it('B5. (P4) instalment days are read in the household\'s own zone, as the paper bank reads them. No household that exists has chosen a zone, so each reads as India\'s and none changes', () => {
    // USD 320.00 on the 5th. At 23:00 on 4 December in New York (09:30 on the 5th in India) the instalment is ten hours away. The reserve
    // keeps for it tomorrow, and the worst case now counts it too. Until R17 the worst case worked the day out in India, where 09:00 on
    // the 5th had passed, and counted nothing until the 5th of January came inside 30 days.
    const k = makeKit({ start: zonedInstant('2026-12-01', '10:00', 'America/New_York'), opening: { bank: 500_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 2_000_000 }, profile: { homeCurrency: 'USD', timeZone: 'America/New_York', income: 0, spending: 0, personalLoanEmi: 0, homeLoanEmi: 32_000, emiDay: 5, line: 0 } })
    k.clock.set(zonedInstant('2026-12-04', '23:00', 'America/New_York'))
    bankTick(k.ctx)
    expect(Number(balance(k.db, k.userId, 'bank'))).toBe(500_000)                       // not taken yet: it is the 4th in New York
    expect(liq(k)).toMatchObject({ today: '2026-12-04' })
    expect(liq(k).binding!.items[0]).toMatchObject({ date: '2026-12-05', step: 1, amount: 32_000 })
    expect(worst(k)).toMatchObject({ reserves: 32_000, gHat: 468_000 })                 // until R17: reserves 0, gHat 500,000
    k.clock.set(zonedInstant('2026-12-05', '09:01', 'America/New_York'))
    expect(worst(k).reserves).toBe(32_000)                                               // due a minute ago and not yet taken: still counted (P2)
    bankTick(k.ctx)
    expect(Number(balance(k.db, k.userId, 'bank'))).toBe(500_000 - 32_000)               // taken at 09:00 New York time
    expect(worst(k).reserves).toBe(0)                                                    // January's is 31 days off: it is in what falls due later
    expect(later(k).items[0]).toMatchObject({ amount: 32_000, dueAt: zonedInstant('2027-01-05', '09:00', 'America/New_York') })
    // the far edge of the 30 days (the round-2 review's MAJOR): at 07:00 on 6 January (January's taken), 09:00 on 5 February New York time
    // is two hours past the 30 days, but 09:00 on 5 February India time is not. India's count is a lower bound, so a due counts if it falls
    // within the 30 days in EITHER zone: the USD 320 is subtracted (until the first fix of round 2 it was not: it loosened the floor)
    k.clock.set(zonedInstant('2027-01-05', '09:01', 'America/New_York')); bankTick(k.ctx)
    k.clock.set(zonedInstant('2027-01-06', '07:00', 'America/New_York'))
    expect(worst(k).reserves).toBe(32_000)
    expect(commitments(k.db, k.userId, k.clock.now(), 30 * DAY).filter((c) => c.kind === 'emi').map((c) => c.dueAt)).toEqual([istInstant('2027-02-05', '09:00')])
    // and it is in one term only: not listed again as falling due later (March's is)
    expect(later(k).items[0]).toMatchObject({ amount: 32_000, dueAt: zonedInstant('2027-03-05', '09:00', 'America/New_York') })
    // A household that chose no zone is read in India's (household.ts zoneOf), which is every household opened before this change: its
    // instalment instants are the ones the worst case always used, 09:00 India time on the instalment day.
    const d = makeKit({ start: T0 })
    expect(zoneOf(getProfile(d.db, d.userId))).toBe('Asia/Kolkata')
    expect(commitments(d.db, d.userId, T0, 30 * DAY).filter((c) => c.kind === 'emi').map((c) => [c.amount, c.dueAt])).toEqual([[1_000_000, istInstant('2026-12-05', '09:00')], [2_000_000, istInstant('2026-12-05', '09:00')]])
  })
  it('B5b. (round 2) east of India the household\'s own instant is the earlier one: an instalment due three and a half hours before India\'s 09:00 is counted when only the household\'s instant is inside the 30 days', () => {
    // 09:00 on 5 January in Tokyo is 05:30 India time on the 5th... the Tokyo instant is 3.5 hours EARLIER than 09:00 India time
    const due = zonedInstant('2027-01-05', '09:00', 'Asia/Tokyo')
    const k = makeKit({ start: due - 30 * DAY + 3_600_000, opening: { bank: 500_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 2_000_000 }, profile: { homeCurrency: 'USD', timeZone: 'Asia/Tokyo', income: 0, spending: 0, personalLoanEmi: 0, homeLoanEmi: 32_000, emiDay: 5, line: 0 } })
    expect(istInstant('2027-01-05', '09:00')).toBeGreaterThan(k.clock.now() + 30 * DAY)           // India's own 09:00 is outside the 30 days
    expect(commitments(k.db, k.userId, k.clock.now(), 30 * DAY).filter((c) => c.kind === 'emi').map((c) => c.dueAt)).toContain(due)
  })
  // The claim as the check wrote it, body unchanged; it was marked `fails` (commit 9b5f412a) until P4 made it true.
  it('B5 claim: the worst case counts an instalment the bank takes within 30 days, whatever the household\'s time zone (failed until R17 outside India\'s; P4)', () => {
    const k = makeKit({ start: zonedInstant('2026-12-01', '10:00', 'America/New_York'), opening: { bank: 500_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 2_000_000 }, profile: { homeCurrency: 'USD', timeZone: 'America/New_York', income: 0, spending: 0, personalLoanEmi: 0, homeLoanEmi: 32_000, emiDay: 5, line: 0 } })
    k.clock.set(zonedInstant('2026-12-04', '23:00', 'America/New_York'))
    expect(worst(k).reserves).toBe(32_000)
  })
})

// ================================================================================================ C: K1

describe('C. K1: a registered bill that the floor\'s 30 days do not hold, paid by the owner by hand (P1)', () => {
  /** ₹8,00,000 in the bank, nothing owed, the household's own floor at ₹6,00,000, school fees of ₹3,00,000 on record due in `days` days. */
  const house = (days: number) => { const k = plain(80_000_000, 60_000_000); return { k, b: bill(k, payee(k), 30_000_000, T0 + days * DAY) } }

  it('C1. (P1) paid 60 days early: the sheet says the worst case falls by the whole bill, the warning comes first, the document acknowledges it, and the record says what happened', async () => {
    const { k, b } = house(60)
    expect(worst(k)).toMatchObject({ gHat: 80_000_000, reserves: 0, cushion: 20_000_000 })
    const { pv, a, acknowledged } = await bySheet(k, { kind: 'payment', billId: b, amount: 30_000_000, purpose: 'spend' })
    expect(pv.worst).toEqual({ before: 80_000_000, after: 50_000_000, line: 60_000_000 })           // until R17: after 80,000,000
    expect(pv.warnings[0]).toBe('This takes your worst case to ₹5,00,000, below your floor of ₹6,00,000. You may do it yourself; QED\'s instructions may not.')   // until R17: no warning
    expect(pv.requiresStepUp).toBe(true)
    expect(acknowledged).toEqual({ belowFloor: true, intoReserve: false })                         // until R17: belowFloor false
    // the second figure counted this bill already, so paying it leaves that figure where it was. The sheet states both.
    expect(pv.worstLater).toEqual({ due: 30_000_000, before: 50_000_000, after: 50_000_000, line: 60_000_000 })
    expect((JSON.parse(pv.document) as { basis: string[] }).basis.slice(-2)).toEqual(['Worst case now ₹8,00,000; after this ₹5,00,000; your floor ₹6,00,000.', 'With the ₹3,00,000 on record that falls due after the next 30 days counted: now ₹5,00,000; after this ₹5,00,000.'])
    await settle(k)
    expect(getAction(k.db, a.id)!.state).toBe('done')
    // until R17 the record read "this payment does not change the worst case; after: ₹8,00,000.00."
    expect(check(k, a.id, 'worst-case-stays-above-floor')).toMatchObject({ ok: true, detail: 'Worst case ₹8,00,000.00, floor ₹6,00,000.00; this payment lowers the worst case by ₹3,00,000.00; after: ₹5,00,000.00. Below your floor. Allowed: you were shown this and approved it yourself.' })
    expect(check(k, a.id, FLOOR_LATER_CHECK)).toMatchObject({ ok: true, detail: 'Counting the ₹3,00,000.00 on record that falls due after the next 30 days and within the 150 days QED looks ahead, your worst case is ₹5,00,000.00, floor ₹6,00,000.00; the bill this pays is part of that, so paying it does not change this figure; after: ₹5,00,000.00.' })
    expect(worst(k)).toMatchObject({ gHat: 50_000_000, line: 60_000_000, cushion: -10_000_000 })
    expect(pv.worst.after).toBe(worst(k).gHat)                                                     // what the sheet said is what it is
    expect(verifyLedger(k.db, k.userId)).toEqual([])
  })
  it('C1, at the engine. (P1) an owner\'s payment whose signed document acknowledges nothing is not sent when it takes the worst case below the floor', async () => {
    const { k, b } = house(60)
    const a = k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'payment', venue: 'paper-rail', economicId: 'c1', params: { payeeHandle: 'school@upi', payeeName: 'School fees', amount: '30000000', purpose: 'bill', billId: b } as PaymentParams })
    await settle(k)
    expect(getAction(k.db, a.id)!.state).toBe('blocked')                                           // until R17: done
    expect(checks(k, a.id).filter((c) => !c.ok).map((c) => c.name)).toEqual(['worst-case-stays-above-floor'])
    expect(Number(balance(k.db, k.userId, 'bank'))).toBe(80_000_000)
    expect(k.db.get<{ state: string }>('SELECT state FROM bills WHERE id = ?', b)!.state).toBe('due')
  })
  // The two claims as the check wrote them, bodies unchanged; both were marked `fails` (commit 9b5f412a) until P1 made them true.
  it('C1 claim: what the sheet says the worst case will be after a payment is what it is, and going below the floor is said and acknowledged (failed until R17; P1)', async () => {
    const { k, b } = house(60)
    const { pv, acknowledged } = await bySheet(k, { kind: 'payment', billId: b, amount: 30_000_000, purpose: 'spend' })
    await settle(k)
    expect(pv.worst.after).toBe(worst(k).gHat)
    expect(acknowledged.belowFloor).toBe(true)
  })
  it('C1 claim, at the engine: an owner\'s payment whose signed document acknowledges nothing is not sent when it takes the worst case below the floor (failed until R17; P1)', async () => {
    const { k, b } = house(60)
    const a = k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'payment', venue: 'paper-rail', economicId: 'c1', params: { payeeHandle: 'school@upi', payeeName: 'School fees', amount: '30000000', purpose: 'bill', billId: b } as PaymentParams })
    await settle(k)
    expect(getAction(k.db, a.id)!.state).toBe('blocked')
  })
  it('C1, the conditions one by one. (P1) a bill counts as already in the worst case only if it is this household\'s, still owed, due within the 30 days, and not paid for more than it is', () => {
    const { k, b } = house(60)
    const near = bill(k, 'pay_schoolupi', 30_000_001, T0 + 10 * DAY)
    const far = bill(k, 'pay_schoolupi', 1_000_000, T0 + 200 * DAY)
    const c = (id: string, amount: bigint, now = T0) => billCounted(k.db, k.userId, id, amount, now)
    expect(c(near, 30_000_001n)).toBe('within')
    expect(c(near, 30_000_000n)).toBe('within')                  // less than it is: the bill is marked paid all the same, so no more than was counted leaves
    expect(c(near, 30_000_002n)).toBeNull()                      // paid for more than it is
    expect(c(b, 30_000_000n)).toBe('later')                      // beyond the 30 days, inside the reserve's view: the second figure holds it, the worst case does not
    expect(c(b, 30_000_000n, T0 + 30 * DAY - 1)).toBe('later')   // thirty days and a millisecond before it is due
    expect(c(b, 30_000_000n, T0 + 30 * DAY)).toBe('within')
    expect(c(far, 1_000_000n)).toBeNull()                        // beyond the reserve's view: in neither figure
    expect(billCounted(k.db, 'somebody-else', near, 1n, T0)).toBeNull()   // not this household's
    k.db.run("UPDATE bills SET state = 'paid' WHERE id = ?", near)
    expect(c(near, 30_000_001n)).toBeNull()                      // no longer owed
  })
  it('C1b. (P1, P8) with room to spare the same early payment needs no acknowledgement: the worst case shown falls by the whole bill, and the second figure, which held the bill, does not move', async () => {
    const k = plain(80_000_000, 40_000_000)
    const b = bill(k, payee(k), 30_000_000, T0 + 60 * DAY)
    const { pv, a, acknowledged } = await bySheet(k, { kind: 'payment', billId: b, amount: 30_000_000, purpose: 'spend' })
    expect(pv.worst).toEqual({ before: 80_000_000, after: 50_000_000, line: 40_000_000 })
    expect(pv.worstLater).toEqual({ due: 30_000_000, before: 50_000_000, after: 50_000_000, line: 40_000_000 })
    expect(pv.warnings.filter((x) => /floor/.test(x))).toEqual([])
    expect(acknowledged).toEqual({ belowFloor: false, intoReserve: false })
    await settle(k)
    expect(getAction(k.db, a.id)!.state).toBe('done')
    expect(checks(k, a.id).filter((c) => /floor/.test(c.name)).map((c) => [c.name, c.ok])).toEqual([['worst-case-stays-above-floor', true], [FLOOR_LATER_CHECK, true]])
    expect([worst(k).gHat, later(k).total]).toEqual([50_000_000, 0])
  })

  it('C2. inside the 30 days the rule is right: the same bill due in 30 days less a minute is in the worst case already, and paying it changes nothing', async () => {
    const k = plain(80_000_000, 60_000_000)
    const b = bill(k, payee(k), 30_000_000, T0 + 30 * DAY - 60_000)
    expect(worst(k)).toMatchObject({ gHat: 50_000_000, reserves: 30_000_000, cushion: -10_000_000 })    // already below the floor, and said so
    const { pv, a } = await bySheet(k, { kind: 'payment', billId: b, amount: 30_000_000, purpose: 'spend' })
    await settle(k)
    expect(getAction(k.db, a.id)!.state).toBe('done')
    expect(pv.worst.after).toBe(50_000_000)
    expect(worst(k)).toMatchObject({ gHat: 50_000_000, reserves: 0 })
  })

  it('C3. the same payment that is not of a bill on record is warned and acknowledged, so K1 is the bill rule alone', async () => {
    const k = plain(80_000_000, 60_000_000)
    const { pv, acknowledged } = await bySheet(k, { kind: 'payment', payeeId: payee(k), amount: 30_000_000, purpose: 'spend' })
    expect(pv.warnings[0]).toBe('This takes your worst case to ₹5,00,000, below your floor of ₹6,00,000. You may do it yourself; QED\'s instructions may not.')
    expect(acknowledged.belowFloor).toBe(true)
  })

  it('C4. an instruction cannot reach K1: a bills instruction pays at most 7 days ahead, always inside the 30 days', () => {
    const k = plain(80_000_000, 60_000_000)
    payee(k)
    const draft = (leadMinutes: number) => saveDraft(k.ctx, k.userId, { kind: 'bills', params: { payeeHandles: ['school@upi'], capPerBill: 40_000_000, leadMinutes }, authority: { runMode: 'auto' } })
    expect(() => draft(10_081)).toThrow(AppError)
    expect(draft(10_080).programId).toBeTruthy()
  })
})

// ================================================================================================ D: how they combine

describe('D. how the floor and the reserve combine, whether a floor is used as set, and what counts as loosening it (P7)', () => {
  it('D1. they are two separate questions: the floor is not an input of the reserve, and the reserve\'s assumptions are not inputs of the worst case', () => {
    const k = makeKit({ start: T0 })
    const p = getProfile(k.db, k.userId)
    const need = (line: number) => liquidity(k.db, k.userId, T0, {}, { ...p, line }).need
    expect([need(0), need(50_000_000), need(99_999_999_999)]).toEqual([17_388_201, 17_388_201, 17_388_201])
    const g = (patch: Partial<Profile>) => worstCase(k.db, k.market, k.userId, T0, undefined, { ...p, ...patch }).gHat
    expect([g({}), g({ lateDays: 0, lostSalaries: 0 }), g({ lateDays: 15, lostSalaries: 3 }), g({ income: 0 }), g({ spending: 0 })]).toEqual([65_000_000, 65_000_000, 65_000_000, 65_000_000, 65_000_000])
  })

  it('D2. a floor of the household\'s own, low: three figures, and the smallest binds. Room above the floor ₹6,50,000 as shown; free to use ₹6,26,117.99 (the reserve); ₹5,30,000 once what falls due later is counted (P8)', async () => {
    // the example household with its floor set to zero. Until R17 the reserve bound first (₹6,26,117.99); now the second floor check does:
    // ₹1,20,000 of instalments fall due after the next 30 days, so ₹5,30,000 is the most a payment may take without the owner's knowing signature.
    const fresh = (): Kit => { const k = makeKit({ start: T0, profile: { line: 0 } }); payee(k); return k }
    const k = fresh()
    expect([worst(k).cushion, liq(k).free, later(k).total]).toEqual([65_000_000, 62_611_799, 12_000_000])
    const outcome = async (amount: number): Promise<{ state: string; failed: string[] }> => {
      const h = fresh()
            const a = h.ownerAction({ userId: h.userId, origin: 'owner', kind: 'payment', venue: 'paper-rail', economicId: `d2-${amount}`, params: { payeeHandle: 'school@upi', payeeName: 'School fees', amount: String(amount), purpose: 'spend' } as PaymentParams })
      await settle(h, 2)
      // R17 (the floor lane, O-32): 'payment-check' is left out of `failed`. Old: a payment of ₹5,30,000 was 'done' and `failed` was []. New: the risk
      // table (risk/table.ts, sumOperator ₹5,00,000 in 24 hours) refuses an owner's one-off payment of that size in paper, and its failed check is named
      // 'payment-check'. Reason: this test is about the floor's three figures; every amount here is at or over the tier, so the state is 'blocked' for all
      // and `failed` lists the floor and reserve checks that fail beside the risk table's, which is what is compared.
      const list = checks(h, a.id).filter((c) => !c.ok).map((c) => c.name)
      return { state: getAction(h.db, a.id)!.state, failed: list.filter((n) => n !== 'payment-check') }
    }
    expect(await outcome(53_000_000)).toEqual({ state: 'blocked', failed: [] })                                           // (risk's tier alone, above) neither floor check nor the reserve fails
    expect(await outcome(53_000_001)).toEqual({ state: 'blocked', failed: [FLOOR_LATER_CHECK] })                       // one paisa more: the second floor check alone
    expect(await outcome(62_611_800)).toEqual({ state: 'blocked', failed: [FLOOR_LATER_CHECK, 'stays-liquid'] })       // one paisa more than is free: the reserve too
    expect(await outcome(65_000_000)).toEqual({ state: 'blocked', failed: [FLOOR_LATER_CHECK, 'stays-liquid'] })       // all of the room shown; the first floor check passes it
  })

  it('D3. a floor of the household\'s own, high: "free to use" is not what QED may use, because the floor binds first on both of its figures; what does not lower the worst case is refused by neither, and is still held to the reserve', async () => {
    // the example household with its floor raised to ₹7,00,000, above its worst case of ₹6,50,000
    const k = makeKit({ start: T0, profile: { line: 70_000_000 } })
    payee(k)
    const o = withHome(k.db, k.userId, () => overview(k.db, k.market, k.userId, T0))
    expect([o.freeToUse, o.worst.cushion, o.floorLater.above]).toEqual([62_611_799, -5_000_000, -17_000_000])   // Home: ₹6,26,117.99 "free to use"; the floor: ₹50,000 below, ₹1,70,000 with later dues
    const pay = (eid: string, params: PaymentParams) => k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'payment', venue: 'paper-rail', economicId: eid, params })
    const small = pay('d3-spend', { payeeHandle: 'school@upi', payeeName: 'School fees', amount: '100', purpose: 'spend' })                // one rupee of the "free" money
    const card = pay('d3-card', { payeeHandle: 'card@paperbank', payeeName: 'your credit card', amount: '10000000', purpose: 'card' })  // ₹1,00,000 to the card: the worst case is unchanged
    const fd = pay('d3-fd', { payeeHandle: 'fd@paperbank', payeeName: 'a fixed deposit', amount: '65000000', purpose: 'fd' })           // ₹6,50,000 into a deposit: the worst case is unchanged too
    await settle(k, 2)
    expect(getAction(k.db, small.id)!.state).toBe('blocked')
    expect(checks(k, small.id).filter((c) => !c.ok).map((c) => c.name)).toEqual(['worst-case-stays-above-floor', FLOOR_LATER_CHECK])   // "or lower once below", on both figures
    // below its floor, the household may still do what does not lower its worst case: neither floor check refuses it...
    expect(getAction(k.db, card.id)!.state).toBe('done')
    expect(check(k, card.id, 'worst-case-stays-above-floor')!.detail).toBe('Worst case ₹6,50,000.00, floor ₹7,00,000.00; this payment does not change the worst case; after: ₹6,50,000.00.')
    expect(check(k, card.id, FLOOR_LATER_CHECK)).toMatchObject({ ok: true, detail: 'Counting the ₹1,20,000.00 on record that falls due after the next 30 days and within the 150 days QED looks ahead, your worst case is ₹5,30,000.00, floor ₹7,00,000.00; this payment does not change the worst case; after: ₹5,30,000.00.' })
    // ...and that is still held to the reserve: ₹7,00,000 less ₹6,50,000 would leave ₹50,000 where ₹1,73,882.01 must stay
    expect(getAction(k.db, fd.id)!.state).toBe('blocked')
    expect(checks(k, fd.id).filter((c) => !c.ok).map((c) => c.name)).toEqual(['stays-liquid'])
  })

  it('D4. a floor is used as the household set it: any whole figure from zero to ₹100 crore, never clamped to the worst case; raised at once; lowered only after the 72-hour delay, the higher one in force meanwhile', () => {
    const k = makeKit({ start: T0 })
    expect(worst(k).line).toBe(DEFAULT_PROFILE.line)                             // never set: the example's ₹5,00,000
    for (const line of [0, 1, 64_999_999, 65_000_001, 1_234_567_891, 100_000_000_000]) {
      saveProfile(k.db, k.userId, { line })
      expect(worst(k)).toMatchObject({ line, cushion: 65_000_000 - line })
    }
    expect(validateProfile({ line: 100_000_000_001 })).toHaveProperty('line')
    expect(validateProfile({ line: -1 })).toHaveProperty('line')
    expect(validateProfile({ line: 10.5 })).toHaveProperty('line')
    saveProfile(k.db, k.userId, { line: 50_000_000 })
    const by = { personId: k.userId, workspaceId: k.userId, fresh: true }
    expect(changeProfile(k.db, by, { line: 60_000_000 }, T0).applied).toEqual(['line'])            // raised: at once
    expect(worst(k).line).toBe(60_000_000)
    expect(() => changeProfile(k.db, { ...by, fresh: false }, { line: 10_000_000 }, T0)).toThrow(/Confirm with your passkey/)
    const lowered = changeProfile(k.db, by, { line: 10_000_000 }, T0)
    expect(lowered.deferred).toBe(true)
    expect(worst(k).line).toBe(60_000_000)                                                           // still the higher one
    applyDueChanges(k.db, T0 + PROTECTION_DELAY_MS - 1)
    expect(worst(k, T0 + PROTECTION_DELAY_MS - 1).line).toBe(60_000_000)
    applyDueChanges(k.db, T0 + PROTECTION_DELAY_MS)
    expect(worst(k, T0 + PROTECTION_DELAY_MS).line).toBe(10_000_000)                                 // exactly what was asked
    // another home currency: the example's floor is the rupee one converted once and rounded to two significant figures
    expect([defaultsFor('USD').profile.line, defaultsFor('GBP').profile.line]).toEqual([550_000, 420_000]) // the protective table's version 2 at the ECB's set (R17 G-RATES): 5,00,000 rupees is 5,405.49 dollars and 4,143.05 pounds, each rounded UP to two figures
    const usd = makeKit({ start: T0, opening: defaultsFor('USD').opening, profile: { homeCurrency: 'USD', line: 123_456 } })
    expect(worst(usd).line).toBe(123_456)
  })

  it('D5. (P7) removing a bill, or lowering an instalment figure, that the floor counts is a loosening: the passkey, then the 72 hours. Until R17 only the reserve was asked', () => {
    // salary on the 1st, on time and none lost: the hardest day is the morning of 1 December. A ₹2,00,000 bill due on 10 December is paid
    // from that salary, so the reserve does not count it; the worst case does (it is inside 30 days).
    const k = makeKit({ start: T0, opening: { bank: 80_000_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, profile: { income: 30_000_000, incomeDay: 1, spending: 0, personalLoanEmi: 0, homeLoanEmi: 0, lateDays: 0, lostSalaries: 0, line: 50_000_000 } })
    const b = bill(k, payee(k), 20_000_000, istInstant('2026-12-10', '10:00'))
    const inLater = bill(k, 'pay_schoolupi', 7_000_000, T0 + 60 * DAY)     // counted by the second floor figure only
    const beyond = bill(k, 'pay_schoolupi', 9_000_000, T0 + 200 * DAY)     // beyond the reserve's view: counted by nothing
    expect(liq(k).need).toBe(0)
    expect(worst(k)).toMatchObject({ gHat: 60_000_000, cushion: 10_000_000 })
    expect(floorDues(k.db, k.userId, T0)).toEqual({ within: 20_000_000, total: 27_000_000 })
    const ask = (id: string, fresh: boolean) => requestBillRemoval(k.db, { personId: k.userId, workspaceId: k.userId, fresh }, id, T0, () => cancelBill(k.db, k.userId, id, T0))
    // until R17: { removed: true } at once with no passkey, and ₹2,00,000 more room above the floor
    expect(thrown(() => ask(b, false))).toEqual({ status: 401, code: 'stepup_required', message: 'Removing this bill takes ₹2,00,000 out of what QED counts as due against your floor, which gives QED\'s instructions that much more room. Confirm with your passkey to ask for it: the bill then stays for 72 hours, and any of your passkeys can cancel the removal meanwhile.' })
    expect(thrown(() => ask(inLater, false))).toMatchObject({ status: 401, code: 'stepup_required' })
    expect(ask(beyond, false)).toEqual({ removed: true })                           // nothing counts it: removed at once, as before
    expect(worst(k)).toMatchObject({ gHat: 60_000_000, cushion: 10_000_000 })
    const out = ask(b, true)
    expect(out).toMatchObject({ removed: false, waiting: { billId: b, effectiveAt: T0 + PROTECTION_DELAY_MS, reserve: { before: 0, after: 0 }, floorDue: 20_000_000 } })
    expect(pendingBillRemoval(k.db, k.userId, b)).toMatchObject({ floorDue: 20_000_000 })
    applyDueChanges(k.db, T0 + PROTECTION_DELAY_MS - 1)
    expect(worst(k, T0 + PROTECTION_DELAY_MS - 1).gHat).toBe(60_000_000)            // the bill stays, and stays counted, for the whole delay
    applyDueChanges(k.db, T0 + PROTECTION_DELAY_MS)
    expect(k.db.get<{ state: string }>('SELECT state FROM bills WHERE id = ?', b)!.state).toBe('cancelled')
    expect(worst(k, T0 + PROTECTION_DELAY_MS).gHat).toBe(80_000_000)
    // the same for an instalment figure the reserve does not count
    const e = makeKit({ start: T0, opening: { bank: 80_000_000, fd: 0, card: 0, personalLoan: 30_000_000, homeLoan: 0 }, profile: { income: 30_000_000, incomeDay: 1, spending: 0, personalLoanEmi: 3_000_000, homeLoanEmi: 0, emiDay: 5, lateDays: 0, lostSalaries: 0, line: 50_000_000 } })
    const by = { personId: e.userId, workspaceId: e.userId }
    expect(liq(e).need).toBe(0)
    expect(worst(e).cushion).toBe(27_000_000)
    expect(floorDues(e.db, e.userId, T0)).toEqual({ within: 3_000_000, total: 15_000_000 })
    // until R17: applied at once by a session without a fresh passkey, and the room above the floor rose from ₹2,70,000 to ₹3,00,000
    expect(thrown(() => changeProfile(e.db, { ...by, fresh: false }, { personalLoanEmi: 0 }, T0))).toEqual({ status: 401, code: 'stepup_required', message: 'This lowers what QED counts as due against your floor from ₹30,000 to ₹0, which gives QED\'s instructions that much more room. Confirm with your passkey to make the change.' })
    const asked = changeProfile(e.db, { ...by, fresh: true }, { personalLoanEmi: 0 }, T0)
    expect(asked).toMatchObject({ applied: [], deferred: true, waiting: { after: { personalLoanEmi: 0 }, effectiveAt: T0 + PROTECTION_DELAY_MS } })
    expect(worst(e).cushion).toBe(27_000_000)
    // raising a figure the floor counts, or changing one it does not, is not a loosening: at once, no passkey
    expect(changeProfile(e.db, { ...by, fresh: false }, { homeLoanEmi: 2_000_000, income: 31_000_000 }, T0).applied.sort()).toEqual(['homeLoanEmi', 'income'])
    applyDueChanges(e.db, T0 + PROTECTION_DELAY_MS)
    expect(worst(e, T0 + PROTECTION_DELAY_MS).cushion).toBe(30_000_000)
  })
})

// ================================================================================================ E: other ways bank money leaves

/** The China and Hong Kong desk on a price this test sets: the Tracker Fund (2800), 500 units to a lot. */
let ASK_2800 = '25.02'
class Feed implements PriceFeed {
  held(): boolean { return false }
  quote(id: string, now: number): CnhkQuote | null { return id === 'lst:XHKG:2800' ? { listingId: id, bid: parsePx(ASK_2800)! - 400n, ask: parsePx(ASK_2800)!, last: parsePx(ASK_2800)!, prevClose: parsePx('25.00')!, bidSize: 1_000_000n, askSize: 1_000_000n, provider: CNHK_PROVIDER, sourceTs: now, recvTs: now } : null }
}
/** A household whose home currency is the Hong Kong dollar: HKD 20,000.00 in the bank, nothing owed, no salary on record, no floor. Its bank account pays at the desk. */
const hongKong = (profile: Partial<Profile> = {}): { k: Kit; desk: CnhkDesk } => {
  ASK_2800 = '25.02'
  const k = makeKit({ start: zonedInstant('2026-11-30', '10:00', HK_ZONE), user: false })
  k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', k.userId, 'tester', 'Test Owner', 'x', k.clock.now())
  openHousehold(k.db, k.userId, { ...DEFAULT_OPENING, bank: 2_000_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, { homeCurrency: 'HKD', line: 0, income: 0, spending: 0, personalLoanEmi: 0, homeLoanEmi: 0, ...profile }, k.clock.now())
  return { k, desk: new CnhkDesk(k.db, k.clock, k.market, new Feed()) }
}
/** One lot of the Tracker Fund at 25.02: HKD 12,523.58 with its charges; HKD 12,523.60 is set aside for it. */
const LOT: OrderTermsIn = { route: 'hk-direct', listingId: LISTINGS.find((l) => l.code === '2800')!.id, side: 'buy', type: 'limit', qty: '500', limitPrice: '25.02' }

describe('E. other ways money leaves the bank, and what each is held to (P5, P6)', () => {
  /** The example household at 21:30 India time on 18 November with ₹2,73,882.01 in the bank: ₹1,73,882.01 must stay, ₹1,00,000 is free. */
  const E1_START = Date.parse('2026-11-18T16:00:00Z')
  const tight = (): Kit => makeKit({ start: E1_START, opening: { bank: 27_388_201, fd: 0, card: 0, personalLoan: 30_000_000, homeLoan: 200_000_000 }, profile: { line: 0 } })

  it('E1. (P6) a conversion is decided again when it is booked. Prepared while the money was free and booked after a payment took the free money, it is refused with "prepare it again"; prepared again, the sheet says so and it goes', async () => {
    const k = tight()
    expect(liq(k)).toMatchObject({ need: 17_388_201, free: 10_000_000 })
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '900.00', fixed: 'buy' })   // ₹84,490.33 with the fee: inside what is free
    expect(q.warnings.filter((x) => /needed for what is due|below your floor/.test(x))).toEqual([])
    expect((JSON.parse(q.document) as { acknowledged: unknown }).acknowledged).toEqual({ belowFloor: false, intoReserve: false })
    approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now())
    // ten seconds later the owner pays ₹90,000 by hand: also inside what is free, also unwarned, and it goes
    k.clock.advance(10_000)
    const { a, acknowledged } = await bySheet(k, { kind: 'payment', payeeId: payee(k), amount: 9_000_000, purpose: 'spend' })
    expect(acknowledged.intoReserve).toBe(false)
    await settle(k, 2)
    expect(getAction(k.db, a.id)!.state).toBe('done')
    expect(liq(k).free).toBe(1_000_000)
    // the conversion, approved before that, is asked for inside its minute. Until R17 it was booked, ₹74,490.33 of it out of what must stay, with nothing said.
    expect(thrown(() => convertApproved(k.ctx, k.userId, q.approvalId))).toEqual({ status: 409, code: 'prepare_again', message: 'Your balances or what is due have changed since these terms were prepared: it would leave ₹99,391.68 in your bank account, and ₹1,73,882.01 is needed for what is due by 6 Jan 2027. You were not shown that, so nothing was changed. Prepare it again: the new terms will say so, and you may then go ahead yourself.' })
    expect(k.db.all('SELECT 1 FROM fx_fills')).toHaveLength(0)
    expect(k.db.get<{ consumed_at: number | null }>('SELECT consumed_at FROM approvals WHERE id = ?', q.approvalId)!.consumed_at).toBeNull()
    expect(liq(k)).toMatchObject({ free: 1_000_000, short: 0 })
    // prepared again, the sheet says what it takes, the document records that the owner accepted it, and it is booked
    const again = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '900.00', fixed: 'buy' })
    expect(again.warnings[0]).toBe('This leaves ₹99,391.68 in your bank account, and ₹1,73,882.01 is needed for what is due by 6 Jan 2027. You may do it yourself; QED\'s instructions may not.')
    expect((JSON.parse(again.document) as { acknowledged: unknown }).acknowledged).toEqual({ belowFloor: false, intoReserve: true })
    approveWithPasskey(k.db, k.userId, again.approvalId, k.clock.now())
    expect(convertApproved(k.ctx, k.userId, again.approvalId)).toMatchObject({ duplicate: false, sellText: '₹84,440.33', buyText: 'USD 900.00', feeText: '₹50.00' })
    expect(liq(k).short).toBe(7_449_033)                                           // knowingly, now
    // and a conversion with nothing between its sheet and its booking goes as it always did
    const u = tight()
    const plainQ = prepareConversion(u.ctx, u.userId, { sell: 'INR', buy: 'USD', amount: '900.00', fixed: 'buy' })
    approveWithPasskey(u.db, u.userId, plainQ.approvalId, u.clock.now())
    expect(convertApproved(u.ctx, u.userId, plainQ.approvalId).duplicate).toBe(false)
    expect(verifyLedger(k.db, k.userId)).toEqual([])
  })

  it('E1a. (P6, P8) the floor is decided again at the booking too, on both of its figures: a bill registered between the sheet and the booking, due in 60 days, stops a conversion the sheet had passed', () => {
    const f = makeKit({ start: E1_START, opening: { bank: 100_000_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, profile: { line: 60_000_000, income: 0, spending: 0, personalLoanEmi: 0, homeLoanEmi: 0, lateDays: 0, lostSalaries: 0 } })
    const q = prepareConversion(f.ctx, f.userId, { sell: 'INR', buy: 'USD', amount: '900.00', fixed: 'buy' })
    expect(q.warnings).toEqual([])
    approveWithPasskey(f.db, f.userId, q.approvalId, f.clock.now())
    bill(f, payee(f), 39_900_000, E1_START + 60 * DAY)                             // ₹3,99,000: the second figure is now ₹1,000 above the floor
    expect(thrown(() => convertApproved(f.ctx, f.userId, q.approvalId))).toEqual({ status: 409, code: 'prepare_again', message: 'Your balances or what is due have changed since these terms were prepared: with the ₹3,99,000.00 on record that falls due after the next 30 days counted, it would take your worst case to ₹5,90,447.46, below your floor of ₹6,00,000.00. You were not shown that, so nothing was changed. Prepare it again: the new terms will say so, and you may then go ahead yourself.' })
    const again = prepareConversion(f.ctx, f.userId, { sell: 'INR', buy: 'USD', amount: '900.00', fixed: 'buy' })
    expect(again.warnings).toEqual(['With the ₹3,99,000.00 on record that falls due after the next 30 days counted, this takes your worst case to ₹5,90,447.46, below your floor of ₹6,00,000.00. You may do it yourself; QED\'s instructions may not.'])
    expect((JSON.parse(again.document) as { acknowledged: unknown }).acknowledged).toEqual({ belowFloor: false, belowFloorWithLaterDues: true, intoReserve: false })
    approveWithPasskey(f.db, f.userId, again.approvalId, f.clock.now())
    expect(convertApproved(f.ctx, f.userId, again.approvalId).duplicate).toBe(false)
  })

  it('E1b. (P6) a payment abroad is decided again when it is sent: refused with "prepare it again", nothing sent and the approval not used; prepared again it says so and goes', async () => {
    const k = tight()
    const to = addAbroadPayee(k.db, k.userId, { name: 'Anita Rao', country: 'US', currency: 'USD', routing: '021000021', account: '123456789' }, k.clock.now())
    const pv = prepareAbroad(k.ctx, k.userId, { payeeId: to.id, amount: '900.00', purpose: 'family', from: 'INR' })     // ₹84,940.33 with the fee: inside the ₹1,00,000 that is free
    expect(pv.warnings).toEqual([])
    expect((JSON.parse(pv.document) as { acknowledged: unknown; sizePaise: number })).toMatchObject({ acknowledged: { belowFloor: false, intoReserve: false }, sizePaise: 8_494_033 })
    approveWithPasskey(k.db, k.userId, pv.approvalId, k.clock.now())
    k.clock.advance(10_000)
    const { a } = await bySheet(k, { kind: 'payment', payeeId: payee(k), amount: 2_000_000, purpose: 'spend' })         // ₹20,000 by hand in between, unwarned
    await settle(k, 2)
    expect(getAction(k.db, a.id)!.state).toBe('done')
    expect(thrown(() => payAbroad(k.ctx, k.userId, pv.approvalId))).toEqual({ status: 409, code: 'prepare_again', message: 'Your balances or what is due have changed since these terms were prepared: it would leave ₹1,68,941.68 in your bank account, and ₹1,73,882.01 is needed for what is due by 6 Jan 2027. You were not shown that, so nothing was sent. Prepare it again: the new terms will say so, and you may then go ahead yourself.' })
    expect(k.db.all('SELECT 1 FROM xb_payments')).toHaveLength(0)
    expect(k.db.get<{ consumed_at: number | null }>('SELECT consumed_at FROM approvals WHERE id = ?', pv.approvalId)!.consumed_at).toBeNull()
    const again = prepareAbroad(k.ctx, k.userId, { payeeId: to.id, amount: '900.00', purpose: 'family', from: 'INR' })
    expect(again.warnings).toEqual(['This leaves ₹1,68,941.68 in your bank account, and ₹1,73,882.01 is needed for what is due by 6 Jan 2027. You may do it yourself; QED\'s instructions may not.'])
    approveWithPasskey(k.db, k.userId, again.approvalId, k.clock.now())
    expect(payAbroad(k.ctx, k.userId, again.approvalId)).toMatchObject({ state: 'in_transit', duplicate: false })
    expect(liq(k).short).toBe(494_033)
    expect(verifyLedger(k.db, k.userId)).toEqual([])
  })

  it('E2. (P5) on the China and Hong Kong desk a buy the household\'s own bank account pays for is held to what must stay there: refused on the sheet; allowed when the owner asks knowing it, with the warning on the sheet and in the document that is signed', async () => {
    // an everyday-spending figure of HKD 3,000 a month and nothing else: HKD 14,900.74 must stay over the 150 days, HKD 5,099.26 is free.
    // Nothing is due as a bill, so neither floor figure is in the way: the reserve alone decides.
    const { k, desk } = hongKong({ spending: 300_000 })
    expect(liq(k)).toMatchObject({ need: 1_490_074, free: 509_926, short: 0 })
    expect(worst(k)).toMatchObject({ gHat: 2_000_000, line: 0 })
    // the same sum as an ordinary payment by hand was always warned and acknowledged (the claim, on the payment sheet)
    const pay = await withHome(k.db, k.userId, () => previewAction(k.ctx, k.userId, { kind: 'payment', payeeId: payee(k), amount: 1_252_360, purpose: 'spend' }))
    expect(pay.warnings[0]).toBe('This leaves HKD 7,476.40 in your bank account, and HKD 14,900.74 is needed for what is due by 28 Apr 2027, allowing for income up to 5 days late and one salary not arriving. You may do it yourself; QED\'s instructions may not.')
    // the desk: until R17 this sheet had no refusal and no word about what must stay, and the order filled HKD 7,523.58 into it
    const sheet = withHome(k.db, k.userId, () => desk.prepare(k.userId, LOT))
    expect(sheet.approval).toBeNull()
    expect(sheet.refusal).toEqual({ code: 'reserve', text: 'HKD 20,000 is available in the bank and this takes HKD 12,523.60, leaving HKD 7,476.40; HKD 14,900.74 must stay for what is due by 28 Apr 2027, allowing for income up to 5 days late and one salary not arriving, so what is left is HKD 7,424.34 too little. It would first be short on 13 Feb 2027, by HKD 16.91. This buy would take money your bank account must keep for what is due. You were not shown and did not accept that.' })
    // the desk's own capacity line never offers what the desk would refuse: one lot is the smallest order, and it does not fit
    expect(withHome(k.db, k.userId, () => cnhkCapacity(k.ctx, k.userId, LISTINGS.find((l) => l.code === '2800')!.instrumentId, 'buy', k.clock.now()))).toMatchObject({ max: '0', binding: { check: 'reserve' } })
    // asked for knowingly: the same words as the payment sheet, first on the sheet, and in the document
    const known = withHome(k.db, k.userId, () => desk.prepare(k.userId, LOT, true, { acknowledgeReserve: true }))
    expect(known.refusal).toBeNull()
    expect(known.warnings[0]).toBe(pay.warnings[0])
    expect(JSON.parse(known.approval!.document) as { acknowledged: unknown; warnings: string[] }).toMatchObject({ acknowledged: { belowFloor: false, intoReserve: true }, warnings: [pay.warnings[0]] })
    approveWithPasskey(k.db, k.userId, known.approval!.id, k.clock.now())
    const o = withHome(k.db, k.userId, () => desk.place(k.userId, known.approval!.id)); await desk.tick()
    expect(desk.get(o.clientRef)).toMatchObject({ state: 'filled', meta: { acknowledgedReserve: true } })
    expect(Number(available(k.db, k.userId, 'bank'))).toBe(2_000_000 - 1_252_358)
    expect(liq(k).short).toBe(742_432)                                             // knowingly, now
    expect(verifyLedger(k.db, k.userId)).toEqual([])
  })

  it('E2a. (P5) placement and every fill are decided again: an order signed while the money was free is not placed once a new bill needs it, and one already resting is not filled, and waits', async () => {
    // HKD 1,000 a month of everyday spending: HKD 4,967.20 must stay, HKD 15,032.80 is free, so one lot fits and nothing is acknowledged
    const first = hongKong({ spending: 100_000 })
    payee(first.k)
    const s = withHome(first.k.db, first.k.userId, () => first.desk.prepare(first.k.userId, LOT))
    expect(s.refusal).toBeNull()
    expect(JSON.parse(s.approval!.document) as { acknowledged: unknown }).toMatchObject({ acknowledged: { belowFloor: false } })
    approveWithPasskey(first.k.db, first.k.userId, s.approval!.id, first.k.clock.now())
    bill(first.k, 'pay_schoolupi', 300_000, first.k.clock.now() + 20 * DAY)        // HKD 3,000 due in 20 days: HKD 7,967.20 must stay now
    expect(thrown(() => withHome(first.k.db, first.k.userId, () => first.desk.place(first.k.userId, s.approval!.id)))).toEqual({ status: 409, code: 'reserve', message: 'HKD 20,000 is available in the bank and this takes HKD 12,523.60, leaving HKD 7,476.40; HKD 7,967.20 must stay for what is due by 28 Apr 2027, allowing for income up to 5 days late and one salary not arriving, so what is left is HKD 490.80 too little. It would first be short on 14 Apr 2027, by HKD 24.04. This buy would take money your bank account must keep for what is due. You were not shown and did not accept that.' })
    expect(first.k.db.all('SELECT 1 FROM pv_orders')).toHaveLength(0)
    expect(Number(available(first.k.db, first.k.userId, 'bank'))).toBe(2_000_000)
    // a resting order: a limit of 24.90 under an ask of 25.02. HKD 12,463.53 is set aside while HKD 15,032.80 is free.
    const { k, desk } = hongKong({ spending: 100_000 })
    payee(k)
    const rest = withHome(k.db, k.userId, () => desk.prepare(k.userId, { ...LOT, limitPrice: '24.90' }))
    approveWithPasskey(k.db, k.userId, rest.approval!.id, k.clock.now())
    const o = withHome(k.db, k.userId, () => desk.place(k.userId, rest.approval!.id)); await desk.tick()
    expect(desk.get(o.clientRef)).toMatchObject({ state: 'new', meta: { lastCode: 'price-limit' } })
    expect(Number(available(k.db, k.userId, 'bank'))).toBe(2_000_000 - 1_246_353)
    // the bill arrives, then the price comes to the limit: the fill is refused, the order rests on
    bill(k, 'pay_schoolupi', 300_000, k.clock.now() + 20 * DAY)
    ASK_2800 = '24.90'
    k.clock.advance(60_000); await desk.tick()
    expect(desk.get(o.clientRef)).toMatchObject({ state: 'new', meta: { lastCode: 'reserve', lastNote: 'Not filled now: HKD 20,000 is available in the bank and this takes HKD 12,463.53, leaving HKD 7,536.47; HKD 7,967.20 must stay for what is due by 28 Apr 2027, allowing for income up to 5 days late and one salary not arriving, so what is left is HKD 430.73 too little. It would first be short on 16 Apr 2027, by HKD 30.65. It keeps resting and fills when that is no longer so, or ends at the close of its day.' } })
    expect(liq(k)).toMatchObject({ free: 0, short: 43_073 })                       // (short while the order's money is set aside; it comes back if the order ends)
    // the bill goes; at the next pass it fills
    k.db.run("UPDATE bills SET state = 'cancelled'")
    k.clock.advance(60_000); await desk.tick()
    expect(desk.get(o.clientRef)!.state).toBe('filled')
    expect(verifyLedger(k.db, k.userId)).toEqual([])
    ASK_2800 = '25.02'
  })

  it('E2b. (P8, P5) the second floor check at the desk: a bill 40 days out is not in the worst case, and with it counted the buy would go below the floor. Refused; allowed when the owner accepts both, with both said', () => {
    const { k, desk } = hongKong()
    bill(k, payee(k), 1_500_000, k.clock.now() + 40 * DAY)                         // HKD 15,000 in 40 days: in the reserve's 150 days, not in the worst case's 30
    expect(worst(k)).toMatchObject({ gHat: 2_000_000, line: 0 })
    expect(later(k).total).toBe(1_500_000)
    const prep = (o: { acknowledgeFloor?: boolean; acknowledgeReserve?: boolean } = {}) => withHome(k.db, k.userId, () => desk.prepare(k.userId, LOT, true, o))
    expect(prep().refusal).toEqual({ code: 'floor', text: 'Counting the HKD 15,000.00 on record that falls due after the next 30 days, this buy would take your worst case (HKD 5,000.00) below your floor (HKD 0.00) once HKD that counts toward it is spent. You were not shown and did not accept going below your floor.' })
    expect(prep({ acknowledgeReserve: true }).refusal).toMatchObject({ code: 'floor' })          // accepting the reserve does not accept the floor
    expect(prep({ acknowledgeFloor: true }).refusal).toMatchObject({ code: 'reserve' })          // nor the other way about
    const both = prep({ acknowledgeFloor: true, acknowledgeReserve: true })
    expect(both.refusal).toBeNull()
    // R17 FIX-CNHK: the floor's figure is the one the fill reads, with the HKD 12,523.60 set aside counted (not the HKD 12,523.58 cost at the ask)
    expect(both.warnings.slice(0, 2)).toEqual([
      'This leaves HKD 7,476.40 in your bank account, and HKD 15,000 is needed for what is due by 9 Jan 2027, allowing for income up to 5 days late and one salary not arriving. You may do it yourself; QED\'s instructions may not.',
      'With the HKD 15,000 on record that falls due after the next 30 days counted, this takes your worst case to −HKD 7,523.60, below your floor of HKD 0. You may do it yourself; QED\'s instructions may not.',
    ])
    // R17 FIX-CLAIMS: the floor warning shown is the later-dues one, so that acknowledgement is recorded, not the floor's (until then: belowFloor true)
    expect((JSON.parse(both.approval!.document) as { acknowledged: unknown }).acknowledged).toEqual({ belowFloor: false, belowFloorWithLaterDues: true, intoReserve: true })
    expect(JSON.parse(both.approval!.document) as { warnings: string[] }).toMatchObject({ warnings: both.warnings.slice(0, 2) })
  })

  it('E2c. (round 2, MAJOR) acknowledging the floor when no floor warning was shown records nothing: the document says belowFloor false, so the placement and the fills keep both floor checks', () => {
    const { k, desk } = hongKong()
    expect(worst(k)).toMatchObject({ gHat: 2_000_000, line: 0 })
    const sheet = withHome(k.db, k.userId, () => desk.prepare(k.userId, LOT, true, { acknowledgeFloor: true }))
    expect(sheet.refusal).toBeNull()
    expect(JSON.parse(sheet.approval!.document) as { acknowledged: unknown }).toMatchObject({ acknowledged: { belowFloor: false } })
  })

  it('E3. for contrast, the engine\'s own rule on the same state: staysLiquid refuses an outflow of that size, and passes one inside what is free', () => {
    const k = plain(2_000_000, 0)
    bill(k, payee(k), 1_500_000, T0 + 10 * DAY)
    expect(staysLiquid(k.db, k.userId, T0, 1_252_358).ok).toBe(false)
    expect(staysLiquid(k.db, k.userId, T0, 500_000).ok).toBe(true)
    expect(staysLiquid(k.db, k.userId, T0, 500_001).ok).toBe(false)
  })
})

// ================================================================================================ F: the second floor check on its own

describe('F. the second floor check on its own (P8): the worst case less what is on record to fall due after its 30 days and inside the reserve\'s 150', () => {
  it('F1. the example household: ₹6,50,000 worst case and ₹1,50,000 of room as shown; ₹1,20,000 of instalments fall due later; QED\'s own purchases have ₹30,000 of room. The one line the floor\'s screens are given says so', async () => {
    const k = makeKit({ start: T0 })
    k.nav(FUND, '2026-11-17', '205.0000')
    const o = overviewOf(k)
    expect(o.worst).toMatchObject({ gHat: 65_000_000, line: 50_000_000, cushion: 15_000_000 })          // every figure the screens show today: unchanged
    expect(o.floorLater).toMatchObject({ due: 12_000_000, worst: 53_000_000, above: 3_000_000, through: '2027-04-16' })
    expect(o.floorLater.items.map((i) => [i.kind, i.amount, i.dueAt])).toEqual([5, 5, 6, 6, 7, 7, 8, 8].map((m, n) => ['emi', n % 2 ? 2_000_000 : 1_000_000, istInstant(`2027-0${m - 4}-05`, '09:00')]))
    expect(o.floorLater.line).toBe('When QED decides, it also counts ₹1,20,000 on record that falls due after the next 30 days and by 16 Apr 2027: with that counted, your worst case is ₹5,30,000, ₹30,000 above your floor.')
    // the capacity line is sized by the binding check of the two. Until R17: ₹5,99,906.67, bound by the first
    const cap = await withHome(k.db, k.userId, () => maxOrder(k.ctx, k.userId, FUND, 'buy', T0))
    expect(cap).toMatchObject({ max: '11998134', binding: { check: FLOOR_LATER_CHECK } })
    expect(cap.text).toBe('You can put up to ₹1,19,981.34 into UTI Nifty 50 Index Fund (Direct, Growth) today: more would take your worst case below your floor of ₹5,00,000.00 once the ₹1,20,000.00 on record that falls due after the next 30 days is counted (QED counts 25% of this fund as at risk, and its charges and the spread in full).')
    // the line with nothing due later, and with the second figure below the floor
    const none = plain(80_000_000, 60_000_000)
    expect(overviewOf(none).floorLater).toMatchObject({ due: 0, worst: 80_000_000, above: 20_000_000, line: 'Nothing on record falls due after the next 30 days and by 16 Apr 2027, so QED decides on the worst case as it stands.' })
    const below = plain(80_000_000, 60_000_000); bill(below, payee(below), 30_000_000, T0 + 60 * DAY)
    expect(overviewOf(below).floorLater.line).toBe('When QED decides, it also counts ₹3,00,000 on record that falls due after the next 30 days and by 16 Apr 2027: with that counted, your worst case is ₹5,00,000, ₹1,00,000 below your floor.')
  })

  it('F2. an instruction\'s action must pass both checks: ₹1,20,000 of the fund puts ₹30,004.67 at risk and is refused by the second alone; ₹1,19,900 puts ₹29,979.67 at risk and is allowed', async () => {
    const run = async (amount: number) => {
      const k = makeKit({ start: T0 }); k.nav(FUND, '2026-11-17', '205.0000')
      const id = instruction(k, 'invest', { instrumentId: FUND, amount, schedule: { type: 'every', minutes: 1 } }, { maxPerRun: 40_000_000, maxPerMonth: 40_000_000 })
      k.clock.advance(61_000); await settle(k, 2)
      const a = k.db.get<{ id: string; state: string }>('SELECT id, state FROM actions WHERE program_id = ? ORDER BY created_at LIMIT 1', id)!
      return { state: a.state, failed: checks(k, a.id).filter((c) => !c.ok).map((c) => c.name), said: check(k, a.id, FLOOR_LATER_CHECK)!.detail }
    }
    expect(await run(12_000_000)).toEqual({ state: 'blocked', failed: [FLOOR_LATER_CHECK], said: 'Counting the ₹1,20,000.00 on record that falls due after the next 30 days and within the 150 days QED looks ahead, your worst case is ₹5,30,000.00, floor ₹5,00,000.00; buying ₹1,20,000.00 of UTI Nifty 50 Index Fund (Direct, Growth) puts ₹30,004.67 at risk (₹6.22 of charges and ₹0.00 of spread in full, the rest after its limit); after: ₹4,99,995.33. QED\'s own actions must leave you at or above your floor with that counted too.' })
    expect(await run(11_990_000)).toEqual({ state: 'working', failed: [], said: 'Counting the ₹1,20,000.00 on record that falls due after the next 30 days and within the 150 days QED looks ahead, your worst case is ₹5,30,000.00, floor ₹5,00,000.00; buying ₹1,19,900.00 of UTI Nifty 50 Index Fund (Direct, Growth) puts ₹29,979.67 at risk (₹6.22 of charges and ₹0.00 of spread in full, the rest after its limit); after: ₹5,00,020.33.' })
  })

  it('F3. the owner by hand is warned, and must sign it knowingly, when it fails either: ₹2,00,000 of the fund passes the first check and fails the second. With no acknowledgement in the document it is not sent', async () => {
    const k = makeKit({ start: T0 }); k.nav(FUND, '2026-11-17', '205.0000')
    const { pv, a, acknowledged } = await bySheet(k, { kind: 'order', instrumentId: FUND, side: 'buy', amount: 20_000_000 })
    expect(pv.worst).toEqual({ before: 65_000_000, after: 59_999_233, line: 50_000_000 })               // above the floor: until R17 nothing more was said
    expect(pv.worstLater).toEqual({ due: 12_000_000, before: 53_000_000, after: 47_999_233, line: 50_000_000 })
    expect(pv.warnings.filter((w) => /floor/.test(w))).toEqual(['With the ₹1,20,000 on record that falls due after the next 30 days counted, this takes your worst case to ₹4,79,992.33, below your floor of ₹5,00,000. You may do it yourself; QED\'s instructions may not.'])
    expect(pv.requiresStepUp).toBe(true)
    expect(acknowledged).toEqual({ belowFloor: false, belowFloorWithLaterDues: true, intoReserve: false })
    await settle(k, 2)
    expect(getAction(k.db, a.id)!.state).not.toBe('blocked')
    expect(check(k, a.id, 'worst-case-stays-above-floor')).toMatchObject({ ok: true })
    expect(check(k, a.id, FLOOR_LATER_CHECK)).toMatchObject({ ok: true, detail: 'Counting the ₹1,20,000.00 on record that falls due after the next 30 days and within the 150 days QED looks ahead, your worst case is ₹5,30,000.00, floor ₹5,00,000.00; buying ₹2,00,000.00 of UTI Nifty 50 Index Fund (Direct, Growth) puts ₹50,007.67 at risk (₹10.22 of charges and ₹0.00 of spread in full, the rest after its limit); after: ₹4,79,992.33. Below your floor with that counted. Allowed: you were shown this and approved it yourself.' })
    // the same order with a document that acknowledges nothing
    const s = makeKit({ start: T0 }); s.nav(FUND, '2026-11-17', '205.0000')
    const strict = s.ownerAction({ userId: s.userId, origin: 'owner', kind: 'order', venue: 'paper-mf', economicId: 'f3', params: { instrumentId: FUND, side: 'buy', type: 'market', amount: '20000000' } as OrderParams })
    await settle(s, 2)
    expect(getAction(s.db, strict.id)!.state).toBe('blocked')
    expect(checks(s, strict.id).filter((c) => !c.ok).map((c) => c.name)).toEqual([FLOOR_LATER_CHECK])
  })

  it('F4. "or lower once below" on the second figure, and what it never refuses: with the second figure below the floor an instruction may buy nothing more, and a sale is not asked the question at all', async () => {
    // the household of F3 after its knowing purchase: worst case ₹5,99,992.33 (above the floor), ₹4,79,992.33 with later dues counted (below)
    const k = makeKit({ start: T0 }); k.nav(FUND, '2026-11-17', '205.0000')
    await bySheet(k, { kind: 'order', instrumentId: FUND, side: 'buy', amount: 20_000_000 })
    await settle(k, 2)
    k.clock.set(istInstant('2026-11-19', '10:00')); k.nav(FUND, '2026-11-18', '205.0000'); await settle(k, 2)
    const units = balance(k.db, k.userId, `pos:${FUND}`)
    expect(units).toBeGreaterThan(0n)
    const o = overviewOf(k)
    expect(o.worst.cushion).toBeGreaterThan(0)
    expect(o.floorLater.above).toBeLessThan(0)
    const id = instruction(k, 'invest', { instrumentId: FUND, amount: 100_000, schedule: { type: 'every', minutes: 1 } }, { maxPerRun: 40_000_000, maxPerMonth: 40_000_000 })
    k.clock.advance(61_000); await settle(k, 2)
    const buy = k.db.get<{ id: string; state: string }>('SELECT id, state FROM actions WHERE program_id = ? ORDER BY created_at LIMIT 1', id)!
    expect(buy.state).toBe('blocked')                                              // ₹1,000 more of the fund: refused, because it lowers a figure already below the floor
    expect(checks(k, buy.id).filter((c) => !c.ok).map((c) => c.name)).toEqual([FLOOR_LATER_CHECK])
    const sale = k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-mf', economicId: 'f4-sell', params: { instrumentId: FUND, side: 'sell', type: 'market', qty: String(units) } as OrderParams })
    await settle(k, 2)
    expect(getAction(k.db, sale.id)!.state).not.toBe('blocked')
    expect(checks(k, sale.id).filter((c) => /floor/.test(c.name))).toEqual([])    // neither floor check is made on a sale
  })

  it('F6. (P8) what QED offers is sized by the binding figure: the idea tester refuses ₹2,00,000 of the fund on the second figure and names the most it would take; the instruction sheet says a run would be refused before it is signed', async () => {
    const k = makeKit({ start: T0 }); k.nav(FUND, '2026-11-17', '205.0000')
    const idea = async (text: string) => withHome(k.db, k.userId, () => investigate(k.ctx, k.userId, text, {}, T0))
    const big = await idea('₹2,00,000 into the Nifty 50 index fund once')
    // until R17: "Yes: your worst case would be ₹6,00,000, above your floor of ₹5,00,000", and the order was offered
    expect(big.judgements.find((j) => j.key === 'compatible')).toMatchObject({ verdict: 'no', says: expect.stringMatching(/^No: with the ₹1,20,000 on record that falls due after the next 30 days counted, it would take your worst case to ₹4,80,000, below your floor of ₹5,00,000\. The most that keeps you above it is about ₹1,19,000\./) })
    expect(big.choices.find((c) => c.id === 'order')).toMatchObject({ allowed: false })
    // R17 round 2: the tester said "about ₹1,20,000", the size times the limit alone. The engine also counts the charges and the spread,
    // and its capacity line is ₹1,19,981.34 (F1): the tester now takes the smaller of the two, rounded down to a thousand rupees
    expect(['yes', 'caution']).toContain((await idea('₹1,00,000 into the Nifty 50 index fund once')).judgements.find((j) => j.key === 'compatible')!.verdict) // 'caution': its limit is illustrative
    // an instruction's sheet, before it is signed (programs.ts invest): the same figure, said
    const draft = (amount: number) => withHome(k.db, k.userId, () => buildDraft(k.ctx, k.userId, 'invest', { instrumentId: FUND, amount, schedule: { type: 'every', minutes: 1 } }, { expiresAt: T0 + DAY, runMode: 'auto', maxPerRun: amount, maxPerMonth: amount }, T0))
    expect(draft(20_000_000).analysis.warnings).toContain('Today a run would be refused: with the ₹1,20,000 on record that falls due after the next 30 days counted, it would take your worst case to ₹4,80,000, below your floor of ₹5,00,000.')
    expect(draft(10_000_000).analysis.warnings.filter((w) => /would be refused/.test(w))).toEqual([])
  })

  it('F5. the two terms meet at one instant and leave nothing out: a bill due exactly 30 days from now is in the worst case; a millisecond later it is in what falls due later; through 23:59 on day 149 it is counted; from 00:00 on day 150, by nothing', () => {
    const k = plain(100_000_000, 0)
    const pid = payee(k)
    const end = istInstant('2027-04-17', '00:00')                                  // the start of day 150 from 18 November
    const at = (amount: number, ms: number) => bill(k, pid, amount, ms)
    const ids = { overdue: at(1_000_001, T0 - DAY), on30: at(1_000_002, T0 + 30 * DAY), after30: at(1_000_004, T0 + 30 * DAY + 1), last: at(1_000_008, end - 60_000), out: at(1_000_016, end) }
    expect(Object.fromEntries(Object.entries(ids).map(([n, id]) => [n, billCounted(k.db, k.userId, id, 1n, T0)]))).toEqual({ overdue: 'within', on30: 'within', after30: 'later', last: 'later', out: null })
    expect(worst(k).reserves).toBe(1_000_001 + 1_000_002)
    expect(later(k).total).toBe(1_000_004 + 1_000_008)
    expect(floorDues(k.db, k.userId, T0)).toEqual({ within: 2_000_003, total: 4_000_015 })
    // together they are the reserve's own list of bills, gross: every bill it keeps for, once
    expect(liq(k).binding!.items.filter((i) => i.kind === 'bill').reduce((s, i) => s + i.amount, 0)).toBe(4_000_015)
    expect(liq(k).need).toBe(4_000_015)
  })
})

// ================================================================================================ G: in-between states the property meets less often

describe('G. two in-between states, pinned (round 2: with the second check refusing more, the property meets them less often)', () => {
  it('G1. the engine\'s fill gate holds a resting buy to what must stay: a bill registered after it was placed stops its fill, with the reason, until the bill goes', async () => {
    const k = plain(100_000_000, 0)
    const px = (bid: string, ask: string) => { k.quote(ETF, 'bid', bid); k.quote(ETF, 'ask', ask) }
    px('99.95', '100.00')
    const a = k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(ETF).venue, economicId: 'g1', params: { type: 'limit', purpose: 'manual', instrumentId: ETF, side: 'buy', amount: '10000000', limitPrice: '98.00', validity: { kind: 'gtc' } } as OrderParams })
    await settle(k, 1)
    expect(getAction(k.db, a.id)!.state).toBe('working')
    // ₹9,50,000 due in ten days: with the order's ₹1,00,000 counted back and then spent, the bank would keep ₹9,00,000 where ₹9,50,000 must stay
    const b = bill(k, payee(k), 95_000_000, k.clock.now() + 10 * DAY)
    for (let i = 0; i < 3; i++) { px('97.95', '98.00'); await settle(k, 1) }
    const fills = () => k.db.all(`SELECT 1 FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = 'g1'`).length
    expect(fills()).toBe(0)
    expect(String((JSON.parse(k.db.get<{ m: string }>(`SELECT meta_json m FROM pv_orders WHERE client_ref = 'g1'`)!.m) as { lastNote?: string }).lastNote)).toBe('Not filled now: ₹10,00,000 is available in the bank and this takes ₹1,00,000, leaving ₹9,00,000; ₹9,50,000 must stay for what is due by 28 Nov 2026, so what is left is ₹50,000 too little. It keeps resting and fills when that is no longer so, or ends as its terms say.')
    k.db.run("UPDATE bills SET state = 'cancelled' WHERE id = ?", b)
    for (let i = 0; i < 3; i++) { px('97.95', '98.00'); await settle(k, 1) }
    expect(fills()).toBeGreaterThan(0)
  })
  it('G2. money paid to a fund and waiting for its units counts as the fund at its worst, not as cash', async () => {
    const k = plain(100_000_000, 0)
    k.nav(FUND, '2026-11-17', '205.0000')
    const base = worst(k).gHat
    const a = k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(FUND).venue, economicId: 'g2', params: { instrumentId: FUND, side: 'buy', type: 'nav', amount: '10000000', purpose: 'manual' } as OrderParams })
    await settle(k, 1)
    expect(getAction(k.db, a.id)!.state).toBe('working')
    expect(balance(k.db, k.userId, 'clear:mf')).toBe(10_000_000n)                 // paid to the fund; the units are not yet allotted
    expect(base - worst(k).gHat).toBe(Number(buyAtRisk(k.db, k.market, k.inst(FUND), 10_000_000n).atRisk))
  })
})

// ================================================================================================ W: a sentence with the wrong look-ahead

describe('W. a sentence QED wrote that named the wrong look-ahead', () => {
  /** What Ask says of timing when it writes the answer itself from the records (ask-timing.ts recordsTiming), for the example household. */
  const sentence = (): string => {
    const k = makeKit({ start: T0 })
    const said = withHome(k.db, k.userId, () => recordsTiming(buildContext(k.ctx, k.userId, T0)))
    return said.drivers.find((d) => /is in the bank/.test(d))!
  }
  it('W1. Ask names the look-ahead the free-to-use figure has. It is the bank less the reserve, which looks 150 days ahead and counts everyday spending: ₹6,26,117.99, where the bank less what is due in 30 days is ₹7,70,000', () => {
    // until R17: "₹8,00,000 is in the bank, of which ₹6,26,117.99 is free beyond what is due in the next 30 days."
    expect(sentence()).toBe('₹8,00,000 is in the bank, of which ₹6,26,117.99 is free beyond what must stay there for what is due, looking 150 days ahead.')
    expect(sentence()).not.toMatch(/next 30 days/)
    const k = makeKit({ start: T0 })
    expect(liq(k)).toMatchObject({ free: 62_611_799, need: 17_388_201 })      // what the figure is: ₹8,00,000 less ₹1,73,882.01 kept to 6 January
    expect(80_000_000 - worst(k).reserves).toBe(77_000_000)                    // what the old words described: ₹8,00,000 less the ₹30,000 due in 30 days
  })
  // The claim as the check wrote it, body unchanged; it was marked `fails` (commit 9b5f412a) until the words were corrected.
  it('W1 claim: the sentence names the look-ahead the figure has (failed until R17: it said 30 days of a 150-day figure)', () => {
    expect(sentence()).not.toMatch(/next 30 days/)
  })
})

// ================================================================================================ H: a payment abroad from a foreign balance (round 2 MAJOR, O-17)

const H_START = Date.parse('2026-11-18T16:00:00Z')
describe('H. a payment abroad from a foreign balance is judged on what leaves the worst case: the rupee fee and the counted value of the money held', () => {
  it('H1. the sheet warns, and the payment is refused as it is sent, when the debit takes the worst case below the floor although the rupee fee alone would not', async () => {
    const k = plain(80_000_000, 0, {}, H_START)
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '1000.00', fixed: 'buy' })
    approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now()); convertApproved(k.ctx, k.userId, q.approvalId)
    const to = addAbroadPayee(k.db, k.userId, { name: 'Anita Rao', country: 'US', currency: 'USD', routing: '021000021', account: '123456789' }, k.clock.now())
    const gHat = Math.round(worst(k).gHat)
    // a floor the worst case clears by ₹10,000: the ₹500 fee cannot break it, the USD 1,000 (about ₹75,000 counted) does
    saveProfile(k.db, k.userId, { line: gHat - 1_000_000 })
    const pv = prepareAbroad(k.ctx, k.userId, { payeeId: to.id, amount: '1000.00', purpose: 'family', from: 'USD' })
    expect(pv.warnings.some((w) => w.includes('below your floor'))).toBe(true)
    expect((JSON.parse(pv.document) as { acknowledged: { belowFloor: boolean } }).acknowledged.belowFloor).toBe(true)
  })

  it('H2. the same is decided again as it is sent: terms prepared while the floor was clear are refused, the approval not used, once the floor has risen past what the debit leaves', () => {
    const k = plain(80_000_000, 0, {}, H_START)
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '1000.00', fixed: 'buy' })
    approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now()); convertApproved(k.ctx, k.userId, q.approvalId)
    const to = addAbroadPayee(k.db, k.userId, { name: 'Anita Rao', country: 'US', currency: 'USD', routing: '021000021', account: '123456789' }, k.clock.now())
    const gHat = Math.round(worst(k).gHat)
    const pv = prepareAbroad(k.ctx, k.userId, { payeeId: to.id, amount: '1000.00', purpose: 'family', from: 'USD' })
    expect(pv.warnings).toEqual([])
    approveWithPasskey(k.db, k.userId, pv.approvalId, k.clock.now())
    saveProfile(k.db, k.userId, { line: gHat - 1_000_000 })
    expect(thrown(() => payAbroad(k.ctx, k.userId, pv.approvalId))).toMatchObject({ status: 409, code: 'prepare_again' })
    expect(k.db.get<{ consumed_at: number | null }>('SELECT consumed_at FROM approvals WHERE id = ?', pv.approvalId)!.consumed_at).toBeNull()
  })
})

describe('I. Ask is given the binding figure of room under the floor (round 2)', () => {
  it('I1. position.cushionAboveFloor is the smaller of the room under the worst case and the room with the later dues counted', () => {
    const k = makeKit({ start: T0 })
    const w = worst(k), l = withHome(k.db, k.userId, () => dueLater(k.db, k.userId, T0, getProfile(k.db, k.userId))).total
    expect(l).toBeGreaterThan(0)                                                       // the example household has later dues
    const snap = withHome(k.db, k.userId, () => buildContext(k.ctx, k.userId, T0)) as unknown as { position?: { cushionAboveFloor?: { amount?: number } }; snapshot?: { position: { cushionAboveFloor: { amount: number } } } }
    const got = (snap.position ?? snap.snapshot!.position).cushionAboveFloor!.amount!
    expect(got * 100).toBe(Math.min(w.cushion, w.gHat - l - w.line))
    expect(got * 100).toBeLessThan(w.cushion)
  })
})
