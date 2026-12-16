/**
 * The whole US journey with exact figures (R15), on the paper US exchange and a fake clock: find and price, cost, approve, fill, hold,
 * rest a limit order, sell, see the proceeds unsettled, try to spend and withdraw them, settle on T+1, and read the returns. Every
 * figure is also worked out by hand below, from the prices set here, so a wrong figure fails the test rather than being copied from
 * the output. The four refusals the owner named (exchange shut, stale quote, cash not settled or not enough, above the limit) are here too.
 *
 * Prices, in US dollars: Wed 18 Nov 2026 11:00 New York. Buy 1 at ask 500.05; buy 2 at ask 520.05; sale at bid 540.00.
 * Commission: 0.10% of the value rounded up to the cent, at least $1.00 (us-equities.ts usCosts).
 */
import { ownerOrder } from './us-test-helpers.ts'
import { confirmPrepared } from './us-test-helpers.ts'
import { describe, expect, it } from 'vitest'
import { confirmApproval } from './approvals.ts'
import { cancelAction, createAction, getAction, stepAllActions } from './execute.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { available, balance, verifyLedger } from './ledger.ts'
import { saveProfile } from './household.ts'
import { previewAction } from './owner.ts'
import { verifyChain } from './receipts.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import type { OrderParams } from './types.ts'
import { usSettlementDate } from './us-equities.ts'
import { usPriceState } from './us-prices.ts'
import { usReturnsView } from './us-returns-data.ts'
import { computeReturns, xirr } from './us-returns.ts'
import { approveWithPasskey } from './test-passkey.ts'

const SPY = 'xus:SPY'
const WED_11_NY = Date.parse('2026-11-18T16:00:00Z')
const THU_1030_NY = Date.parse('2026-11-19T15:30:00Z')
const px = (k: Kit, bid: string, ask: string): void => {
  for (const [type, price] of [['bid', bid], ['ask', ask]] as const) k.market.update({ instrumentId: SPY, type, price, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' })
}
const approve = (k: Kit, q: { approvalId: string; docHash: string }): void => { confirmPrepared(k, q) }
function buyDollars(k: Kit, dollars: string): void {
  const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: dollars, fixed: 'buy' })
  approve(k, q); convertApproved(k.ctx, k.userId, q.approvalId)
}
// R17 (the floor lane, P8): counting the example household's ₹1,20,000 of instalments that fall due after the next 30 days, a purchase of
// $900 or more of a US share takes it below the default floor, so the sheet now warns of it and the owner signs it knowingly. A test whose
// purchase must go through, and whose floor is not its subject, signs so; the first floor check and every other check are as they were.
const KNOWING = { acknowledged: { belowFloorWithLaterDues: true as const } }
function order(k: Kit, eid: string, p: Partial<OrderParams> & { instrumentId: string; side: 'buy' | 'sell' }, signed?: typeof KNOWING) {
  const params: OrderParams = { type: 'market', currency: 'USD', purpose: 'manual', ...p } as OrderParams
  const n = { userId: k.userId, origin: 'owner' as const, kind: 'order' as const, venue: 'paper-us-exchange', economicId: eid, params }
  return signed ? k.ownerAction(n, signed) : ownerOrder(k, n)
}
const cash = (k: Kit) => balance(k.db, k.userId, 'bank:USD')
const avail = (k: Kit) => available(k.db, k.userId, 'bank:USD')
const transit = (k: Kit) => balance(k.db, k.userId, 'recv:USD')
const shares = (k: Kit) => balance(k.db, k.userId, `pos:${SPY}`)
const fills = (k: Kit) => k.db.all<{ side: string; qty: string; price: string; amount: string; fee: string }>(`SELECT f.side, CAST(f.qty AS TEXT) qty, f.price, CAST(f.amount AS TEXT) amount, CAST(f.fee + f.tax AS TEXT) fee FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE f.user_id = ? AND o.venue = 'paper-us-exchange' ORDER BY f.ts, f.rowid`, k.userId)
const portfolio = (k: Kit) => (usReturnsView(k.db, k.market, k.userId, k.clock.now()).portfolio as { cash: Record<string, string>; sharesUsd: string; totalUsd: string })

