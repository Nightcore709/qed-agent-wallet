/**
 * R17 review (item 6): Home's net worth broke after "−USD" at 320 px, leaving the minus and the code on one line and the digits on
 * the next. Where the interface draws a figure, the currency code and the digits are joined by a no-break space (core.ts
 * keepFigure, through fmt.money, fmt.signed and fmt.exact). The shared formatter keeps its plain space: the server's text and its
 * signed documents are written with it.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { homeMoney } from '../../shared/home-money.ts'
import { fmt, keepFigure, setHomeCurrency } from './core.ts'

const NBSP = ' '

describe('a figure stays on one line with its currency code (keepFigure)', () => {
  afterEach(() => setHomeCurrency('INR'))

  it('joins the code and the digits with a no-break space, and leaves no plain space in the figure', () => {
    setHomeCurrency('USD')
    expect(fmt.money(1_690_000, true)).toBe(`USD${NBSP}16,900.00`)
    expect(fmt.signed(-1_690_000)).toBe(`−USD${NBSP}16,900.00`)
    expect(fmt.exact(351_918)).toBe(`USD${NBSP}3,519.18`)
    expect(fmt.exact(351_900)).toBe(`USD${NBSP}3,519`)
    for (const s of [fmt.money(-1_690_000, true), fmt.signed(1), fmt.exact(-5)]) expect(s).not.toContain(' ')
  })

  it('a currency written with its symbol has no space to join, and reads as before', () => {
    setHomeCurrency('GBP')
    expect(fmt.money(8_105, true)).toBe('£81.05')
    setHomeCurrency('INR')
    expect(fmt.money(250_050, true)).toBe('₹2,500.50')
  })

  it('the shared formatter keeps its plain space for the server and signed documents', () => {
    expect(homeMoney(1_690_000, 'USD', { paise: true })).toBe('USD 16,900.00')
  })

  it('touches only a code before a digit', () => {
    expect(keepFigure('Pay USD 5 to ABC now')).toBe(`Pay USD${NBSP}5 to ABC now`)
    expect(keepFigure('The USD rate')).toBe('The USD rate')
  })
})
