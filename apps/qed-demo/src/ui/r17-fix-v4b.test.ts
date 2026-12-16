/**
 * R17 FIX-V4b: the walk's and the screenshot reading's interface faults. Source and stylesheet scans for the layout ones (the
 * spec browser/tests/r17-visual-fixes-v4.spec.ts draws them), rendered output where a formatter is involved.
 */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { fmt, keepFigure, setHomeCurrency } from '../lib/core.ts'
import { minor } from './certificate.tsx'
import { compactInr } from './charts.tsx'

const read = (p: string): string => readFileSync(new URL(p, import.meta.url), 'utf8')
const lineWith = (src: string, needle: string): string => src.split('\n').find((l) => l.includes(needle)) ?? ''
/** The declarations of the first rule whose selector list contains `selector` exactly. */
const rule = (css: string, selector: string): string => {
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) if (m[1]!.split(',').map((s) => s.trim()).includes(selector)) return m[2]!
  return ''
}
const NBSP = '\u00a0'

describe('W2: Home says what the held money is held for', () => {
  it("uses Spend's words, not 'Held for orders'", () => {
    const home = read('../screens/Home.tsx')
    expect(lineWith(home, 'data-reserve="kept"') + '\n' + home).not.toMatch(/Held for orders<\/span>/)
    expect(home).toContain('Held for orders and payments on hold</span>')
  })
})

describe('S-1: a button the sheet refuses is not offered as enabled', () => {
  it('Buy is disabled under "Cannot buy"', () => {
    const l = lineWith(read('../screens/ChinaHk.tsx'), "aria-label={`Buy ${x.name}`}")
    expect(l).toContain('disabled={!r.buy.ok}')
  })
})

describe('W7: the two controls under the count do not overlap (WCAG 2.5.8)', () => {
  const css = read('../styles/screens/activity.css')
  for (const sel of ['.ac-count-clear', '.ac-states-toggle']) {
    it(`${sel} has no negative margin`, () => expect(rule(css, sel)).not.toMatch(/margin-(block|top|bottom)[^:]*:\s*-/))
  }
})

describe('W7 (the cause)', () => {
  it('the shared .linkish negative margin is cancelled on the clear button', () => {
    expect(rule(read('../styles/screens/activity.css'), '.ac-count-clear')).toMatch(/margin-block:\s*0/)
  })
})

describe('W4: the split income fund field has a line of its own below 760 px', () => {
  it('.pr-cw-leg-what takes the whole line when the leg wraps', () => {
    const css = read('../styles/screens/protect.css')
    expect(css).toMatch(/\.pr-cw-leg \{ flex-wrap: wrap; \}\s*\.pr-cw-leg-what \{ flex: 1 1 100%; \}/)
  })
})

describe('W5: a sentence is not drawn as a button', () => {
  it('the closed Trade tab names the desk in a sentence with a plain link', () => {
    const l = lineWith(read('../screens/Holdings.tsx'), 'open the China and Hong Kong desk')
    expect(l).not.toContain('className="btn')
    expect(l).toContain('<Link to="/holdings?market=china-hk">open the China and Hong Kong desk</Link>')
  })
})

describe('W6: a row header in the access log is not a pill', () => {
  it('th[scope=row] has no radius or fill', () => {
    const d = rule(read('../styles/screens/records.css'), '.yd-table tbody th[scope="row"]')
    expect(d).toMatch(/border-radius:\s*0/)
    expect(d).toMatch(/background:\s*none/)
  })
})

describe('W8: a code stays with its amount', () => {
  afterEach(() => setHomeCurrency('INR'))
  it('the certificate card and the compact figure join the code and the digits', () => {
    expect(minor(41_900, 'HKD')).toBe(`HKD${NBSP}419`)
    setHomeCurrency('HKD')
    expect(compactInr(4_800_000)).toBe(`HKD${NBSP}48k`)
    expect(fmt.money(41_900, true)).toBe(`HKD${NBSP}419.00`)
  })
  it('sentences the interface writes go through keepFigure', () => {
    expect(keepFigure('HKD 419.00')).toBe(`HKD${NBSP}419.00`)
    expect(lineWith(read('../screens/Passbook.tsx'), 'const rupees =')).toContain('keepFigure(')
    expect(read('../screens/Activity.tsx')).toMatch(/keepFigure\(homeMoneyExact\(max\)\)/)
    expect(lineWith(read('../screens/Security.tsx'), 'rupeeHome && stated')).toContain('fmt.exact(minor)')
    expect(lineWith(read('../screens/Accounts.tsx'), 'return `, of which')).toContain('${code}\\u00a0${diff')
    expect(lineWith(read('../screens/Lab.tsx'), 'from Treasury bills')).toContain('USD\\u00a0${h.usd')
    expect(lineWith(read('../screens/Record.tsx'), '<h1>{keepFigure')).toContain('keepFigure(a.what)')
    expect(lineWith(read('../screens/Activity.tsx'), 'className="ac-e-title"')).toContain('keepFigure(e.what)')
    expect(lineWith(read('../screens/Pay.tsx'), 'className="ps-what"')).toContain('keepFigure(a.what)')
  })
})

describe('W8 (more places a code and its amount were split)', () => {
  it('Home one-line notices, spending figures and sentences, and the chart axis keep the figure whole', () => {
    expect(read('../screens/Home.tsx')).toContain('const whole = keepFigure(text.trim())')
    expect(lineWith(read('./spending.tsx'), 'export const moneyOf')).toContain('keepFigure(')
    expect(lineWith(read('../screens/Spending.tsx'), 'className="spb-line"')).toContain('keepFigure(v.sentence)')
    expect(lineWith(read('./charts.tsx'), 'export const axisLabel')).toContain('keepFigure(homeMoneyCompact(minor))')
  })
})

describe('W8: a payer\'s title on Pay', () => {
  it('keeps the figure whole', () => {
    const pay = read('../screens/Pay.tsx')
    expect(pay).toContain('{keepFigure(payer.title)}')
    expect(pay).toContain('{keepFigure(p.title)}')
  })
})

describe('S-2, S-3', () => {
  it('"Each gap" shows a disclosure marker', () => {
    expect(rule(read('../styles/screens/protect.css'), '.pr-sg-more-d > summary')).toMatch(/display:\s*list-item/)
  })
  it('the fingerprint breaks only between its groups', () => {
    const d = rule(read('../styles/components.css'), '.fingerprint .code')
    expect(d).toMatch(/word-break:\s*normal/)
    expect(d).toMatch(/overflow-wrap:\s*normal/)
    expect(fmt.hash('40b02791aaaaaaaabb')).toBe('40b02791 aaaaaaaa')
  })
})

describe('G-SMALL W7: the two controls under the count are 44 px tall, and DESIGN.md says 44 in both places', () => {
  const css = read('../styles/screens/activity.css')
  for (const sel of ['.ac-count-clear', '.ac-states-toggle']) {
    it(`${sel} is at least 44 px tall`, () => expect(rule(css, sel)).toMatch(/min-height:\s*44px/))
  }
  it('the design record names no smaller target', () => {
    const d = readFileSync(new URL('../../DESIGN.md', import.meta.url), 'utf8')
    expect(d).not.toMatch(/controls 40 px or more/)
    expect(d).not.toMatch(/32 px for small\s+ones beside text/)
  })
})
