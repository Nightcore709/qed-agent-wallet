/**
 * R15 FIN-A review of money arithmetic: the paper FX desk's pricing (fx.ts priceConversion), the scheme count
 * (usdCents), the cross-currency total (pricedTotal), dated-rate use and direction (shared/instrument.ts convert), and the
 * money-weighted annual rate (performance.ts xirr). Same-model-family reviewer, not an external audit.
 *
 * Every expected figure comes from docs/research/qed-math-formal/r15-fin-a/derive.py (exact rationals; an independent
 * bisection on whole-day Actual/365 for XIRR) or from Microsoft's published XIRR example. ISO 4217 minor units: JPY 0,
 * USD 2, BHD 3. All inputs are SYNTHETIC.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { priceConversion, pricedTotal, usdCents, type CurrencyBalance } from './fx.ts'
import { xirr } from './performance.ts'
import { currencyInstrument, money } from '../shared/currency.ts'
import { convert, makeRate, ratio, type Rate } from '../shared/instrument.ts'

const T = Date.parse('2026-11-28T00:00:00Z')
const rate = (code: string, mid: string, o: Partial<{ observedAt: number; validUntil: number }> = {}): Rate => makeRate({ base: `iso4217:${code}`, quote: 'iso4217:INR', kind: 'reference', mid, source: 'test reference', label: 'fixture', observedAt: o.observedAt ?? T, validUntil: o.validUntil ?? T + 86_400_000 })
const bal = (code: string, minor: bigint): CurrencyBalance => ({ currency: code as CurrencyBalance['currency'], name: code, minorUnit: currencyInstrument(code).exponent, account: code, balance: money(code, minor), available: money(code, minor) })

describe('5. the paper FX desk: one rounding, against the owner, at the currency\'s minor unit (derive.py usd_*, jpy_*, bhd_*)', () => {
  it('USD at 83.5 and 50 bps: the owner buys USD 100.00 at 83.917500 for ₹8,391.75', () => {
    const p = priceConversion({ sell: 'INR', buy: 'USD', amount: 10_000n, fixed: 'buy', reference: { mid: ratio(167n, 2n) }, spreadBps: 50 })
    expect([p.micro, p.rate, p.sell, p.buy]).toEqual([83_917_500n, '83.917500', 839_175n, 10_000n])
  })
  it('the owner pays ₹10,000.00 for dollars: 11,916 cents, rounded down (the desk never pays out more than the money covers)', () => {
    const p = priceConversion({ sell: 'INR', buy: 'USD', amount: 1_000_000n, fixed: 'sell', reference: { mid: ratio(167n, 2n) }, spreadBps: 50 })
    expect([p.sell, p.buy]).toEqual([1_000_000n, 11_916n])
  })
  it('JPY (no minor unit) at 0.56: the owner sells JPY 1,000 at 0.557200 for ₹557.20', () => {
    const p = priceConversion({ sell: 'JPY', buy: 'INR', amount: 1_000n, fixed: 'sell', reference: { mid: ratio(14n, 25n) }, spreadBps: 50 })
    expect([p.micro, p.buy]).toEqual([557_200n, 55_720n])
  })
  it('BHD (three minor digits) at 221.5 and 75 bps: BHD 1.234 costs ₹275.39, rounded up from ₹275.3809825', () => {
    const p = priceConversion({ sell: 'INR', buy: 'BHD', amount: 1_234n, fixed: 'buy', reference: { mid: ratio(443n, 2n) }, spreadBps: 75 })
    expect([p.micro, p.sell]).toEqual([223_161_250n, 27_539n])
  })
  it('property: the stated rate is never better for the owner than mid x (1 +/- spread), and the money moved never favours the owner', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 10_000_000 }), fc.integer({ min: 1, max: 1_000 }), fc.integer({ min: 0, max: 200 }), fc.boolean(), fc.boolean(), fc.integer({ min: 1, max: 100_000_000 }), (n, dd, bps, buysForeign, fixForeign, amt) => {
      const mid = ratio(BigInt(n), BigInt(dd)), foreign = 'USD'
      const p = priceConversion({ sell: buysForeign ? 'INR' : foreign, buy: buysForeign ? foreign : 'INR', amount: BigInt(amt), fixed: fixForeign === buysForeign ? 'buy' : 'sell', reference: { mid }, spreadBps: bps })
      // exact: rate x 10^6 against mid x (10,000 +/- bps) / 10,000 x 10^6
      const lhs = p.micro * mid.d * 10_000n, rhs = mid.n * BigInt(10_000 + (buysForeign ? bps : -bps)) * 1_000_000n
      if (buysForeign ? lhs < rhs : lhs > rhs) return false
      // rupees x 10^6 x 100 (cents per dollar) against dollars x micro x 100 (paise per rupee): the owner never gets more than the stated rate gives
      const inr = buysForeign ? p.sell : p.buy, usd = buysForeign ? p.buy : p.sell
      return buysForeign ? inr * 1_000_000n >= usd * p.micro : inr * 1_000_000n <= usd * p.micro
    }), { numRuns: 2_000, seed: 20261128 })
  })
})

describe('5. currencies, dated rates and direction', () => {
  it('the scheme counts EUR 100.00 at EUR 90 and USD 83.5 as USD 107.79, rounded up from 107.784...', () => {
    expect(usdCents(money('EUR', 10_000n), new Map([['EUR', rate('EUR', '90')], ['USD', rate('USD', '83.5')]]), T)).toBe(10_779n)
  })
  it('a total across currencies is exact at each reference and rounded once: ₹100.00 + USD 1.00 at 83.5 + JPY 1 at 0.555 = ₹184.06 (184.055 half away from zero)', () => {
    const t = pricedTotal([bal('INR', 10_000n), bal('USD', 100n), bal('JPY', 1n)], new Map([['USD', rate('USD', '83.5')], ['JPY', rate('JPY', '0.555')]]), T)
    expect(t.total?.minor).toBe(18_406n)
  })
  it('no total without a rate for every currency held', () => {
    expect(pricedTotal([bal('INR', 10_000n), bal('GBP', 100n)], new Map([['USD', rate('USD', '83.5')]]), T).total).toBeNull()
  })
  it('direction: a rate quoted INR per USD converts INR into USD by division, and both directions agree', () => {
    const r = rate('USD', '83.5')
    const to = convert(money('INR', 835_000n), r, currencyInstrument('INR'), currencyInstrument('USD'), { at: T, use: 'valuation', bound: 'mid', rounding: 'floor' })
    expect([to.to.minor, to.inverted]).toEqual([10_000n, true]) // ₹8,350.00 / 83.5 = USD 100.00
    const back = convert(money('USD', 10_000n), r, currencyInstrument('USD'), currencyInstrument('INR'), { at: T, use: 'valuation', bound: 'mid', rounding: 'floor' })
    expect(back.to.minor).toBe(835_000n)
  })
  it('a dated rate is used only from when it was observed until it lapses, both ends included, never before (no look-ahead) or after', () => {
    const r = rate('USD', '83.5', { observedAt: T, validUntil: T + 1_000 })
    const at = (ms: number) => () => convert(money('USD', 100n), r, currencyInstrument('USD'), currencyInstrument('INR'), { at: ms, use: 'valuation', bound: 'mid', rounding: 'floor' })
    expect(at(T - 1)).toThrow(/was observed at .* after the decision time/)
    expect(at(T)).not.toThrow()
    expect(at(T + 1_000)).not.toThrow()
    expect(at(T + 1_001)).toThrow(/expired/)
  })
})

describe('5. money-weighted annual rate (XIRR, Actual/365), against an independent solver (derive.py xirr_*)', () => {
  const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`)
  it('-100,000 then +110,000 one 365-day year later is 10% a year', () => {
    const r = xirr([{ at: day('2025-01-01'), amount: -100_000 }, { at: day('2026-01-01'), amount: 110_000 }])
    expect(r.rate).toBeCloseTo(0.1, 12)
  })
  it('across a leap year the same flows are 1.1^(365/366) - 1 = 9.97136% a year (Actual/365, not a year of 366)', () => {
    const r = xirr([{ at: day('2024-01-01'), amount: -100_000 }, { at: day('2025-01-01'), amount: 110_000 }])
    expect(r.rate).toBeCloseTo(0.09971358593414137, 10)
  })
  it('Microsoft\'s XIRR documentation example gives 0.373362535', () => {
    const r = xirr([['2008-01-01', -10_000], ['2008-03-01', 2_750], ['2008-10-30', 4_250], ['2009-02-15', 3_250], ['2009-04-01', 2_750]].map(([d, a]) => ({ at: day(d as string), amount: a as number })))
    expect(r.rate).toBeCloseTo(0.3733625335188314, 8)
  })
  it('money that only goes one way has no rate, and none is invented', () => {
    expect(xirr([{ at: day('2025-01-01'), amount: -100 }, { at: day('2026-01-01'), amount: -100 }]).rate).toBeNull()
  })
})
