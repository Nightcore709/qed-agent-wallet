/**
 * US returns (R14): lots, FIFO, splits, dividends, the dollar pool's rupee cost, the security and FX split, and the money-weighted
 * annual rate. Pure: every figure is worked by hand in the test.
 */
import { describe, expect, it } from 'vitest'
import { ratio } from '../shared/instrument.ts'
import { computeReturns, portfolioOf, xirr, type CorpEvent, type PoolEvent, type ReturnsInput, type UsFill } from './us-returns.ts'

const DAY = 86_400_000
const T0 = Date.parse('2025-01-02T15:00:00Z') // 10:00 New York
const at = (days: number): number => T0 + days * DAY
const SPY = 'xus:SPY', AAPL = 'xus:AAPL'
let n = 0
const fill = (days: number, side: 'buy' | 'sell', qty: number, priceCents: number, fee = 100, id = SPY): UsFill => ({ id: `f${++n}`, ts: at(days), instrumentId: id, side, qty: BigInt(qty), amountCents: BigInt(qty * priceCents), feeCents: BigInt(fee) })
const buyDollars = (days: number, usd: number, inr: number): PoolEvent => ({ ts: at(days), kind: 'in', usd: BigInt(usd), inr: BigInt(inr) })
const NOW_RATE = { mid: ratio(950_000n, 10_000n), text: '95.0000', label: 'historical', source: 'FBIL test', observedAt: at(0) } // 95.0000
const base = (o: Partial<ReturnsInput>): ReturnsInput => ({ fills: [], events: [], pool: [], now: at(100), values: {}, rate: NOW_RATE, home: 'INR', ...o })

describe('xirr', () => {
  const y = 365 * DAY
  it('one year, 10%: 1000 out, 1100 back', () => { expect(xirr([{ ts: 0, amount: -1000 }, { ts: y, amount: 1100 }]).rate).toBeCloseTo(0.1, 9) })
  it('two years, 10% a year', () => { expect(xirr([{ ts: 0, amount: -1000 }, { ts: 2 * y, amount: 1210 }]).rate).toBeCloseTo(0.1, 9) })
  it('two deposits and one withdrawal, 10% (1000, 1000, then 2310)', () => { expect(xirr([{ ts: 0, amount: -1000 }, { ts: y, amount: -1000 }, { ts: 2 * y, amount: 2310 }]).rate).toBeCloseTo(0.1, 9) })
  it('a loss gives a negative rate: 1000 out, 900 back after one year is -10%', () => { expect(xirr([{ ts: 0, amount: -1000 }, { ts: y, amount: 900 }]).rate).toBeCloseTo(-0.1, 9) })
  it('one flow has no rate', () => { expect(xirr([{ ts: 0, amount: -1000 }])).toEqual({ rate: null, reason: 'one-sided' }) })
  it('no flows, or flows all one way, have no rate', () => {
    expect(xirr([]).rate).toBeNull()
    expect(xirr([{ ts: 0, amount: -5 }, { ts: y, amount: -5 }])).toEqual({ rate: null, reason: 'one-sided' })
    expect(xirr([{ ts: 0, amount: 5 }, { ts: y, amount: 5 }]).reason).toBe('one-sided')
  })
  it('flows that net to nothing sign-wise but never cross zero have no rate: a total loss', () => { expect(xirr([{ ts: 0, amount: -1000 }, { ts: y, amount: 0 }]).rate).toBeNull() })
  it('several answers are refused, not guessed (+100, -230, +132 has roots at 10% and 20%)', () => {
    expect(xirr([{ ts: 0, amount: 100 }, { ts: y, amount: -230 }, { ts: 2 * y, amount: 132 }])).toEqual({ rate: null, reason: 'ambiguous' })
  })
  it('flows on one instant have no rate', () => { expect(xirr([{ ts: 5, amount: -10 }, { ts: 5, amount: 12 }]).rate).toBeNull() })
  it('is order independent', () => { expect(xirr([{ ts: y, amount: 1100 }, { ts: 0, amount: -1000 }]).rate).toBeCloseTo(0.1, 9) })
  it('finds a very large and a very small rate', () => {
    expect(xirr([{ ts: 0, amount: -100 }, { ts: y, amount: 1100 }]).rate).toBeCloseTo(10, 6)
    expect(xirr([{ ts: 0, amount: -1_000_000 }, { ts: y, amount: 1 }]).rate).toBeCloseTo(-0.999999, 6)
  })
})

