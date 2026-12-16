/**
 * R17 FIX-V3 (L-1): a limit is shown exactly. The Bound row and an instruction's "One run" wrote the limit with the rounding money
 * formatter, so 5,000.50 read as 5,001. Rupee and Hong Kong dollar homes, a limit with minor units.
 */
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, describe, expect, it } from 'vitest'
import { setHomeCurrencySource } from '../../shared/home-money.ts'
import { Bound } from './instrument.tsx'

const text = (h: string): string => h.replace(/<[^>]+>/g, ' ').replace(/ /g, ' ').replace(/\s+/g, ' ')
afterAll(() => setHomeCurrencySource(() => 'INR'))

describe('limits are written exactly (L-1)', () => {
  for (const [home, sign] of [['INR', '₹'], ['HKD', 'HKD ']] as const) {
    it(`${home}: Bound keeps the limit's minor units`, () => {
      setHomeCurrencySource(() => home)
      const t = text(renderToStaticMarkup(createElement(Bound, { used: 100_025, limit: 500_050, period: 'this month' })))
      expect(t).toContain(`of ${sign}5,000.50 this month`)
      expect(t).toContain(`${sign}4,000.25 left`)
      expect(t).toContain(`${sign}1,000.25 used`)
    })
  }
  it('an instruction\'s "One run" figure uses the exact formatter', () => {
    const src = readFileSync(new URL('../screens/Instructions.tsx', import.meta.url), 'utf8')
    const line = src.split('\n').find((l) => l.includes('<p className="k">One run</p>')) ?? ''
    expect(line).toContain('fmt.exact(a.maxPerRun)')
    expect(line).not.toContain('fmt.money(')
  })
})
