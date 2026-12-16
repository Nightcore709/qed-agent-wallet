import { describe, expect, it } from 'vitest'
import { marketOpen, watchOpen, type Features } from './closed.tsx'

const F = (over: Partial<Features>): Features => ({ home: 'INR', homeName: 'Indian rupee (INR)', rupeeHome: true, closed: [], kinds: null, rupeeInstruments: true, usShares: true, ideas: true, lab: true, ...over })
const dollar = F({ home: 'USD', homeName: 'US dollar (USD)', rupeeHome: false, rupeeInstruments: false, usShares: true, kinds: ['goal', 'bills'], ideas: false, lab: false })
const pound = F({ home: 'GBP', homeName: 'Pound sterling (GBP)', rupeeHome: false, rupeeInstruments: false, usShares: false, kinds: ['goal', 'bills'], ideas: false, lab: false })
const MARKETS = [{ quote: 'INR', venue: 'coindcx' }, { quote: 'INR', venue: 'paper-exchange' }, { quote: 'INR' }, { quote: 'USD', venue: 'paper-us-exchange' }]

describe('D-257: a household sees prices only of the markets open to it', () => {
  it('a rupee household sees every market, unchanged', () => { expect(MARKETS.filter((i) => marketOpen(i, F({})))).toEqual(MARKETS) })
  it('a dollar household sees the US market and no rupee-quoted one', () => { expect(MARKETS.filter((i) => marketOpen(i, dollar))).toEqual([{ quote: 'USD', venue: 'paper-us-exchange' }]) })
  it('a pound household sees none of them', () => { expect(MARKETS.filter((i) => marketOpen(i, pound))).toEqual([]) })
  it('a watchlist keeps what it cannot show: a rupee quote is drawn only for a rupee household, a dollar quote for a rupee or a dollar household', () => {
    const items = [{ quote: 'INR' }, { quote: 'USD' }, { quote: 'CNH' }]
    expect(items.filter((w) => watchOpen(w, F({})))).toEqual(items)
    expect(items.filter((w) => watchOpen(w, dollar))).toEqual([{ quote: 'USD' }, { quote: 'CNH' }])
    expect(items.filter((w) => watchOpen(w, pound))).toEqual([{ quote: 'CNH' }])
  })
})
