/**
 * G-SMALL (14 Dec 2026): four faults at 320 px with 200% text, held by stylesheet scans (the browser walk is r17-text-200-v5.spec.ts).
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = (p: string): string => readFileSync(new URL(`../styles/${p}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const decl = (sheet: string, selector: string): string[] => [...sheet.matchAll(/(?<=^|[{}])\s*([^{}@]+)\{([^{}]*)\}/g)].filter((m) => m[1]!.split(',').map((s) => s.trim()).includes(selector)).map((m) => m[2]!)

describe('Save: the held list never draws a figure past its panel', () => {
  it('the list has one column that can shrink below its widest row', () => {
    expect(decl(css('screens/save.css'), '.sv-held-list').join(' ')).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\)/)
  })
  it('the total is set in body size on a phone, where a code and its digits at the larger size outrun the panel', () => {
    expect(css('screens/save.css')).toMatch(/@media \(max-width: 480px\)\s*\{[^@]*\.sv-held-list > \.total dd\s*\{[^}]*font-size:\s*var\(--t-body\)/)
  })
  it('the label may shrink to a short basis so a long figure wraps under it', () => {
    expect(decl(css('screens/save.css'), '.sv-held-list dt').join(' ')).toMatch(/flex:\s*1 1 (\d+(\.\d+)?)(em|rem|ch)/)
  })
})
describe('Home: a payee name in the days-money-moves list is not broken inside a word', () => {
  const c = css('components.css')
  it('the amount drops under the name on a narrow screen and the name breaks only where it must', () => {
    expect(c).toMatch(/@media \(max-width: 480px\)\s*\{[^@]*\.cv-events li\s*\{[^}]*grid-template-columns:\s*20px minmax\(0, 1fr\)/)
    expect(decl(c, '.cv-what').join(' ')).toMatch(/overflow-wrap:\s*break-word/)
  })
})
describe('Earn: the four steps stack on a narrow screen and their words stay in their tiles', () => {
  const c = css('screens/earn.css')
  // in em, as every width step of Earn is (text-200.r17-fix-v4a.test.ts, W1): 30em is 480 px at the default text size
  it('one column at 30em (480 px at default text) or less', () => expect(c).toMatch(/@media \(max-width: 30em\)\s*\{[^@]*\.er-steps\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/))
  it('a long word breaks inside its tile', () => expect(decl(c, '.er-steps > li').join(' ')).toMatch(/overflow-wrap:\s*(anywhere|break-word)/))
})
describe('Safeguards: the verdict stamp stays inside the screen', () => {
  it('it may be as wide as its column and wraps its words', () => {
    const d = decl(css('screens/protect.css'), '.pr-rd-stamp').join(' ')
    expect(d).toMatch(/max-width:\s*100%/)
    expect(d).toMatch(/overflow-wrap:\s*(anywhere|break-word)/)
  })
})
