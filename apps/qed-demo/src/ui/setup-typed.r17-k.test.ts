/**
 * R17 K-FIX (QA-MONEY F5): set-up refused a bank figure typed as 1234.567, -5, abc or 999999999999999999 with "Enter what is in your
 * bank account. Type 0 if there is nothing." and "Fill in one more field ...: bank account.", as if it were empty. A figure typed but
 * not readable is now named as such, with what is wrong with it; an empty one keeps its words.
 */
import { describe, expect, it } from 'vitest'
import { liveSetupRefusal, typedWhy } from './setup-refusal.ts'

const missing = { code: 'missing_fields', message: 'x', fields: {} }
const fields = ['bank', 'fd'] as const

describe('a set-up figure typed but not readable (QA-MONEY F5)', () => {
  it('says what is wrong with it', () => {
    expect(typedWhy('1234.567', 'INR')).toBe('Type at most 2 decimal places.')
    expect(typedWhy('-5', 'INR')).toBe('It cannot be below zero. Type 0 if there is nothing.')
    expect(typedWhy('abc', 'INR')).toBe('Type the amount in digits, such as 150000.')
    expect(typedWhy('999999999999999999', 'INR')).toBe('That is more than QED takes for one figure.')
  })
  it('is named apart from an empty field, by the field and by the button', () => {
    const r = liveSetupRefusal(missing, { bank: null, fd: null }, fields, { bank: '1234.567' }, 'INR')!
    expect(r.fields).toEqual({ bank: 'Type at most 2 decimal places.', fd: 'Enter what is in a fixed deposit. Type 0 if you have none.' })
    expect(r.message).toBe('Fill in one more field to open the household: fixed deposit. Fix the bank account figure: it is marked above.')
    expect(liveSetupRefusal(missing, { bank: null, fd: 0 }, fields, { bank: 'abc' }, 'INR')!.message).toBe('Fix the bank account figure: it is marked above.')
  })
})
