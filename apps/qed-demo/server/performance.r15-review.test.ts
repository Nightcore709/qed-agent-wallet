/**
 * R15 FIN-A second pass: performance arithmetic (server/ledger.ts openLot and consumeLots, the cost basis; server/
 * performance.ts bridge, the why-it-changed lines). Same-model-family reviewer, not an external audit.
 *
 * Read from the code: the lot method is first in, first out (ledger.ts:180, stated in its comment; the owner-facing
 * statement was not checked); purchase charges (fee, stamp duty) are inside a lot's cost (execute.ts:377-388); a sale's
 * charges come off its proceeds; realised gain is proceeds - FIFO cost per lot slice (the realised table); unrealised is
 * value - open cost. Every expectation is from docs/research/qed-math-formal/r15-fin-a/derive.py (out2). A failing test is
 * a finding, kept failing. All inputs are SYNTHETIC.
 */
import { describe, expect, it } from 'vitest'
import { consumeLots, openLot } from './ledger.ts'
import { bridge, type Flow } from './performance.ts'
import { makeKit, type Kit } from './testkit.ts'
import { PRICE_SCALE } from '../shared/fixed.ts'

const INST = 'test:LOTS'
const realised = (k: Kit) => k.db.all<{ qty: string; proceeds: string; cost: string }>('SELECT CAST(qty AS TEXT) qty, CAST(proceeds AS TEXT) proceeds, CAST(cost AS TEXT) cost FROM realised WHERE user_id = ? AND instrument_id = ? ORDER BY rowid', k.userId, INST)
const sum = (xs: string[]) => xs.reduce((s, x) => s + BigInt(x), 0n)

describe('5. cost basis: FIFO over two lots bought at different prices, partly sold (derive.py fifo_*)', () => {
  it('3 units for ₹100.00 then 2 for ₹90.00; selling 4 for ₹200.00 net costs ₹145.00 (all of lot 1, half of lot 2) and realises ₹55.00', () => {
    const k = makeKit()
    openLot(k.db, k.userId, INST, 3n, 10_000n, 1, 'e1')
    openLot(k.db, k.userId, INST, 2n, 9_000n, 2, 'e2')
    expect(consumeLots(k.db, k.userId, INST, 4n, 20_000n, 3, 'e3')).toBe(14_500n)
    const r = realised(k)
    expect(sum(r.map((x) => x.proceeds))).toBe(20_000n)
    expect(sum(r.map((x) => x.proceeds)) - sum(r.map((x) => x.cost))).toBe(5_500n)
    const left = k.db.get<{ remaining: string }>('SELECT CAST(remaining AS TEXT) remaining FROM lots WHERE user_id = ? AND entry_id = ?', k.userId, 'e2')!
    expect(left.remaining).toBe('1')
  })
  it('FINDING R15-FA-08: a lot sold in slices allocates its whole cost: ₹1.00 over three single-unit sales is 100 paise, not 99 (FAILS today)', () => {
    const k = makeKit()
    openLot(k.db, k.userId, INST, 3n, 100n, 1, 'e1')
    const costs = [1, 2, 3].map((i) => consumeLots(k.db, k.userId, INST, 1n, 50n, 1 + i, `s${i}`))
    expect(costs.reduce((s, c) => s + c, 0n)).toBe(100n)
  })
})

describe('5. why it changed: money in less out, price movement and costs add up exactly (derive.py bridge_*)', () => {
  // whole units (base scale 0), paise (quote scale 2), prices at PRICE_SCALE
  const px = (rupees: number) => BigInt(rupees) * 10n ** BigInt(PRICE_SCALE)
  const flows: Flow[] = [
    { side: 'buy', qty: 10n, price: px(100), gross: 100_000n, fee: 100n, stamp: 0n, tax: 0n, cash: 100_100n },
    { side: 'sell', qty: 4n, price: px(120), gross: 48_000n, fee: 50n, stamp: 0n, tax: 0n, cash: 47_950n },
  ]
  it('buy 10 at ₹100 (+ ₹1 fee), sell 4 at ₹120 (- ₹0.50), now ₹110: change 66,000 = flows 52,150 + movement 14,000 - costs 150', () => {
    const b = bridge(flows, 6n, px(110), 0, 2)
    expect([b.change, b.flows, b.movement, b.costs]).toEqual([66_000n, 52_150n, 14_000n, 150n])
  })
  it('the gain, realised (FIFO, fees in cost) ₹79.10 plus unrealised ₹59.40, equals change less net flows, ₹138.50', () => {
    const b = bridge(flows, 6n, px(110), 0, 2)
    expect(b.change - b.flows).toBe(7_910n + 5_940n)
  })
  it('a sale of more units than were held does not reconcile, and is not shown', () => {
    expect(() => bridge([flows[0]!, { ...flows[1]!, qty: 11n }], 0n, px(110), 0, 2)).toThrow(/more units than were held/)
  })
})
