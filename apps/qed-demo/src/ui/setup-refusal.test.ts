import { describe, expect, it } from 'vitest'
import { setupFields } from '../../shared/setup-fields.ts'
import { liveSetupRefusal } from './setup-refusal.ts'

// R17 DELTA-G D-01 (Major): once a refused field is filled, its message and red border go, and the count by the button
// follows what is still missing, without pressing "Open the household" again.
const fields = setupFields(false)
const refusal = { code: 'missing_fields', message: 'Fill in 11 more fields to open the household: ...', fields: { homeCurrency: 'x', bank: 'x' } }

describe('liveSetupRefusal (D-01)', () => {
  it('names only the fields still empty after a refusal for empty fields', () => {
    const now = liveSetupRefusal(refusal, { homeCurrency: 'INR', bank: 120000, fd: 0, card: 0, personalLoan: 0, homeLoan: 0, income: 120000, spending: 0, personalLoanEmi: null, homeLoanEmi: null, line: 0 }, fields)
    expect(now).toEqual({
      message: 'Fill in 2 more fields to open the household: personal loan instalment, home loan instalment.',
      fields: { personalLoanEmi: 'Enter your personal loan instalment. Type 0 if you have none.', homeLoanEmi: 'Enter your home loan instalment. Type 0 if you have none.' },
    })
  })
  it('says nothing once every field is filled', () => {
    expect(liveSetupRefusal(refusal, { homeCurrency: 'USD', bank: 0, fd: 0, card: 0, personalLoan: 0, homeLoan: 0, income: 0, spending: 0, personalLoanEmi: 0, homeLoanEmi: 0, line: 0 }, fields)).toBeNull()
  })
  it('keeps any other refusal as it came', () => {
    const other = { code: 'bad_figure', message: 'The floor is too high.', fields: { line: 'Too high.' } }
    expect(liveSetupRefusal(other, {}, fields)).toEqual({ message: 'The floor is too high.', fields: { line: 'Too high.' } })
    expect(liveSetupRefusal(null, {}, fields)).toBeNull()
  })
})
