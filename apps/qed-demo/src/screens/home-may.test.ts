/**
 * Home's money bar says, as its text alternative, what QED may move from the bank (SPECS-S2 fault 4). Screen-reader users hear it
 * as a statement of authority, so it is true in each state: paused, QED may move none of it until it is resumed, whatever is signed
 * (and what it may move then is said beside); running, the most the instructions in force allow in 30 days; with none signed,
 * nothing until one is. Until this, a paused household with an instruction in force heard "until you sign an instruction".
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PositionBar } from './Home.tsx'

type Bar = Parameters<typeof PositionBar>[0]
const BASE: Bar = { free: 6_74_000_00, kept: 1_26_000_00, held: 0, short: 0, bank: 8_00_000_00, stopped: false, instructions: 0, month: null }
/** The bar's text alternative, as a screen reader is given it. */
const said = (p: Partial<Bar>): string => {
  const html = renderToStaticMarkup(createElement(PositionBar, { ...BASE, ...p }))
  const m = /role="img" aria-label="([^"]*)"/.exec(html)
  if (!m) throw new Error('no text alternative on the bar')
  return m[1]!.replace(/&amp;/g, '&')
}
const HEAD = '₹6,74,000.00 free, ₹1,26,000.00 kept: ₹8,00,000.00 in your bank.'
const reach = (p: Partial<Bar>): boolean => /class="mbar-reach"/.test(renderToStaticMarkup(createElement(PositionBar, { ...BASE, ...p })))

describe('Home: what QED may move, said true in each state', () => {
  it('running with an instruction in force: the most it may move in 30 days, from the free part', () => {
    expect(said({ instructions: 1, month: 12_16_000_00 })).toBe(`${HEAD} QED may move at most ₹12,16,000 in 30 days, from the free part only.`)
    expect(reach({ instructions: 1, month: 12_16_000_00 })).toBe(true)
  })
  it('paused with an instruction in force: none of it while paused, and what it may move once resumed; never "until you sign an instruction"', () => {
    const t = said({ stopped: true, instructions: 1, month: 12_16_000_00 })
    expect(t).toBe(`${HEAD} QED may move none of it while it is paused; once you resume it, at most ₹12,16,000 in 30 days, from the free part only.`)
    expect(t).not.toMatch(/sign an instruction/)
    // the bracket of what QED may move is not drawn while it may move nothing
    expect(reach({ stopped: true, instructions: 1, month: 12_16_000_00 })).toBe(false)
    // paused, with instructions whose figure is not known or allows nothing: still none while paused, and nothing more is claimed
    expect(said({ stopped: true, instructions: 2, month: null })).toBe(`${HEAD} QED may move none of it while it is paused.`)
    expect(said({ stopped: true, instructions: 2, month: 0 })).toBe(`${HEAD} QED may move none of it while it is paused.`)
  })
  it('paused with no instruction: both reasons, the pause first', () => {
    expect(said({ stopped: true, instructions: 0, month: 0 })).toBe(`${HEAD} QED may move none of it: it is paused, and you have signed no instruction.`)
  })
  it('running with no instruction: nothing until one is signed (as before)', () => {
    expect(said({ instructions: 0, month: 0 })).toBe(`${HEAD} QED may move none of it until you sign an instruction.`)
    expect(said({ instructions: 0, month: null })).toBe(`${HEAD} QED may move none of it until you sign an instruction.`)
  })
  it('running with instructions that allow nothing in 30 days, or whose figure is not read yet: no claim that none is signed', () => {
    expect(said({ instructions: 1, month: 0 })).toBe(`${HEAD} QED may move none of it in the next 30 days under the instructions you signed.`)
    expect(said({ instructions: 1, month: null })).toBe(`${HEAD} QED may move only what the instructions you signed allow, from the free part only.`)
  })
  it('short of what is due: nothing from the bank until it is covered, and nothing while paused', () => {
    const short = { free: 0, kept: 8_00_000_00, short: 50_000_00, instructions: 1, month: 12_16_000_00 }
    expect(said(short)).toBe('₹8,00,000.00 in your bank; all the rest is kept for what is due, and ₹50,000.00 more is needed. QED may move nothing from the bank until that is covered.')
    expect(said({ ...short, stopped: true })).toBe('₹8,00,000.00 in your bank; all the rest is kept for what is due, and ₹50,000.00 more is needed. QED may move nothing from the bank: it is paused, and that must be covered first.')
  })
})