describe('lots, FIFO and realised gain (USD, commission in the cost)', () => {
  const pool = [buyDollars(0, 1_000_000, 93_000_000)] // $10,000.00 for Rs 930,000.00: 93.0000
  const r = (fills: UsFill[], values: ReturnsInput['values'] = { [SPY]: 0n }, extra: Partial<ReturnsInput> = {}) => computeReturns(base({ fills, pool, values, ...extra }))
  it('a buy: cost is amount plus commission; unrealised is value less cost', () => {
    const f = fill(1, 'buy', 10, 50_000, 500) // $5,000.00 + $5.00
    const h = r([f], { [SPY]: 600_000n }).holdings[0]!
    expect(h.qty).toBe(10n); expect(h.costUsd).toBe(500_500n); expect(h.valueUsd).toBe(600_000n)
    expect(h.unrealisedUsd).toBe(99_500n); expect(h.realisedUsd).toBe(0n); expect(h.feesUsd).toBe(500n)
    expect(h.totalReturnUsd).toBe(99_500n)
  })
  it('FIFO: a sale takes the oldest lot first; realised = proceeds net of commission less that lot\'s cost', () => {
    const fs = [fill(1, 'buy', 10, 50_000, 500), fill(2, 'buy', 10, 60_000, 600), fill(3, 'sell', 15, 70_000, 1_000)]
    const h = r(fs, { [SPY]: 5n * 70_000n }).holdings[0]!
    // lot 1 cost 500500 (10 sh), lot 2 cost 600600 (10 sh): sell 15 consumes lot 1 and 5 of lot 2 = 500500 + 300300
    // proceeds 15*70000 - 1000 = 1049000; realised 1049000 - 800800 = 248200
    expect(h.realisedUsd).toBe(248_200n)
    expect(h.qty).toBe(5n); expect(h.costUsd).toBe(300_300n); expect(h.unrealisedUsd).toBe(350_000n - 300_300n)
    expect(h.totalReturnUsd).toBe(248_200n + 49_700n)
    expect(h.feesUsd).toBe(2_100n)
  })
  it('selling everything leaves no open lot and the whole result is realised', () => {
    const h = r([fill(1, 'buy', 4, 10_000, 100), fill(2, 'sell', 4, 12_500, 100)]).holdings[0]!
    expect(h.qty).toBe(0n); expect(h.costUsd).toBe(0n); expect(h.realisedUsd).toBe(50_000n - 100n - 40_100n)
  })
  it('a lot sold in part keeps the cost of what is left exactly (no cent is lost or made)', () => {
    const f = fill(1, 'buy', 3, 33_333, 101) // 99999 + 101 = 100100 over 3 shares
    const h = r([f, fill(2, 'sell', 1, 40_000, 100), fill(3, 'sell', 1, 40_000, 100)]).holdings[0]!
    const gone = 100_100n - h.costUsd
    expect(h.qty).toBe(1n); expect(gone + h.costUsd).toBe(100_100n)
    expect(h.realisedUsd).toBe(2n * 40_000n - 200n - gone)
  })
  it('selling more than the fills show is refused as incomplete history; nothing is invented', () => {
    const out = r([fill(1, 'buy', 2, 10_000), fill(2, 'sell', 3, 10_000)])
    expect(out.holdings[0]!.status).toBe('incomplete'); expect(out.holdings[0]!.why).toMatch(/more shares than/)
    expect(out.holdings[0]!.totalReturnUsd).toBeNull()
    expect(out.total.totalReturnUsd).toBeNull()
  })
  it('two instruments are kept apart, and the total adds them', () => {
    const out = r([fill(1, 'buy', 1, 10_000, 100), fill(1, 'buy', 2, 20_000, 100, AAPL)], { [SPY]: 11_000n, [AAPL]: 38_000n })
    const [a, b] = [out.holdings.find((h) => h.instrumentId === SPY)!, out.holdings.find((h) => h.instrumentId === AAPL)!]
    expect(out.total.costUsd).toBe(a.costUsd + b.costUsd); expect(out.total.unrealisedUsd).toBe(a.unrealisedUsd! + b.unrealisedUsd!)
    expect(out.total.valueUsd).toBe(49_000n)
  })
  it('no price: value and gains are null, not zero', () => {
    const h = r([fill(1, 'buy', 1, 10_000)], { [SPY]: null }).holdings[0]!
    expect(h.valueUsd).toBeNull(); expect(h.unrealisedUsd).toBeNull(); expect(h.totalReturnUsd).toBeNull(); expect(h.annual.reason).toBe('no-price')
  })
})

