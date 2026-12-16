/**
 * R17 J-POLISH (RISK-236, DELTA-I N-I-01): the example opens by buying a fund on paper, and its money leaves the bank at once but becomes
 * units only when the engine carries the order out, 5 to 13 s later. Until then Home's figures showed the ₹50,000 nowhere ("In your bank"
 * had fallen, "Investments" was ₹0.00), so its first figures moved once. Home now shows the money with the fund house under Investments,
 * as My accounts and Grow do (a link to Grow's list of what is waiting), until it is units; nothing is said when nothing is on its way.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { InvestmentsFigure } from './Home.tsx'

const text = (holdingsValue: number, inTransit: number): string => renderToStaticMarkup(createElement('ul', null, createElement(InvestmentsFigure, { holdingsValue, inTransit })))
const plain = (html: string): string => html.replace(/<[^>]+>/g, ' ').replace(/ /g, ' ').replace(/\s+/g, ' ').trim()

describe('Home names the money on its way to or from a fund', () => {
  // R17 J-FIX-B (review item 1): the words are true of all the money on its way (a sale's money too), and the line opens Grow, which
  // always exists and lists the fund order (in-transit.r17-j-fix.test.ts)
  it('while a purchase waits for its units: the money on its way, under Investments, linking to Grow', () => {
    const html = text(0, 5_000_000)
    expect(plain(html)).toBe('Investments ₹0.00 ₹50,000.00 on its way to or from your investments')
    expect(html).toContain('href="/holdings"')
  })
  it('nothing on its way: the figure alone', () => {
    expect(plain(text(4_999_742, 0))).toBe('Investments ₹49,997.42')
  })
})
