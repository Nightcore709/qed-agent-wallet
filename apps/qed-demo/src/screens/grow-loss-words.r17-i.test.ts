/**
 * R17 round I (the lead, after the judge's walk DELTA-I N-I-09): value at risk and expected shortfall are losses. When the window's
 * worst days were not losses (a liquid fund that rose every day), Grow says so in words instead of a negative loss.
 */
import { describe, expect, it } from 'vitest'
import { lossWords } from './GrowCompare.tsx'

describe('Grow: a loss estimate in words', () => {
  it('a loss reads as a share and an amount', () => {
    expect(lossWords(0.0123, 123_400, 'var')).toBe('1.23% · about ₹1,234.00') // the amount is in paise, as fmt.inr reads and writes it
  })
  it('no loss at that level says so, for value at risk and for expected shortfall', () => {
    expect(lossWords(-0.00004, -2, 'var')).toBe('No loss: even the day at this level did not fall')
    expect(lossWords(0, 0, 'var')).toBe('No loss: even the day at this level did not fall')
    expect(lossWords(-0.00002, -1, 'cvar')).toBe('No loss: on average the worst 5% of days did not fall')
  })
})
