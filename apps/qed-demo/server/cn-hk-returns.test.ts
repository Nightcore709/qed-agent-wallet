/** Stage D: returns and FX attribution for the CNHK desk through the shared returns module, checked by hand. */
import { describe, expect, it } from 'vitest'
import { approveWithPasskey } from './test-passkey.ts'
import { CnhkDesk } from './cn-hk-desk.ts'
import { CNHK_PROVIDER, type CnhkQuote, type PriceFeed } from './cn-hk-prices.ts'
import { cnhkReturns } from './cn-hk-returns.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { referenceRates } from './fx-rates.ts'
import { makeKit } from './testkit.ts'
import { ZONE } from '../shared/cnhk/calendar.ts'
import { LISTINGS } from '../shared/cnhk/identity.ts'
import { parsePx } from '../shared/cnhk/market-rules.ts'
import { zonedInstant } from '../shared/zone.ts'

const at = (date: string, t: string): number => zonedInstant(date, t, ZONE)
class Feed implements PriceFeed {
  q = new Map<string, { bid: string; ask: string; prev: string; stale?: boolean }>()
  readonly now: () => number
  constructor(now: () => number) { this.now = now }
  held(): boolean { return false }
  quote(id: string, now: number): CnhkQuote | null {
    const x = this.q.get(id); if (!x) return null
    return { listingId: id, bid: parsePx(x.bid)!, ask: parsePx(x.ask)!, last: parsePx(x.ask)!, prevClose: parsePx(x.prev)!, bidSize: 1_000_000n, askSize: 1_000_000n, provider: CNHK_PROVIDER, sourceTs: now, recvTs: x.stale ? now - 60_000 : now }
  }
}
const L = (c: string) => LISTINGS.find((l) => l.code === c)!

describe('returns in the settlement currency and in rupees, with the FX effect apart', () => {
  it('HKD: a buy of 500 of 2800 and its valuation, then its sale; the rupee cost is the pool average and the two effects add up', async () => {
    const k = makeKit({ start: at('2026-11-30', '10:00'), profile: { line: 3_000_000 } })
    const feed = new Feed(() => k.clock.now()); const desk = new CnhkDesk(k.db, k.clock, k.market, feed)
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'HKD', amount: '15000.00', fixed: 'buy' })
    approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now()); convertApproved(k.ctx, k.userId, q.approvalId)
    const fx = k.db.get<{ sell_text: string; fee_text: string; buy_text: string }>(`SELECT sell_text, fee_text, buy_text FROM fx_fills WHERE user_id = ?`, k.userId)!
    expect(fx.buy_text).toBe('1500000')
    const inrPaid = BigInt(fx.sell_text) + BigInt(fx.fee_text)
    feed.q.set(L('2800').id, { bid: '24.98', ask: '25.02', prev: '25.00' })
    const s = desk.prepare(k.userId, { route: 'hk-direct', listingId: L('2800').id, side: 'buy', type: 'limit', qty: '500', limitPrice: '25.02' })
    approveWithPasskey(k.db, k.userId, s.approval!.id, k.clock.now())
    desk.place(k.userId, s.approval!.id); await desk.tick()
    // cost = 1,251,000 + 1,358 = 1,252,358 HKD cents; value at the bid 24.98 x 500 = 1,249,000; unrealised = -3,358
    let v = cnhkReturns(desk, k.db, k.market, k.userId, k.clock.now(), 'HKD') as { total: Record<string, unknown>; currency: string }
    expect(v.currency).toBe('HKD')
    expect(v.total).toMatchObject({ status: 'ok', qty: '500', costUsd: '1252358', valueUsd: '1249000', unrealisedUsd: '-3358', feesUsd: '1358', realisedUsd: '0' })
    const inr = v.total.inr as { costInr: string; valueInr: string; gainInr: string; securityInr: string; fxInr: string } | null
    expect(inr).not.toBeNull()
    const mid = referenceRates(k.market, k.clock.now()).get('HKD')!.mid
    const half = (n: bigint, d: bigint): bigint => (2n * n + d) / (2n * d)
    const costInr = half(inrPaid * 1_252_358n, 1_500_000n) // the pool's average rupee cost of the dollars spent
    const valueInr = (1_249_000n * mid.n) / mid.d // rounded down
    expect(BigInt(inr!.costInr)).toBe(costInr)
    expect(BigInt(inr!.valueInr)).toBe(valueInr)
    expect(BigInt(inr!.gainInr)).toBe(valueInr - costInr)
    expect(BigInt(inr!.securityInr) + BigInt(inr!.fxInr)).toBe(valueInr - costInr) // the two effects always add to the gain
    // sold at the bid: 500 x 24.98 = 1,249,000 less 1,356 of costs = 1,247,644; realised = 1,247,644 - 1,252,358 = -4,714
    const sale = desk.prepare(k.userId, { route: 'hk-direct', listingId: L('2800').id, side: 'sell', type: 'limit', qty: '500', limitPrice: '24.98' })
    approveWithPasskey(k.db, k.userId, sale.approval!.id, k.clock.now())
    desk.place(k.userId, sale.approval!.id); await desk.tick()
    v = cnhkReturns(desk, k.db, k.market, k.userId, k.clock.now(), 'HKD') as typeof v
    expect(v.total).toMatchObject({ qty: '0', realisedUsd: '-4714', costUsd: '0' })
    // a stale price leaves a value "not available now", never a stale figure
    feed.q.set(L('2800').id, { bid: '24.98', ask: '25.02', prev: '25.00', stale: true })
    const s2 = desk.prepare(k.userId, { route: 'hk-direct', listingId: L('2800').id, side: 'buy', type: 'limit', qty: '500', limitPrice: '25.02' })
    expect(s2.refusal?.code).toBe('stale-price')
  })
  it('CNH: the rate is synthetic, so the figures stay in CNH and say why there is no rupee figure', async () => {
    const k = makeKit({ start: at('2026-11-30', '10:00'), profile: { line: 3_000_000 } })
    const feed = new Feed(() => k.clock.now()); const desk = new CnhkDesk(k.db, k.clock, k.market, feed)
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'CNH', amount: '10000.00', fixed: 'buy' })
    approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now()); convertApproved(k.ctx, k.userId, q.approvalId)
    feed.q.set(L('601318').id, { bid: '49.99', ask: '50.01', prev: '50.00' })
    const s = desk.prepare(k.userId, { route: 'northbound-shanghai', listingId: L('601318').id, side: 'buy', type: 'limit', qty: '100', limitPrice: '50.01' })
    approveWithPasskey(k.db, k.userId, s.approval!.id, k.clock.now())
    desk.place(k.userId, s.approval!.id); await desk.tick()
    const v = cnhkReturns(desk, k.db, k.market, k.userId, k.clock.now(), 'CNH') as { total: Record<string, unknown>; rupeeWhy: string }
    // cost 500,100 + 542 = 500,642; value 100 x 49.99 = 499,900; unrealised -742
    expect(v.total).toMatchObject({ costUsd: '500642', valueUsd: '499900', unrealisedUsd: '-742' })
    expect(v.total.inr).toBeNull()
    expect(v.rupeeWhy).toMatch(/synthetic/)
    expect(cnhkReturns(desk, k.db, k.market, k.userId, k.clock.now(), 'HKD')).toMatchObject({ any: false })
  })
})
