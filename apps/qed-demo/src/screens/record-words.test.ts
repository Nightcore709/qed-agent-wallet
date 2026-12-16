/** The record's sentence for an Indian order (R15): a share or ETF is named, not coded, and a purchase's tax is stamp duty. */
import { describe, expect, it } from 'vitest'
import type { ActionView } from '../lib/types.ts'
import { outcome } from './Record.tsx'

const order = (side: 'buy' | 'sell', kind: string, name: string, base: string): ActionView => ({
  id: 'a', kind: 'order', origin: 'owner', venue: 'paper-exchange', state: 'done', runId: null, programId: null, economicId: 'e', what: 'x',
  params: { side, type: 'limit', instrumentId: 'xchg:X' }, instrument: { id: 'xchg:X', name, kind, baseAsset: base, baseScale: 0 },
  decision: {}, result: { filledQty: '1262', filledAmount: '11990000', fees: '4699', taxes: '1800', movedPaise: '11996499' }, times: {}, reconState: 'reconciled', receiptId: null, approvalId: null, error: null, createdAt: 0, updatedAt: 0,
} as ActionView)
describe('the record of an Indian order', () => {
  it('names an ETF by its name and calls a purchase\'s tax stamp duty', () => {
    const t = outcome(order('buy', 'etf', 'Nippon India ETF Nifty 50 BeES (paper)', 'EQ:NIFTYBEES'))
    expect(t).toContain('1,262 units of Nippon India ETF Nifty 50 BeES (paper)'); expect(t).toContain('stamp duty of'); expect(t).not.toMatch(/EQ:|deducted at source/)
  })
  it('calls them shares for a share; a coin sale still has tax deducted at source', () => {
    expect(outcome(order('buy', 'equity', 'Reliance Industries (paper)', 'EQ:RELIANCE'))).toContain('shares of Reliance Industries (paper)')
    expect(outcome(order('sell', 'crypto_spot', 'Bitcoin', 'BTC'))).toContain('tax deducted at source of')
  })
})