describe('the whole US journey, in exact figures', () => {
  it('buy, buy, rest a limit order, sell, see the proceeds unsettled, settle on T+1, and read the returns', async () => {
    // a floor of ₹1,80,000, so both purchases stay above it (the default ₹5,00,000 refuses the second: see the floor test). Until R17 it was
    // ₹3,00,000; the second floor check (P8) also counts the ₹1,20,000 of instalments due after the next 30 days, so it is that much lower.
    const k = makeKit({ start: WED_11_NY }); px(k, '500.00', '500.05'); saveProfile(k.db, k.userId, { line: 18_000_000 })
    buyDollars(k, '3000.00')
    expect(cash(k)).toBe(300_000n)

    // ---- buy 1: $1,200.00 at ask 500.05. By hand: floor(1200 / 500.05) = 2 shares; gross 2 x 500.05 = $1,000.10 = 100,010 cents;
    //      commission = ceil(100,010 x 10 / 10,000) = ceil(100.01) = 101 cents, above the $1.00 floor; total 100,111 <= 120,000 cents.
    //      A third share would be 1,500.15 > 1,200.00. So 2 shares for 100,111; cash 300,000 - 100,111 = 199,889.
    order(k, 'j-buy1', { instrumentId: SPY, side: 'buy', amount: '120000' }); await settle(k, 4)
    expect(fills(k)).toEqual([{ side: 'buy', qty: '2', price: '500.05', amount: '100010', fee: '101' }])
    expect(cash(k)).toBe(199_889n); expect(shares(k)).toBe(2n)

    // ---- buy 2: price moves to ask 520.05; $1,700.00: floor(1700 / 520.05) = 3 shares; gross 3 x 520.05 = 1,560.15 = 156,015 cents;
    //      commission = ceil(156,015 x 10 / 10,000) = ceil(156.015) = 157; total 156,172 <= 170,000. Cash 199,889 - 156,172 = 43,717.
    k.clock.advance(60_000); px(k, '520.00', '520.05')
    order(k, 'j-buy2', { instrumentId: SPY, side: 'buy', amount: '170000' }); await settle(k, 4)
    expect(fills(k)[1]).toEqual({ side: 'buy', qty: '3', price: '520.05', amount: '156015', fee: '157' })
    expect(cash(k)).toBe(43_717n); expect(shares(k)).toBe(5n)

    // ---- a resting limit buy sets its dollars aside: settled cash is unchanged, buying power and withdrawable cash fall.
    //      $300.00 at a limit of 400.00 (the market is 520.05, so it rests, working, never filling above 400.00).
    const lim = order(k, 'j-lim', { instrumentId: SPY, side: 'buy', type: 'limit', limitPrice: '400.00', amount: '30000', validity: { kind: 'gtc' } } as never); await settle(k, 4)
    expect(getAction(k.db, lim.id)!.state).toBe('working')
    expect(fills(k)).toHaveLength(2) // nothing filled above the signed limit
    let c = portfolio(k).cash
    expect(c).toMatchObject({ settledUsd: '43717', heldUsd: '30000', buyingPowerUsd: '13717', unsettledUsd: '0', withdrawableUsd: '13717' })
    cancelAction(k.ctx, k.userId, lim.id); await settle(k, 4)
    expect(getAction(k.db, lim.id)!.state).toBe('cancelled')
    c = portfolio(k).cash
    expect(c).toMatchObject({ settledUsd: '43717', heldUsd: '0', buyingPowerUsd: '43717', unsettledUsd: '0', withdrawableUsd: '43717' })

    // ---- the sale: 3 shares at bid 540.00: gross 162,000; commission max(ceil(162,000 x 10 / 10,000) = 162, 100) = 162; proceeds 161,838.
    k.clock.advance(60_000); px(k, '540.00', '540.05')
    const sell = order(k, 'j-sell', { instrumentId: SPY, side: 'sell', qty: '3' }); await settle(k, 4)
    const sale = fills(k)[2]!
    expect(sale).toEqual({ side: 'sell', qty: '3', price: '540.00', amount: '162000', fee: '162' })
    expect(shares(k)).toBe(2n)
    expect(getAction(k.db, sell.id)!.state).toBe('working') // proceeds are due on T+1
    expect(getAction(k.db, sell.id)!.result.payoutAt).toBe(Date.parse('2026-11-19T15:00:00Z')) // 10:00 New York on Thursday
    expect(usSettlementDate('2026-11-18', 1)).toBe('2026-11-19')
    // settled cash did not move; the proceeds are unsettled; buying power and withdrawable cash exclude them
    expect(cash(k)).toBe(43_717n); expect(transit(k)).toBe(161_838n)
    expect(portfolio(k).cash).toMatchObject({ settledUsd: '43717', heldUsd: '0', buyingPowerUsd: '43717', unsettledUsd: '161838', withdrawableUsd: '43717' })

    // ---- the attempts on money that has not settled
    //      (a) spend it: $1,000.00 needs 100,000 cents; settled cash is 43,717 (43,717 + 161,838 = 205,555 would cover it, but is not settled)
    await expect(previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: SPY, side: 'buy', amount: 100_000 })).rejects.toMatchObject({ code: 'insufficient_funds', message: expect.stringMatching(/You have USD 437\.17 in your US-dollar balance; this needs USD 1,000\.00/) })
    //      (b) withdraw it: change $1,000.00 back into rupees through the FX desk
    expect(() => prepareConversion(k.ctx, k.userId, { sell: 'USD', buy: 'INR', amount: '1000.00', fixed: 'sell' })).toThrowError(/You have USD 437\.17 free; this needs USD 1,000\.00/)
    //      (c) what is settled can still go: $400.00 (40,000 <= 43,717) is accepted as a quote
    expect(prepareConversion(k.ctx, k.userId, { sell: 'USD', buy: 'INR', amount: '400.00', fixed: 'sell' }).summary).toMatch(/Change USD 400\.00 into/)

    // ---- T+1: Thursday 10:30 New York, after the 10:00 hand-over, the proceeds are settled cash and nothing is left in transit
    k.clock.set(THU_1030_NY); px(k, '540.00', '540.05'); await settle(k, 4)
    expect(getAction(k.db, sell.id)!.state).toBe('done')
    expect(cash(k)).toBe(43_717n + 161_838n); expect(cash(k)).toBe(205_555n); expect(transit(k)).toBe(0n)
    expect(portfolio(k).cash).toMatchObject({ settledUsd: '205555', buyingPowerUsd: '205555', unsettledUsd: '0', withdrawableUsd: '205555' })
    expect(prepareConversion(k.ctx, k.userId, { sell: 'USD', buy: 'INR', amount: '1000.00', fixed: 'sell' }).summary).toMatch(/Change USD 1,000\.00 into/) // now it can go
    expect(verifyLedger(k.db, k.userId)).toEqual([]); expect(verifyChain(k.db, k.userId).ok).toBe(true)
  })

  it('the returns, checked by hand: FIFO realised gain, unrealised gain and total return, and the rupee split', async () => {
    const k = makeKit({ start: WED_11_NY }); px(k, '500.00', '500.05'); saveProfile(k.db, k.userId, { line: 18_000_000 }); buyDollars(k, '3000.00') // ₹3,00,000 until R17: see the journey above
    order(k, 'r-buy1', { instrumentId: SPY, side: 'buy', amount: '120000' }); await settle(k, 4)
    k.clock.advance(60_000); px(k, '520.00', '520.05'); order(k, 'r-buy2', { instrumentId: SPY, side: 'buy', amount: '170000' }); await settle(k, 4)
    k.clock.advance(60_000); px(k, '540.00', '540.05'); order(k, 'r-sell', { instrumentId: SPY, side: 'sell', qty: '3' }); await settle(k, 4)
    const v = usReturnsView(k.db, k.market, k.userId, k.clock.now())
    const h = (v.holdings as Record<string, string | number | { rate: number | null }>[])[0] as Record<string, any>
    // lots: L1 2 shares cost 100,010 + 101 = 100,111; L2 3 shares cost 156,015 + 157 = 156,172.
    // The sale takes L1 whole (100,111) and 1 of L2's 3 shares: 156,172 / 3 = 52,057.33, taken as 52,057 (half up); L2 keeps 156,172 - 52,057 = 104,115 for 2 shares.
    // Realised = proceeds 161,838 - consumed cost (100,111 + 52,057 = 152,168) = 9,670 cents = $96.70.
    expect(h.realisedUsd).toBe('9670')
    expect(h.costUsd).toBe('104115')
    // Unrealised: 2 shares at the bid 540.00 = 108,000; less their cost 104,115 = 3,885 cents = $38.85.
    expect(h.valueUsd).toBe('108000'); expect(h.unrealisedUsd).toBe('3885')
    // Total return = realised + unrealised + dividends (none) = 9,670 + 3,885 = 13,555 cents = $135.55, on 256,283 bought (100,111 + 156,172): 5.29%.
    expect(h.dividendsUsd).toBe('0'); expect(h.boughtUsd).toBe('256283')
    expect(h.totalReturnUsd).toBe('13555')
    expect(h.totalReturnPct).toBeCloseTo(13_555 / 256_283, 12)
    expect(h.feesUsd).toBe(String(101 + 157 + 162))
    // The rupee split, by the documented method (evidence/design/r14-us-returns/US-RETURNS-METHOD.md, items 2 and 3). The dollars cost P paise
    // in all (rate and the desk's fee), read from the FX desk's own fill. The pool starts as 300,000 cents for P paise; a purchase draws its
    // cents at the pool's average, rounded half up; a sale takes the first lot whole and 1/3 of the second at the lot's own average.
    const fx = k.db.get<{ sell_text: string; fee_text: string; buy_text: string }>(`SELECT sell_text, fee_text, buy_text FROM fx_fills WHERE user_id = ? AND buy_ccy = 'USD'`, k.userId)!
    const P = BigInt(fx.sell_text) + BigInt(fx.fee_text)
    expect(BigInt(fx.buy_text)).toBe(300_000n)
    const half = (n: bigint, d: bigint): bigint => (2n * n + d) / (2n * d) // n / d rounded half up, for positive n and d
    const inr1 = half(P * 100_111n, 300_000n) // lot 1's rupees: 100,111 cents at the pool's average P / 300,000
    const pool2 = P - inr1 // the pool after buy 1: 199,889 cents for these paise
    const inr2 = half(pool2 * 156_172n, 199_889n) // lot 2's rupees: 156,172 cents at the pool's new average
    const taken = half(inr2 * 1n, 3n) // the sale takes 1 of lot 2's 3 shares
    const costInr = inr2 - taken // the rupees paid for the 104,115 cents still invested
    const valueInr = (108_000n * 933_558n) / 10_000n // 108,000 cents at the reference rate 93.3558, rounded down
    const gainInr = valueInr - costInr
    const securityInr = half(3_885n * costInr, 104_115n) // the dollar gain x the rupees paid per cent for what is still held
    const fxInr = gainInr - securityInr // the exchange-rate effect is what is left
    expect(h.inr.costInr).toBe(String(costInr)); expect(h.inr.valueInr).toBe(String(valueInr)); expect(h.inr.gainInr).toBe(String(gainInr))
    expect(h.inr.securityInr).toBe(String(securityInr)); expect(h.inr.fxInr).toBe(String(fxInr))
    expect(securityInr + fxInr).toBe(gainInr)
    expect(h.annual.rate).toBeNull(); expect(h.annual.text).toMatch(/held 0 days/)
  })

  it('the annual rate, by hand: 1,000 dollars in, 1,100 back after exactly one year, is 10%; and QED withholds it before a full year', () => {
    const y = 365 * 86_400_000
    // 1,000 (1 + r) = 1,100 over 365 / 365 = 1 year, so r = 0.10
    expect(xirr([{ ts: 0, amount: -100_000 }, { ts: y, amount: 110_000 }]).rate).toBeCloseTo(0.1, 9)
    const ts0 = Date.parse('2025-11-17T16:00:00Z')
    const input = { fills: [{ id: 'f1', ts: ts0, instrumentId: SPY, side: 'buy' as const, qty: 2n, amountCents: 100_000n, feeCents: 0n }], events: [], pool: [], now: ts0 + y + 3_600_000, values: { [SPY]: 110_000n }, rate: null, home: 'USD' }
    expect(computeReturns(input).holdings[0]!.annual.rate).toBeCloseTo(0.1, 3) // an hour past the year: 10% to three places
    expect(computeReturns({ ...input, now: ts0 + 100 * 86_400_000 }).holdings[0]!.annual.rate).toBeNull() // 100 days: withheld
  })
})

