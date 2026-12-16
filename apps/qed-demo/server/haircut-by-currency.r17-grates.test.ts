/**
 * R17 G-RATES, item 2 (the owner's decision of 14 Dec 2026): the haircut on money a rupee household holds in another currency is the
 * one MEASURED for that currency (docs/research/qed-quant-finance/20261210-r17-haircut-by-pair.md: the 99th percentile of one-year
 * falls against the rupee on the ECB's history since 2009), not one 10% for all: US dollars, Hong Kong dollars and Bahraini dinars 12%,
 * pounds 19%, euros 21%, yen 25%. A tightening: every figure is lower than it was. A currency with no measured haircut counts nothing.
 */
import { describe, expect, it } from 'vitest'
import { countedValue, FOREIGN_HAIRCUTS_BPS, FOREIGN_WORDS, haircutBps } from './foreign-worst.ts'
import { referenceRates } from './fx-rates.ts'
import { US_HAIRCUT_WORDS } from './us-money.ts'
import { changesFor } from './stress-model.ts'
import { FOREIGN_CURRENCIES, minorUnit, type Currency } from '../shared/currency.ts'

type Foreign = Exclude<Currency, 'INR'>
const T = Date.parse('2026-12-14T06:00:00Z')
const refs = referenceRates(null, T)
const MEASURED: Record<string, number> = { USD: 1200, HKD: 1200, BHD: 1200, GBP: 1900, EUR: 2100, JPY: 2500 }

describe('the haircut per currency, as measured', () => {
  it('is the measured table exactly: six currencies, and no other', () => {
    expect({ ...FOREIGN_HAIRCUTS_BPS }).toEqual(MEASURED)
    for (const c of FOREIGN_CURRENCIES as readonly Foreign[]) expect(haircutBps(c)).toBe(MEASURED[c] ?? null)
  })

  it.each(Object.entries(MEASURED))('counts %s at its reference rate, rounded down to the paisa, less its own haircut, rounded down', (c, bps) => {
    const held = 1_234_567n
    const r = refs.get(c as Foreign)!
    // exact integers: the held smallest units to paise at the reference (both exponents), floor; then the haircut, floor
    const scale = 10n ** BigInt(minorUnit(c as Currency))
    const paise = (held * r.mid.n * 100n) / (r.mid.d * scale)
    const want = (paise * BigInt(10_000 - bps)) / 10_000n
    expect(countedValue(refs, c as Foreign, held, T, 'INR')).toEqual({ counted: want, why: null })
    // a tightening on what was live: less than the 10% for every one of them
    expect(want).toBeLessThan((paise * 9_000n) / 10_000n)
  })

  it('counts nothing for a currency with no measured haircut, and for a home that is not the rupee', () => {
    for (const c of ['AED', 'SGD', 'CNY', 'CNH'] as const) expect(countedValue(refs, c, 100_000n, T, 'INR').counted).toBe(0n)
    expect(countedValue(refs, 'USD', 100_000n, T, 'HKD').counted).toBe(0n)
  })

  it('says each percentage where the rule is stated, and never 10%', () => {
    for (const words of [FOREIGN_WORDS, US_HAIRCUT_WORDS]) expect(words).not.toMatch(/\b10%/)
    expect(FOREIGN_WORDS).toMatch(/12% for US dollars, Hong Kong dollars and Bahraini dinars, 19% for pounds, 21% for euros and 25% for yen/)
    expect(US_HAIRCUT_WORDS).toMatch(/less 12%/)
  })

  it('the stress view\'s "each holding falls by its own limit" takes each currency\'s own haircut', () => {
    const fall = (c: string): bigint[] => changesFor({ id: `foreign:${c}`, label: c, classId: 'foreign-cash', value: 1 }, { price: {}, ownLimit: true })
    expect(fall('USD')).toEqual([-120_000n])
    expect(fall('GBP')).toEqual([-190_000n])
    expect(fall('EUR')).toEqual([-210_000n])
    expect(fall('JPY')).toEqual([-250_000n])
  })
})
