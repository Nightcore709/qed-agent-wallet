/**
 * R17 round K (the lead's crawl of H22's receipts on the review build, 16 Dec 04:43): 30 of the example's 74 receipts, its past fund and
 * share orders, drew "This page could not be drawn": their fills carry no price evidence (the example's past is written from the prices
 * recorded for each day, with no market snapshot), and the receipt read `evidence.provider` of every fill. A fill without evidence now
 * says what it can: a fund's NAV day, or that no price record was kept with the fill.
 */
import { describe, expect, it } from 'vitest'
import { evidenceText } from './Record.tsx'

const fill = { id: 'pvf_1', executedAt: Date.parse('2026-07-01T10:00:00+05:30'), navDate: '2026-07-01', qty: '15455', price: '97.05', amount: '149993', fee: '0', tax: '7', cashAt: null }

describe('a fill without price evidence (the example household\'s past orders)', () => {
  it('a fund\'s fill names the NAV day it was allotted at', () => {
    expect(evidenceText(fill as never, true)).toMatch(/^The NAV for .+, as published\.$/)
  })
  it('a share\'s fill says no price record was kept with it', () => {
    expect(evidenceText({ ...fill, navDate: null } as never, false)).toBe('No price record was kept for this fill.')
  })
})
