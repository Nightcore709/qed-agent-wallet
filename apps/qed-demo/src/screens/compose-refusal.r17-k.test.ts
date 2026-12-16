/**
 * R17 K-FIX (QA-MONEY F4): a composer with empty limits and a figure filled but refused (invest ₹0: "The amount must be at least
 * ₹100.00") said by its button only "Fill in the most in one run, ...": the refused figure was not named there. Both are now said.
 */
import { describe, expect, it } from 'vitest'
import { buttonRefusal } from './Compose.tsx'

describe('the refusal by a composer\'s button', () => {
  it('names what is empty and, when a filled field is refused too, says to fix it', () => {
    expect(buttonRefusal(['the most in one run'], true)).toBe('Nothing was sent. Fill in the most in one run: it is marked above. Fix the fields marked as refused, too.')
    expect(buttonRefusal(['the most in one run', 'the end date'], false)).toBe('Nothing was sent. Fill in the most in one run and the end date: each is marked above.')
    expect(buttonRefusal([], true)).toBe('Nothing was sent. Fix the fields marked above.')
    expect(buttonRefusal([], false)).toBe('')
  })
})