describe('corporate actions, applied by date', () => {
  const pool = [buyDollars(0, 1_000_000, 93_000_000)]
  const split = (date: string, num: number, den: number): CorpEvent => ({ kind: 'split', instrumentId: SPY, date, num: BigInt(num), den: BigInt(den), source: 'test' })
  const div = (exDate: string, payDate: string, perShare: string): CorpEvent => ({ kind: 'dividend', instrumentId: SPY, exDate, payDate, perShare, source: 'test' })
  it('no events: the list says so and nothing is invented', () => {
    const out = computeReturns(base({ fills: [fill(1, 'buy', 1, 10_000)], pool, values: { [SPY]: 10_000n } }))
    expect(out.eventsRecorded).toBe(0); expect(out.holdings[0]!.dividendsUsd).toBe(0n)
  })
  it('a 4-for-1 split multiplies shares and divides the per-share cost; total cost does not change', () => {
    const out = computeReturns(base({ fills: [fill(1, 'buy', 10, 40_000, 400)], pool, events: [split('2025-01-20', 4, 1)], values: { [SPY]: 40n * 12_000n } }))
    const h = out.holdings[0]!
    expect(h.qty).toBe(40n); expect(h.costUsd).toBe(400_400n); expect(h.unrealisedUsd).toBe(480_000n - 400_400n)
    expect(out.eventsRecorded).toBe(1)
  })
  it('a buy after the split date is not split again (same day counts as after)', () => {
    const out = computeReturns(base({ fills: [fill(1, 'buy', 1, 40_000, 0), fill(19, 'buy', 1, 10_000, 0)], pool, events: [split('2025-01-21', 4, 1)], values: { [SPY]: 0n } })) // day 19 = 21 Jan NY
    expect(out.holdings[0]!.qty).toBe(5n)
  })
  it('a split that would leave a fraction of a share is refused, not rounded', () => {
    const out = computeReturns(base({ fills: [fill(1, 'buy', 3, 10_000, 0)], pool, events: [split('2025-02-01', 3, 2)], values: { [SPY]: 0n } }))
    expect(out.holdings[0]!.status).toBe('incomplete'); expect(out.holdings[0]!.why).toMatch(/fraction/)
  })
  it('a reverse split (1-for-10) works when it divides evenly', () => {
    const out = computeReturns(base({ fills: [fill(1, 'buy', 20, 1_000, 0)], pool, events: [split('2025-02-01', 1, 10)], values: { [SPY]: 0n } }))
    expect(out.holdings[0]!.qty).toBe(2n); expect(out.holdings[0]!.costUsd).toBe(20_000n)
  })
  it('a dividend is paid on shares held before the ex-date, counted in the total return and the cash flows', () => {
    const fs = [fill(1, 'buy', 10, 50_000, 500)]
    const out = computeReturns(base({ fills: fs, pool, events: [div('2025-02-10', '2025-02-20', '1.5')], values: { [SPY]: 500_000n } }))
    const h = out.holdings[0]!
    expect(h.dividendsUsd).toBe(1_500n) // 10 x $1.50
    expect(h.totalReturnUsd).toBe(1_500n + (500_000n - 500_500n))
  })
  it('shares bought on or after the ex-date get nothing; shares sold before it get nothing', () => {
    const e = div('2025-02-10', '2025-02-20', '1')
    const exDay = Math.round((Date.parse('2025-02-10T15:00:00Z') - T0) / DAY)
    const a = computeReturns(base({ fills: [fill(exDay, 'buy', 10, 100, 0)], pool, events: [e], values: { [SPY]: 0n } }))
    expect(a.holdings[0]!.dividendsUsd).toBe(0n)
    const b = computeReturns(base({ fills: [fill(1, 'buy', 10, 100, 0), fill(exDay - 1, 'sell', 10, 100, 0)], pool, events: [e], values: { [SPY]: 0n } }))
    expect(b.holdings[0]!.dividendsUsd).toBe(0n)
  })
  it('a dividend per share with fractions of a cent is rounded half up once, on the whole payment', () => {
    const out = computeReturns(base({ fills: [fill(1, 'buy', 3, 100, 0)], pool, events: [div('2025-02-10', '2025-02-20', '0.0025')], values: { [SPY]: 0n } }))
    expect(out.holdings[0]!.dividendsUsd).toBe(1n) // 3 x 0.25 cents = 0.75 cents -> 1
  })
  it('a dividend not yet paid, or a split not yet effective, is left out', () => {
    const out = computeReturns(base({ now: at(40), fills: [fill(1, 'buy', 10, 100, 0)], pool, events: [div('2025-02-10', '2026-03-01', '1'), split('2026-01-01', 2, 1)], values: { [SPY]: 0n } }))
    expect(out.holdings[0]!.dividendsUsd).toBe(0n); expect(out.holdings[0]!.qty).toBe(10n); expect(out.eventsRecorded).toBe(0)
  })
  it('an event for another instrument is ignored', () => {
    const out = computeReturns(base({ fills: [fill(1, 'buy', 10, 100, 0)], pool, events: [{ ...div('2025-02-10', '2025-02-20', '1'), instrumentId: AAPL }], values: { [SPY]: 0n } }))
    expect(out.holdings[0]!.dividendsUsd).toBe(0n)
  })
})

