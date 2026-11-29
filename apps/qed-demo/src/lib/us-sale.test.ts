import { describe, expect, it } from 'vitest'
import { usSaleWait } from './us-sale.ts'
describe('a US sale waiting for T+1', () => {
  it('says when the money arrives, in New York time, and shows nothing for a buy, a rupee sale or a sale not yet filled', () => {
    const at = Date.parse('2026-11-17T15:00:00Z') // 10:00 EST
    expect(usSaleWait({ params: { side: 'sell' }, result: { currency: 'USD', fills: 1, payoutAt: at } })).toBe('Sold; the money arrives on Tue, 17 Nov 2026 at 10:00 New York time')
    expect(usSaleWait({ params: { side: 'buy' }, result: { currency: 'USD', fills: 1, payoutAt: at } })).toBeNull()
    // an Indian share or ETF is paid on its settlement day too, in India time; a fund (registrar stages) and a sale with no money due say nothing
    expect(usSaleWait({ params: { side: 'sell' }, result: { fills: 1, payoutAt: Date.parse('2026-12-01T04:30:00Z') } })).toBe('Sold; the money arrives on Tue, 1 Dec 2026 at 10:00 India time. This day counts weekdays only; holidays are not counted, so on a holiday the money arrives the working day after.')
    expect(usSaleWait({ params: { side: 'sell' }, result: { fills: 1, payoutAt: at, registrarAt: 1 } })).toBeNull()
    expect(usSaleWait({ params: { side: 'sell' }, result: { fills: 1, payoutAt: null } })).toBeNull()
    expect(usSaleWait({ params: { side: 'sell' }, result: { currency: 'USD', fills: 0, payoutAt: null } })).toBeNull()
  })
})
