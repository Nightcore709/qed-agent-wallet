/** US returns from the real books: a conversion, a buy, a part sale, through the paper desk and the FX desk. */
import { confirmPrepared } from './us-test-helpers.ts'
import { describe, expect, it } from 'vitest'
import { confirmApproval } from './approvals.ts'
import { createAction, getAction } from './execute.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import type { OrderParams } from './types.ts'
import { dollarPool, priceLabel, usFills, usReturnsView } from './us-returns-data.ts'
import { balance } from './ledger.ts'
import { approveWithPasskey } from './test-passkey.ts'

const SPY = 'xus:SPY'
const WED_11_NY = Date.parse('2026-11-18T16:00:00Z')
const px = (k: Kit): void => { for (const [type, price] of [['bid', '500.00'], ['ask', '500.05']] as const) k.market.update({ instrumentId: SPY, type, price, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' }) }
// R17 (P8): signed knowingly that, counting the example household's ₹1,20,000 of instalments due after the next 30 days, the purchase goes below its floor (the sheet now asks it of a US purchase this size); the first floor check and every other check are as they were
const order = (k: Kit, eid: string, p: Partial<OrderParams> & { side: 'buy' | 'sell' }) =>
  k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-us-exchange', economicId: eid, params: { type: 'market', currency: 'USD', purpose: 'manual', instrumentId: SPY, ...p } as OrderParams }, { acknowledged: { belowFloorWithLaterDues: true } })

describe('price labels', () => {
  const fresh = { stale: false }
  it('only a fresh price values a holding; a stale, missing or held one is unavailable now', () => {
    expect(priceLabel({ price: '1', provider: 'finnhub', fresh })).toEqual({ label: 'Live', usable: true })
    expect(priceLabel({ price: '1', provider: 'synthetic-markets', fresh })).toEqual({ label: 'Synthetic', usable: true })
    expect(priceLabel({ price: '1', provider: 'finnhub', fresh: { stale: true } })).toEqual({ label: 'Stale', usable: false })
    expect(priceLabel({ price: null, provider: null, fresh })).toEqual({ label: 'Unavailable', usable: false })
    expect(priceLabel({ price: '1', provider: 'finnhub', fresh }, true)).toEqual({ label: 'Unavailable', usable: false })
  })
})

describe('usReturnsView from the books', () => {
  it('prices the dollars by the rupees the FX desk took, then buys and sells part: figures match the fills, and the rupee split adds up', async () => {
    const k = makeKit({ start: WED_11_NY }); px(k)
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '2000.00', fixed: 'buy' })
    confirmPrepared(k, q); convertApproved(k.ctx, k.userId, q.approvalId)
    const pool = dollarPool(k.db, k.userId)
    expect(pool).toHaveLength(1); expect(pool[0]!.kind).toBe('in')
    const buy = order(k, 'b1', { side: 'buy', amount: '120000' }); await settle(k, 4)
    expect(getAction(k.db, buy.id)!.state).toBe('done')
    const held = balance(k.db, k.userId, `pos:${SPY}`)
    const sell = order(k, 's1', { side: 'sell', qty: '1' }); await settle(k, 4)
    expect(getAction(k.db, sell.id)!.state).not.toBe('failed')
    const fills = usFills(k.db, k.userId)
    expect(fills.map((f) => f.side)).toEqual(['buy', 'sell'])
    const v = usReturnsView(k.db, k.market, k.userId, k.clock.now())
    const h = (v.holdings as { instrumentId: string; qty: string; costUsd: string; realisedUsd: string; feesUsd: string; inr: { costInr: string; securityInr: string; fxInr: string; gainInr: string } | null; annual: { rate: number | null; text: string } }[])[0]!
    const b = fills[0]!, s = fills[1]!
    expect(BigInt(h.qty)).toBe(held - 1n)
    const lotCost = b.amountCents + b.feeCents
    expect(BigInt(h.feesUsd)).toBe(b.feeCents + s.feeCents)
    expect(BigInt(h.realisedUsd) - BigInt(h.costUsd)).toBe(s.amountCents - s.feeCents - lotCost)
    expect(h.inr).not.toBeNull()
    expect(BigInt(h.inr!.securityInr) + BigInt(h.inr!.fxInr)).toBe(BigInt(h.inr!.gainInr))
    expect(h.annual.rate).toBeNull(); expect(h.annual.text).toMatch(/^Annualised: not shown, held 0 days \(needs a full year\)$/)
    expect(v.noEvents).toMatch(/No dividends or splits recorded for your holding period/); expect(v.practice).toMatch(/not brokerage holdings, remittances or taxable events/)
    const pf = v.portfolio as { sharesUsd: string; cashUsd: string; inTransitUsd: string; totalUsd: string; inr: { valueInr: string; rate: string } }
    expect(BigInt(pf.cashUsd)).toBe(balance(k.db, k.userId, 'bank:USD')); expect(BigInt(pf.inTransitUsd)).toBe(balance(k.db, k.userId, 'recv:USD'))
    expect(BigInt(pf.totalUsd)).toBe(BigInt(pf.sharesUsd) + BigInt(pf.cashUsd) + BigInt(pf.inTransitUsd)); expect(pf.inr.rate).toBe('93.3558')
    expect(v.prices[SPY]).toEqual({ label: 'Synthetic', usable: true })
    expect(v.rateNow!.text).toBe('93.3558'); expect(v.rateNow!.source).toMatch(/FBIL/)
  })
  it('a stale price, or a name held for checking, leaves the value, the total and the rupee figure "not available now"', async () => {
    const k = makeKit({ start: WED_11_NY }); px(k)
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '2000.00', fixed: 'buy' })
    confirmPrepared(k, q); convertApproved(k.ctx, k.userId, q.approvalId)
    order(k, 'b1', { side: 'buy', amount: '120000' }); await settle(k, 4)
    const held = usReturnsView(k.db, k.market, k.userId, k.clock.now(), [], new Set([SPY]))
    expect(held.prices[SPY]!.label).toBe('Unavailable')
    expect((held.holdings[0] as { valueUsd: string | null; unrealisedUsd: string | null }).valueUsd).toBeNull()
    const pf = held.portfolio as { totalUsd: string | null; cashUsd: string; inr: unknown }
    expect(pf.totalUsd).toBeNull(); expect(pf.inr).toBeNull(); expect(BigInt(pf.cashUsd)).toBeGreaterThan(0n)
    k.clock.set(k.clock.now() + 3_600_000) // an hour on, with no new price: stale
    expect(usReturnsView(k.db, k.market, k.userId, k.clock.now()).prices[SPY]).toEqual({ label: 'Stale', usable: false })
  })
  it('a household with no US fills has nothing to report', () => {
    const k = makeKit({ start: WED_11_NY })
    const v = usReturnsView(k.db, k.market, k.userId, k.clock.now())
    expect(v.any).toBe(false); expect(v.holdings).toEqual([])
  })
})
