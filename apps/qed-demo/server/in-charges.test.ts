/**
 * What an order costs filled in parts (R15-FA-22). Every line is charged on the order's cumulative value less what earlier fills paid, so an
 * order costs what one fill of the whole would, to the paisa, whatever the split. The depository charge is "per security per day": once for the
 * first sale of a security on an India day, whichever order it is in; a sale on the next day pays it again.
 */
import { describe, expect, it } from 'vitest'
import { istInstant } from './core.ts'
import { securityCosts, securityCostsFor } from './securities.ts'
import { makeKit } from './testkit.ts'

const rng = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32)
describe('a split order costs what one fill of the whole costs', () => {
  for (const [id, label] of [['xchg:NIFTYBEES', 'ETF'], ['xchg:RELIANCE', 'share'], ['xchg:GOLDBEES', 'gold ETF'], ['gsec:TB91', 'bill'], ['gsec:GS2036', 'bond']] as const) {
    for (const side of ['buy', 'sell'] as const) {
      it(`${label}, ${side}: 200 random splits total the one-fill figure line by line, never negative`, () => {
        const k = makeKit(); const inst = k.inst(id); const r = rng(id.length * 31 + (side === 'buy' ? 1 : 2))
        for (let n = 0; n < 200; n++) {
          const total = BigInt(10_000 + Math.floor(r() * 30_000_000))
          const parts = 1 + Math.floor(r() * 6); const cuts = [0n, ...Array.from({ length: parts - 1 }, () => BigInt(Math.floor(r() * Number(total)))).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), total]
          let prior = 0n; const sum = new Map<string, bigint>(); let fee = 0n, tax = 0n
          for (let i = 1; i < cuts.length; i++) {
            const g = cuts[i]! - cuts[i - 1]!; if (g <= 0n) continue
            const c = securityCostsFor(k.db, inst, side, prior, g, side === 'sell' && prior === 0n)
            for (const p of c.parts) { expect(p.amount).toBeGreaterThan(0n); sum.set(p.label, (sum.get(p.label) ?? 0n) + p.amount) }
            fee += c.fee; tax += c.tax; prior += g
          }
          const one = securityCosts(k.db, inst, side, total)
          expect(fee, `${total} in ${parts} parts`).toBe(one.fee); expect(tax).toBe(one.tax)
          for (const p of one.parts) expect(sum.get(p.label) ?? 0n).toBe(p.amount)
        }
      })
    }
  }
  it('the brokerage cap holds for the order: Rs 1,50,000 in four parts pays at most Rs 20 plus its GST, as the one-order figure does', () => {
    const k = makeKit(); const inst = k.inst('xchg:NIFTYBEES')
    let prior = 0n, brokerage = 0n
    for (const g of [5_000_000n, 5_000_000n, 5_000_000n, 0n].map((x, i) => (i === 3 ? 0n : x))) { if (g <= 0n) continue; brokerage += securityCostsFor(k.db, inst, 'sell', prior, g, prior === 0n).parts.find((p) => p.label === 'Brokerage')?.amount ?? 0n; prior += g }
    expect(brokerage).toBe(2000n)
  })
})

describe('the depository charge, per security per day', () => {
  const buyUnits = async (k: ReturnType<typeof makeKit>): Promise<void> => {
    k.venues.exchange!.submit({ clientRef: 'seed', userId: k.userId, instrumentId: 'xchg:NIFTYBEES', side: 'buy', type: 'market', amount: 30_000_000n }); await k.venues.exchange!.tick()
  }
  it('an order whose parts fill on two days pays it on each day; two orders in one security on one day pay it once', async () => {
    const k = makeKit({ start: istInstant('2026-11-18', '10:30') })
    const px = (): void => { k.quote('xchg:NIFTYBEES', 'bid', '100.00'); k.quote('xchg:NIFTYBEES', 'ask', '100.05') }
    px(); await buyUnits(k)
    const desk = k.venues.exchange!; desk.partFillPaise = 1_000_000n // Rs 10,000 a pass
    // order A: one part today, the rest tomorrow
    desk.submit({ clientRef: 'A', userId: k.userId, instrumentId: 'xchg:NIFTYBEES', side: 'sell', type: 'limit', limitPrice: '100.00', qty: 400n }); await desk.tick()
    px(); k.clock.advance(1000); await desk.tick() // still today: a second part, no second depository charge
    const day1 = desk.get('A')!.fills.map((f) => f.fee)
    k.clock.set(istInstant('2026-11-19', '10:30')); px(); await desk.tick(); k.clock.advance(1000); px(); await desk.tick()
    const a = desk.get('A')!; expect(a.state).toBe('filled'); expect(a.fills.length).toBe(4)
    const oneFill = securityCosts(k.db, k.inst('xchg:NIFTYBEES'), 'sell', a.filledAmount).fee
    expect(a.fees).toBe(oneFill + 1534n) // the whole order's figure with one charge, plus the second day's
    expect(day1[0]! > day1[1]!).toBe(true) // the first part carried the day's charge, the second did not
    // two orders, one security, one day (the 19th): the first sale of the day paid it, so B pays none
    px(); desk.submit({ clientRef: 'B', userId: k.userId, instrumentId: 'xchg:NIFTYBEES', side: 'sell', type: 'limit', limitPrice: '100.00', qty: 50n }); k.clock.advance(1000); px(); await desk.tick()
    const b = desk.get('B')!; expect(b.state).toBe('filled')
    expect(b.fees).toBe(securityCosts(k.db, k.inst('xchg:NIFTYBEES'), 'sell', b.filledAmount).fee - 1534n)
  })
})
