import { describe, expect, it } from 'vitest'
import { againstBook, bookSubject, isGenerated, pricedOn } from './book-words.ts'

describe('where a price came from', () => {
  it('a generated market is said plainly, with no possessive on a label', () => {
    for (const p of ['synthetic-markets', 'synthetic']) {
      expect(againstBook(p)).toBe('at a price generated on this QED installation, not market data')
      expect(bookSubject(p)).toBe('A price generated on this QED installation, not market data')
      expect(pricedOn(p)).toBe('Priced from prices generated on this QED installation, not market data')
      for (const s of [againstBook(p), bookSubject(p), pricedOn(p)]) expect(s).not.toMatch(/'s order book/)
    }
  })
  it('a real provider keeps its order book', () => {
    expect(againstBook('coindcx')).toMatch(/^against .+'s order book$/)
    expect(bookSubject('coindcx')).toMatch(/'s order book$/)
    expect(pricedOn('coindcx')).toMatch(/^Priced on .+'s order book$/)
  })
  it('a source the record does not hold, or none, is not called generated and is given no book (BR6-1)', () => {
    for (const p of ['synthetic-unlisted', 'mystery-feed', null, undefined]) {
      expect(isGenerated(p)).toBe(false)
      for (const s of [againstBook(p), bookSubject(p), pricedOn(p)]) { expect(s).not.toMatch(/order book|generated/); expect(s).toMatch(/not recorded/) }
    }
  })
})
