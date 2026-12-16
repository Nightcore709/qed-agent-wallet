/**
 * R17 FLOOR lane: the floor and the reserve together, as properties over generated households (fast-check, fixed seed).
 * Written to answer one question from the owner (10 Dec 2026): does "the reserve looks 150 days ahead" hold once a household sets its
 * own floor? The fault was suspected, not established; this file looks for it without assuming either answer. Report:
 * docs/handoff/r17/floor-check.md. Same-model-family work, not an external audit. Every input is SYNTHETIC and no real money moves.
 *
 * A household is generated: its home currency (rupees, US dollars or pounds, the last two sometimes in their own time zone), what it has
 * and owes, its salary, spending and instalments with their days, what the reserve must withstand (late days, lost salaries), which
 * salaries in fact arrive on time, late or never, and a floor of its own anywhere from zero to above everything it has. Then a random
 * sequence of what a household can do: time passing (minutes to weeks, across days and months), a bill registered (due from yesterday to
 * 200 days out, with the 30-day and the 150-day edges favoured), a bill paid by hand, a payment by hand (spending, the card, a deposit, a
 * loan, a goal's set-aside; a first payment to a payee added that minute, which waits a day and is decided again), a release from a
 * set-aside, a purchase (a fund, a liquid fund, an ETF at the market or resting at a limit, a coin; a US share for a dollar household), a
 * sale, a cancel, a price change, the floor moved, a resting buy squeezed (the floor raised or a bill registered, then the price falling
 * to its limit), and instructions that run by themselves (a goal, a bills instruction, a regular investment, cash parking). Amounts are
 * figures, parts of the bank, and the edges themselves: what is free to use, the room above the floor, the room above it once what
 * falls due later is counted (R17) and the capacity line's largest order, each exactly and one minor unit either side.
 *
 * An owner's action is made in one of two ways. "By the sheet": the real preview (owner.ts previewAction), signed whatever it warns, so
 * its document carries whatever the owner was shown. "Strict": a signed document that states the action and acknowledges nothing
 * (testkit.ts ownerAction); the engine then holds it to the floor and to the reserve exactly as it holds an instruction's.
 *
 * Checked after every step, each against a figure this file works out again from the records in its own code:
 *   R1  what must stay is what its words say: bills and instalments on record and the everyday-spending figure over the next 150 days
 *       (days 0 to 149), less the least income certain under EVERY way the allowance for late and lost salaries can fall (enumerated);
 *   R2  an allowed action that nobody acknowledged leaves no day in view worse covered than it was (each of the 150 days);
 *   R3  time passing leaves no calendar day worse covered either, unless a salary is later or more are lost than the household allowed
 *       for (so a day that was covered when it came into view stays covered until it arrives), and on a day the bank covers what is due
 *       the paper bank takes every instalment;
 *   R4  the engine's verdict on the reserve is the model's, both ways (it neither lets through nor refuses what the rule does not);
 *   R5  free to use = bank less holds less what must stay; free + kept + held = the bank, as Home draws it;
 *   F1  the worst case is its parts; its "due in the next 30 days" is what those words say, in the household's own zone: every bill
 *       still owed that is due by then, every instalment that fell due and has not been taken, and every instalment day in the 30 days,
 *       each at the larger of the household's figure and what the paper bank will take (R17: P2, P3, P4); the floor is the household's
 *       own figure; and what falls due LATER (after those 30 days, inside the reserve's 150) is what its words say too (R17: P8);
 *   F2  what the engine decides and executes never takes the worst case below the floor, nor lower once below, unless the owner signed
 *       that knowingly; and what a decision's record, and its sheet, say of the worst case afterwards is what it then is;
 *   F3  a higher floor never passes what a lower one refuses, on either floor check, and the reserve's verdict does not depend on the
 *       floor at all;
 *   F4  for a payment, the engine's verdict on each floor check is the one the two figures' own definitions give, both ways (a bill
 *       counts as "in the figure already" only where the figure holds it: R17, P1);
 *   F5  (R17, P8) the same as F2 on the second figure, the worst case less what falls due later: no purchase or payment that nobody
 *       signed knowingly takes it below the floor, nor lower once below. And, over the view: after any purchase or payment an instruction
 *       (or an owner who acknowledged nothing) was allowed, with nothing else changing, the wallet's own worst case at the last instant
 *       by which every due that was in view at the decision has come into its 30 days is not below the floor, nor lower than the second
 *       figure already was (both net of the worst case's own count of an instalment day after the bank's schedule has repaid a loan,
 *       its rule from before R17: not a due). So no due that was in view when QED decided takes the household below its floor afterwards;
 *   G   a buy fills at a desk only while the worst case (which counts it as filled) is at or above the floor, on both floor figures, and
 *       the bank free of holds covers every day in view, unless the owner signed otherwise: the fill gate, at every fill, also long
 *       after the order was placed;
 *   B   the books are sound, nothing goes negative, and a refused action moves nothing.
 *
 * The first runs of this file (10 Dec 2026, before any source was changed) found one real fault and counted it rather than failing: K1,
 * a registered bill that the floor's 30-day figure does not hold, paid by the owner by hand. It is fixed (P1), so nothing is excused
 * here any more: the excuse and its counters are gone, F2 and F4 hold for those payments like any other, and the test that was marked
 * `fails` is now a plain test that drives exactly that case (bills registered beyond the 30 days and paid early, by the sheet and
 * strictly) and asserts it happened. The time-zone difference that was counted (B5) is fixed too (P4) and is no longer excused.
 *
 * What a pass means was itself tested, before the fix and again after it: faults are seeded into the source one at a time (the look-ahead
 * shortened, the lost salary moved, a floor check or the fill gate switched off, the bill rule put back as it was, the later dues cut
 * short, and so on); every one must make this file or the claims file beside it fail, and the source is restored from git each time (the
 * list and the count are in the report).
 *
 * A larger run: QED_R17_FLOOR_RUNS=600 npx vitest run server/floor-reserve-property.r17-floor.test.ts --maxWorkers=2
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { bankTick } from './bank.ts'
import { maxOrder } from './capacity.ts'
import { AppError } from './core.ts'
import { cancelAction, getAction, stepAction } from './execute.ts'
import { prepareRelease, releaseSetAside } from './goals.ts'
import { withHome } from './home-currency.ts'
import { getProfile, type Profile, saveProfile, zoneOf } from './household.ts'
import { available, balance, post, verifyLedger } from './ledger.ts'
import { liquidity } from './liquidity.ts'
import { addBill, previewAction, recordMoneyIn, submitApprovedAction } from './owner.ts'
import { decide, FLOOR_LATER_CHECK } from './policy.ts'
import { activateProgram, requestProgramApproval, saveDraft } from './programs.ts'
import { term } from './registry.ts'
import { runTick, schedulerTick, triggerTick } from './runner.ts'
import { SETASIDE_HANDLE } from './setaside.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { type Kit, makeKit } from './testkit.ts'
import type { ActionRow, OrderParams, PaymentParams } from './types.ts'
import { dueLater, overview, worstCase } from './valuation.ts'
import { parseDec } from '../shared/fixed.ts'
import { homeMoneyMinor } from '../shared/home-money.ts'
import { zonedInstant, zonedParts } from '../shared/zone.ts'

/** The seed is fixed; QED_R17_FLOOR_SEED tries another. */
const SEED = Number(process.env.QED_R17_FLOOR_SEED) > 0 ? Number(process.env.QED_R17_FLOOR_SEED) : 20261210
const RUNS = Number(process.env.QED_R17_FLOOR_RUNS) > 0 ? Number(process.env.QED_R17_FLOOR_RUNS) : 40
/** A failure is reported as found (the household and its last steps are in the message). QED_R17_FLOOR_SHRINK=1 lets fast-check reduce it first, which re-runs many households. */
const SHRINK = process.env.QED_R17_FLOOR_SHRINK === '1'
/** The claim under test is "150 days": written here as a number, not read from the code that is being checked. */
const DAY = 86_400_000, H = 150
const FUND = 'amfi:120716', LIQ = 'amfi:118701', ETF = 'xchg:NIFTYBEES', BTC = 'coindcx:BTCINR', SPY = 'xus:SPY'
const p2 = (n: number): string => String(n).padStart(2, '0')
const dayNo = (date: string): number => Math.round(Date.parse(`${date}T00:00:00Z`) / DAY)
const dateOf = (n: number): string => new Date(n * DAY).toISOString().slice(0, 10)
const monthLen = (date: string): number => { const [y, m] = date.split('-').map(Number); return new Date(Date.UTC(y!, m!, 0)).getUTCDate() }
const monthName = (n: number): string => `${Math.floor(n / 12)}-${p2((n % 12) + 1)}`
const prefix = (per: number[]): number[] => { let s = 0; return per.map((v) => (s += v)) }

// ------------------------------------------------------------------------------------------------ what is generated

type Arrival = 'on' | 'lost' | number
interface House {
  home: 'INR' | 'USD' | 'GBP'; zoned: boolean; startDay: number; startMin: number
  /** Figures in rupee paise; a dollar or pound household's are these divided by 93 or 123. */
  bank: number; fd: number; card: number; pLoan: number; hLoan: number
  income: number; incomeDay: number; spending: number; pEmi: number; hEmi: number; emiDay: number; lateDays: number; lost: number
  floor: { kind: 'zero' | 'part' | 'above'; part: number }
  /** How each month's salary in fact arrives, from the opening month on: on its day, so many days late, or never. */
  salary: Arrival[]
  goal: boolean; bills: 0 | 1 | 2 | 3; invest: 0 | 1 | 2 | 3; sweep: boolean
}
type Purpose = 'spend' | 'card' | 'fd' | 'loan:personal' | 'loan:home' | 'goal'
/**
 * How much: a figure in rupee paise; so many thousandths of what the bank holds free of holds; what is free to use (the reserve's edge)
 * or the room above the floor (the floor's edge), each less one, exactly, or plus one minor unit; or, for a purchase, the largest order
 * the capacity line offers (capacity.ts maxOrder), exactly or plus one.
 */
type Amount = { how: 'abs'; v: number } | { how: 'part'; v: number } | { how: 'free'; plus: number } | { how: 'room'; plus: number } | { how: 'room2'; plus: number } | { how: 'cap'; plus: number }
type Op =
  | { t: 'time'; minutes: number }
  | { t: 'month' }
  | { t: 'market'; days: number }
  | { t: 'bill'; amount: number; dueDays: number; dueMin: number }
  | { t: 'payBill'; pick: number; sheet: boolean }
  | { t: 'pay'; purpose: Purpose; amount: Amount; sheet: boolean }
  | { t: 'payNew'; amount: Amount }
  | { t: 'release'; part: number }
  | { t: 'buy'; what: number; amount: Amount; limit: boolean; sheet: boolean }
  | { t: 'sell'; pick: number; all: boolean }
  | { t: 'price'; what: number; pct: number }
  | { t: 'floor'; kind: 'zero' | 'part' | 'above'; part: number }
  | { t: 'moneyIn'; amount: number }
  | { t: 'cancel'; pick: number }
  | { t: 'squeeze'; how: number; part: number }

