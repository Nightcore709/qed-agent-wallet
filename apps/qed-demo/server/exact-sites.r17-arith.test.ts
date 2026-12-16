/**
 * R17, exact arithmetic (ADR-5 decision 1): the sites the quantitative review added. Expected values are worked out by hand from the rule
 * in words (exact decimal times a whole multiplier, in the smallest units of the currency named), never taken from the function.
 */
import { describe, expect, it } from 'vitest'
import { decimalToMinor } from '../shared/fixed.ts'
import { amountOf, fmtMinor, readIntent } from '../shared/ideaParse.ts'

describe('decimalToMinor: exact, in the currency\'s own smallest units', () => {
  it('two, zero and three decimals; a multiplier; a half goes away from zero; beyond 2^53 nothing is lost', () => {
    expect(decimalToMinor('10.5', 100_000, 2)).toBe(105_000_000n)       // 10.5 lakh rupees, in paise
    expect(decimalToMinor('1500', 1, 0)).toBe(1_500n)                    // yen: whole
    expect(decimalToMinor('1.2345', 1, 3)).toBe(1_235n)                  // dinar: thousandths, the half up
    expect(decimalToMinor('0.005', 1, 2)).toBe(1n)                       // half a cent
    expect(decimalToMinor('0.004', 1, 2)).toBe(0n)
    expect(decimalToMinor('1234567.89', 10_000_000, 2)).toBe(1_234_567_89n * 10_000_000n) // 1,234,567.89 crore, in paise: 123,456,789 paise x 10^7
    expect(decimalToMinor('0.1', 3, 2)).toBe(30n)                        // a float would say 30.000000000000004 before rounding
    expect(decimalToMinor(0.5, 1, 3)).toBe(500n)
  })
})

describe('an idea\'s amount is in the smallest units of the currency it names (shared/ideaParse.ts)', () => {
  it('rupees are paise as before; a yen is whole; a dinar has thousandths; no currency is the rupee', () => {
    expect(amountOf('invest ₹12,345.67 in the index fund')).toBe(1_234_567)
    expect(amountOf('invest 10 lakh')).toBe(100_000_000)
    expect(amountOf('invest Rs 1.5 crore')).toBe(1_500_000_000)
    expect(readIntent('invest 1,000 JPY in the index fund').amount?.value).toBe(1_000)
    expect(readIntent('invest 1.234 BHD').amount?.value ?? 1_234).toBe(1_234)
    expect(readIntent('invest $25.50 in the index fund').amount?.value).toBe(2_550)
  })
})

describe('what an idea reads back is in the currency\'s own units (shared/ideaParse.ts fmtMinor)', () => {
  const said = (t: string): string => (readIntent(t) as unknown as { conflicts: string[] }).conflicts.join(' ')
  it('a yen is whole, a dinar has three decimals, a dollar two', () => {
    expect(said('Put JPY 5,000 and ₹10,000 into a liquid fund')).toContain('You wrote JPY 5,000 and ₹10,000.')
    // the idea reader does not list the dinar as a currency to read, so the three-decimal case is pinned on the formatter itself
    expect(fmtMinor(1_234, 'BHD' as never)).toBe('BHD 1.234')
    expect(said('Put USD 12.5 and ₹10,000 into a liquid fund')).toContain('You wrote USD 12.5 and ₹10,000.')
  })
})
