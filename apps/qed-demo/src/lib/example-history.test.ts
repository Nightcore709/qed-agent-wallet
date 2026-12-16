/** The opening form's "example spending" option (R15, lane SPENDING): on while every figure is still the example, off and locked after an edit, restored when the figures are put back. */
import { describe, expect, it } from 'vitest'
import { exampleOption, EXAMPLE_LOCKED_WHY } from './example-history.ts'

const base = { bank: 80_000_000, fd: 0, card: 12_000_000, personalLoan: 30_000_000, homeLoan: 200_000_000, income: 12_000_000, spending: 7_000_000, line: 50_000_000, personalLoanEmi: 1_000_000, homeLoanEmi: 2_000_000 }

describe('the example spending option', () => {
  it('is on by default while every figure is the example', () => {
    expect(exampleOption(base, base, true)).toEqual({ checked: true, locked: false, reason: null })
  })
  it('switches itself off and locks, with the reason, when any one figure is changed', () => {
    for (const k of Object.keys(base)) {
      const o = exampleOption({ ...base, [k]: (base as Record<string, number>)[k]! + 1 }, base, true)
      expect(o, k).toEqual({ checked: false, locked: true, reason: EXAMPLE_LOCKED_WHY })
    }
    expect(EXAMPLE_LOCKED_WHY).toBe('Example spending is made for the example figures only, so it is off while any figure is changed.')
  })
  it('a figure cleared (null) counts as changed', () => {
    expect(exampleOption({ ...base, bank: null }, base, true).locked).toBe(true)
  })
  it('is restored when the figures are put back, as the person left it', () => {
    expect(exampleOption({ ...base, bank: 1 }, base, true).checked).toBe(false)
    expect(exampleOption(base, base, true).checked).toBe(true)
    // a person who switched it off keeps it off, unlocked, and may switch it on again
    expect(exampleOption(base, base, false)).toEqual({ checked: false, locked: false, reason: null })
  })
})

describe('R17 J-POLISH: the example figures with the example\'s fixed deposit or without it (server/spending-history.ts isExampleFigures)', () => {
  const withFd = { ...base, fd: 180_000_000 }
  it('offers example spending for either: the deposit "Use the example figures" puts in, or none', () => {
    expect(exampleOption(withFd, withFd, true, { fd: 0 })).toEqual({ checked: true, locked: false, reason: null })
    expect(exampleOption({ ...withFd, fd: 0 }, withFd, true, { fd: 0 })).toEqual({ checked: true, locked: false, reason: null })
  })
  it('any other deposit, or any other figure changed, still locks it', () => {
    expect(exampleOption({ ...withFd, fd: 5 }, withFd, true, { fd: 0 }).locked).toBe(true)
    expect(exampleOption({ ...withFd, fd: 0, bank: 1 }, withFd, true, { fd: 0 }).locked).toBe(true)
  })
})