const paise = (lo: number, hi: number): fc.Arbitrary<number> => fc.integer({ min: lo, max: hi })
/** A part of everything the household has: mostly well inside it, sometimes near all of it, sometimes more than all of it. */
const part = fc.oneof({ weight: 4, arbitrary: fc.integer({ min: 0, max: 500 }) }, { weight: 3, arbitrary: fc.integer({ min: 500, max: 1000 }) }, { weight: 1, arbitrary: fc.integer({ min: 1000, max: 1300 }) }).map((v) => v / 1000)
const houseArb: fc.Arbitrary<House> = fc.record({
  home: fc.constantFrom<House['home']>('INR', 'INR', 'INR', 'USD', 'GBP'), zoned: fc.boolean(),
  startDay: fc.integer({ min: 0, max: 100 }), startMin: fc.integer({ min: 0, max: 1439 }),
  bank: fc.oneof(paise(0, 5_000_000), paise(5_000_000, 80_000_000), paise(80_000_000, 400_000_000)),
  fd: fc.oneof(fc.constant(0), paise(1_000_000, 100_000_000)),
  card: fc.oneof(fc.constant(0), paise(100_000, 30_000_000)),
  pLoan: fc.oneof(fc.constant(0), paise(1_000_000, 50_000_000)), hLoan: fc.oneof(fc.constant(0), paise(10_000_000, 400_000_000)),
  income: fc.oneof({ weight: 1, arbitrary: fc.constant(0) }, { weight: 5, arbitrary: paise(2_000_000, 30_000_000) }), incomeDay: fc.integer({ min: 1, max: 28 }),
  spending: fc.oneof(fc.constant(0), paise(500_000, 25_000_000)),
  pEmi: fc.oneof(fc.constant(0), paise(200_000, 3_000_000)), hEmi: fc.oneof(fc.constant(0), paise(300_000, 6_000_000)), emiDay: fc.integer({ min: 1, max: 28 }),
  lateDays: fc.integer({ min: 0, max: 15 }), lost: fc.integer({ min: 0, max: 3 }),
  floor: fc.record({ kind: fc.constantFrom<'zero' | 'part' | 'above'>('zero', 'zero', 'part', 'part', 'part', 'part', 'part', 'above'), part }),
  salary: fc.array(fc.oneof({ weight: 6, arbitrary: fc.constant<Arrival>('on') }, { weight: 3, arbitrary: fc.integer({ min: 1, max: 20 }) }, { weight: 1, arbitrary: fc.constant<Arrival>('lost') }), { minLength: 9, maxLength: 9 }),
  goal: fc.boolean(), bills: fc.constantFrom<House['bills']>(0, 0, 1, 2, 3), invest: fc.constantFrom<House['invest']>(0, 0, 1, 2, 3), sweep: fc.boolean(),
})
/** Days out a bill falls due: anywhere from yesterday to 200 days, with the edges of the two look-aheads favoured. */
const dueDays = fc.oneof({ weight: 5, arbitrary: fc.integer({ min: -1, max: 200 }) }, { weight: 3, arbitrary: fc.constantFrom(0, 1, 7, 29, 30, 31, 45, 148, 149, 150, 151) })
const purpose = fc.constantFrom<Purpose>('spend', 'spend', 'card', 'fd', 'loan:personal', 'loan:home', 'goal')
const plus = fc.constantFrom(-1, 0, 1)
const amountArb = (cap: boolean): fc.Arbitrary<Amount> => fc.oneof(
  { weight: 3, arbitrary: fc.record({ how: fc.constant('abs' as const), v: fc.oneof(paise(10_000, 3_000_000), paise(1_000_000, 120_000_000)) }) },
  { weight: 4, arbitrary: fc.record({ how: fc.constant('part' as const), v: fc.integer({ min: 1, max: 1100 }) }) },
  { weight: 2, arbitrary: fc.record({ how: fc.constant('free' as const), plus }) },
  { weight: 2, arbitrary: fc.record({ how: fc.constant('room' as const), plus }) },
  { weight: 2, arbitrary: fc.record({ how: fc.constant('room2' as const), plus }) },
  ...(cap ? [{ weight: 3, arbitrary: fc.record({ how: fc.constant('cap' as const), plus: fc.constantFrom(0, 0, 1) }) }] : []),
)
const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 7, arbitrary: fc.record({ t: fc.constant('time' as const), minutes: fc.oneof(fc.integer({ min: 1, max: 90 }), fc.integer({ min: 60, max: 2 * 1440 }), fc.integer({ min: 1440, max: 45 * 1440 })) }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('month' as const) }) },
  { weight: 4, arbitrary: fc.record({ t: fc.constant('market' as const), days: fc.integer({ min: 0, max: 9 }) }) },
  { weight: 6, arbitrary: fc.record({ t: fc.constant('bill' as const), amount: paise(10_000, 60_000_000), dueDays, dueMin: fc.integer({ min: 0, max: 1439 }) }) },
  { weight: 5, arbitrary: fc.record({ t: fc.constant('payBill' as const), pick: fc.nat(40), sheet: fc.boolean() }) },
  { weight: 7, arbitrary: fc.record({ t: fc.constant('pay' as const), purpose, amount: amountArb(false), sheet: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('payNew' as const), amount: amountArb(false) }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('release' as const), part }) },
  { weight: 8, arbitrary: fc.record({ t: fc.constant('buy' as const), what: fc.nat(3), amount: amountArb(true), limit: fc.boolean(), sheet: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('sell' as const), pick: fc.nat(6), all: fc.boolean() }) },
  { weight: 3, arbitrary: fc.record({ t: fc.constant('price' as const), what: fc.nat(3), pct: fc.integer({ min: -12, max: 12 }) }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('floor' as const), kind: fc.constantFrom<'zero' | 'part' | 'above'>('zero', 'part', 'part', 'above'), part }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('moneyIn' as const), amount: paise(1_000_000, 60_000_000) }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('cancel' as const), pick: fc.nat(5) }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('squeeze' as const), how: fc.nat(2), part: fc.integer({ min: 100, max: 900 }) }) },
)

// ------------------------------------------------------------------------------------------------ the world of one run

const newStats = () => ({
  households: 0, steps: 0, snapshots: 0, byHome: { INR: 0, USD: 0, GBP: 0 } as Record<string, number>, zoned: 0, floorZero: 0, floorAboveAll: 0,
  decisions: 0, allowed: { program: 0, strict: 0, sheet: 0 } as Record<string, number>, refused: {} as Record<string, number>, held: 0,
  instalmentsNotTaken: 0, gateFills: 0, fillSteps: 0, fills: 0, fillsOfRestingOrders: 0, keptRestingByTheGate: 0, atTheEdge: 0, capacityOrders: 0, floorModelAgreed: 0, timeSteps: 0, daysPassed: 0, monthsCrossed: 0, bankEvents: 0, salaryOnTime: 0, salaryLate: 0, salaryLost: 0, excusedSalary: 0,
  floorAcknowledged: 0, reserveAcknowledged: 0, sheetWarnedFloor: 0, sheetWarnedReserve: 0, sheetRefused: 0, sheetThrew: 0,
  reserveModelAgreed: 0, floorProbes: 0, programs: 0, programRefused: 0,
  /** R17. What was K1: an owner's payment of a registered bill that the worst case's 30 days do not hold. How many were decided, how many the sheet warned of and the owner signed knowingly, how many the engine refused. */
  earlyBill: 0, earlyBillSigned: 0, earlyBillRefused: 0,
  /** R17, the second floor figure: verdicts compared with the model, actions signed knowingly below it, sheets that warned of it, the view walked forward after an allowed action (and how often the wallet's figure there was the arithmetic's exactly), the edge tried. */
  laterModelAgreed: 0, laterAcknowledged: 0, sheetWarnedLater: 0, viewWalks: 0, viewExact: 0, atTheSecondEdge: 0, laterSkippedForASale: 0, householdsWithLaterDues: 0, untakenCounted: 0,
  /** Not faults, counted: time alone took the worst case below the floor (a due coming into the 30 days, an instalment, card interest); the same for the second figure (a due coming into the 150 days); a day coming into the 150 days found the bank short. */
  timeAloneBelowFloor: 0, timeAloneLargest: 0, timeAloneSecondBelow: 0, needRoseWithTime: 0, shortByTime: 0,
})
type Stats = ReturnType<typeof newStats>

interface Sheet { before: number; after: number; ackFloor: boolean; ackReserve: boolean; ackLater: boolean }
interface World {
  k: Kit; h: House; zone: string; scale: number; stats: Stats; hadLater: boolean
  payeeId: string; payeeHandle: string; payeeName: string; goalId: string | null
  px: { etf: number; btc: number; fund: number; liq: number; spy: number }
  navDays: Set<string>; n: number; sheets: Map<string, Sheet>; log: string[]; lostSeen: Set<string>
}
const home = <T>(w: World, fn: () => T): T => withHome(w.k.db, w.k.userId, fn)
const minor = (w: World, rupeePaise: number): number => Math.max(0, Math.round(rupeePaise / w.scale))
function fail(w: World, what: string): never {
  throw new Error(`${what}\n  household: ${JSON.stringify(w.h)}\n  the steps before it:\n    ${w.log.slice(-14).join('\n    ')}`)
}
const say = (w: World, s: string): void => { w.log.push(`${new Date(w.k.clock.now()).toISOString()} ${s}`) }

function open(h: House, stats: Stats): World {
  const scale = h.home === 'INR' ? 1 : h.home === 'USD' ? 93 : 123
  const m = (v: number): number => Math.round(v / scale)
  const zone = !h.zoned || h.home === 'INR' ? 'Asia/Kolkata' : h.home === 'USD' ? 'America/New_York' : 'Europe/London'
  const start = Date.parse('2026-11-02T00:00:00Z') + h.startDay * DAY + h.startMin * 60_000
  const k = makeKit({
    start, opening: { bank: m(h.bank), fd: m(h.fd), card: m(h.card), personalLoan: m(h.pLoan), homeLoan: m(h.hLoan) },
    profile: { income: m(h.income), incomeDay: h.incomeDay, spending: m(h.spending), line: 0, personalLoanEmi: m(h.pEmi), homeLoanEmi: m(h.hEmi), emiDay: h.emiDay, lateDays: h.lateDays, lostSalaries: h.lost,
      ...(h.home !== 'INR' ? { homeCurrency: h.home } : {}), ...(zone !== 'Asia/Kolkata' ? { timeZone: zone } : {}) },
  })
  const w: World = { k, h, zone, scale, stats, hadLater: false, payeeId: 'pay_r17', payeeHandle: 'school@upi', payeeName: 'School fees', goalId: null,
    px: { etf: 100, btc: 6_600_000, fund: 205, liq: 7033.4995, spy: 500 }, navDays: new Set(), n: 0, sheets: new Map(), log: [], lostSeen: new Set() }
  saveProfile(k.db, k.userId, { line: floorOf(w, h.floor) })
  // a payee the household has had for a month: this file is about the floor and the reserve, not a new payee's first day (new-payee.ts)
  k.db.run('INSERT INTO payees (id, user_id, name, handle, category, created_at, verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)', w.payeeId, k.userId, w.payeeName, w.payeeHandle, 'education', start - 30 * DAY, start)
  stats.households++; stats.byHome[h.home]!++; if (zone !== 'Asia/Kolkata') stats.zoned++
  if (h.floor.kind === 'zero') stats.floorZero++; if (h.floor.kind === 'above') stats.floorAboveAll++
  market(w)
  const program = (kind: string, params: unknown, authority: Record<string, unknown>): string | null => {
    try {
      return home(w, () => {
        const d = saveDraft(k.ctx, k.userId, { kind, params, authority: { runMode: 'auto', ...authority } })
        const req = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
        approveWithPasskey(k.db, k.userId, req.approvalId, k.clock.now())
        activateProgram(k.ctx, k.userId, d.programId, req.approvalId)
        stats.programs++
        return d.programId
      })
    } catch (e) { if (e instanceof AppError) { stats.programRefused++; return null } throw e }
  }
  const today = zonedParts(start, zone).date
  if (h.goal) w.goalId = program('goal', { name: 'Holiday', target: Math.max(20_000, m(30_000_000)), date: dateOf(dayNo(today) + 300) }, {})
  if (h.bills) program('bills', { payeeHandles: [w.payeeHandle], capPerBill: m(60_000_000) + 100, leadMinutes: [0, 0, 1440, 10_080][h.bills]! }, { maxPerRun: m(60_000_000) + 100, maxPerMonth: 30 * (m(60_000_000) + 100), expiresAt: start + 175 * DAY })
  if (h.home === 'INR' && h.invest) program('invest', { instrumentId: [FUND, FUND, ETF, BTC][h.invest]!, amount: 1_500_000, schedule: { type: 'daily', at: '10:20' } }, { maxPerRun: 1_500_000, maxPerMonth: 15_000_000, expiresAt: start + 175 * DAY })
  if (h.home === 'INR' && h.sweep) program('sweep', { instrumentId: LIQ, keep: 2_000_000, minMove: 500_000, schedule: { type: 'daily', at: '11:10' } }, { maxPerRun: 40_000_000, maxPerMonth: 200_000_000, expiresAt: start + 175 * DAY })
  return w
}
/** The household's own floor: nothing, a part of everything it has (which can be above its worst case), or above everything it has. */
function floorOf(w: World, f: { kind: 'zero' | 'part' | 'above'; part: number }): number {
  const all = Number(balance(w.k.db, w.k.userId, 'bank') + balance(w.k.db, w.k.userId, 'fd'))
  return f.kind === 'zero' ? 0 : f.kind === 'part' ? Math.round(all * f.part) : all * 2 + 1
}

