/** The Bank link and Mandate ports' requests are held to the allow-list of request fields (an outbox row is kept for good). */
import { describe, expect, it } from 'vitest'
import { requestFieldProblem } from '../recordings.ts'
import { toRequestJson } from '../outbox.ts'
import { fiatAmount } from './banking-support.ts'

const terms = { maxPerDebit: fiatAmount('GBP', 50_000n), startsOn: '2026-12-20', endsOn: null, frequency: 'monthly' }
describe('banking request fields', () => {
  it('a consent and its sweep carry only listed fields', () => {
    expect(requestFieldProblem('bank-link', toRequestJson({ personRef: 'party:prt_abcdefgh1234', dataFrom: '2026-01-01', fetchesPerMonth: 4, dataLifeMonths: 6, scopes: ['accounts'], validUntil: 1_800_000_000_000, returnUrl: 'https://example.invalid/back' }))).toBeNull()
    expect(requestFieldProblem('bank-link', { batch: 10 })).toBeNull()
    expect(requestFieldProblem('bank-link', { callback: 'x1234567' })).toMatch(/not on the bank-link port's allow-list/)
  })
  it('a debit carries the owner\'s signed terms in exactly their shape, and a standard category only', () => {
    const d = { mandateId: 'MD000123', amount: fiatAmount('GBP', 100n), noticeId: null, payerRef: 'party:prt_abcdefgh1234', category: 'standard', terms }
    expect(requestFieldProblem('mandate', toRequestJson(d))).toBeNull()
    expect(requestFieldProblem('mandate', toRequestJson({ ...d, category: 'high' }))).toMatch(/closed list/)
    expect(requestFieldProblem('mandate', toRequestJson({ ...d, terms: { ...terms, note: 'Asha' } }))).toMatch(/terms the owner signed/)
    expect(requestFieldProblem('mandate', toRequestJson({ ...d, terms: { ...terms, frequency: 'whenever' } }))).toMatch(/terms the owner signed/)
    expect(requestFieldProblem('mandate', toRequestJson({ ...d, terms: { ...terms, startsOn: 'tomorrow' } }))).toMatch(/terms the owner signed/)
  })
})
