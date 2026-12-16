/**
 * R17 K-FIX (QA-MONEY F6): Safeguards refused a floor of 99,999,999,999 with "Enter the floor as a whole number of rupees.", though it is
 * one: the limit it broke is the most QED takes. A figure is now refused by what is wrong with it: not a whole number, below zero, or
 * above the most, named.
 */
import { describe, expect, it } from 'vitest'
import { validateProfile } from './household.ts'

describe('a profile figure is refused by what is wrong with it (QA-MONEY F6)', () => {
  it('above the most: names the most; below zero: says so; a fraction of the smallest unit: a whole number', () => {
    expect(validateProfile({ line: 9_999_999_999_900 }).line).toMatch(/^The floor can be at most ₹[\d,]+(?:\.\d\d)?\.$/)
    expect(validateProfile({ line: -500 }).line).toBe('The floor cannot be below zero.')
    expect(validateProfile({ line: 12.5 }).line).toBe('Enter the floor as a whole number of rupees.')
    expect(validateProfile({ line: 50_000_000 }).line).toBeUndefined()
    expect(validateProfile({ income: 9_999_999_999_900 }).income).toMatch(/^Monthly income can be at most ₹[\d,]+(?:\.\d\d)?\.$/)
  })
})
