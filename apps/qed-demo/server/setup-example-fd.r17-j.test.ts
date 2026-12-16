/**
 * R17 J-POLISH (RISK-237, DELTA-I): set-up's "Use the example figures" put in the example's figures WITHOUT its fixed deposit, so a
 * household opened from them owed more than it held (net worth -₹16,20,000) while the one-tap example, the same household with
 * ₹18,00,000 in a fixed deposit (R17 H-DEMO4), is worth ₹1,80,000. Set-up now offers the example household's own figures, the deposit
 * included, and its example spending is made for them as it was for the figures without it.
 */
import { describe, expect, it } from 'vitest'
import { defaultsFor, EXAMPLE_FD, setupExample } from './household.ts'
import { isExampleFigures } from './spending-history.ts'

describe('set-up\'s example figures are the example household\'s, its fixed deposit included', () => {
  it('in rupees: the one-tap example\'s ₹18,00,000 in a fixed deposit, every other figure as before', () => {
    expect(EXAMPLE_FD).toBe(180_000_000)
    expect(setupExample('INR')).toEqual({ ...defaultsFor('INR').opening, fd: 180_000_000 })
  })
  it('in another home currency: the deposit converted as the other figures are, and the household holds more than it owes', () => {
    for (const c of ['INR', 'USD', 'EUR', 'GBP', 'JPY'] as const) {
      const d = defaultsFor(c).opening, o = setupExample(c)
      expect(o).toEqual({ ...d, fd: o.fd })
      expect(o.fd, c).toBeGreaterThan(d.bank)
      expect(o.bank + o.fd, c).toBeGreaterThan(o.card + o.personalLoan + o.homeLoan)
      expect(d.bank + d.fd, c).toBeLessThan(d.card + d.personalLoan + d.homeLoan) // what set-up offered before: owing more than it held
    }
  })
  it('example spending is made for them, as for the figures without the deposit; any other deposit is not the example\'s', () => {
    for (const c of ['INR', 'USD'] as const) {
      const p = defaultsFor(c).profile
      expect(isExampleFigures(setupExample(c), p, c)).toBe(true)
      expect(isExampleFigures(defaultsFor(c).opening, p, c)).toBe(true)
      expect(isExampleFigures({ ...setupExample(c), fd: setupExample(c).fd + 1 }, p, c)).toBe(false)
    }
  })
})