describe('the rupee view: the dollars\' own cost, then the security and FX split', () => {
  it('a lot costs the rupees paid for the dollars it used (one conversion, 93.0000)', () => {
    const out = computeReturns(base({ fills: [fill(1, 'buy', 10, 50_000, 500)], pool: [buyDollars(0, 1_000_000, 93_000_000)], values: { [SPY]: 600_000n } }))
    const i = out.holdings[0]!.inr!
    expect(i.costInr).toBe(46_546_500n) // 500500 cents x 930 paise per cent... 500500*93 = 46546500
    expect(i.valueInr).toBe(57_000_000n) // 600000 x 95 paise (floor)
    expect(i.gainInr).toBe(10_453_500n)
    // security: (600000-500500) cents = 99500 x 93 = 9253500 ; FX: 600000 x (95-93) = 1200000 ; sum 10453500
    expect(i.securityInr).toBe(9_253_500n); expect(i.fxInr).toBe(1_200_000n)
    expect(i.securityInr + i.fxInr).toBe(i.gainInr)
    expect(i.purchaseRate).toBe('93.0000')
  })
  it('the pool is a weighted average: 2 conversions at 90 and 96 cost the average, 93', () => {
    const pool = [buyDollars(0, 100_000, 9_000_000), buyDollars(1, 100_000, 9_600_000)]
    const out = computeReturns(base({ fills: [fill(2, 'buy', 1, 100_000, 0)], pool, values: { [SPY]: 100_000n } }))
    expect(out.holdings[0]!.inr!.costInr).toBe(9_300_000n)
  })
  it('a partial sale leaves the rest with its own rupee cost, in proportion', () => {
    const out = computeReturns(base({ fills: [fill(1, 'buy', 4, 10_000, 0), fill(2, 'sell', 1, 10_000, 0)], pool: [buyDollars(0, 100_000, 9_300_000)], values: { [SPY]: 30_000n } }))
    expect(out.holdings[0]!.inr!.costInr).toBe(3n * 10_000n * 93n)
  })
  it('sale money returns to the pool at the pool\'s own average, so a later buy is not repriced', () => {
    // 1,000.00 USD at 93 -> buy 500.00 (pool left 500.00 at 46500) -> sell for 700.00 (pool 1200.00): the 700.00 come back at 93, not at the lot's
    const pool = [buyDollars(0, 100_000, 9_300_000)]
    const fs = [fill(1, 'buy', 1, 50_000, 0), fill(2, 'sell', 1, 70_000, 0), fill(3, 'buy', 1, 100_000, 0)]
    const out = computeReturns(base({ fills: fs, pool, values: { [SPY]: 100_000n } }))
    expect(out.holdings[0]!.inr!.costInr).toBe(100_000n * 93n)
  })
  it('when the pool is empty, sale money returns at the rupee rate of the lots sold', () => {
    const pool = [buyDollars(0, 50_000, 4_500_000)] // 90.0000, exactly the first buy
    const fs = [fill(1, 'buy', 1, 50_000, 0), fill(2, 'sell', 1, 60_000, 0), fill(3, 'buy', 1, 60_000, 0)]
    const out = computeReturns(base({ fills: fs, pool, values: { [SPY]: 60_000n } }))
    expect(out.holdings[0]!.inr!.costInr).toBe(60_000n * 90n)
  })
  it('conversions back to rupees take dollars out at the average cost', () => {
    const pool: PoolEvent[] = [buyDollars(0, 100_000, 9_000_000), { ts: at(1), kind: 'out', usd: 50_000n }, buyDollars(2, 50_000, 5_100_000)] // left 50000 at 90, then 50000 at 102 -> avg 96
    const out = computeReturns(base({ fills: [fill(3, 'buy', 1, 100_000, 0)], pool, values: { [SPY]: 100_000n } }))
    expect(out.holdings[0]!.inr!.costInr).toBe(9_600_000n)
  })
  it('dollars with no recorded conversion have no rupee cost: the rupee view is null, with the reason', () => {
    const out = computeReturns(base({ fills: [fill(1, 'buy', 1, 10_000, 0)], pool: [], values: { [SPY]: 10_000n } }))
    expect(out.holdings[0]!.inr).toBeNull(); expect(out.holdings[0]!.inrWhy).toMatch(/no recorded conversion/)
    expect(out.holdings[0]!.totalReturnUsd).toBe(0n)
  })
  it('a buy larger than the known pool is not priced by guessing', () => {
    const out = computeReturns(base({ fills: [fill(1, 'buy', 1, 20_000, 0)], pool: [buyDollars(0, 10_000, 930_000)], values: { [SPY]: 20_000n } }))
    expect(out.holdings[0]!.inr).toBeNull()
  })
  it('no usable rate: no rupee value, dollars unaffected', () => {
    const out = computeReturns(base({ rate: null, fills: [fill(1, 'buy', 1, 10_000, 0)], pool: [buyDollars(0, 10_000, 930_000)], values: { [SPY]: 11_000n } }))
    expect(out.holdings[0]!.inr).toBeNull(); expect(out.holdings[0]!.unrealisedUsd).toBe(1_000n)
  })
  it('a US-dollar household has no rupee view', () => {
    const out = computeReturns(base({ home: 'USD', fills: [fill(1, 'buy', 1, 10_000, 0)], pool: [], values: { [SPY]: 11_000n } }))
    expect(out.holdings[0]!.inr).toBeNull(); expect(out.holdings[0]!.inrWhy).toBeNull()
  })
  it('the split of the gain always adds up exactly, over awkward numbers; and FX is within one paisa of value x (rate now - rate paid)', () => {
    for (const [usd, inr, qty, px, fee, val, rateN] of [[123_457, 11_523_456, 7, 17_321, 123, 140_001, 951_234n], [999_999, 91_234_567, 13, 77_777, 1_007, 50_000, 887_001n], [10_001, 933_333, 1, 10_001, 0, 9_000, 940_001n]] as const) {
      const rate = { ...NOW_RATE, mid: ratio(rateN, 10_000n) }
      const out = computeReturns(base({ rate, fills: [fill(1, 'buy', qty, px, fee)], pool: [buyDollars(0, Math.max(usd, qty * px + fee), Math.round(inr * Math.max(usd, qty * px + fee) / usd))], values: { [SPY]: BigInt(val) } }))
      const i = out.holdings[0]!.inr!
      expect(i.securityInr + i.fxInr).toBe(i.gainInr)
      const exact = Number(val) * (Number(rateN) / 10_000 - Number(i.costInr) / Number(i.costUsd))
      expect(Math.abs(Number(i.fxInr) - exact)).toBeLessThanOrEqual(1.5)
    }
  })
  it('the total rupee view is the sum of the holdings, component by component, and still adds up', () => {
    const out = computeReturns(base({ fills: [fill(1, 'buy', 1, 10_000, 100), fill(1, 'buy', 2, 20_001, 100, AAPL)], pool: [buyDollars(0, 200_000, 18_600_000)], values: { [SPY]: 12_000n, [AAPL]: 38_000n } }))
    const t = out.total.inr!
    const [a, b] = out.holdings.map((h) => h.inr!)
    expect(t.costInr).toBe(a!.costInr + b!.costInr); expect(t.securityInr).toBe(a!.securityInr + b!.securityInr); expect(t.fxInr).toBe(a!.fxInr + b!.fxInr)
    expect(t.securityInr + t.fxInr).toBe(t.gainInr)
  })
  it('records the rate used for the value, with its date and source', () => {
    const out = computeReturns(base({ fills: [fill(1, 'buy', 1, 10_000, 0)], pool: [buyDollars(0, 10_000, 930_000)], values: { [SPY]: 11_000n } }))
    expect(out.rateNow).toEqual({ text: '95.0000', label: 'historical', source: 'FBIL test', observedAt: at(0) })
  })
})