/** Fresh prices at the levels in force (a price must be recent to be used), and every NAV day up to yesterday published once. */
function market(w: World): void {
  const { k, px } = w
  if (w.h.home === 'INR') {
    k.quote(ETF, 'bid', (px.etf - 0.05).toFixed(2)); k.quote(ETF, 'ask', px.etf.toFixed(2)); k.btc(px.btc)
    const yesterday = dayNo(zonedParts(k.clock.now(), 'Asia/Kolkata').date) - 1
    for (let d = yesterday - 2; d <= yesterday; d++) if (!w.navDays.has(dateOf(d))) { w.navDays.add(dateOf(d)); k.nav(FUND, dateOf(d), px.fund.toFixed(4)); k.nav(LIQ, dateOf(d), px.liq.toFixed(4)) }
  }
  if (w.h.home === 'USD') for (const [t, p] of [['bid', px.spy.toFixed(2)], ['ask', (px.spy + 0.05).toFixed(2)]] as const) k.market.update({ instrumentId: SPY, type: t, price: p, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' })
}

// ------------------------------------------------------------------------------------------------ the figures, worked out again

interface Ref { t0: number; term: number[]; need: number; beyond: number; overdueInstalments: number }
const entry = (w: World, ref: string): boolean => !!w.k.db.get('SELECT 1 FROM entries WHERE user_id = ? AND ref = ?', w.k.userId, ref)
const createdAt = (w: World): number => w.k.db.get<{ created_at: number }>('SELECT created_at FROM users WHERE id = ?', w.k.userId)!.created_at
const LOANS = [['loan:personal', 'personalLoanEmi', 'rate.loan.personal', '0.14'], ['loan:home', 'homeLoanEmi', 'rate.loan.home', '0.0875']] as const

/**
 * What must stay, from its words: "the bills and loan instalments on record, everyday spending of X a month, less income certain to
 * arrive, over the next 150 days", allowing for "a salary up to N days late" and "M salaries lost". For each of the 150 days: everything
 * due through that day, less the least that is certain to have arrived before it, over every choice of which outstanding salaries are the
 * lost ones (enumerated, not assumed to be the earliest). `without` leaves one bill out (a payment of it is being judged).
 */
function refReserve(w: World, now: number, profile: Profile, without = ''): Ref {
  const { k } = w, zone = zoneOf(profile), t0 = dayNo(zonedParts(now, zone).date), born = createdAt(w)
  const step = (ms: number): number => dayNo(zonedParts(ms, zone).date) - t0
  const out = new Array<number>(H).fill(0)
  const due = (s: number, amount: number): void => { const at = Math.max(0, s); if (amount > 0 && at < H) out[at]! += amount }
  // bills still owed; one whose payment is on its way, or waits with its money set aside, has left what is free already
  const paying = new Set(k.db.all<{ p: string }>(`SELECT params_json p FROM actions WHERE user_id = ? AND kind = 'payment' AND state IN ('held', 'submitting', 'working')`, k.userId).map((r) => (JSON.parse(r.p) as { billId?: string }).billId))
  for (const b of k.db.all<{ id: string; amount: number; due_at: number; state: string }>('SELECT id, amount, due_at, state FROM bills WHERE user_id = ?', k.userId)) {
    if ((b.state === 'due' || b.state === 'scheduled') && !paying.has(b.id) && b.id !== without) due(step(b.due_at), b.amount)
  }
  // instalments as the paper bank takes them: the month's interest on what is owed, the rest off the principal; one not taken is owed today
  const here = zonedParts(now, zone), thisMonth = here.y * 12 + (here.m - 1)
  let overdueInstalments = 0
  for (const [code, field, rateId, fallback] of LOANS) {
    const emi = BigInt(profile[field])
    let owed = balance(k.db, k.userId, code)
    if (emi <= 0n || owed <= 0n) continue
    const apr = parseDec(String(term(k.db, rateId)?.value.apr ?? fallback), 12)
    for (let n = thisMonth - 11; n <= thisMonth + 6; n++) {
      const at = zonedInstant(`${monthName(n)}-${p2(profile.emiDay)}`, '09:00', zone)
      if (at < born || entry(w, `emi:${code}:${monthName(n)}`)) continue
      const d = 10n ** 12n * 12n, interest = (owed * apr + d - 1n) / d
      let principal = emi - interest
      if (principal < 0n) principal = 0n
      if (principal > owed) principal = owed
      due(step(at), Number(principal + interest))
      if (at <= now) overdueInstalments += Number(principal + interest)
      owed -= principal
      if (owed <= 0n) break
    }
  }
  if (profile.spending > 0) for (let s = 0; s < H; s++) out[s]! += Math.ceil(profile.spending / monthLen(dateOf(t0 + s)))
  // salaries since the household was opened: received, lapsed (past the last allowed day) or still outstanding
  const open: number[] = []
  let lapsed = 0
  if (profile.income > 0) {
    const b = zonedParts(born, zone)
    for (let n = b.y * 12 + (b.m - 1); n <= thisMonth + 6; n++) {
      const at = zonedInstant(`${monthName(n)}-${p2(profile.incomeDay)}`, '09:30', zone)
      if (at < born || entry(w, `salary:${monthName(n)}`)) continue
      const last = step(at) + profile.lateDays
      if (last < 0) lapsed++; else open.push(last)
    }
  }
  const allowance = Math.max(0, profile.lostSalaries - lapsed), drop = Math.min(allowance, open.length)
  let least: number[] = new Array<number>(H).fill(Number.POSITIVE_INFINITY)
  const each = (from: number, lost: number[]): void => {
    if (lost.length === drop) {
      const per = new Array<number>(H).fill(0)
      open.forEach((s, i) => { if (!lost.includes(i) && s < H) per[s]! += profile.income })
      const cum = prefix(per)
      least = least.map((v, i) => Math.min(v, cum[i]!))
      return
    }
    for (let i = from; i < open.length; i++) each(i + 1, [...lost, i])
  }
  each(0, [])
  const cumOut = prefix(out)
  const terms = cumOut.map((o, i) => o - (i > 0 ? least[i - 1]! : 0))
  return { t0, term: terms, need: Math.max(0, ...terms), beyond: Math.max(0, lapsed - profile.lostSalaries), overdueInstalments }
}

/**
 * The instalments the paper bank has still to take, from its words (bank.ts): 09:00 on the instalment day in the household's own zone;
 * the month's interest on what is then owed, rounded up, and the rest of the figure off the principal; one that could not be taken is
 * tried again, oldest first, for up to a year; none once the loan is repaid. For each: when, the household's figure, what the bank takes.
 */
function instalmentsToTake(w: World, now: number, profile: Profile): { code: string; figure: number; at: number; takes: number }[] {
  const { k } = w, zone = zoneOf(profile), born = createdAt(w)
  const here = zonedParts(now, zone), thisMonth = here.y * 12 + (here.m - 1)
  const list: { code: string; figure: number; at: number; takes: number }[] = []
  for (const [code, field, rateId, fallback] of LOANS) {
    const emi = BigInt(profile[field])
    let owed = balance(k.db, k.userId, code)
    if (emi <= 0n || owed <= 0n) continue
    const apr = parseDec(String(term(k.db, rateId)?.value.apr ?? fallback), 12)
    for (let n = thisMonth - 11; n <= thisMonth + 6; n++) {
      const at = zonedInstant(`${monthName(n)}-${p2(profile.emiDay)}`, '09:00', zone)
      if (at < born || entry(w, `emi:${code}:${monthName(n)}`)) continue
      const d = 10n ** 12n * 12n, interest = (owed * apr + d - 1n) / d
      let principal = emi - interest
      if (principal < 0n) principal = 0n
      if (principal > owed) principal = owed
      list.push({ code, figure: profile[field], at, takes: Number(principal + interest) })
      owed -= principal
      if (owed <= 0n) break
    }
  }
  return list
}
const owedBills = (w: World): { id: string; amount: number; due_at: number }[] => w.k.db.all<{ id: string; amount: number; due_at: number; state: string }>('SELECT id, amount, due_at, state FROM bills WHERE user_id = ?', w.k.userId).filter((b) => b.state === 'due' || b.state === 'scheduled')

/**
 * "Due in the next 30 days: registered bills and loan instalments", from those words as they stand after R17: every bill still owed
 * that is due by then (an overdue one too); for each loan, the larger of (A) every instalment day in the 30 days while anything is owed
 * on it and (B) the bank's own schedule, every instalment that fell due and has not been taken and then those to come, until the loan
 * is repaid (P2: never less than before, never a loan's last instalment twice); each instalment at the larger of the household's figure
 * and what the bank will take (P3); the days read in the household's own zone (P4).
 */
/** R17 round 2: the earlier of an instalment's instant in the household's zone and 09:00 on the same day in India's (the worst case's weighing of it). */
const countedAtRef = (at: number, zone: string): number => Math.min(at, zonedInstant(zonedParts(at, zone).date, '09:00', 'Asia/Kolkata'))
function refFloorDues(w: World, now: number, profile: Profile, counting = true): { dues: number; phantom: number } {
  const { k } = w, until = now + 30 * DAY, zone = zoneOf(profile)
  let sum = 0, phantom = 0
  for (const b of owedBills(w)) if (b.due_at <= until) sum += b.amount
  const toTake = instalmentsToTake(w, now, profile)
  const here = zonedParts(now, zone), thisMonth = here.y * 12 + (here.m - 1)
  for (const [code, field] of LOANS) {
    if (profile[field] <= 0 || balance(k.db, k.userId, code) <= 0n) continue
    const mine = toTake.filter((i) => i.code === code)
    let byDay = 0, byBank = 0
    // R17 round 2 (the lead's decision): an instalment day counts if it falls inside the 30 days in EITHER India's zone or the household's
    // (the earlier instant is the one that counts): a household's own next day, or India's own day that is still to come
    for (let n = thisMonth; n <= thisMonth + 2; n++) {
      const at = zonedInstant(`${monthName(n)}-${p2(profile.emiDay)}`, '09:00', zone), inIndia = zonedInstant(`${monthName(n)}-${p2(profile.emiDay)}`, '09:00', 'Asia/Kolkata')
      if ((at > now && Math.min(at, inIndia) <= until) || (inIndia > now && inIndia <= until)) byDay += Math.max(profile[field], mine.find((i) => i.at === at)?.takes ?? 0)
    }
    for (const i of mine) if (countedAtRef(i.at, zone) <= until) { byBank += Math.max(i.figure, i.takes); if (i.at <= now && counting) w.stats.untakenCounted++ }
    sum += Math.max(byDay, byBank)
    // rule (A) beyond the bank's schedule: an instalment day after the schedule has repaid the loan, counted as before R17. Not a due.
    phantom += Math.max(0, byDay - byBank)
  }
  return { dues: sum, phantom }
}
/**
 * What the second floor check counts, from its words: the bills and instalments on record that fall due AFTER the next 30 days and
 * INSIDE the 150 days the reserve looks at (the household's days 0 to 149), gross: no income set against them, no everyday spending;
 * an instalment on the bank's own schedule (until the loan is repaid), at the larger of the figure and what the bank will take. `end`
 * is the first instant outside that view.
 */
function refLater(w: World, now: number, profile: Profile): { total: number; items: { at: number; amount: number; seen?: number }[]; end: number } {
  const zone = zoneOf(profile), after = now + 30 * DAY
  const end = zonedInstant(dateOf(dayNo(zonedParts(now, zone).date) + H), '00:00', zone)
  const items: { at: number; amount: number; seen?: number }[] = []
  for (const b of owedBills(w)) if (b.due_at > after && b.due_at < end) items.push({ at: b.due_at, amount: b.amount })
  for (const i of instalmentsToTake(w, now, profile)) if (countedAtRef(i.at, zone) > after && countedAtRef(i.at, zone) < end) items.push({ at: i.at, amount: Math.max(i.figure, i.takes), seen: countedAtRef(i.at, zone) })
  return { total: items.reduce((t, i) => t + i.amount, 0), items, end }
}
/** Which of the floor's two figures holds a bill when a payment of `amount` for it is decided, from the words of P1: this household's, still owed, not paid for more than it is; in the 30 days, or after them inside the view; else neither. */
function billTerm(w: World, billId: string | undefined, amount: number, now: number, profile: Profile): 'within' | 'later' | null {
  const b = billId ? owedBills(w).find((x) => x.id === billId) : undefined
  if (!b || amount > b.amount) return null
  if (b.due_at <= now + 30 * DAY) return 'within'
  return b.due_at < refLater(w, now, profile).end ? 'later' : null
}

interface Snap { now: number; worst: number; line: number; avail: number; bank: number; ref: Ref; profile: Profile; /** what falls due later (the model's), each item, and the first instant outside the view */ later: number; laterItems: { seen?: number; at: number; amount: number }[]; end: number; /** what the worst case's 30 days count of instalment days after the bank's schedule has repaid a loan (not a due; the model's) */ phantom: number }
/** The second floor figure at a snapshot, as the engine reads it: the worst case less what falls due later. `inView` counts only the dues that were in view at an earlier snapshot. */
const second = (s: Snap): number => s.worst - s.later
const secondInView = (post: Snap, pre: Snap): number => post.worst - post.laterItems.filter((i) => (i.seen ?? i.at) < pre.end).reduce((t, i) => t + i.amount, 0)
/** The same, net of the worst case's instalment days after a loan's repayment (`phantom`): what the dues alone take off. F5 measures this. */
const secondNet = (s: Snap): number => second(s) + s.phantom
const secondNetInView = (post: Snap, pre: Snap): number => secondInView(post, pre) + post.phantom
/** The figures at this instant, each of the wallet's own held to the one worked out here (R1, F1). */
function snap(w: World): Snap {
  const { k } = w, now = k.clock.now()
  w.stats.snapshots++
  return home(w, () => {
    const profile = getProfile(k.db, k.userId)
    const wc = worstCase(k.db, k.market, k.userId, now, undefined, profile)
    const liq = liquidity(k.db, k.userId, now, {}, profile)
    const ref = refReserve(w, now, profile)
    const avail = Number(available(k.db, k.userId, 'bank')), bank = Number(balance(k.db, k.userId, 'bank'))
    // R1: what must stay is what its words say, over exactly the 150 days
    if (liq.horizonDays !== H || liq.need !== ref.need) fail(w, `R1: what must stay is ${liq.need}, and its words give ${ref.need} (${liq.horizonDays} days)`)
    if (liq.available !== avail || liq.free !== Math.max(0, avail - ref.need) || liq.short !== Math.max(0, ref.need - avail)) fail(w, `R5: free ${liq.free}, short ${liq.short}, available ${liq.available}; the bank holds ${avail} free of holds and ${ref.need} must stay`)
    liq.path.forEach((p, i) => { if (p.low !== avail - ref.term[i]!) fail(w, `R1: the balance at worst on ${p.date} is drawn as ${p.low}; its words give ${avail - ref.term[i]!}`) })
    if (liq.today !== dateOf(ref.t0)) fail(w, `R1: the reserve's today is ${liq.today}; the household's day is ${dateOf(ref.t0)}`)
    // F1: the worst case is its parts, its 30 days are what they say, and the floor is the household's own figure
    if (wc.gHat !== wc.cash + wc.deposits + wc.setAside + wc.inTransit + wc.holdingsWorst + wc.foreign - wc.card - wc.reserves - wc.waiting) fail(w, 'F1: the worst case is not the sum of its parts')
    if (wc.line !== profile.line || wc.cushion !== wc.gHat - profile.line) fail(w, `F1: the floor used is ${wc.line} and the household set ${profile.line}`)
    if (wc.cash !== bank || wc.deposits !== Number(balance(k.db, k.userId, 'fd')) || wc.card !== Number(balance(k.db, k.userId, 'card'))) fail(w, 'F1: the bank, the deposit or the card in the worst case is not the ledger\'s')
    if (zoneOf(profile) !== w.zone) fail(w, `harness: the household's zone reads ${zoneOf(profile)}, not ${w.zone}`)
    const { dues, phantom } = refFloorDues(w, now, profile)
    if (wc.reserves !== dues) fail(w, `F1: "due in the next 30 days" is ${wc.reserves}; the bills and instalments due in them come to ${dues}`)
    // F1, the second figure: what falls due later is what its words say, and its view ends where the reserve's does
    const later = refLater(w, now, profile), theirs = dueLater(k.db, k.userId, now, profile)
    if (theirs.total !== later.total || theirs.items.length !== later.items.length) fail(w, `F1: what falls due after the next 30 days and inside the ${H} is ${theirs.total} (${theirs.items.length} items); its words give ${later.total} (${later.items.length})`)
    if (theirs.through !== dateOf(ref.t0 + H - 1)) fail(w, `F1: what falls due later is counted through ${theirs.through}; the reserve's last day is ${dateOf(ref.t0 + H - 1)}`)
    if (later.total > 0 && !w.hadLater) { w.hadLater = true; w.stats.householdsWithLaterDues++ }
    return { now, worst: wc.gHat, line: wc.line, avail, bank, ref, profile, later: later.total, laterItems: later.items, end: later.end, phantom }
  })
}
/** The first calendar day, in both views, that is worse covered afterwards than before. */
function firstWorse(pre: Snap, post: Snap): { date: string; before: number; after: number } | null {
  for (let i = 0; i < H; i++) {
    const j = post.ref.t0 + i - pre.ref.t0
    if (j < 0 || j >= H) continue
    const before = Math.max(0, pre.ref.term[j]! - pre.avail), after = Math.max(0, post.ref.term[i]! - post.avail)
    if (after > before) return { date: dateOf(post.ref.t0 + i), before, after }
  }
  return null
}

// ------------------------------------------------------------------------------------------------ the engine, one measured step at a time

interface Touched { id: string; origin: string; how: 'program' | 'strict' | 'sheet'; ackFloor: boolean; ackReserve: boolean; ackLater: boolean; /** for a payment that names a bill: which floor figure holds the bill now, by the model */ bill: 'within' | 'later' | null; paysBill: boolean; sell: boolean; text: string }
function touched(w: World, a: ActionRow): Touched {
  const { k } = w
  const doc = a.origin === 'owner' && a.approval_id ? (JSON.parse(k.db.get<{ document: string }>('SELECT document FROM approvals WHERE id = ?', a.approval_id)!.document) as { acknowledged?: { belowFloor?: unknown; intoReserve?: unknown; belowFloorWithLaterDues?: unknown } }) : {}
  const billId = a.kind === 'payment' ? (a.params as PaymentParams).billId : undefined
  const p = a.params as OrderParams & PaymentParams
  return {
    id: a.id, origin: a.origin, how: a.origin !== 'owner' ? 'program' : w.sheets.has(a.id) ? 'sheet' : 'strict',
    ackFloor: doc.acknowledged?.belowFloor === true, ackReserve: doc.acknowledged?.intoReserve === true, ackLater: doc.acknowledged?.belowFloorWithLaterDues === true,
    bill: a.kind === 'payment' && p.purpose === 'bill' ? billTerm(w, billId, Number(BigInt(p.amount ?? '0')), k.clock.now(), home(w, () => getProfile(k.db, k.userId))) : null,
    paysBill: a.kind === 'payment' && p.purpose === 'bill' && !!billId, sell: a.kind === 'order' && p.side === 'sell',
    text: a.kind === 'payment' ? `${a.origin} payment ${p.purpose} ${p.amount}${billId ? ' of a registered bill' : ''}` : `${a.origin} ${p.side} ${p.instrumentId} ${p.amount ?? p.qty ?? 'all'} ${p.type}`,
  }
}
/** F2, F5 and R2 over one step of the engine: nothing it did took the worst case below the floor (or lower once below), on either floor figure, or left a day worse covered, unsigned. */
function checkEngine(w: World, what: string, pre: Snap, post: Snap, ts: Touched[]): void {
  const bound = Math.min(pre.worst, pre.line)
  if (post.worst < bound) {
    if (ts.some((t) => t.ackFloor)) w.stats.floorAcknowledged++
    else fail(w, `F2: ${what}: the worst case went from ${pre.worst} to ${post.worst} with the floor at ${pre.line}, and nobody signed that (${ts.map((t) => t.text).join('; ')})`)
  }
  // F5: the same on the second figure, counting only the dues that were in view before the step. A sale is not asked either floor
  // question (it is how a household gets back above its floor), so a step in which a sale was working is left to F2.
  if (ts.some((t) => t.sell)) w.stats.laterSkippedForASale++
  else {
    const before = secondNet(pre), after = secondNetInView(post, pre)
    if (after < Math.min(before, pre.line)) {
      if (ts.some((t) => t.ackFloor || t.ackLater)) w.stats.laterAcknowledged++
      else fail(w, `F5: ${what}: counting what falls due after the next 30 days, the worst case went from ${before} to ${after} with the floor at ${pre.line}, and nobody signed that (${ts.map((t) => t.text).join('; ')})`)
    }
  }
  const worse = firstWorse(pre, post)
  if (worse) {
    if (ts.some((t) => t.ackReserve)) w.stats.reserveAcknowledged++
    else fail(w, `R2: ${what}: ${worse.date} was ${worse.before} short and is now ${worse.after} short, and nobody signed that (${ts.map((t) => t.text).join('; ')})`)
  }
}
const REFUSED = new Set(['blocked', 'rejected', 'failed', 'cancelled', 'expired'])

/** One action decided (and a payment carried to its end), with everything measured around it. */
async function decideOne(w: World, id: string): Promise<void> {
  const { k } = w
  const a0 = getAction(k.db, id)!
  if (a0.state !== 'planned' && a0.state !== 'held') return
  const pre = snap(w), t = touched(w, a0), p = a0.params as OrderParams & PaymentParams
  const out = a0.kind === 'payment' ? Number(BigInt(p.amount ?? '0') + BigInt(p.charge ?? '0')) : Number(BigInt(p.amount ?? '0'))
  await stepAction(k.ctx, id)
  let a1 = getAction(k.db, id)!
  if (a1.kind === 'payment' && (a1.state === 'working' || a1.state === 'submitting')) { k.clock.advance(2100); await k.venues.rail.tick(); await stepAction(k.ctx, id); a1 = getAction(k.db, id)! }
  if (a1.state === a0.state) return // waiting: for its time, for the person, or for a fresh price
  const post = snap(w)
  w.stats.decisions++
  const failing = (a1.policy.checks ?? []).filter((c) => !c.ok).map((c) => c.name)
  // R4: the engine's verdict on the reserve is the model's, both ways. An outflow that pays nothing off may not leave any day worse covered
  // than it was; paying a registered bill takes the bill out of what is due. (A loan prepayment changes later instalments: left to R2.)
  const buysOrPays = a0.kind === 'payment' || p.side === 'buy'
  const plain = buysOrPays && !(a0.kind === 'payment' && (p.purpose === 'loan:personal' || p.purpose === 'loan:home')) && !(w.h.home === 'INR' && p.instrumentId === SPY)
  if (plain && a0.state === 'planned' && (a1.policy.checks ?? []).some((c) => c.name === 'stays-liquid')) {
    const after = home(w, () => refReserve(w, pre.now, pre.profile, a0.kind === 'payment' ? p.billId ?? '' : ''))
    const modelOk = !after.term.some((v, i) => Math.max(0, v - (pre.avail - out)) > Math.max(0, pre.ref.term[i]! - pre.avail))
    const engineOk = !failing.includes('stays-liquid') && !/Allowed: you were shown this/.test((a1.policy.checks ?? []).find((c) => c.name === 'stays-liquid')!.detail)
    if (modelOk !== engineOk) fail(w, `R4: ${t.text}: the engine ${engineOk ? 'passes' : 'refuses'} it on the reserve and the rule ${modelOk ? 'passes' : 'refuses'} it (available ${pre.avail}, out ${out})`)
    w.stats.reserveModelAgreed++
  }
  // F4: for a payment, the engine's verdict on each floor check is the model's, both ways. What a payment does to the worst case, from
  // the worst case's own definition: money to the card, a deposit or a set-aside changes nothing; a registered bill changes nothing IF
  // the 30-day figure holds it (P1); anything else lowers it by what leaves. It may not go below the floor, nor lower once below. The
  // second figure is the same, except that a bill due after the 30 days is held by it, so paying that bill changes it by nothing either.
  const floorCheck = (a1.policy.checks ?? []).find((c) => c.name === 'worst-case-stays-above-floor')
  const laterCheck = (a1.policy.checks ?? []).find((c) => c.name === FLOOR_LATER_CHECK)
  if (!!floorCheck !== !!laterCheck) fail(w, `F4: ${t.text}: one floor check was made without the other`)
  if (a0.kind === 'payment' && floorCheck && laterCheck) {
    const charge = Number(BigInt(p.charge ?? '0')), amount = Number(BigInt(p.amount))
    const unchanged = p.purpose === 'card' || p.purpose === 'fd' || p.purpose === 'goal'
    const delta = unchanged || t.bill === 'within' ? -charge : -(amount + charge)
    const modelOk = delta === 0 || pre.worst + delta >= pre.line
    const engineOk = floorCheck.ok && !/Allowed: you were shown this/.test(floorCheck.detail)
    if (modelOk !== engineOk) fail(w, `F4: ${t.text}: the engine ${engineOk ? 'passes' : 'refuses'} it on the floor and the worst case's own definition ${modelOk ? 'passes' : 'refuses'} it (worst case ${pre.worst}, floor ${pre.line}, change ${delta})`)
    w.stats.floorModelAgreed++
    const delta2 = unchanged || t.bill !== null ? -charge : -(amount + charge)
    const model2 = delta2 === 0 || second(pre) + delta2 >= pre.line
    const engine2 = laterCheck.ok && !/Allowed: you were shown this/.test(laterCheck.detail)
    if (model2 !== engine2) fail(w, `F4: ${t.text}: the engine ${engine2 ? 'passes' : 'refuses'} it on the floor with later dues counted and the definition ${model2 ? 'passes' : 'refuses'} it (worst case ${pre.worst}, due later ${pre.later}, floor ${pre.line}, change ${delta2})`)
    w.stats.laterModelAgreed++
  }
  // what was K1: an owner's payment of a bill that the worst case's 30 days do not hold. Counted, and held to F2 and F4 like any other.
  const early = t.origin === 'owner' && t.paysBill && t.bill !== 'within'
  if (early) { w.stats.earlyBill++; if (t.ackFloor) w.stats.earlyBillSigned++ }
  if (REFUSED.has(a1.state)) {
    const by = failing[0] ?? (a1.state === 'rejected' ? 'the desk' : a1.state)
    w.stats.refused[by] = (w.stats.refused[by] ?? 0) + 1
    say(w, `  refused (${by}): ${t.text}`)
    if (early) w.stats.earlyBillRefused++
    // B: a refused action moves nothing (one refused when its wait ended gives back what was set aside for it)
    if (post.bank !== pre.bank || (a0.state === 'held' ? post.avail < pre.avail : post.avail !== pre.avail)) fail(w, `B: ${t.text} was refused (${by}) and the bank went from ${pre.bank} (${pre.avail} free) to ${post.bank} (${post.avail} free)`)
    return
  }
  if (a1.kind === 'payment' && a1.state !== 'done' && a1.state !== 'held') fail(w, `harness: ${t.text} is ${a1.state} after the rail answered`)
  if (a1.state === 'held') w.stats.held++
  w.stats.allowed[t.how]!++
  say(w, `  allowed: ${t.text}${t.ackFloor ? ' [signed: below the floor]' : ''}${t.ackReserve ? ' [signed: into the reserve]' : ''}`)
  checkEngine(w, t.text, pre, post, [t])
  // nobody signed anything knowingly: then no check may read "Allowed: you were shown this"
  if (!t.ackFloor && !t.ackReserve && !t.ackLater && (a1.policy.checks ?? []).some((c) => /Allowed: you were shown this/.test(c.detail))) fail(w, `F2: ${t.text} was allowed as "shown and approved" under a document that acknowledges nothing`)
  // F5, over the view. A purchase or a payment was allowed and nobody signed anything about the floor. With nothing else changing, ask
  // the wallet itself for the worst case at the last instant by which every due that was in view at the decision has come into its 30
  // days (a millisecond before 30 days short of the end of that view). It may not be below the floor, nor lower than the second figure
  // already was: no due that was in view when QED decided takes the household below its floor afterwards.
  if (buysOrPays && !t.ackFloor && !t.ackLater) {
    const at = pre.end - 30 * DAY - 1
    // (net of the worst case's own instalment days after the bank's schedule has repaid a loan, its count from before R17, which is not a due)
    const raw = home(w, () => worstCase(k.db, k.market, k.userId, at, undefined, post.profile).gHat)
    const then = raw + home(w, () => refFloorDues(w, at, post.profile, false).phantom)
    w.stats.viewWalks++
    if (then === secondNetInView(post, pre)) w.stats.viewExact++
    if (then < Math.min(secondNet(pre), pre.line)) fail(w, `F5: ${t.text} was allowed with the worst case at ${pre.worst}, ${pre.later} falling due later and the floor at ${pre.line}; with nothing else changing the worst case on ${new Date(at).toISOString()} is ${raw}, ${then} net of instalment days after a loan is repaid`)
  }
  // F2, the record: what a payment's decision says the worst case is afterwards ("...; after: X.") is what it then is. Read from the
  // engine's own sentence, not modelled here. (A loan prepayment is left out: repaying a loan in full also ends its instalments.)
  if (a1.kind === 'payment' && a1.state === 'done' && floorCheck && p.purpose !== 'loan:personal' && p.purpose !== 'loan:home') {
    const then = home(w, () => homeMoneyMinor(BigInt(post.worst)))
    if (!floorCheck.detail.includes(`after: ${then}.`)) fail(w, `F2: ${t.text}: its record reads "${floorCheck.detail}" and the worst case is then ${then}`)
    const then2 = home(w, () => homeMoneyMinor(BigInt(secondInView(post, pre))))
    if (laterCheck && !laterCheck.detail.includes(`after: ${then2}.`)) fail(w, `F5: ${t.text}: its record reads "${laterCheck.detail}" and the worst case with later dues counted is then ${then2}`)
    const sheet = w.sheets.get(a1.id)
    if (sheet && sheet.before === pre.worst && post.worst !== sheet.after) fail(w, `F2: ${t.text}: its sheet said the worst case would be ${sheet.after} afterwards and it is ${post.worst}`)
  }
}
// (the SQL in this file keeps to the subset PostgreSQL also reads, server/db-ratchet-constructs.test.ts; what it cannot say, the code here
// filters. Ties in created_at come in the order of the index on (user_id, created_at), the same on every run)
const pending = (w: World): string[] => w.k.db.all<{ id: string }>(`SELECT id FROM actions WHERE user_id = ? AND state IN ('planned', 'held') ORDER BY created_at`, w.k.userId).map((r) => r.id)
/** The desks and the rail move on (fills through the fill gate, allotments, settlements, expiries) and the engine books what they did. */
async function desks(w: World): Promise<void> {
  const { k } = w
  const working = k.db.all<{ id: string }>(`SELECT id FROM actions WHERE user_id = ? AND (state IN ('submitting', 'working') OR (receipt_id IS NULL AND state NOT IN ('planned', 'held', 'awaiting_approval'))) ORDER BY created_at`, k.userId).map((r) => r.id)
  const tick = async (): Promise<void> => { await k.venues.crypto.tick(); await k.venues.rail.tick(); await k.venues.exchange!.tick(); await k.venues.debt!.tick(); await k.venues.usExchange!.tick(); await k.venues.funds.tick() }
  if (!working.length) { await tick(); return }
  const pre = snap(w), ts = working.map((id) => touched(w, getAction(k.db, id)!))
  const fills = k.db.get<{ n: number }>('SELECT COUNT(*) n FROM pv_fills WHERE user_id = ?', k.userId)!.n
  const seen = new Set(k.db.all<{ id: string }>('SELECT id FROM pv_fills WHERE user_id = ?', k.userId).map((r) => r.id))
  await tick()
  for (const id of working) await stepAction(k.ctx, id)
  const post = snap(w)
  const filled = k.db.get<{ n: number }>('SELECT COUNT(*) n FROM pv_fills WHERE user_id = ?', k.userId)!.n - fills
  w.stats.fillSteps++; w.stats.fills += filled
  // a fill arriving later than its order was placed came through the fill gate (policy.ts fillBlocker); so did one the gate kept resting
  if (filled > 0 && working.some((id) => { const a = getAction(k.db, id)!; return a.kind === 'order' && (a.params as OrderParams).type === 'limit' })) w.stats.fillsOfRestingOrders += filled
  w.stats.keptRestingByTheGate += k.db.all<{ m: string }>(`SELECT meta_json m FROM pv_orders WHERE user_id = ? AND state NOT IN ('filled', 'cancelled', 'rejected', 'expired')`, k.userId).filter((r) => String((JSON.parse(r.m) as { lastNote?: unknown }).lastNote ?? '').startsWith('Not filled now')).length
  checkEngine(w, 'the desks filling and settling', pre, post, ts)
  // G: every fill of a buy at a desk is decided again when it happens (D-236 (b)). So where one filled, and its owner had signed nothing
  // knowingly: the worst case, which counts the order as filled, is at or above the floor; and the bank free of holds covered every day in
  // view (the money for this order is in a hold, so it is not counted). A fund's allotment is not a fill at a desk: its money left when paid.
  for (const f of k.db.all<{ id: string; ref: string }>(`SELECT f.id, o.client_ref ref FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE f.user_id = ? AND f.side = 'buy' AND o.venue != 'paper-mf'`, k.userId)) {
    if (seen.has(f.id)) continue
    const t = ts.find((x) => getAction(k.db, x.id)!.economic_id === f.ref)
    if (!t) fail(w, `harness: a fill of ${f.ref} belongs to no action that was working`)
    w.stats.gateFills++
    if (!t.ackFloor && post.worst < post.line) fail(w, `G: ${t.text} filled with the worst case at ${post.worst}, below the floor of ${post.line}, and nobody signed that`)
    if (!t.ackFloor && !t.ackLater && secondInView(post, pre) < post.line) fail(w, `G: ${t.text} filled with the worst case, counting the ${pre.later} that falls due later, at ${secondInView(post, pre)}, below the floor of ${post.line}, and nobody signed that`)
    if (!t.ackReserve && pre.ref.need > pre.avail) fail(w, `G: ${t.text} filled while the bank held ${pre.avail} free of holds and ${pre.ref.need} must stay, and nobody signed that`)
  }
}
async function engine(w: World): Promise<void> {
  const { k } = w
  market(w)
  schedulerTick(k.ctx); triggerTick(k.ctx); runTick(k.ctx)
  for (const id of pending(w)) await decideOne(w, id)
  await desks(w)
  for (const id of pending(w)) await decideOne(w, id)
  runTick(k.ctx)
}

/**
 * The paper bank's own events as time passes: instalments on their day, interest on the 1st, and the salary. The salary's arrival is
 * taken out of the bank's hands (the paper salary always arrives) so that a household's salary can be late or lost: it is posted here as
 * the bank posts it, when this household's plan says it arrives. R3 is checked across the step.
 */
function bankEvents(w: World): void {
  const { k } = w, now = k.clock.now(), born = createdAt(w)
  const profile = getProfile(k.db, k.userId), raw = k.db.get<{ profile_json: string }>('SELECT profile_json FROM users WHERE id = ?', k.userId)!.profile_json
  if (profile.income > 0) {
    const b = zonedParts(born, w.zone), here = zonedParts(now, w.zone)
    let i = 0
    for (let n = b.y * 12 + (b.m - 1); n <= here.y * 12 + (here.m - 1); n++) {
      const at = zonedInstant(`${monthName(n)}-${p2(profile.incomeDay)}`, '09:30', w.zone)
      if (at < born) continue
      const how = w.h.salary[i++] ?? 'on'
      if (how === 'lost' && now >= at && !w.lostSeen.has(monthName(n))) { w.lostSeen.add(monthName(n)); w.stats.salaryLost++; say(w, `  salary of ${monthName(n)} never arrives`) }
      if (how === 'lost' || entry(w, `salary:${monthName(n)}`)) continue
      const arrives = at + (how === 'on' ? 0 : how * DAY)
      if (now < arrives) continue
      post(k.db, { userId: k.userId, ts: now, effectiveTs: arrives, kind: 'income-salary', ref: `salary:${monthName(n)}`, memo: 'Salary (paper)', meta: { paper: true }, lines: [{ account: 'bank', amount: BigInt(profile.income) }, { account: 'inc:salary', amount: -BigInt(profile.income) }] })
      if (how === 'on') w.stats.salaryOnTime++; else w.stats.salaryLate++
      say(w, `  salary of ${monthName(n)} arrives${how === 'on' ? '' : `, ${how} days late`}`)
    }
  }
  const before = k.db.get<{ n: number }>('SELECT COUNT(*) n FROM entries WHERE user_id = ?', k.userId)!.n
  const unpaid = (): number => k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM notices WHERE user_id = ? AND kind = 'emi-unpaid'`, k.userId)!.n
  const s = snap(w), unpaidBefore = unpaid()
  k.db.run('UPDATE users SET profile_json = ? WHERE id = ?', JSON.stringify({ ...(JSON.parse(raw) as object), income: 0 }), k.userId)
  try { bankTick(k.ctx) } finally { k.db.run('UPDATE users SET profile_json = ? WHERE id = ?', raw, k.userId) }
  w.stats.bankEvents += k.db.get<{ n: number }>('SELECT COUNT(*) n FROM entries WHERE user_id = ?', k.userId)!.n - before
  // what the reserve is for: on a day the bank covered everything due that day, the paper bank takes every instalment that falls due
  if (unpaid() > unpaidBefore) {
    w.stats.instalmentsNotTaken++
    if (s.ref.term[0]! <= s.avail) fail(w, `R3: an instalment could not be taken on a day the bank covered what was due (${s.ref.term[0]} due today, ${s.avail} free of holds)`)
  }
  if (k.db.get(`SELECT 1 FROM notices WHERE user_id = ? AND kind = 'bank-event-error'`, k.userId)) fail(w, 'B: a scheduled bank event could not be recorded')
}
async function passTime(w: World, target: number): Promise<void> {
  const { k } = w
  for (let guard = 0; guard < 400 && k.clock.now() < target; guard++) {
    const now = k.clock.now()
    const due = k.db.get<{ t: number | null }>(`SELECT MIN(next_due_at) t FROM programs WHERE user_id = ? AND state = 'active' AND next_due_at > ? AND next_due_at <= ?`, k.userId, now, target)?.t ?? null
    const pre = snap(w)
    k.clock.set(Math.min(target, due !== null ? due + 1000 : Number.POSITIVE_INFINITY, now + DAY))
    market(w); bankEvents(w)
    const post = snap(w)
    w.stats.timeSteps++; w.stats.daysPassed += post.ref.t0 - pre.ref.t0
    if (dateOf(post.ref.t0).slice(0, 7) !== dateOf(pre.ref.t0).slice(0, 7)) w.stats.monthsCrossed++
    // R3: time alone leaves no calendar day worse covered, unless a salary is later or more are lost than the household allowed for
    const worse = firstWorse(pre, post)
    if (worse) {
      if (post.ref.beyond > pre.ref.beyond) w.stats.excusedSalary++
      else fail(w, `R3: with nothing done, ${worse.date} was ${worse.before} short at ${new Date(pre.now).toISOString()} and is ${worse.after} short at ${new Date(post.now).toISOString()}`)
    }
    // not faults, counted: what time alone does to the two figures
    if (post.ref.need > pre.ref.need) w.stats.needRoseWithTime++
    if (pre.ref.need <= pre.avail && post.ref.need > post.avail) w.stats.shortByTime++
    if (pre.worst >= pre.line && post.worst < post.line) { w.stats.timeAloneBelowFloor++; w.stats.timeAloneLargest = Math.max(w.stats.timeAloneLargest, post.line - post.worst) }
    if (second(pre) >= pre.line && second(post) < post.line) w.stats.timeAloneSecondBelow++
    await engine(w)
  }
}

// ------------------------------------------------------------------------------------------------ what a household does

const eid = (w: World): string => `r17-${w.h.startDay}-${++w.n}`
/** An amount by its rule, in the household's own minor units, never less than one whole unit. */
async function sized(w: World, a: Amount, buy?: string): Promise<number> {
  const { k } = w, now = k.clock.now()
  const s = snap(w)
  let v: number
  if (a.how === 'abs') v = minor(w, a.v)
  else if (a.how === 'part') v = Math.round((s.avail * a.v) / 1000)
  else if (a.how === 'free') { v = Math.max(0, s.avail - s.ref.need) + a.plus; w.stats.atTheEdge++ }
  else if (a.how === 'room') { v = s.worst - s.line + a.plus; w.stats.atTheEdge++ }
  else if (a.how === 'room2') { v = s.worst - s.later - s.line + a.plus; w.stats.atTheSecondEdge++ }
  else if (buy && w.h.home === 'INR') { v = Number((await home(w, () => maxOrder(k.ctx, k.userId, buy, 'buy', now))).max) + a.plus; w.stats.capacityOrders++ }
  else v = Math.round(s.avail / 3)
  return Math.max(100, v)
}
/** An owner's action by the sheet: the real preview, signed whatever it warns; what it said is kept to hold the outcome to. */
async function bySheet(w: World, raw: Record<string, unknown>): Promise<void> {
  const { k } = w
  try {
    const at = snap(w)
    const pv = await home(w, () => previewAction(k.ctx, k.userId, raw))
    // the sheet states both floor figures as they are, whatever it then decides
    if (pv.worst.before !== at.worst || pv.worst.line !== at.line || pv.worstLater.due !== at.later || pv.worstLater.before !== second(at)) fail(w, `F1: the sheet gives the worst case as ${pv.worst.before} and ${pv.worstLater.before} with the ${pv.worstLater.due} due later counted; they are ${at.worst} and ${second(at)} (${at.later})`)
    if (pv.refusal) { w.stats.sheetRefused++; say(w, `  the sheet refuses: ${pv.refusal.slice(0, 90)}`); return }
    const ack = (JSON.parse(pv.document) as { acknowledged: { belowFloor: boolean; intoReserve: boolean; belowFloorWithLaterDues?: boolean } }).acknowledged
    if (ack.belowFloor) w.stats.sheetWarnedFloor++
    if (ack.intoReserve) w.stats.sheetWarnedReserve++
    if (ack.belowFloorWithLaterDues) w.stats.sheetWarnedLater++
    if (ack.belowFloorWithLaterDues && !pv.warnings.some((x) => /that falls due after the next 30 days counted, this takes your worst case to .*, below your floor/.test(x))) fail(w, 'F5: the document acknowledges going below the floor with later dues counted and the sheet carries no such warning')
    // going below the floor on the second figure is always signed knowingly: by its own warning, or, where nothing falls due later and
    // the second figure is the first, by the first's. And nothing is acknowledged that the sheet's own figures do not show.
    const below2 = pv.worstLater.after < pv.worstLater.before && pv.worstLater.after < pv.worstLater.line
    if (below2 && !ack.belowFloorWithLaterDues && !ack.belowFloor) fail(w, `F5: the sheet's own figures go below the floor with later dues counted (${pv.worstLater.before} before, ${pv.worstLater.after} after, floor ${pv.worstLater.line}) and the document acknowledges nothing about the floor`)
    if (ack.belowFloorWithLaterDues && !below2) fail(w, `F5: the document acknowledges going below the floor with later dues counted, and the sheet's own figures are ${pv.worstLater.before} before, ${pv.worstLater.after} after, floor ${pv.worstLater.line}`)
    // what is signed knowingly is said: an acknowledgement in the document has its warning on the sheet
    if (ack.belowFloor && !pv.warnings.some((x) => /below your floor/.test(x))) fail(w, 'F2: the document acknowledges going below the floor and the sheet carries no such warning')
    if (ack.intoReserve && !pv.warnings.some((x) => /is needed for what is due/.test(x))) fail(w, 'R2: the document acknowledges taking what must stay and the sheet carries no such warning')
    approveWithPasskey(k.db, k.userId, pv.approvalId, k.clock.now())
    const a = home(w, () => submitApprovedAction(k.ctx, k.userId, pv.approvalId))
    w.sheets.set(a.id, { before: pv.worst.before, after: pv.worst.after, ackFloor: ack.belowFloor, ackReserve: ack.intoReserve, ackLater: ack.belowFloorWithLaterDues === true })
  } catch (e) { if (e instanceof AppError) { w.stats.sheetThrew++; say(w, `  the sheet says no: ${e.message.slice(0, 90)}`); return } throw e }
}
const strict = (w: World, kind: 'order' | 'payment', venue: string, params: OrderParams | PaymentParams): void => { home(w, () => w.k.ownerAction({ userId: w.k.userId, origin: 'owner', kind, venue, economicId: eid(w), params })) }
const PAYEES: Record<Exclude<Purpose, 'spend' | 'goal'>, [string, string]> = { card: ['card@paperbank', 'your credit card'], 'loan:personal': ['loan-personal@paperbank', 'your personal loan'], 'loan:home': ['loan-home@paperbank', 'your home loan'], fd: ['fd@paperbank', 'a fixed deposit'] }

async function apply(w: World, op: Op): Promise<void> {
  const { k } = w, now = k.clock.now()
  say(w, JSON.stringify(op))
  w.stats.steps++
  switch (op.t) {
    case 'time': return passTime(w, now + op.minutes * 60_000)
    case 'month': { const t = zonedParts(now, w.zone); return passTime(w, zonedInstant(`${monthName(t.y * 12 + t.m)}-01`, '00:20', w.zone)) }
    case 'market': {
      // to a morning the exchange is open: 10:30 in India, or 11:00 in New York for a dollar household
      const [zone, hm] = w.h.home === 'USD' ? ['America/New_York', '11:00'] : ['Asia/Kolkata', '10:30']
      let d = dayNo(zonedParts(now, zone).date) + op.days
      for (let i = 0; i < 10; i++, d++) { const wd = new Date(d * DAY).getUTCDay(); if (wd >= 1 && wd <= 5 && zonedInstant(dateOf(d), hm, zone) > now) break }
      return passTime(w, zonedInstant(dateOf(d), hm, zone))
    }
    case 'bill': {
      addBill(k.db, k.userId, { payeeId: w.payeeId, amount: Math.max(100, minor(w, op.amount)), dueAt: Math.max(now - DAY + 60_000, now + op.dueDays * DAY + op.dueMin * 60_000), memo: 'Fees' }, now)
      return engine(w)
    }
    case 'payBill': {
      const bills = k.db.all<{ id: string; amount: number }>(`SELECT id, amount FROM bills WHERE user_id = ? AND state = 'due' ORDER BY due_at, id`, k.userId)
      const b = bills[op.pick % Math.max(1, bills.length)]
      if (!b) return
      if (op.sheet) await bySheet(w, { kind: 'payment', billId: b.id, amount: b.amount, purpose: 'spend' })
      else if (!k.db.all<{ p: string }>(`SELECT params_json p FROM actions WHERE user_id = ? AND kind = 'payment' AND state NOT IN ('rejected', 'failed', 'cancelled', 'expired', 'blocked')`, k.userId).some((r) => (JSON.parse(r.p) as { billId?: unknown }).billId === b.id)) strict(w, 'payment', 'paper-rail', { payeeHandle: w.payeeHandle, payeeName: w.payeeName, amount: String(b.amount), purpose: 'bill', billId: b.id })
      return engine(w)
    }
    case 'payNew': {
      // a payee added this minute: above the household's amount its first payment waits a day with its money set aside, and is decided again when the wait ends
      const n = ++w.n, id = `pay_new_${n}`
      k.db.run('INSERT INTO payees (id, user_id, name, handle, category, created_at, verified_at) VALUES (?, ?, ?, ?, ?, ?, NULL)', id, k.userId, `Tutor ${n}`, `tutor${n}@upi`, 'education', now)
      await bySheet(w, { kind: 'payment', payeeId: id, amount: await sized(w, op.amount), purpose: 'spend' })
      return engine(w)
    }
    case 'pay': {
      if (op.purpose === 'goal' && !w.goalId) return
      const amount = await sized(w, op.amount)
      if (op.sheet) await bySheet(w, op.purpose === 'spend' ? { kind: 'payment', payeeId: w.payeeId, amount, purpose: 'spend' } : op.purpose === 'goal' ? { kind: 'payment', amount, purpose: 'goal', goalId: w.goalId } : { kind: 'payment', amount, purpose: op.purpose })
      else if (op.purpose === 'spend') strict(w, 'payment', 'paper-rail', { payeeHandle: w.payeeHandle, payeeName: w.payeeName, amount: String(amount), purpose: 'spend' })
      else if (op.purpose === 'goal') strict(w, 'payment', 'paper-rail', { payeeHandle: SETASIDE_HANDLE, payeeName: 'Holiday', amount: String(amount), purpose: 'goal', goalId: w.goalId! })
      else strict(w, 'payment', 'paper-rail', { payeeHandle: PAYEES[op.purpose][0], payeeName: PAYEES[op.purpose][1], amount: String(amount), purpose: op.purpose })
      return engine(w)
    }
    case 'release': {
      if (!w.goalId) return
      const have = Number(balance(k.db, k.userId, `goal:${w.goalId}`))
      const amount = Math.floor(have * Math.min(1, op.part))
      if (amount < 1) return
      const pre = snap(w)
      home(w, () => { const r = prepareRelease(k.ctx, k.userId, w.goalId!, { amount }); approveWithPasskey(k.db, k.userId, r.approvalId, k.clock.now()); releaseSetAside(k.ctx, k.userId, w.goalId!, r.approvalId) })
      const post = snap(w)
      // a release brings the owner's own money back to the bank: the worst case is as it was, and no day is worse covered
      if (post.worst !== pre.worst || firstWorse(pre, post)) fail(w, `a release of ${amount} from a set-aside moved the worst case from ${pre.worst} to ${post.worst}, or left a day worse covered`)
      return engine(w)
    }
    case 'buy': {
      if (w.h.home === 'GBP') return
      if (w.h.home === 'USD') {
        const cents = Math.max(60_000, await sized(w, op.amount))
        strict(w, 'order', 'paper-us-exchange', { instrumentId: SPY, side: 'buy', type: op.limit ? 'limit' : 'market', amount: String(cents), currency: 'USD', purpose: 'manual', ...(op.limit ? { limitPrice: (w.px.spy - 3).toFixed(2), validity: { kind: 'gtc' } } : {}) } as OrderParams)
        return engine(w)
      }
      const id = [FUND, LIQ, ETF, BTC][op.what]!, amount = Math.max(20_000, await sized(w, op.amount, id))
      const venue = k.inst(id).venue
      if (id === FUND || id === LIQ) { if (op.sheet) await bySheet(w, { kind: 'order', instrumentId: id, side: 'buy', amount }); else strict(w, 'order', venue, { instrumentId: id, side: 'buy', type: 'nav', amount: String(amount), purpose: 'manual' } as OrderParams) }
      else if (id === ETF && op.limit) { const limitPrice = (w.px.etf - 2).toFixed(2); if (op.sheet) await bySheet(w, { kind: 'order', instrumentId: id, side: 'buy', type: 'limit', limitPrice, amount }); else strict(w, 'order', venue, { instrumentId: id, side: 'buy', type: 'limit', amount: String(amount), limitPrice, validity: { kind: 'gtc' }, purpose: 'manual' } as OrderParams) }
      else if (op.sheet) await bySheet(w, { kind: 'order', instrumentId: id, side: 'buy', type: 'market', amount, maxSlippageBps: id === BTC ? 200 : 100 })
      else strict(w, 'order', venue, { instrumentId: id, side: 'buy', type: 'market', amount: String(amount), maxSlippageBps: id === BTC ? 200 : 100, purpose: 'manual' } as OrderParams)
      return engine(w)
    }
    case 'sell': {
      const held = k.db.all<{ code: string }>(`SELECT a.code FROM accounts a JOIN balances b ON b.account_id = a.id WHERE a.user_id = ? AND b.amount_text != '0' ORDER BY a.code`, k.userId).filter((r) => r.code.startsWith('pos:')).map((r) => r.code.slice(4)).filter((id) => available(k.db, k.userId, `pos:${id}`) > 0n)
      const id = held[op.pick % Math.max(1, held.length)]
      if (!id) return
      const inst = k.inst(id), free = available(k.db, k.userId, `pos:${id}`)
      const qty = op.all || inst.kind === 'crypto_spot' ? free : free / 2n
      if (qty <= 0n) return
      strict(w, 'order', inst.venue, { instrumentId: id, side: 'sell', type: inst.kind === 'mutual_fund' ? 'nav' : 'market', ...(qty === free ? { sellAll: true } : { qty: qty.toString() }), ...(inst.kind === 'mutual_fund' ? {} : { maxSlippageBps: 200 }), ...(id === SPY ? { currency: 'USD' } : {}), purpose: 'manual' } as OrderParams)
      return engine(w)
    }
    case 'price': {
      // the market alone: nothing is asserted across it; what the engine then does (a resting order's fill) is measured as its own step
      const f = 1 + op.pct / 100
      if (w.h.home === 'USD') w.px.spy = Math.max(50, Math.round(w.px.spy * f * 100) / 100)
      else if (op.what === 0) { w.px.fund = Math.max(20, Math.round(w.px.fund * f * 10_000) / 10_000); const d = zonedParts(now, 'Asia/Kolkata').date; w.navDays.add(d); k.nav(FUND, d, w.px.fund.toFixed(4)) }
      else if (op.what === 2) w.px.etf = Math.max(20, Math.round(w.px.etf * f * 100) / 100)
      else if (op.what === 3) w.px.btc = Math.max(1_000_000, Math.round(w.px.btc * f))
      return engine(w)
    }
    case 'cancel': {
      // the owner cancels something still in flight: a payment that waits, or an order resting at a desk; what was set aside is free again
      const open = k.db.all<{ id: string; state: string; p: string }>(`SELECT id, state, params_json p FROM actions WHERE user_id = ? AND (state = 'held' OR (state = 'working' AND kind = 'order')) ORDER BY created_at`, k.userId).filter((r) => r.state === 'held' || (JSON.parse(r.p) as { type?: unknown }).type === 'limit')
      const a = open[op.pick % Math.max(1, open.length)]
      if (!a) return
      const pre = snap(w)
      try { home(w, () => cancelAction(k.ctx, k.userId, a.id)) } catch (e) { if (!(e instanceof AppError)) throw e }
      const post = snap(w)
      if (post.bank !== pre.bank || post.avail < pre.avail || post.worst < Math.min(pre.worst, pre.line) || firstWorse(pre, post)) fail(w, `a cancel moved the bank from ${pre.bank} (${pre.avail} free) to ${post.bank} (${post.avail} free), or the worst case from ${pre.worst} to ${post.worst}`)
      return engine(w)
    }
    case 'squeeze': {
      // a buy rests below the market; then the floor is raised, or a bill is registered, or nothing changes; then the price falls to the
      // order's limit. Whether it then fills is the fill gate's to decide, on the floor and the reserve as they stand at that moment.
      if (w.h.home === 'GBP') return
      const s = snap(w), amount = Math.max(60_000, Math.round((s.avail * op.part) / 1000))
      if (w.h.home === 'USD') strict(w, 'order', 'paper-us-exchange', { instrumentId: SPY, side: 'buy', type: 'limit', amount: String(amount), currency: 'USD', purpose: 'manual', limitPrice: (w.px.spy - 3).toFixed(2), validity: { kind: 'gtc' } } as OrderParams)
      else strict(w, 'order', k.inst(ETF).venue, { instrumentId: ETF, side: 'buy', type: 'limit', amount: String(amount), limitPrice: (w.px.etf - 2).toFixed(2), validity: { kind: 'gtc' }, purpose: 'manual' } as OrderParams)
      await engine(w)
      const then = snap(w)
      if (op.how === 0) saveProfile(k.db, k.userId, { line: Math.min(100_000_000_000, Math.max(0, then.worst + 1)) })
      if (op.how === 1) addBill(k.db, k.userId, { payeeId: w.payeeId, amount: Math.max(100, then.avail - then.ref.need + Math.round(amount / 2)), dueAt: k.clock.now() + 20 * DAY, memo: 'Fees' }, k.clock.now())
      if (w.h.home === 'USD') w.px.spy = Math.round((w.px.spy - 4) * 100) / 100; else w.px.etf = Math.round((w.px.etf - 3) * 100) / 100
      return engine(w)
    }
    case 'floor': { saveProfile(k.db, k.userId, { line: Math.min(100_000_000_000, floorOf(w, op)) }); return engine(w) }
    case 'moneyIn': { home(w, () => recordMoneyIn(k.ctx, k.userId, { amount: minor(w, op.amount), kind: 'topup' })); return engine(w) }
  }
}

/** After every step: the books (B), what Home draws (R5), and the floor's two general properties (F3). */
function boundary(w: World, n: number): void {
  const { k } = w, now = k.clock.now()
  const broken = verifyLedger(k.db, k.userId)
  if (broken.length) fail(w, `B: the ledger does not verify: ${JSON.stringify(broken).slice(0, 300)}`)
  const s = snap(w)
  if (s.bank < 0 || s.avail < 0) fail(w, `B: the bank holds ${s.bank}, ${s.avail} free of holds`)
  home(w, () => {
    const o = overview(k.db, k.market, k.userId, now), l = o.liquidity
    // R5: free to use = bank less holds less what must stay; and, as Home draws it, free + kept + held = the bank
    if (o.freeToUse !== Math.max(0, s.avail - s.ref.need) || o.bank !== s.bank || o.bankAvailable !== s.avail || o.bankHeld !== s.bank - s.avail) fail(w, `R5: Home's free to use is ${o.freeToUse}; bank ${o.bank}, free of holds ${o.bankAvailable}, must stay ${s.ref.need}`)
    const free = l.short > 0 ? 0 : l.free, kept = Math.min(o.bankAvailable, l.need)
    if (free + kept + o.bankHeld !== o.bank) fail(w, `R5: free ${free} + kept ${kept} + held ${o.bankHeld} is not the bank's ${o.bank}`)
    if (o.worst.gHat !== s.worst || o.worst.line !== s.line) fail(w, 'F1: Home\'s worst case or floor is not the engine\'s')
    if (o.floorLater.due !== s.later || o.floorLater.worst !== second(s) || o.floorLater.above !== second(s) - s.line) fail(w, `F1: what the floor's screens are given (${o.floorLater.due} due later, ${o.floorLater.worst}, ${o.floorLater.above} above the floor) is not the model's (${s.later}, ${second(s)}, ${second(s) - s.line})`)
    // F3: on this very state, an owner's payment and (for a rupee household) a purchase that nobody has approved, read under four floors:
    // a higher floor never passes what a lower one refuses; the reserve's verdict and what must stay are the same under all of them
    const size = Math.max(100, Math.round(s.bank * ((n % 7) + 1) / 8))
    const rows: ActionRow[] = [{ kind: 'payment', venue: 'paper-rail', params: { payeeHandle: w.payeeHandle, payeeName: w.payeeName, amount: String(size), purpose: 'spend' } }, ...(w.h.home === 'INR' ? [{ kind: 'order', venue: 'paper-mf', params: { instrumentId: FUND, side: 'buy', type: 'nav', amount: String(Math.max(20_000, size)), purpose: 'manual' } }] : [])]
      .map((x, i) => ({ id: `probe-${n}-${i}`, user_id: k.userId, run_id: null, program_id: null, origin: 'owner', economic_id: `probe-${n}-${i}`, state: 'planned', policy: {}, result: {}, times: {}, recon_state: 'open', receipt_id: null, approval_id: null, attempt: 0, error: null, created_at: now, updated_at: now, ...x }) as ActionRow)
    const floors = [...new Set([0, Math.max(0, s.worst - size), s.line, Math.max(0, s.worst), Math.min(100_000_000_000, Math.max(0, s.worst) + size)])].sort((a, b) => a - b)
    for (const row of rows) {
      let passed: boolean | null = null, passed2: boolean | null = null, liquid: string | null = null
      for (const line of [...floors].reverse()) {
        saveProfile(k.db, k.userId, { line })
        const d = decide(k.ctx, row, now)
        const f = d.checks.find((c) => c.name === 'worst-case-stays-above-floor')!.ok
        const f2 = d.checks.find((c) => c.name === FLOOR_LATER_CHECK)!.ok
        const q = JSON.stringify([d.checks.find((c) => c.name === 'stays-liquid')?.ok, liquidity(k.db, k.userId, now).need])
        if (passed === true && !f) fail(w, `F3: a ${row.kind} of ${size} passes the floor check at a higher floor and is refused at ${line}`)
        if (passed2 === true && !f2) fail(w, `F3: a ${row.kind} of ${size} passes the floor check with later dues counted at a higher floor and is refused at ${line}`)
        // the second figure is never above the first, so what the first refuses the second refuses
        if (!f && f2) fail(w, `F3: a ${row.kind} of ${size} is refused on the worst case and passed on the worst case less what falls due later, at a floor of ${line}`)
        if (liquid !== null && liquid !== q) fail(w, `F3: the reserve's verdict or figure changes with the floor (${liquid} against ${q} at ${line})`)
        passed = f; passed2 = f2; liquid = q
      }
      w.stats.floorProbes++
    }
    saveProfile(k.db, k.userId, { line: s.line })
  })
}

async function household(h: House, ops: Op[], stats: Stats): Promise<void> {
  const w = open(h, stats)
  await engine(w)
  boundary(w, 0)
  let n = 0
  for (const op of ops) { await apply(w, op); boundary(w, ++n) }
}

// ------------------------------------------------------------------------------------------------ the properties

describe('the floor and the reserve together, on generated households with a floor of their own', () => {
  it(`R1 to R5, F1 to F5, G and the books hold after every step of ${RUNS} households (seed ${SEED}); nothing is excused`, async () => {
    const stats = newStats()
    await fc.assert(fc.asyncProperty(houseArb, fc.array(opArb, { minLength: 8, maxLength: 22 }), async (h, ops) => { await household(h, ops, stats) }), { seed: SEED, numRuns: RUNS, endOnFailure: !SHRINK })
    console.info(`[r17-floor property] seed ${SEED}, ${RUNS} runs: ${JSON.stringify(stats)}`)
    // not vacuous: every kind of thing this file claims to have checked did happen
    expect(stats.households).toBeGreaterThanOrEqual(RUNS)
    for (const [what, n] of Object.entries({ programActions: stats.allowed.program!, strictActions: stats.allowed.strict!, sheetActions: stats.allowed.sheet!, refusedByFloor: stats.refused['worst-case-stays-above-floor'] ?? 0, refusedByReserve: stats.refused['stays-liquid'] ?? 0,
      fills: stats.fills, fillsThroughTheGate: stats.gateFills, timeSteps: stats.timeSteps, monthsCrossed: stats.monthsCrossed, bankEvents: stats.bankEvents, salaries: stats.salaryOnTime, floorAcknowledged: stats.floorAcknowledged, reserveAcknowledged: stats.reserveAcknowledged,
      reserveModelAgreed: stats.reserveModelAgreed, floorModelAgreed: stats.floorModelAgreed, floorProbes: stats.floorProbes, atTheEdge: stats.atTheEdge, usd: stats.byHome.USD!, gbp: stats.byHome.GBP!, zoned: stats.zoned,
      // R17: the second floor check was in play, and so was what K1 was
      householdsWithLaterDues: stats.householdsWithLaterDues, refusedByTheSecondFloorCheck: stats.refused[FLOOR_LATER_CHECK] ?? 0, laterModelAgreed: stats.laterModelAgreed, viewWalks: stats.viewWalks, atTheSecondEdge: stats.atTheSecondEdge, untakenInstalmentsCounted: stats.untakenCounted })) expect(n, what).toBeGreaterThan(0)
    // with nothing else changing, the wallet's own figure at the end of the view (net of instalment days after a loan's repayment) is the
    // arithmetic's, the worst case less what was due later, to the paisa, unless the household is old enough for the bank's year of
    // retries to have let an untaken instalment go meanwhile. F5 itself (above) is the guarantee and holds on every walk; this counts the
    // walks where the two are equal to the paisa, and some must be.
    expect(stats.viewExact, 'view walks in which the wallet\'s worst case was exactly the worst case less what fell due later').toBeGreaterThan(0)
  }, 1_800_000)

  // What was K1 (floor-reserve-claims.r17-floor.test.ts, C1): until R17 this test was marked `fails`, the main property excused the case,
  // and it passed only because the fault stood. The fault is fixed (P1), so it is a plain test now. It drives the case on purpose: bills
  // registered beyond the worst case's 30 days and paid early by the owner, by the sheet and strictly, among everything else a household
  // does. Each such payment is held to F2, F4 and F5 with no excuse, and the test asserts that they did happen, that some were signed
  // knowingly after the sheet's warning, and that some were refused.
  it('what was K1: an owner pays early a registered bill the worst case\'s 30 days do not hold, and it is never unwarned nor misstated', async () => {
    const stats = newStats()
    const early: fc.Arbitrary<Op> = fc.oneof(
      { weight: 5, arbitrary: fc.record({ t: fc.constant('bill' as const), amount: paise(1_000_000, 60_000_000), dueDays: fc.oneof(fc.integer({ min: 31, max: 149 }), fc.constantFrom(30, 31, 149, 150, 151, 199)), dueMin: fc.integer({ min: 0, max: 1439 }) }) },
      { weight: 6, arbitrary: fc.record({ t: fc.constant('payBill' as const), pick: fc.nat(40), sheet: fc.boolean() }) },
      { weight: 2, arbitrary: opArb },
    )
    const noBills = houseArb.map((h) => ({ ...h, bills: 0 as const }))        // no bills instruction: the owner is the one who pays them
    await fc.assert(fc.asyncProperty(noBills, fc.array(early, { minLength: 10, maxLength: 20 }), async (h, ops) => { await household(h, ops, stats) }), { seed: SEED, numRuns: Math.max(Math.round(RUNS / 2), 20), endOnFailure: !SHRINK })
    console.info(`[r17-floor property] what was K1, seed ${SEED}: ${JSON.stringify({ households: stats.households, earlyBill: stats.earlyBill, signed: stats.earlyBillSigned, refused: stats.earlyBillRefused, floorModelAgreed: stats.floorModelAgreed, laterModelAgreed: stats.laterModelAgreed })}`)
    for (const [what, n] of Object.entries({ earlyBillPaymentsDecided: stats.earlyBill, signedKnowinglyBelowTheFloor: stats.earlyBillSigned, refused: stats.earlyBillRefused, floorModelAgreed: stats.floorModelAgreed })) expect(n, what).toBeGreaterThan(0)
  }, 1_800_000)
})
