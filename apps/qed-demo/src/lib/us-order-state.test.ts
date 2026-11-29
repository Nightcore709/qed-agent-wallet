import { describe, expect, it } from 'vitest'
import { US_ORDER_LABELS, usOrderState, usSheetStates } from './us-order-state.ts'

const at = Date.parse('2026-11-17T15:00:00Z')
const a = (state: string, side = 'buy', result: Record<string, unknown> = {}) => ({ state, params: { side }, result })
describe('the US order vocabulary', () => {
  it('maps every engine state to one of the eight words, and never to partial', () => {
    const got = ['planned', 'awaiting_approval', 'submitting', 'working', 'done', 'partial', 'cancelled', 'expired', 'rejected', 'failed', 'blocked'].map((s) => usOrderState(a(s)).label)
    expect(got.every((l) => Object.values(US_ORDER_LABELS).includes(l))).toBe(true)
    expect(got.join(' ')).not.toMatch(/partial/i)
    expect(usOrderState(a('partial')).key).toBe('filled')
  })
  it('pending, working, filled, cancelled, expired, rejected', () => {
    expect(usOrderState(a('awaiting_approval')).label).toBe('Pending')
    expect(usOrderState(a('working')).label).toBe('Working')
    expect(usOrderState(a('done')).label).toBe('Filled')
    expect(usOrderState(a('cancelled')).label).toBe('Cancelled')
    expect(usOrderState(a('expired')).label).toBe('Expired')
    expect(usOrderState(a('blocked')).label).toBe('Rejected')
  })
  it('a filled sale awaits settlement with its date at 10:00 New York time, then is settled', () => {
    const s = usOrderState(a('working', 'sell', { currency: 'USD', fills: 1, payoutAt: at }))
    expect(s).toMatchObject({ key: 'awaiting-settlement', label: 'Awaiting settlement' })
    expect(s.detail).toBe('The money arrives on Tue, 17 Nov 2026 at 10:00 New York time')
    expect(usOrderState(a('done', 'sell')).label).toBe('Settled')
  })
})
describe('the order sheet states, in the same words', () => {
  it('a market buy: Pending, then Filled, otherwise Rejected', () => {
    expect(usSheetStates('buy', 'market')).toEqual({ now: 'Pending', then: ['Filled'], otherwise: ['Rejected'] })
  })
  it('a market sale: Pending, then Awaiting settlement, then Settled', () => {
    expect(usSheetStates('sell', 'market')).toEqual({ now: 'Pending', then: ['Awaiting settlement', 'Settled'], otherwise: ['Rejected'] })
  })
  it('a limit order rests as Working, and can be Cancelled or Expire', () => {
    expect(usSheetStates('buy', 'limit')).toEqual({ now: 'Pending', then: ['Working', 'Filled'], otherwise: ['Cancelled', 'Expired', 'Rejected'] })
    expect(usSheetStates('sell', 'limit').then).toEqual(['Working', 'Awaiting settlement', 'Settled'])
  })
  it('every word is one of the eight, and partial never appears', () => {
    const words = new Set(Object.values(US_ORDER_LABELS))
    for (const side of ['buy', 'sell'] as const) for (const type of ['market', 'limit'] as const) {
      const s = usSheetStates(side, type)
      for (const w of [s.now, ...s.then, ...s.otherwise]) { expect(words.has(w), w).toBe(true); expect(w).not.toMatch(/partial/i) }
    }
  })
})