describe('the four refusals, each before any money moves', () => {
  it('exchange shut: a market order is refused with the opening time; a limit order rests instead', async () => {
    const k = makeKit({ start: Date.parse('2026-11-18T23:00:00Z') }); px(k, '500.00', '500.05'); buyDollars(k, '2000.00') // 6 pm New York
    const before = cash(k)
    const shut = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: SPY, side: 'buy', amount: 100_000 })
    expect((shut as { refusal?: string }).refusal).toMatch(/The US exchange is closed\..*opens next at Thu 19 Nov, 09:30 New York time/)
    const a = order(k, 'x-shut', { instrumentId: SPY, side: 'buy', amount: '100000' }); await settle(k, 4)
    expect(getAction(k.db, a.id)!.state).toBe('blocked'); expect(cash(k)).toBe(before); expect(fills(k)).toEqual([])
  })

  it('stale quote: a synthetic price its generator stopped publishing reads Stale, cannot be approved, and the kernel refuses the order', async () => {
    const k = makeKit({ start: WED_11_NY }); px(k, '500.00', '500.05'); buyDollars(k, '2000.00')
    expect(usPriceState(k.market, SPY, k.clock.now())).toMatchObject({ label: 'Synthetic', usable: true })
    k.clock.advance(20_000) // no new price for 20 s: older than the 15 s a signed sheet promises
    const ps = usPriceState(k.market, SPY, k.clock.now())
    expect(ps).toMatchObject({ label: 'Stale', usable: false }); expect(ps.text).toMatch(/Stale: the synthetic feed has not published since .*20 s ago/)
    const sheet = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: SPY, side: 'buy', amount: 100_000 })
    expect((sheet as { refusal?: string }).refusal).toMatch(/The price cannot be relied on: Stale/)
    const before = cash(k)
    const a = order(k, 'x-stale', { instrumentId: SPY, side: 'buy', amount: '100000' })
    await settle(k, 4)
    expect(['planned', 'blocked']).toContain(getAction(k.db, a.id)!.state) // it waits briefly for a fresh price, then is refused; nothing fills
    k.clock.advance(60_000); await settle(k, 4)
    expect(getAction(k.db, a.id)!.state).toBe('blocked'); expect(getAction(k.db, a.id)!.error).toMatch(/older|stale|Stale|may be at most/i)
    expect(cash(k)).toBe(before); expect(fills(k)).toEqual([])
  })

  it('cash not enough, and cash not settled: the sheet says what is held and what is unsettled; the kernel agrees', async () => {
    const k = makeKit({ start: WED_11_NY }); px(k, '500.00', '500.05'); buyDollars(k, '1000.00')
    await expect(previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: SPY, side: 'buy', amount: 150_000 })).rejects.toMatchObject({ code: 'insufficient_funds', message: expect.stringMatching(/You have USD 1,000\.00 in your US-dollar balance; this needs USD 1,500\.00/) })
    order(k, 'x-a', { instrumentId: SPY, side: 'buy', amount: '90000' }, KNOWING); await settle(k, 4) // 1 share + commission
    const sold = order(k, 'x-b', { instrumentId: SPY, side: 'sell', qty: '1' }); await settle(k, 4)
    expect(getAction(k.db, sold.id)!.state).toBe('working')
    const unsettled = transit(k), settled = cash(k)
    expect(unsettled).toBeGreaterThan(0n)
    // the order the proceeds would cover, were they settled, is refused: settled cash alone is short
    const need = settled + unsettled
    await expect(previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: SPY, side: 'buy', amount: Number(need) })).rejects.toMatchObject({ code: 'insufficient_funds' })
    expect(cash(k)).toBe(settled); expect(transit(k)).toBe(unsettled)
  })

  it('above the signed limit: a limit buy never fills above its price, whatever the market does until it falls to it, and a sale of more than is held is refused', async () => {
    const k = makeKit({ start: WED_11_NY }); px(k, '500.00', '500.05'); buyDollars(k, '3000.00')
    const lim = order(k, 'l-1', { instrumentId: SPY, side: 'buy', type: 'limit', limitPrice: '480.00', amount: '100000', validity: { kind: 'gtc' } } as never, KNOWING); await settle(k, 4)
    expect(getAction(k.db, lim.id)!.state).toBe('working'); expect(fills(k)).toEqual([])
    for (const ask of ['490.00', '481.00', '480.01']) { k.clock.advance(10_000); px(k, '479.90', ask); await settle(k, 3); expect(fills(k), `ask ${ask}`).toEqual([]) }
    k.clock.advance(10_000); px(k, '479.50', '480.00'); await settle(k, 4) // the ask reaches the limit
    expect(fills(k)).toHaveLength(1); expect(fills(k)[0]).toMatchObject({ side: 'buy', price: '480.00' })
    expect(Number(fills(k)[0]!.price)).toBeLessThanOrEqual(480)
    // selling more than is held, and an order over QED's cap, are refused at the sheet
    await expect(previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: SPY, side: 'sell', qty: '5' })).rejects.toMatchObject({ code: 'insufficient_holding' })
    await expect(previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: SPY, side: 'buy', amount: 5_000_001 })).rejects.toMatchObject({ code: 'over_cap' })
  })

  it('above the signed limit (the floor): a purchase that would take the worst case below the signed floor is refused when it is sent, and nothing is bought', async () => {
    const k = makeKit({ start: WED_11_NY }); px(k, '500.00', '500.05'); buyDollars(k, '3000.00') // the default floor, ₹5,00,000
    order(k, 'f-1', { instrumentId: SPY, side: 'buy', amount: '120000' }, KNOWING); await settle(k, 4) // the first goes through (signed knowingly: R17, P8); the second, signed with nothing, is the test
    expect(shares(k)).toBe(2n)
    const before = cash(k)
    k.clock.advance(60_000); px(k, '520.00', '520.05')
    const a = order(k, 'f-2', { instrumentId: SPY, side: 'buy', amount: '170000' }); await settle(k, 4)
    const row = getAction(k.db, a.id)!
    expect(row.state).toBe('blocked')
    expect(row.error).toMatch(/floor ₹5,00,000\.00; buying USD 1,700\.00 of SPDR S&P 500 ETF Trust \(paper, US\) lowers it by .*because US shares count as zero toward your floor/)
    expect(row.policy!.checks!.find((c) => c.name === 'worst-case-stays-above-floor')!.ok).toBe(false)
    expect(cash(k)).toBe(before); expect(shares(k)).toBe(2n); expect(fills(k)).toHaveLength(1)
  })
})
