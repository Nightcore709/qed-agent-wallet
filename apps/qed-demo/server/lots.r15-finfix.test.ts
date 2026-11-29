/**
 * R15-FA-08: a lot's cost is conserved across partial sales (ledger.ts consumeLots, openCost). The reviewer's failing
 * case is in performance.r15-review.test.ts; this is the property over random lots and slice sequences: at every point,
 * the cost of what was sold plus the cost of what is still open is exactly what the lots cost, to the minor unit, and a
 * lot sold to the end has allocated all of its cost. SYNTHETIC inputs only.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { consumeLots, openCost, openLot } from './ledger.ts'
import { makeKit } from './testkit.ts'

const INST = 'amfi:120716'

describe('R15-FA-08: a lot\'s cost is conserved across partial sales', () => {
  it('property: over random lots and sales, realised cost plus open cost is the lots\' cost, and a lot sold out allocates all of it', () => {
    const lot = fc.record({ qty: fc.bigInt({ min: 1n, max: 1_000n }), cost: fc.bigInt({ min: 0n, max: 10_000_000n }) })
    fc.assert(fc.property(fc.array(lot, { minLength: 1, maxLength: 4 }), fc.array(fc.bigInt({ min: 1n, max: 400n }), { minLength: 1, maxLength: 30 }), (lots, sales) => {
      const k = makeKit()
      lots.forEach((l, i) => openLot(k.db, k.userId, INST, l.qty, l.cost, 1 + i, `e${i}`))
      const total = lots.reduce((s, l) => s + l.cost, 0n)
      let held = lots.reduce((s, l) => s + l.qty, 0n), sold = 0n
      for (const [i, want] of sales.entries()) {
        const q = want < held ? want : held
        if (q <= 0n) break
        sold += consumeLots(k.db, k.userId, INST, q, 0n, 100 + i, `s${i}`)
        held -= q
        expect(sold + openCost(k.db, k.userId, INST).cost).toBe(total)
      }
      if (held > 0n) sold += consumeLots(k.db, k.userId, INST, held, 0n, 999, 'last')
      expect(sold).toBe(total)
      expect(openCost(k.db, k.userId, INST)).toEqual({ qty: 0n, cost: 0n })
    }), { numRuns: 300, seed: 20261128 })
  })
  it('each slice is within one minor unit of its exact share of the lot\'s cost', () => {
    const k = makeKit()
    openLot(k.db, k.userId, INST, 7n, 1_000n, 1, 'e')
    const slices = [2n, 1n, 3n, 1n].map((q, i) => ({ q, c: consumeLots(k.db, k.userId, INST, q, 0n, 2 + i, `s${i}`) }))
    for (const { q, c } of slices) { const exact = 1_000 * Number(q) / 7; expect(Math.abs(Number(c) - exact)).toBeLessThan(1) }
    expect(slices.reduce((s, x) => s + x.c, 0n)).toBe(1_000n)
  })
})
