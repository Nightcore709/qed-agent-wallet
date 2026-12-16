/**
 * R15 FIN-A second pass: the arithmetic of CNY, CNH and HKD as merged on claude/r14 (server/fx.ts, server/fx-rates.ts,
 * shared/currency.ts). Same-model-family reviewer, not an external audit. Test rates are SYNTHETIC: CNY 11.70, CNH 11.72,
 * HKD 10.73 and USD 83.5 rupees a unit; the lane records no real rate for the three (state "none recorded"). Expected
 * figures: docs/research/qed-math-formal/r15-fin-a/derive.py (out2: lrs_*, *_buy_micro, *_sell_micro).
 */
import { describe, expect, it } from 'vitest'
import { DESK, priceConversion, pricedTotal, usdCents, type CurrencyBalance } from './fx.ts'
import { countedValue } from './foreign-worst.ts'
import { currencyInstrument, money } from '../shared/currency.ts'
import { makeRate, parseRatio, type Rate } from '../shared/instrument.ts'

const T = Date.parse('2026-11-28T00:00:00Z')
const idOf = (c: string) => currencyInstrument(c).id
const rate = (c: string, mid: string, label: 'fixture' | 'synthetic' = 'fixture', base = idOf(c)): Rate => makeRate({ base, quote: idOf('INR'), kind: 'reference', mid, source: 'test reference', label, observedAt: T, validUntil: T + 86_400_000 })
const refs = new Map<string, Rate>([['USD', rate('USD', '83.5')], ['CNY', rate('CNY', '11.70')], ['CNH', rate('CNH', '11.72')], ['HKD', rate('HKD', '10.73')]])
const bal = (c: string, minor: bigint): CurrencyBalance => ({ currency: c as CurrencyBalance['currency'], name: c, minorUnit: currencyInstrument(c).exponent, account: c, balance: money(c, minor), available: money(c, minor) })

describe('5/3. the remittance count through the US dollar, rounded up (never undercounted)', () => {
  it('100.00 of each counts as USD 14.02 (CNY), 14.04 (CNH) and 12.86 (HKD)', () => {
    expect(usdCents(money('CNY', 10_000n), refs as never, T)).toBe(1_402n) // 1,170 / 83.5 = 14.0119...
    expect(usdCents(money('CNH', 10_000n), refs as never, T)).toBe(1_404n) // 1,172 / 83.5 = 14.0359...
    expect(usdCents(money('HKD', 10_000n), refs as never, T)).toBe(1_286n) // 1,073 / 83.5 = 12.8502...
  })
  it('with no rate for the currency, or none for the dollar, the count is refused, never taken as zero', () => {
    expect(() => usdCents(money('CNY', 10_000n), new Map([['USD', refs.get('USD')!]]) as never, T)).toThrow()
    expect(() => usdCents(money('HKD', 10_000n), new Map([['HKD', refs.get('HKD')!]]) as never, T)).toThrow()
  })
})

describe('5/3. the desk\'s placeholder spreads (CNY 75, CNH 75, HKD 75 bps: 50 only for a currency with its own recorded reference) go against the owner both ways', () => {
  it('the spreads are the ones stated', () => {
    expect([DESK.spreadBps.CNY, DESK.spreadBps.CNH, DESK.spreadBps.HKD, DESK.spreadBps.BHD]).toEqual([75, 75, 75, 75]) // HKD, like BHD, is a cross from an official figure
  })
  for (const [c, mid, buy, sell] of [['CNY', '11.70', 11_787_750n, 11_612_250n], ['CNH', '11.72', 11_807_900n, 11_632_100n], ['HKD', '10.73', 10_810_475n, 10_649_525n]] as const) {
    it(`${c}: the owner buys at ${buy} and sells at ${sell} micro-rupees, mid ${mid}`, () => {
      const m = parseRatio(mid), s = DESK.spreadBps[c]
      expect(priceConversion({ sell: 'INR', buy: c, amount: 10_000n, fixed: 'buy', reference: { mid: m }, spreadBps: s }).micro).toBe(buy)
      expect(priceConversion({ sell: c, buy: 'INR', amount: 10_000n, fixed: 'sell', reference: { mid: m }, spreadBps: s }).micro).toBe(sell)
    })
  }
})

describe('3. CNH is its own money, and a missing rate never makes money count', () => {
  it('a CNY rate never values a CNH balance: a total with CNH and only a CNY rate (even filed under CNH) gives no total', () => {
    const only = new Map<string, Rate>([['CNY', refs.get('CNY')!]])
    expect(pricedTotal([bal('INR', 100n), bal('CNH', 100n)], only as never, T).total).toBeNull()
    const misfiled = new Map<string, Rate>([['CNH', refs.get('CNY')!]])
    expect(pricedTotal([bal('INR', 100n), bal('CNH', 100n)], misfiled as never, T).total).toBeNull()
  })
  it('the worst case counts a currency with no rate, or a synthetic one, as nothing, with the reason', () => {
    expect(countedValue(new Map() as never, 'CNY', 100_000n, T, 'INR')).toMatchObject({ counted: 0n })
    expect(countedValue(new Map([['HKD', rate('HKD', '10.73', 'synthetic')]]) as never, 'HKD', 100_000n, T, 'INR')).toMatchObject({ counted: 0n })
  })
  it('with a rate, HKD 1,000.00 counts ₹9,442.40 in the worst case (10,730.00 less the Hong Kong dollar 12%, rounded down)', () => {
    expect(countedValue(refs as never, 'HKD', 100_000n, T, 'INR').counted).toBe(944_240n)
  })
  it('a CNY rate filed under CNH must not value CNH in the worst case (defence in depth)', () => {
    // countedValue reads refs.get(c) and does not check the rate's base instrument; referenceRates never files one under
    // another code today, so this is a guard against a future mistake, not a live fault
    expect(countedValue(new Map([['CNH', refs.get('CNY')!]]) as never, 'CNH', 100_000n, T, 'INR').counted).toBe(0n)
  })
})
