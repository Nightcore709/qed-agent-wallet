/**
 * R17 K-FIX (QA-MONEY F2): right after a payment, Home showed "In your bank" after it and "Net worth" before it for about 10 s: net worth
 * counts the money a payment is still taking to the payee (it comes back if the payment fails). Home now says so while it is on its way.
 */
import { describe, expect, it } from 'vitest'
import { inProgressNote } from './Home.tsx'

describe('Home\'s note while a payment is on its way', () => {
  it('names the amount net worth still counts, and is absent when nothing is on its way', () => {
    expect(inProgressNote(250_075)).toMatch(/^Net worth still counts ₹2,500\.75 a payment is taking to its payee: /)
    expect(inProgressNote(0)).toBeNull()
  })
})
