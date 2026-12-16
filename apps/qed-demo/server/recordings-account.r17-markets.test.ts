/** The provider account a request names is never a bank account number: a UUID or an id with a letter, never a long all-digit run. */
import { describe, expect, it } from 'vitest'
import { requestFieldProblem } from './recordings.ts'

const amount = { instrument: 'USD', exponent: 2, minor: '100' }
const order = (account: unknown) => ({ protectiveSale: false, amount, instrument: 'AAPL', side: 'buy', quantity: '1', type: 'market', limit: null, notional: null, maxSlippageBps: 100, expiresAt: null, account })
const cancel = (account: unknown) => ({ account })
describe('the account field of a broker and a cross-border request', () => {
  it.each(['12345678901234', '1234567890123', '4111111111111111', '123456789012', 'IN12345678901234', 'acct 1', 'a@b.c', '', 42])('refuses %s', (account) => {
    expect(requestFieldProblem('broker', order(account))).toMatch(/account/)
    expect(requestFieldProblem('cross-border', { account, send: amount })).toMatch(/account/)
  })
  it.each(['1f0c8a52-3b6e-4c1a-9d7e-5a2b8c9d0e1f', 'acct-1', 'prof_8A2k', '555'])('accepts %s', (account) => {
    expect(requestFieldProblem('broker', order(account))).toBeNull()
    expect(requestFieldProblem('cross-border', { account, send: amount })).toBeNull()
  })
  it('a cancel names the account by the same rule', () => {
    expect(requestFieldProblem('broker', cancel('12345678901234'))).toMatch(/account/)
  })
})
