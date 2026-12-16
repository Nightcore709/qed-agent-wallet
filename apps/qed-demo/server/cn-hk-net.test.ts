/**
 * A holding and the money beside it are both counted or both left out, by the one rate rule (D-208, D-217): a purchase moves the net
 * position only by what it cost (charges and spread), for HKD (a usable reference); for CNH (a synthetic reference) nothing is counted on
 * either side. The worst case counts China and Hong Kong shares as zero and says so; statements say they are not included.
 */
import { describe, expect, it } from 'vitest'
import { CnhkDesk } from './cn-hk-desk.ts'
import { CNHK_PROVIDER, type CnhkQuote, type PriceFeed } from './cn-hk-prices.ts'
import { CNHK_NOT_IN_STATEMENT, cnhkHoldings, setHoldingsFeed } from './cn-hk-holdings.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { referenceRates } from './fx-rates.ts'
import { makeKit } from './testkit.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { foreignInNet, worstCase } from './valuation.ts'
import { ZONE } from '../shared/cnhk/calendar.ts'
import { LISTINGS } from '../shared/cnhk/identity.ts'
import { parsePx } from '../shared/cnhk/market-rules.ts'
import { zonedInstant } from '../shared/zone.ts'

const L = (c: string) => LISTINGS.find((l) => l.code === c)!
class Feed implements PriceFeed {
  q = new Map<string, { bid: string; ask: string; prev: string }>()
  held(): boolean { return false }
  quote(id: string, now: number): CnhkQuote | null { const x = this.q.get(id); return x ? { listingId: id, bid: parsePx(x.bid)!, ask: parsePx(x.ask)!, last: parsePx(x.ask)!, prevClose: parsePx(x.prev)!, bidSize: 1_000_000n, askSize: 1_000_000n, provider: CNHK_PROVIDER, sourceTs: now, recvTs: now } : null }
}
async function buy(currency: 'CNH' | 'HKD') {
  const k = makeKit({ start: zonedInstant('2026-11-30', '10:00', ZONE), profile: { line: 3_000_000 } })
  const feed = new Feed(); setHoldingsFeed(feed)
  const desk = new CnhkDesk(k.db, k.clock, k.market, feed)
  const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: currency, amount: currency === 'HKD' ? '15000.00' : '10000.00', fixed: 'buy' })
  approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now()); convertApproved(k.ctx, k.userId, q.approvalId)
  const before = foreignInNet(k.db, k.market, k.userId, k.clock.now())
  const wcBefore = worstCase(k.db, k.market, k.userId, k.clock.now())
  const hk = currency === 'HKD'
  feed.q.set(L(hk ? '2800' : '601318').id, hk ? { bid: '24.98', ask: '25.02', prev: '25.00' } : { bid: '49.99', ask: '50.01', prev: '50.00' })
  const s = desk.prepare(k.userId, hk ? { route: 'hk-direct', listingId: L('2800').id, side: 'buy', type: 'limit', qty: '500', limitPrice: '25.02' } : { route: 'northbound-shanghai', listingId: L('601318').id, side: 'buy', type: 'limit', qty: '100', limitPrice: '50.01' })
  approveWithPasskey(k.db, k.userId, s.approval!.id, k.clock.now()); desk.place(k.userId, s.approval!.id); await desk.tick()
  return { k, before, after: foreignInNet(k.db, k.market, k.userId, k.clock.now()), wcBefore, wcAfter: worstCase(k.db, k.market, k.userId, k.clock.now()) }
}

describe('the net position and the worst case', () => {
  it('HKD: a purchase moves the net position only by what it cost; the holding and the cash are counted at the same reference', async () => {
    const { k, before, after } = await buy('HKD')
    const mid = referenceRates(k.market, k.clock.now()).get('HKD')!.mid
    const paise = (minor: bigint): number => Number((minor * mid.n) / mid.d)
    // before: HKD 15,000.00 held. After: 247,642 left in cash + 500 units worth 1,249,000 at the bid = 1,496,642. The difference is the 3,358 of charges and spread (1,252,358 paid for 1,249,000 of value).
    expect(Math.abs(before.counted - paise(1_500_000n))).toBeLessThanOrEqual(2)
    expect(Math.abs(after.counted - paise(1_496_642n))).toBeLessThanOrEqual(2)
    expect(Math.abs(before.counted - after.counted - paise(3_358n))).toBeLessThanOrEqual(3)
    expect(after.leftOut).toBeNull()
    expect(cnhkHoldings(k.db, k.userId, k.clock.now())[0]).toMatchObject({ currency: 'HKD', qty: 500n, nativeValue: 1_249_000n })
  })
  it('CNH: the reference is synthetic, so the holding and the cash are both left out, with the reason', async () => {
    const { k, before, after } = await buy('CNH')
    expect(before.counted).toBe(0)
    expect(after.counted).toBe(0)
    expect(after.lines.find((l) => l.currency === 'CNH')).toMatchObject({ counted: null })
    expect(after.lines.find((l) => l.currency === 'CNH')!.why).toMatch(/synthetic/)
    expect(after.lines.find((l) => l.currency === 'CNH')!.held).toBe(String(1_000_000n - 500_642n + 499_900n)) // cash left plus the holding at the bid
    expect(after.leftOut).toMatch(/CNH/)
  })
  it('the worst case counts them as zero and says so; statements say they are not included', async () => {
    const { wcBefore, wcAfter } = await buy('HKD')
    expect(wcBefore.parts.some((p) => /China and Hong Kong shares/.test(p.label))).toBe(false)
    const part = wcAfter.parts.find((p) => /China and Hong Kong shares/.test(p.label))!
    expect(part.amount).toBe(0)
    expect(part.label).toMatch(/not counted toward your floor/)
    expect(wcAfter.holdingsValue).toBe(wcBefore.holdingsValue) // nothing of them in the holdings value
    expect(wcAfter.gHat).toBeLessThan(wcBefore.gHat) // the money spent left the counted cash; the shares add nothing
    expect(CNHK_NOT_IN_STATEMENT).toMatch(/are not in this statement/)
  })
})
