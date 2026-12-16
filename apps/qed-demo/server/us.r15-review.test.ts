/**
 * R15 FIN-A fourth pass: independent review of US shares and ETFs (server/us-returns.ts, us-returns-data.ts, us-equities.ts),
 * the review the owner made mandatory. Same-model-family reviewer, not an external audit.
 *
 * Every expectation is worked by hand in the comment beside it (exact integers: US cents, paise) or derived in
 * docs/research/qed-math-formal/r15-fin-a/derive.py (out3). A failing test is a finding, kept failing. All inputs are SYNTHETIC.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { post } from './ledger.ts'
import { makeKit } from './testkit.ts'
import { usSettlementDate } from './us-equities.ts'
import { dollarPool } from './us-returns-data.ts'
import { computeReturns, usCashFigures, xirr, type PoolEvent, type RateNow, type UsFill } from './us-returns.ts'
import { parseRatio } from '../shared/instrument.ts'

const T = Date.parse('2026-06-01T15:00:00Z')
const DAY = 86_400_000
const rate = (mid: string): RateNow => ({ mid: parseRatio(mid), text: mid, label: 'fixture', source: 'test', observedAt: T })
let n = 0
const fill = (ts: number, side: 'buy' | 'sell', qty: bigint, amountCents: bigint, feeCents: bigint, instrumentId = 'xus:AAA'): UsFill => ({ id: `f${++n}`, ts, instrumentId, side, qty, amountCents, feeCents })
const run = (fills: UsFill[], pool: PoolEvent[], values: Record<string, bigint | null>, r: RateNow | null = rate('86'), now = T + 30 * DAY) => computeReturns({ fills, events: [], pool, now, values, rate: r, home: 'INR' })

describe('1. returns: FIFO with commissions in cost, partial sales, realised and unrealised (worked by hand)', () => {
  it('two lots at different prices, partly sold: 3 for $300 + $1, then 2 for $250 + $1; sell 4 for $520 - $1', () => {
    // lot 1 costs 30,100c; lot 2 25,100c. Selling 4 takes lot 1 (30,100) and half of lot 2 (12,550, half up of 12,550) = 42,650.
    // realised = (52,000 - 100) - 42,650 = 9,250c; one share left costing 12,550c; at $130 now: unrealised 450c.
    const r = run([fill(T, 'buy', 3n, 30_000n, 100n), fill(T + DAY, 'buy', 2n, 25_000n, 100n), fill(T + 2 * DAY, 'sell', 4n, 52_000n, 100n)], [], { 'xus:AAA': 13_000n }, null)
    const h = r.holdings[0]!
    expect([h.realisedUsd, h.qty, h.costUsd, h.unrealisedUsd, h.totalReturnUsd]).toEqual([9_250n, 1n, 12_550n, 450n, 9_700n])
  })
  it('a lot sold one share at a time allocates its whole cost (unlike FA-08): 3 shares costing 100c sold singly cost 33 + 34 + 33 = 100', () => {
    const r = run([fill(T, 'buy', 3n, 99n, 1n), fill(T + DAY, 'sell', 1n, 50n, 0n), fill(T + 2 * DAY, 'sell', 1n, 50n, 0n), fill(T + 3 * DAY, 'sell', 1n, 50n, 0n)], [], {}, null)
    expect(r.holdings[0]!.realisedUsd).toBe(150n - 100n)
  })
  it('property: over many small lots and sales, realised + open cost = everything paid less everything received, to the cent', () => {
    fc.assert(fc.property(fc.array(fc.tuple(fc.integer({ min: 1, max: 9 }), fc.integer({ min: 1, max: 50_000 }), fc.integer({ min: 0, max: 500 })), { minLength: 1, maxLength: 25 }), fc.array(fc.tuple(fc.integer({ min: 1, max: 9 }), fc.integer({ min: 1, max: 50_000 }), fc.integer({ min: 0, max: 500 })), { maxLength: 25 }), (buys, sells) => {
      const fills: UsFill[] = []
      let held = 0n, t = T
      for (let i = 0; i < Math.max(buys.length, sells.length); i++) {
        if (buys[i]) { fills.push(fill(t += 1000, 'buy', BigInt(buys[i]![0]), BigInt(buys[i]![1]), BigInt(buys[i]![2]))); held += BigInt(buys[i]![0]) }
        if (sells[i] && BigInt(sells[i]![0]) <= held) { fills.push(fill(t += 1000, 'sell', BigInt(sells[i]![0]), BigInt(sells[i]![1]), BigInt(sells[i]![2]))); held -= BigInt(sells[i]![0]) }
      }
      const h = run(fills, [], {}, null).holdings[0]!
      const paid = fills.filter((f) => f.side === 'buy').reduce((s, f) => s + f.amountCents + f.feeCents, 0n)
      const got = fills.filter((f) => f.side === 'sell').reduce((s, f) => s + f.amountCents - f.feeCents, 0n)
      // realised = received - (paid - cost still open): no cent made or lost by slicing
      return h.qty === held && h.realisedUsd === got - (paid - h.costUsd)
    }), { numRuns: 300, seed: 20261128 })
  })
  it('bought and sold the same day, and fees larger than the gain: buy 1 at $10 + $1, sell at $10.50 - $1: a loss of $1.50', () => {
    const r = run([fill(T, 'buy', 1n, 1_000n, 100n), fill(T + 60_000, 'sell', 1n, 1_050n, 100n)], [], {}, null)
    expect([r.holdings[0]!.realisedUsd, r.holdings[0]!.qty]).toEqual([-150n, 0n])
  })
})

describe('1. the rupee cost of dollars and the split into security and exchange-rate effects (cross term to the exchange rate)', () => {
  // Pool: ₹8,350 + ₹50 fee for $100.00 -> 10,000c costing 840,000 paise (84.00 a dollar). One share for $99 + $1 = 10,000c:
  // the whole pool, 840,000 paise.
  const pool: PoolEvent[] = [{ ts: T - DAY, kind: 'in', usd: 10_000n, inr: 840_000n }]
  const buy = [fill(T, 'buy', 1n, 9_900n, 100n)]
  it('price up ($110) and rupee down (86): gain ₹1,060 = security ₹840 (₹10 x 84) + exchange rate ₹220 (110 x 2, cross term ₹20 inside it)', () => {
    const i = run(buy, pool, { 'xus:AAA': 11_000n }, rate('86')).holdings[0]!.inr!
    expect([i.costInr, i.valueInr, i.gainInr, i.securityInr, i.fxInr]).toEqual([840_000n, 946_000n, 106_000n, 84_000n, 22_000n])
  })
  it('opposite signs: price down ($95), rupee down further (90): gain ₹150 = security -₹420 + exchange rate ₹570 (95 x 6)', () => {
    const i = run(buy, pool, { 'xus:AAA': 9_500n }, rate('90')).holdings[0]!.inr!
    expect([i.gainInr, i.securityInr, i.fxInr]).toEqual([15_000n, -42_000n, 57_000n])
  })
  it('a sale at a loss in dollars is a loss in dollars, whatever the rupee did: buy at $100, sell at $95 - $1', () => {
    const r = run([...buy, fill(T + DAY, 'sell', 1n, 9_500n, 100n)], pool, {}, rate('95'))
    expect(r.holdings[0]!.realisedUsd).toBe(9_400n - 10_000n)
  })
})

describe('1. FINDING R15-FA-13: dollars bought for a payment abroad enter the share pool and change the shares\' rupee cost', () => {
  // dollarPool reads every fx_fills row with USD on either side. A payment abroad funded from rupees (abroad.ts) books its
  // conversion through bookConversion with purpose 'payment' and toAccount xb:USD: those dollars never reach the US-dollar
  // balance that pays for shares, but they join the pool, at their own rate, so the average rupee cost of the dollars that DID
  // pay for shares moves. Repro: $100 bought for shares at ₹84.00 (840,000 paise); then $1,000 sent abroad at ₹90.00
  // (9,000,000 paise). The share's rupee cost must stay 840,000 paise; with the payment in the pool it becomes
  // 10,000 x 9,840,000 / 110,000 = 894,545 paise.
  it('the pool holds only conversions into the US-dollar balance (FAILS today: the payment abroad is in it)', () => {
    const k = makeKit()
    const e = (ref: string) => post(k.db, { userId: k.userId, ts: T, kind: 'test', ref, memo: 'synthetic', lines: [{ account: 'bank', amount: -1n }, { account: 'eq:opening', amount: 1n }] }).id
    const ins = (id: string, purpose: string, usd: bigint, inr: bigint, at: number) => k.db.run(`INSERT INTO fx_fills (id, user_id, quote_id, approval_id, entry_id, purpose, sell_ccy, sell_text, buy_ccy, buy_text, rate, reference_json, spread_bps, spread_text, fee_text, lrs_usd_text, filled_at) VALUES (?, ?, ?, ?, ?, ?, 'INR', ?, 'USD', ?, '0', '{}', 50, '0', '0', NULL, ?)`, id, k.userId, `q${id}`, `a${id}`, e(id), purpose, inr.toString(), usd.toString(), at)
    ins('shares', 'conversion', 10_000n, 840_000n, T - 2 * DAY)
    ins('abroad', 'payment', 100_000n, 9_000_000n, T - DAY)
    const pool = dollarPool(k.db, k.userId)
    const r = run([fill(T, 'buy', 1n, 9_900n, 100n)], pool, { 'xus:AAA': 10_000n }, rate('84'))
    expect(r.holdings[0]!.inr!.costInr).toBe(840_000n)
  })
})

describe('2. cash: settled, set aside, buying power, unsettled and withdrawable', () => {
  it('property: set aside + buying power = settled; unsettled stays apart; withdrawable never exceeds buying power', () => {
    fc.assert(fc.property(fc.bigInt({ min: 0n, max: 10n ** 12n }), fc.bigInt({ min: -(10n ** 12n), max: 10n ** 12n }), fc.bigInt({ min: 0n, max: 10n ** 12n }), (settled, avail, unsettled) => {
      const c = usCashFigures(settled, avail, unsettled)
      return c.heldUsd + c.buyingPowerUsd === settled && c.heldUsd >= 0n && c.buyingPowerUsd >= 0n && c.unsettledUsd === unsettled && c.withdrawableUsd <= c.buyingPowerUsd
    }), { numRuns: 500, seed: 7 })
  })
  it('T+1 skips weekends, NYSE holidays and the Federal Reserve\'s own holidays (hand-checked against both calendars)', () => {
    expect(usSettlementDate('2026-11-27', 1)).toBe('2026-11-30') // Friday after Thanksgiving -> Monday
    expect(usSettlementDate('2026-11-25', 1)).toBe('2026-11-27') // Thursday 26 Nov is Thanksgiving
    expect(usSettlementDate('2026-11-10', 1)).toBe('2026-11-12') // Wednesday 11 Nov is Veterans Day (Fed closed, NYSE open)
    expect(usSettlementDate('2027-12-23', 1)).toBe('2027-12-27') // Friday 24 Dec 2027 is Christmas observed
    expect(usSettlementDate('2026-07-02', 1)).toBe('2026-07-06') // Friday 3 Jul 2026 is Independence Day observed
  })
})

describe('1. annualising: XIRR against Microsoft\'s published example, and withheld under a year', () => {
  const d = (iso: string) => Date.parse(`${iso}T00:00:00Z`)
  it('the documented example solves to 0.373362535', () => {
    const r = xirr([['2008-01-01', -10_000], ['2008-03-01', 2_750], ['2008-10-30', 4_250], ['2009-02-15', 3_250], ['2009-04-01', 2_750]].map(([t, a]) => ({ ts: d(t as string), amount: a as number })))
    expect(r.rate).toBeCloseTo(0.3733625335188314, 8)
  })
  it('a holding 364 days old shows no annual rate, with the reason; at 365 days it does', () => {
    const at = (days: number) => run([fill(T, 'buy', 1n, 10_000n, 0n)], [], { 'xus:AAA': 11_000n }, null, T + days * DAY).holdings[0]!.annual
    expect([at(364).rate, at(364).reason]).toEqual([null, 'young'])
    expect(at(365).rate).toBeCloseTo(0.1, 9)
  })
})

describe('4. FINDING R15-FA-14: a resting limit order fills on a price the split guard has held for checking', () => {
  // us-prices.ts says a held price "never decides or fills". The policy check (us-price-live) runs when an order is decided,
  // and the paper US exchange's work() (venues.ts:596-614) checks only the quote's age before filling a resting order. A
  // limit buy at $480 placed while SPY is Live at $500 rests; the next day the feed reports $50 (a 90% move across a session
  // boundary: held for checking, possibly a split or bad data). The resting order must not fill on it.
  it('the resting order does not fill while the price is held for checking (FAILS today if it fills at $50)', async () => {
    const { approveWithPasskey } = await import('./test-passkey.ts')
    const { createAction } = await import('./execute.ts')
    const { convertApproved, prepareConversion } = await import('./fx.ts')
    const { FinnhubProvider, usPriceState } = await import('./us-prices.ts')
    const { settle } = await import('./testkit.ts')
    const SPY = 'xus:SPY', DAYMS = 86_400_000
    const k = makeKit({ start: Date.parse('2026-11-18T16:00:00Z') }) // Wednesday 11:00 New York
    let c = 500
    const p = new FinnhubProvider(k.market, 'k', { fetch: async (url: string) => ({ ok: true, status: 200, json: async () => ({ c: new URL(url).searchParams.get('symbol') === 'SPY' ? c : 100, t: Math.floor(k.clock.now() / 1000) - 2 }) }) })
    await p.poll()
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '2000.00', fixed: 'buy' })
    approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now()); convertApproved(k.ctx, k.userId, q.approvalId)
    // R17 (the floor lane, P8): signed knowingly for the second floor figure. Old: the USD 1,200 resting buy was placed with nothing acknowledged. New: with the example household's ₹1,20,000 of instalments due after the next 30 days counted, the purchase goes below the floor, so it needs that acknowledgement. Reason: the test is about the split guard (FA-14), not the floor (O-17).
    k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-us-exchange', economicId: 'rest1', params: { instrumentId: SPY, side: 'buy', type: 'limit', limitPrice: '480.00', amount: '120000', currency: 'USD', purpose: 'manual' } as never }, { acknowledged: { belowFloorWithLaterDues: true } })
    await settle(k, 3)
    expect(k.db.get<{ state: string }>("SELECT state FROM pv_orders WHERE client_ref = 'rest1'")?.state).toBe('new') // resting at $480 under a $500 market
    k.clock.advance(DAYMS); c = 50; await p.poll()
    expect(usPriceState(k.market, SPY, k.clock.now()).label).toBe('Held for checking')
    await settle(k, 3)
    expect(k.db.get<{ n: number }>("SELECT COUNT(*) n FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = 'rest1'")!.n).toBe(0)
  })
})
