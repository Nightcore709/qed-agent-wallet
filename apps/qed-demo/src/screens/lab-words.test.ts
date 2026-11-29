/**
 * R15: the Portfolio lab's words that must not drift. The no-forecast sentence on the screen is the server's (the forecasting
 * decision record of 29 Nov 2026); the first screen says the three plain facts; the removed sections stay removed.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { NO_FORECAST } from '../../server/lab-catalogue.ts'

const lab = readFileSync(join(import.meta.dirname, 'Lab.tsx'), 'utf8')

describe('the Portfolio lab says what it is', () => {
  it('the no-forecast sentence is the same words as the server\'s', () => {
    expect(lab).toContain(`export const NO_FORECAST = '${NO_FORECAST}'`)
  })
  it('the first screen states past results, no forecasts, and not an order or advice; the methodology is one page of its own', () => {
    const plain = lab.slice(lab.indexOf('<ul className="lb-plain"'), lab.indexOf('</ul>', lab.indexOf('<ul className="lb-plain"')))
    for (const w of ['Past results.', 'No forecasts.', 'Not an order, not advice.']) expect(plain).toContain(`<b>${w}</b>`)
    expect(lab).toContain("query.get('view') === 'method' ? <Method />")
    expect(lab).not.toMatch(/What this lab does not do/)
    expect(lab).not.toMatch(/times the forecast/)
  })
})
