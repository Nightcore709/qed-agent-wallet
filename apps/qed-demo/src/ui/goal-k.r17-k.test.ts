/**
 * R17 K-FIX (QA-MONEY F3): a goal's "Add money" with 0 or -1, and a release above what is set aside, left the button disabled with no
 * reason (the R17 rule: a button is never disabled for want of input; pressed, it says why).
 */
import { describe, expect, it } from 'vitest'
import { addMoneyWhy, releaseWhy } from './goal.tsx'

describe('a goal\'s own buttons say why they cannot go on', () => {
  it('Add money needs an amount above nothing', () => {
    expect(addMoneyWhy(null)).toBe('Enter how much to add.')
    expect(addMoneyWhy(0)).toBe('Enter an amount above zero.')
    expect(addMoneyWhy(-100)).toBe('Enter an amount above zero.')
    expect(addMoneyWhy(150_000)).toBeNull()
  })
  it('a release needs an amount, at most what is set aside', () => {
    expect(releaseWhy(null, 6_000_000)).toBe('Enter how much to release.')
    expect(releaseWhy(0, 6_000_000)).toBe('Enter an amount above zero.')
    expect(releaseWhy(7_000_000, 6_000_000)).toMatch(/^At most .+ is set aside for this goal\.$/)
    expect(releaseWhy(1_000_000, 6_000_000)).toBeNull()
  })
})