describe('annualised, and when it is not shown', () => {
  const pool = [buyDollars(-400, 1_000_000, 93_000_000)]
  it('under a year: not shown, with the days held', () => {
    const out = computeReturns(base({ now: at(200), fills: [fill(1, 'buy', 10, 10_000, 0)], pool, values: { [SPY]: 120_000n } }))
    const a = out.holdings[0]!.annual
    expect(a.rate).toBeNull(); expect(a.reason).toBe('young'); expect(a.heldDays).toBe(199)
    expect(a.text).toBe('Annualised: not shown, held 199 days (needs a full year)')
  })
  it('364 days is still not enough, 365 is', () => {
    const f = [fill(0, 'buy', 10, 10_000, 0)]
    expect(computeReturns(base({ now: at(364), fills: f, pool, values: { [SPY]: 110_000n } })).holdings[0]!.annual.rate).toBeNull()
    expect(computeReturns(base({ now: at(365), fills: f, pool, values: { [SPY]: 110_000n } })).holdings[0]!.annual.rate).toBeCloseTo(0.1, 9)
  })
  it('a year and more: the money-weighted rate over buys, sales, dividends and the value now', () => {
    // buy 1000.00 at day 0, receive a 50.00 dividend (day 365, ex 10 Jan, pay 2 Jan 2026), hold worth 1050.00 at day 730 -> 
    const ev: CorpEvent = { kind: 'dividend', instrumentId: SPY, exDate: '2026-01-01', payDate: '2026-01-02', perShare: '5', source: 'test' }
    const out = computeReturns(base({ now: at(730), fills: [fill(0, 'buy', 10, 10_000, 0)], pool, events: [ev], values: { [SPY]: 105_000n } }))
    const r = out.holdings[0]!.annual.rate!
    // -100000 at 0, +5000 at ~365, +105000 at 730: NPV(r)=0 -> a bit over 5%
    const npv = -100_000 + 5_000 / (1 + r) ** (out.holdings[0]!.annual.heldDays > 0 ? (Date.parse('2026-01-02T05:00:00Z') - T0) / (365 * DAY) : 1) + 105_000 / (1 + r) ** 2
    expect(Math.abs(npv)).toBeLessThan(1e-3)
    expect(r).toBeGreaterThan(0.05)
  })
  it('all US holdings together use every instrument\'s flows', () => {
    const fs = [fill(0, 'buy', 10, 10_000, 0), fill(0, 'buy', 10, 10_000, 0, AAPL)]
    const out = computeReturns(base({ now: at(365), fills: fs, pool, values: { [SPY]: 110_000n, [AAPL]: 90_000n } }))
    expect(out.holdings.find((h) => h.instrumentId === SPY)!.annual.rate).toBeCloseTo(0.1, 9)
    expect(out.holdings.find((h) => h.instrumentId === AAPL)!.annual.rate).toBeCloseTo(-0.1, 9)
    expect(out.total.annual.rate).toBeCloseTo(0, 9)
  })
  it('a fully sold holding still has a rate once its history spans a year', () => {
    const out = computeReturns(base({ now: at(500), fills: [fill(0, 'buy', 10, 10_000, 0), fill(365, 'sell', 10, 11_000, 0)], pool, values: { [SPY]: 0n } }))
    expect(out.holdings[0]!.annual.rate).toBeCloseTo(0.1, 9)
  })
  it('a total loss held a year has no rate (it never crosses zero), says why', () => {
    const out = computeReturns(base({ now: at(400), fills: [fill(0, 'buy', 10, 10_000, 0)], pool, values: { [SPY]: 0n } }))
    expect(out.holdings[0]!.annual.rate).toBeNull(); expect(out.holdings[0]!.annual.text).toMatch(/Annualised: not shown/)
  })
})

