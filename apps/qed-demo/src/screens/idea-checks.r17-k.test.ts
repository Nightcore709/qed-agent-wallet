/**
 * R17 K-FIX (the wallet walk of H18, F2): an idea's page said "Checked again when it was sent (0 of 8 passed)" and "Failed:" on every
 * line for an order whose own page says "All 8 passed": the page read `pass` and `rule`, while an order's checks carry `ok` and `name`.
 */
import { describe, expect, it } from 'vitest'
import { orderCheck } from './Idea.tsx'

describe('an order\'s checks on an idea\'s page', () => {
  it('read as the order\'s own page reads them', () => {
    expect(orderCheck({ ok: true, name: 'balance', detail: '₹50,000.00 needed; ₹7,79,972.57 available in the bank account.' })).toEqual({ passed: true, text: '₹50,000.00 needed; ₹7,79,972.57 available in the bank account.' })
    expect(orderCheck({ ok: false, name: 'market-hours' })).toEqual({ passed: false, text: 'market-hours' })
    expect(orderCheck({ pass: true, rule: 'an older shape' })).toEqual({ passed: true, text: 'an older shape' })
  })
})
