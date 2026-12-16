/**
 * Returns for Indian shares and ETFs (R15): the same module as the US ones (computeReturns), fed the rupee desks' fills. The figures are
 * worked out here by hand from the fills the books hold: FIFO lots, cost with every charge, realised and unrealised, and the yearly rate
 * withheld under a year.
 */
import { ownerOrder } from './us-test-helpers.ts'
import { describe, expect, it } from 'vitest'
import { createAction, stepAllActions } from './execute.ts'
import { securityReturnsView } from './us-returns-data.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import type { OrderParams } from './types.ts'

const ETF = 'xchg:NIFTYBEES'
const px = (k: Kit, bid: string, ask: string): void => { k.quote(ETF, 'bid', bid); k.quote(ETF, 'ask', ask) }
function order(k: Kit, eid: string, p: Partial<OrderParams> & { side: 'buy' | 'sell' }) {
  const params = { type: 'market', purpose: 'manual', instrumentId: ETF, ...p } as OrderParams
  return ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-exchange', economicId: eid, params })
}
const fills = (k: Kit) => k.db.all<{ side: string; qty: string; amount: string; fee: string; tax: string }>(`SELECT side, CAST(qty AS TEXT) qty, CAST(amount AS TEXT) amount, CAST(fee AS TEXT) fee, CAST(tax AS TEXT) tax FROM pv_fills WHERE user_id = ? ORDER BY ts, rowid`, k.userId)

describe('the same returns for an Indian ETF', () => {
  it('FIFO lots, cost with charges, realised and unrealised, by hand from the fills; the yearly rate is withheld under a year', async () => {
    const k = makeKit(); px(k, '99.95', '100.05')
    order(k, 'a', { side: 'buy', amount: '1000000' }); await settle(k, 4)
    k.clock.advance(60_000); px(k, '109.95', '110.05')
    order(k, 'b', { side: 'buy', amount: '1100000' }); await settle(k, 4)
    k.clock.advance(60_000); px(k, '119.95', '120.05')
    const [f1, f2] = fills(k)
    expect(f1!.side).toBe('buy'); expect(f2!.side).toBe('buy')
    const sellQty = BigInt(f1!.qty) // the whole first lot
    order(k, 'c', { side: 'sell', qty: String(sellQty) }); await settle(k, 4)
    const [, , f3] = fills(k)
    const lot1 = BigInt(f1!.amount) + BigInt(f1!.fee) + BigInt(f1!.tax)
    const lot2 = BigInt(f2!.amount) + BigInt(f2!.fee) + BigInt(f2!.tax)
    const net = BigInt(f3!.amount) - BigInt(f3!.fee) - BigInt(f3!.tax)
    // FIFO: the sale of exactly lot 1's shares consumes lot 1 whole; realised = proceeds less charges less lot 1's cost
    const v = securityReturnsView(k.db, k.market, k.userId, k.clock.now()) as { currency: string; holdings: Record<string, any>[] }
    const h = v.holdings[0]!
    expect(v.currency).toBe('INR')
    expect(h.realisedUsd).toBe(String(net - lot1))
    expect(h.costUsd).toBe(String(lot2)) // what the units still held cost, charges included
    const qtyLeft = BigInt(f2!.qty)
    const value = (qtyLeft * 11_995n) / 1n // 119.95 rupees = 11,995 paise a unit
    expect(h.valueUsd).toBe(String(value)); expect(h.unrealisedUsd).toBe(String(value - lot2))
    expect(h.totalReturnUsd).toBe(String(net - lot1 + value - lot2))
    expect(h.boughtUsd).toBe(String(lot1 + lot2))
    expect(h.annual.rate).toBeNull(); expect(h.annual.text).toMatch(/held 0 days/)
    expect(h.inr).toBeNull() // no foreign currency: there is no rupee split
    void stepAllActions
  })
})
