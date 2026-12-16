/**
 * R17 K-ASK (the H15 battery, "What is my net worth in rupees?" in a US-dollar household): "Your net worth is −USD 197,100" was removed
 * as "USD 197,100 is not in your records": a minus written before the currency was not read, so a debt larger than the assets could
 * not be stated. A minus right before an amount is now read as negative; a dash between two amounts (a range) is not.
 */
import { describe, expect, it } from 'vitest'
import { factsFromContext, reviewReply, writtenMoney } from './ask-claims.ts'

describe('a negative amount written with its sign (R17 K-ASK)', () => {
  it('is read as negative; a range\'s dash is not a sign', () => {
    expect(writtenMoney('Your net worth is −USD 197,100.').map((w) => w.value)).toEqual([-197_100])
    expect(writtenMoney('Your net worth is -₹1,80,000.').map((w) => w.value)).toEqual([-180_000])
    expect(writtenMoney('Spend ₹5,000 – ₹10,000 a month.').map((w) => w.value)).toEqual([5_000, 10_000])
    expect(writtenMoney('Spend ₹5,000-₹10,000 a month.').map((w) => w.value)).toEqual([5_000, 10_000])
  })
  it('a true negative net worth is kept, and the same figure as positive is removed', () => {
    const at = '2026-12-15T18:25:00.000Z'
    const facts = factsFromContext({ asOf: at, position: { netWorth: { amount: -197_100, currency: 'USD', text: '−USD 197,100' } } }, { workspace: 'w', home: 'USD', own: ['USD'], asOf: at })
    const review = (t: string) => reviewReply({ texts: [t], facts, said: [], proposalsMade: 0, cites: { unresolved: 0 } }).texts[0]
    expect(review('Your records show a net worth of −USD 197,100, meaning you owe more than you hold.')).toBe('Your records show a net worth of −USD 197,100, meaning you owe more than you hold.')
    expect(review('Your records show a net worth of USD 197,100.')).toMatch(/^\[QED removed a sentence it could not support: /)
  })
})