describe('the whole US portfolio', () => {
  it('adds shares, dollar cash and sale money on its way, in dollars; the rupee figure is the total translated once', () => {
    const p = portfolioOf(600_000n, 25_000n, 10_001n, NOW_RATE, 'INR')
    expect(p.totalUsd).toBe(635_001n)
    expect(p.inr!.valueInr).toBe(635_001n * 95n) // 95.0000, no rounding needed
    expect(p.inr!.rate).toBe('95.0000'); expect(p.inr!.source).toBe('FBIL test')
  })
  it('rounds the rupee value down', () => { expect(portfolioOf(1n, 0n, 0n, { ...NOW_RATE, mid: ratio(955n, 10n) }, 'INR').inr!.valueInr).toBe(95n) })
  it('a share value not available now makes the total not available now (cash alone is not presented as the portfolio)', () => {
    const p = portfolioOf(null, 25_000n, 0n, NOW_RATE, 'INR')
    expect(p.totalUsd).toBeNull(); expect(p.inr).toBeNull(); expect(p.cashUsd).toBe(25_000n)
  })
  it('a US-dollar household, or no usable rate, has no rupee figure', () => {
    expect(portfolioOf(1n, 1n, 1n, NOW_RATE, 'USD').inr).toBeNull()
    expect(portfolioOf(1n, 1n, 1n, null, 'INR').inr).toBeNull()
  })
  it('the annual line says the value is not available now when a held share has no usable price', () => {
    const out = computeReturns(base({ fills: [fill(1, 'buy', 1, 10_000, 0)], pool: [buyDollars(0, 10_000, 930_000)], values: { [SPY]: null } }))
    expect(out.holdings[0]!.annual.text).toBe('Annualised: not shown, the value of what you hold is not available now')
  })
})
