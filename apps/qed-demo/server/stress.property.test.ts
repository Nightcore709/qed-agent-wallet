/**
 * Property tests for the household stress test (design rule 6): over random households and shocks, the totals add up; a scenario with
 * zero shocks changes nothing; a larger fall never gives a smaller loss; shocking a class nobody holds changes nothing; currency shocks
 * move only foreign-denominated values; nothing is stored. Seeds are fast-check's; a failure prints its seed and the counterexample.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { applyScenario, type Basis, CLASSES, type Position, type ScenarioDef, type Shocks } from './stress-model.ts'
import { stressView } from './stress.ts'
import { type Kit } from './testkit.ts'
import { hold, mixed } from './stress-fixtures.ts'
import { makeKit } from './testkit.ts'
import { lossOf, PPM } from '../shared/shock.ts'
import type { StressClassId } from '../shared/stressTypes.ts'

const SEED = 20261128
const HELD: StressClassId[] = ['cash', 'owed', 'shares-in', 'shares-us', 'gold', 'crypto', 'stablecoin', 'bonds', 'short-debt', 'hedged-equity', 'foreign-cash']
const position = fc.record({
  classId: fc.constantFrom(...HELD), value: fc.integer({ min: 0, max: 5_000_000_000 }), limit: fc.double({ min: 0, max: 1, noNaN: true }),
  us: fc.boolean(), duration: fc.double({ min: 0, max: 12, noNaN: true }), cannot: fc.boolean(),
}).map((r): Position => ({
  id: 'p', label: 'P', classId: r.classId, value: r.cannot ? null : (r.classId === 'owed' ? -r.value : r.value), ...(r.cannot ? { cannot: 'no price' } : {}),
  durationYears: r.duration, limitFall: r.classId === 'cash' || r.classId === 'owed' || r.classId === 'foreign-cash' ? undefined : r.limit,
  ...(r.classId === 'cash' || r.classId === 'owed' || r.classId === 'foreign-cash' ? {} : { worstMode: r.us ? 'none' as const : 'limit' as const }),
}))
const households = fc.array(position, { minLength: 0, maxLength: 14 }).map((ps) => ps.map((p, i) => ({ ...p, id: `p${i}`, label: `P${i}` })))
const basis = (ps: readonly Position[]): Basis => {
  const worstHold = ps.reduce((s, p) => s + (p.worstMode === 'limit' && p.value !== null ? p.value - Math.trunc(p.value * Math.round(p.limitFall! * 1e6) / 1e6) : 0), 0)
  const foreign = 1_000_000
  return { floor: 5_000_000, gHat: 7_000_000 + worstHold + foreign, holdingsWorst: worstHold, foreignWorst: foreign, valid: true, invalidReasons: [], foreignWorstAt: (fx) => (BigInt(foreign) * (PPM + fx)) / PPM, liquidity: { free: 1, need: 2, short: 0 }, due30: 3, bank: 4 }
}
const def = (shocks: Shocks): ScenarioDef => ({ id: 't', name: 't', kind: 'named', shocks, says: [] })
const frac = fc.double({ min: -1, max: 1, noNaN: true })
const run = (ps: readonly Position[], s: Shocks) => applyScenario(ps, def(s), basis(ps))
const keys = ['shares-in', 'shares-us', 'gold', 'crypto', 'debt'] as const

describe('the household stress test: properties', () => {
  it('lines, classes and the total add up exactly', () => {
    fc.assert(fc.property(households, fc.record({ a: frac, b: frac, c: frac, d: frac, e: frac, r: fc.double({ min: -3, max: 6, noNaN: true }), fx: frac }), (ps, x) => {
      const s = run(ps, { price: { 'shares-in': x.a, 'shares-us': x.b, gold: x.c, crypto: x.d, debt: x.e }, ratesUpPoints: x.r, fx: x.fx })
      expect(s.lines.reduce((a, l) => a + (l.loss ?? 0), 0)).toBe(s.loss)
      expect(s.byClass.reduce((a, c) => a + c.loss, 0)).toBe(s.loss)
      expect(s.after).toBe(s.before - s.loss)
      expect(s.lines.reduce((a, l) => a + (l.after ?? 0), 0)).toBe(s.after)
      expect(s.before).toBe(ps.reduce((a, p) => a + (p.value ?? 0), 0))
    }), { seed: SEED, numRuns: 300 })
  })
  it('a scenario with zero shocks changes nothing, the worst case included', () => {
    fc.assert(fc.property(households, (ps) => {
      const s = run(ps, { price: { 'shares-in': 0, gold: 0 }, ratesUpPoints: 0, fx: 0 })
      expect(s.loss).toBe(0); expect(s.after).toBe(s.before)
      expect(s.worst.after).toBe(s.worst.before); expect(s.lines.every((l) => l.loss === 0 || l.loss === null)).toBe(true)
    }), { seed: SEED, numRuns: 200 })
  })
  it('a larger fall never gives a smaller loss (per line, in total, and a lower worst case), for every price class and for rates', () => {
    fc.assert(fc.property(households, fc.constantFrom(...keys), fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), (ps, key, a, b) => {
      const [small, big] = a <= b ? [a, b] : [b, a]
      const s1 = run(ps, { price: { [key]: -small } }), s2 = run(ps, { price: { [key]: -big } })
      expect(s2.loss).toBeGreaterThanOrEqual(s1.loss)
      s1.lines.forEach((l, i) => { if (l.loss !== null) expect(s2.lines[i]!.loss!).toBeGreaterThanOrEqual(l.loss) })
      expect(s2.worst.after).toBeLessThanOrEqual(s1.worst.after)
    }), { seed: SEED, numRuns: 300 })
    fc.assert(fc.property(households, fc.double({ min: 0, max: 4, noNaN: true }), fc.double({ min: 0, max: 4, noNaN: true }), (ps, a, b) => {
      const [small, big] = a <= b ? [a, b] : [b, a]
      expect(run(ps, { price: {}, ratesUpPoints: big }).loss).toBeGreaterThanOrEqual(run(ps, { price: {}, ratesUpPoints: small }).loss)
      expect(run(ps, { price: {}, fx: -small }).loss).toBeLessThanOrEqual(run(ps, { price: {}, fx: -big }).loss)
    }), { seed: SEED, numRuns: 200 })
  })
  it('shocking a class nobody holds changes nothing', () => {
    fc.assert(fc.property(households, fc.constantFrom(...keys), frac, (ps, key, x) => {
      const without = ps.filter((p) => CLASSES[p.classId].priceKey !== key)
      const s = run(without, { price: { [key]: x } })
      expect(s.loss).toBe(0); expect(s.worst.after).toBe(s.worst.before)
    }), { seed: SEED, numRuns: 300 })
  })
  it('currency shocks move only foreign-denominated values', () => {
    fc.assert(fc.property(households, frac, (ps, x) => {
      const s = run(ps, { price: {}, fx: x })
      s.lines.forEach((l, i) => { if (CLASSES[ps[i]!.classId].fxCurrency === null) expect(l.loss ?? 0).toBe(0) })
    }), { seed: SEED, numRuns: 300 })
  })
  it('the arithmetic: a fall of a given size on a value is the truncated product, and a gain truncates toward zero', () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 9_000_000_000 }), fc.integer({ min: -1_000_000, max: 1_000_000 }), (v, c) => {
      expect(lossOf(BigInt(v), [BigInt(c)])).toBe((BigInt(v) * BigInt(-c)) / 1_000_000n)
    }), { seed: SEED, numRuns: 500 })
  })
  it('on a real household nothing is stored, and the start equals the net position, for random holdings', () => {
    const picks: [string, bigint, string][] = [['amfi:120716', 300_000n, '250.0000'], ['amfi:119788', 800_000n, '30.0000'], ['amfi:118701', 5_000n, '6000.0000'], ['xchg:TCS', 7n, '3000.00'], ['xchg:GOLDBEES', 90n, '100.00'], ['gsec:TB91', 400n, '98.70'], ['xus:QQQ', 2n, '450.00'], ['coindcx:ETHINR', 3_000_000n, '250000']]
    fc.assert(fc.property(fc.subarray(picks, { minLength: 0 }), fc.boolean(), (chosen, usd) => {
      const k: Kit = makeKit({ start: Date.parse('2026-11-25T05:00:00Z') })
      for (const [id, q, p] of chosen) hold(k, id, q, p)
      if (usd) mixed() // a second household in its own database: nothing shared
      const dump = () => JSON.stringify(k.db.all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).map((t) => k.db.all(`SELECT * FROM "${t.name}"`)), (_, v) => (typeof v === 'bigint' ? v.toString() : v))
      const before = dump()
      const v = stressView(k.ctx, k.userId, k.clock.now(), { 'shares-in': -10 })
      expect(dump()).toBe(before)
      for (const s of v.scenarios) { expect(s.before).toBe(v.before); expect(s.lines.reduce((a, l) => a + (l.loss ?? 0), 0)).toBe(s.loss) }
    }), { seed: SEED, numRuns: 12 })
  })
})
