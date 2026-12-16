/**
 * R17 round I (the lead, after lane I-SPECFIX's finding): an account number at the end of a sentence is masked before anything
 * goes to a model; a decimal amount is not an account number and is left as written.
 */
import { describe, expect, it } from 'vitest'
import { maskPaymentData } from './ask-data.ts'

describe('the masker and a number at the end of a sentence', () => {
  it('masks an account number followed by a full stop, a question mark or the end of the text', () => {
    for (const s of ['My account is 123456789012.', 'Is 123456789012?', 'Pay from 1234 5678 9012', 'It is 123456789012. Thanks'])
      expect(maskPaymentData(s), s).not.toMatch(/123456789012|1234 5678 9012/)
  })
  it('leaves a decimal amount as written', () => {
    expect(maskPaymentData('I spent 1234567890.50 last year.')).toContain('1234567890.50')
  })
})
