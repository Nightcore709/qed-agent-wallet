/**
 * R17 J-FIX-B (review of round J, item 1): `overview.inTransit` is all the money on its way between the bank and the investments, not
 * only a fund's: a fund purchase's money waiting for its units (clear:mf), a redemption's payout and an exchange sale's money waiting for
 * its settlement day (recv:mf, server/execute.ts), and, for a home other than the rupee, a sale's money in the household's own currency
 * (server/valuation.ts). Home and My accounts called all of it "with the fund house" and linked to Grow's list of fund orders, which
 * exists only while fund money waits. They now use words true of all of it and link to Grow, which always exists; Grow says "with the
 * fund house" only while fund orders explain the money and no sale's money is on its way. The figures are unchanged.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Home } from '../lib/types.ts'
import { InvestmentsFigure } from './Home.tsx'
import { TransitRow } from './Accounts.tsx'
import { transitWords } from './Holdings.tsx'

const plain = (html: string): string => html.replace(/<[^>]+>/g, ' ').replace(/ /g, ' ').replace(/\s+/g, ' ').trim()
const home = (inTransit: number, inFlight: unknown[]): Home => ({ overview: { inTransit }, inFlight } as unknown as Home)
const fundBuy = { instrument: { kind: 'mutual_fund' }, params: { side: 'buy' }, result: {}, state: 'submitted' }
const fundRedeemed = { instrument: { kind: 'mutual_fund' }, params: { side: 'sell' }, result: { allottedAt: 1 }, state: 'submitted' }

describe('Home: the money on its way, in words true of all of it', () => {
  it('a sale\'s money waiting for its settlement day is not called the fund house\'s, and the line opens Grow', () => {
    const html = renderToStaticMarkup(createElement('ul', null, createElement(InvestmentsFigure, { holdingsValue: 4_999_742, inTransit: 1_234_500 })))
    expect(plain(html)).toBe('Investments ₹49,997.42 ₹12,345.00 on its way to or from your investments')
    expect(html).not.toMatch(/fund house/)
    expect(html).toContain('href="/holdings"')
    expect(html).not.toContain('#funds-waiting')
  })
})

describe('My accounts: the same row for all of it', () => {
  it('names the money on its way to or from the investments, says what it is not yet, and opens Grow', () => {
    const html = renderToStaticMarkup(createElement('ul', null, createElement(TransitRow, { inTransit: 1_234_500 })))
    expect(plain(html)).toBe('On its way to or from your investments Not yet units, or not yet in your bank ₹12,345.00')
    expect(html).not.toMatch(/fund house/i)
    expect(html).toContain('href="/holdings"')
  })
})

describe('Grow: "with the fund house" only while fund orders explain the money', () => {
  it('a sale\'s money on its way (no fund order) reads as on its way, never as waiting for units', () => {
    const words = transitWords(home(1_234_500, []), 1_234_500)
    expect(words).toBe('on its way to or from your investments: not yet units, or not yet in your bank.')
  })
  it('a fund purchase beside a sale\'s money: the general words, not the fund house\'s', () => {
    expect(transitWords(home(6_234_500, [fundBuy]), 1_234_500)).toBe('on its way to or from your investments: not yet units, or not yet in your bank.')
  })
  it('the example\'s fund order alone still reads as the fund house\'s, waiting for units', () => {
    expect(transitWords(home(5_000_000, [fundBuy]), 0)).toBe('with the fund house, waiting for units: not valued until they are allotted.')
    expect(transitWords(home(5_000_000, [fundRedeemed]), 0)).toBe('with the fund house, from units redeemed, on its way to your bank on its payout day.')
  })
})
