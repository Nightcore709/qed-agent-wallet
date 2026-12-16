import { describe, expect, it } from 'vitest'
import { CAPACITY_FAILED, CAPACITY_WORKING, capacityLine } from './order-capacity.ts'

const a = (instrumentId: string, side: 'buy' | 'sell' = 'buy') => ({ instrumentId, side, text: `up to X into ${instrumentId}`, homeText: null })
describe('the capacity line is shown only for the instrument and side on the ticket', () => {
  it('an answer for the ticket\'s own instrument and side is shown', () => {
    expect(capacityLine({ data: a('amfi:1'), error: null, loading: false }, 'amfi:1', 'buy', true)).toMatchObject({ kind: 'answer', text: 'up to X into amfi:1' })
  })
  it('an answer for A while the ticket is on B is not shown: nothing about an amount while the new one loads', () => {
    const l = capacityLine({ data: a('amfi:1'), error: null, loading: true }, 'coindcx:BTCINR', 'buy', true)
    expect(l).toEqual({ kind: 'working', text: CAPACITY_WORKING }); expect(JSON.stringify(l)).not.toMatch(/amfi:1|up to/)
  })
  it('the same instrument on the other side is another answer', () => {
    expect(capacityLine({ data: a('amfi:1', 'buy'), error: null, loading: false }, 'amfi:1', 'sell', true).kind).toBe('working')
  })
  it('when the new request fails the old figure stays hidden and one plain sentence says so', () => {
    const l = capacityLine({ data: a('amfi:1'), error: new Error('x'), loading: false }, 'xus:SPY', 'buy', true)
    expect(l).toEqual({ kind: 'failed', text: CAPACITY_FAILED }); expect(CAPACITY_FAILED).toMatch(/estimate below still checks the order/)
  })
  it('no instrument, no line', () => { expect(capacityLine({ data: null, error: null, loading: false }, 'x', 'buy', false)).toEqual({ kind: 'none' }) })
})
