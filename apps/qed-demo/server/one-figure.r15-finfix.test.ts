/**
 * R15-FA-27: one figure for an order at placement, in the capacity line and at its fills. The inequality stated beside buyAtRisk
 * (server/valuation.ts) as a property over random orders, prices and part sizes, each part made by the desk's own arithmetic:
 *   estimate at placement (and so in the capacity line, which asks the same decide()) >= what the gate counts at a part, for the same
 *   order at the same prices: the part's own figures plus the estimate for the rest of THIS order.
 * Indian exchange and government-securities desk: parts of at most the desk's part size, bought at the ask, valued at the bid, charged
 * as the desk charges them (securityCostsFor, on the order's cumulative value). What the order has been charged never exceeds its terms
 * and equals one fill of the cumulative value: that is why the gate (policy.ts fillBlocker) needs no sentence for an overcharge.
 * US desk: the dollars are counted whole at placement and at the gate. Crypto: a market buy walked through a random book by the venue's
 * own matchBook and fitBudget. SYNTHETIC.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { istInstant } from './core.ts'
import { IN_PART_FILL_PAISE, securityCosts, securityCostsFor } from './securities.ts'
import { makeKit, type Kit } from './testkit.ts'
import { countedUsd } from './us-money.ts'
import { buyAtRisk } from './valuation.ts'
import { fitBudget, matchBook } from './venues.ts'
import { floorToStep, fraction, notional, parsePrice, quantityFor } from '../shared/fixed.ts'

const px = (k: Kit, id: string, bid: bigint, ask: bigint): void => { for (const [type, v] of [['bid', bid], ['ask', ask]] as const) k.market.update({ instrumentId: id, type, price: (Number(v) / 100).toFixed(2), sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' }) }

describe('R15-FA-27: placement never counts less than the gate will, for the same order at the same prices', () => {
  for (const [desk, id] of [['the Indian exchange', 'xchg:NIFTYBEES'], ['the government-securities desk', 'gsec:TB91']] as const) {
    it(`${desk}: over random orders, prices and part sizes`, () => {
      const k = makeKit({ start: istInstant('2026-11-18', '10:30') })
      const inst = k.inst(id), step = BigInt(inst.meta.qtyStep ?? '1')
      let checked = 0
      fc.assert(fc.property(fc.bigInt({ min: 10_000n, max: 80_000_000n }), fc.integer({ min: 5_000, max: 30_000 }), fc.integer({ min: 0, max: 60 }), fc.array(fc.double({ min: 0.05, max: 1, noNaN: true }), { minLength: 1, maxLength: 4 }), (size, askPaise, spreadPaise, fractions) => {
        const ask = BigInt(askPaise), bid = BigInt(Math.max(1, askPaise - spreadPaise))
        px(k, id, bid, ask)
        const askP = parsePrice((Number(ask) / 100).toFixed(2)), bidP = parsePrice((Number(bid) / 100).toFixed(2))
        const placement = buyAtRisk(k.db, k.market, inst, size).atRisk
        // the desk's parts: each at most the part size, a whole number of lots, all-in within what is left
        let left = size, charged = 0n, counted = 0n, parts = 0, prior = 0n
        for (const f of fractions) {
          const maxQty = floorToStep(quantityFor(IN_PART_FILL_PAISE < left ? IN_PART_FILL_PAISE : left, inst.quoteScale, askP, inst.baseScale, 'down'), step)
          let qty = floorToStep(BigInt(Math.floor(Number(maxQty) * f)), step)
          let gross = notional(qty, inst.baseScale, askP, inst.quoteScale, 'up')
          while (qty > 0n) { const c = securityCostsFor(k.db, inst, 'buy', prior, gross, false); if (gross + c.fee + c.tax <= left) break; qty -= step; gross = notional(qty, inst.baseScale, askP, inst.quoteScale, 'up') }
          if (qty <= 0n) break
          const c = securityCostsFor(k.db, inst, 'buy', prior, gross, false)
          charged += c.fee + c.tax; parts++; prior += gross
          left -= gross + c.fee + c.tax
          counted += buyAtRisk(k.db, k.market, inst, 0n, { gross, charges: c.fee + c.tax, valueAtBid: notional(qty, inst.baseScale, bidP, inst.quoteScale, 'down') }).atRisk
          const terms = buyAtRisk(k.db, null, inst, size).charges
          const once = securityCosts(k.db, inst, 'buy', prior)
          if (charged !== once.fee + once.tax) throw new Error(`size ${size}: ${parts} parts charged ${charged}, one fill of ${prior} would be ${once.fee + once.tax}`)
          if (charged > terms) throw new Error(`size ${size}: charged ${charged} > the order's terms ${terms}`)
          const gate = counted + (left > 0n ? buyAtRisk(k.db, k.market, inst, left, undefined, { size, charged, parts }).atRisk : 0n)
          checked++
          if (placement < gate) throw new Error(`size ${size}, bid ${bid}, ask ${ask}: placement ${placement} < gate ${gate}`)
        }
        return true
      }), { numRuns: 300, seed: 20261128 })
      expect(checked).toBeGreaterThan(100)
    })
  }
  it('the US desk: the dollars are counted whole, and a part plus the rest is never more than the whole', () => {
    const k = makeKit({ start: Date.parse('2026-11-18T16:00:00Z') })
    fc.assert(fc.property(fc.bigInt({ min: 100n, max: 10_000_000n }), fc.double({ min: 0.01, max: 0.99, noNaN: true }), (cents, f) => {
      const part = BigInt(Math.floor(Number(cents) * f)), now = k.clock.now()
      return countedUsd(k.market, now, cents, 'INR').counted >= countedUsd(k.market, now, part, 'INR').counted + countedUsd(k.market, now, cents - part, 'INR').counted
    }), { numRuns: 500, seed: 20261128 })
  })
  it('crypto: a market buy walked through a random book by the venue\'s own arithmetic counts no more at its fill than at placement', () => {
    const k = makeKit({ start: istInstant('2026-11-18', '10:30') })
    const BTC = 'coindcx:BTCINR', inst = k.inst(BTC)
    const r = k.venues.crypto.rules(inst)
    let checked = 0
    fc.assert(fc.property(fc.array(fc.record({ up: fc.integer({ min: 0, max: 2_000 }), qty: fc.integer({ min: 1, max: 500 }) }), { minLength: 1, maxLength: 6 }), fc.bigInt({ min: 50_000n, max: 20_000_000n }), (lv, size) => {
      let p = 6_500_000_00
      const asks = lv.map((l) => { p += l.up * 100; return [(p / 100).toFixed(2), (l.qty / 10_000).toFixed(4)] as [string, string] })
      k.book(BTC, [['6499500.00', '1']], asks)
      const placement = buyAtRisk(k.db, k.market, inst, size)
      if (placement.short) return true // refused at the sheet: nothing to fill
      const consideration = (size * 10n ** 12n) / (10n ** 12n + BigInt(Math.round(Number(r.feeRate) * 1e12)))
      const m = fitBudget(matchBook('buy', asks.map(([price, qty]) => ({ price, qty })), { amount: consideration }, null, inst.baseScale, inst.quoteScale, r.step), size, r.feeRate, r.step, inst.baseScale, inst.quoteScale)
      if (!m.pieces.length) return true
      const fees = m.pieces.reduce((t, x) => t + fraction(x.amount, r.feeRate, 'up'), 0n)
      const gate = buyAtRisk(k.db, k.market, inst, 0n, { gross: m.filledAmount, charges: fees, valueAtBid: notional(m.filledQty, inst.baseScale, parsePrice('6499500.00'), inst.quoteScale, 'down') }).atRisk
      checked++
      if (placement.atRisk < gate) throw new Error(`size ${size}: placement ${placement.atRisk} < gate ${gate}; book ${JSON.stringify(asks)}`)
      return true
    }), { numRuns: 300, seed: 20261128 })
    expect(checked).toBeGreaterThan(100)
  })
})

// Restated by the lead at the merge of claude/r15-orders (28 Nov 2026): this case was written while each part of an order paid its own
// brokerage (FA-22), and asserted that the gate then stopped the order and named the overcharge. With charges worked on the order's
// cumulative value (securities.ts securityCostsFor) the parts pay what one fill of the whole would, so the same order now fills to the
// end. The set-up is unchanged; the assertions are the new truth.
describe('with charges on the order\'s cumulative value (FA-22 fixed), the parts cost what the order\'s terms say', () => {
  it('a resting buy at the capacity edge, filled in small parts, fills to the end, pays what one fill of the whole would, and is never told it was charged more than estimated', async () => {
    const { maxOrder } = await import('./capacity.ts')
    const { getAction, stepAllActions } = await import('./execute.ts')
    const ETF = 'xchg:NIFTYBEES'
    const k = makeKit({ start: istInstant('2026-11-18', '10:30'), profile: { spending: 0 } })
    const q = () => { k.quote(ETF, 'bid', '94.95'); k.quote(ETF, 'ask', '95.00') }
    q()
    k.venues.exchange!.partFillPaise = 1_000_000n // parts of ₹10,000: each pays its own brokerage of ₹3, against ₹20 for the order
    const c = BigInt((await maxOrder(k.ctx, k.userId, ETF, 'buy', k.clock.now())).max)
    const a = k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(ETF).venue, economicId: 'fa22', params: { type: 'limit', purpose: 'manual', instrumentId: ETF, side: 'buy', amount: String(c), limitPrice: '95.00', validity: { kind: 'gtc' } } as never })
    for (let i = 0; i < 80; i++) { q(); await stepAllActions(k.ctx); await k.venues.exchange!.tick(); await stepAllActions(k.ctx); k.clock.advance(1000) }
    const note = String(k.db.get<{ m: string }>("SELECT meta_json m FROM pv_orders WHERE client_ref = 'fa22'")!.m)
    const parts = k.db.get<{ n: number }>("SELECT COUNT(*) n FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = 'fa22'")!.n
    expect(parts).toBeGreaterThan(1)
    expect(getAction(k.db, a.id)!.state, note.slice(0, 300)).toBe('done') // every part passed the gate: the order filled to the end
    expect(note).not.toMatch(/more than estimated/)
    const { securityCosts } = await import('./securities.ts')
    const fills = k.db.all<{ amount: number; fee: number; tax: number }>("SELECT f.amount, f.fee, f.tax FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = 'fa22'")
    const gross = fills.reduce((t, f) => t + BigInt(f.amount), 0n), paid = fills.reduce((t, f) => t + BigInt(f.fee) + BigInt(f.tax), 0n)
    const whole = securityCosts(k.db, k.inst(ETF), 'buy', gross)
    expect(paid, `${parts} parts of ${gross} paise in all`).toBe(whole.fee + whole.tax)
  }, 300_000)
})
