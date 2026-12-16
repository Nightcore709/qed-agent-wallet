/**
 * R17 FIX-V5 (M-1, M-2, W8): large text, read from the stylesheets and the sources (browser/tests/r17-text-200-v5.spec.ts draws them).
 *  - M-1: a grid column with a fixed rem minimum is wider than a 375 px screen once the text is at 200% (a rem is 32 px there):
 *    every `minmax(Nrem, ...)` of a grid a page can reach is `minmax(min(Nrem, 100%), ...)`.
 *  - M-2: a figure is never broken inside its digits: Save's facts do not take `overflow-wrap: anywhere`, and step to one column
 *    by a width in rem, which doubles with the text.
 *  - W8: sentences the server writes are drawn through `keepFigure`, so a code is not parted from its amount.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '')
const css = (f: string): string => strip(readFileSync(new URL(`./${f}`, import.meta.url), 'utf8'))
const src = (f: string): string => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')

describe('M-1: no grid column holds a fixed rem minimum wider than the screen', () => {
  const dir = new URL('./', import.meta.url)
  const files = [...readdirSync(dir).filter((f) => f.endsWith('.css')), ...readdirSync(new URL('./screens/', import.meta.url)).filter((f) => f.endsWith('.css')).map((f) => `screens/${f}`)]
  /** Fixed minimums in rem that the review listed as unreachable at 375 px or that hold small text (a bar, a chip) and may stay. */
  const LISTED_OTHER = new Set<string>()
  it('every minmax(Nrem, ...) of a repeat(auto-fit|auto-fill) is wrapped in min(Nrem, 100%)', () => {
    const bad: string[] = []
    for (const f of files) {
      for (const m of css(f).matchAll(/repeat\(auto-(?:fit|fill),\s*minmax\(\s*([0-9.]+rem)\s*,/g)) bad.push(`${f}: ${m[0]}`)
    }
    expect(bad.filter((b) => !LISTED_OTHER.has(b))).toEqual([])
  })
  it.each([
    ['screens/grow.css', '.gr-entries ul, .gr-entries-list', 'min(15rem, 100%)'],
    ['screens/grow.css', '.gr-auto-cards', 'min(17rem, 100%)'],
    ['screens/grow.css', '.gr-alloc-cols', 'min(15rem, 100%)'],
    ['screens/idea.css', '.ix-asked', 'min(13rem, 100%)'],
    ['screens/grow-compare.css', '.gc-win dl', 'min(10.5rem, 100%)'],
    ['screens/grow-compare.css', '.gc-risk dl', 'min(12rem, 100%)'],
    ['screens/cnhk.css', '.cnhk-sessions', 'min(14rem, 100%)'],
  ])('%s %s', (f, sel, want) => {
    const m = new RegExp(`${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(css(f))
    expect(m?.[1]).toContain(want)
  })
  it('the stress list and the allocation row hold their first column to a share of the row', () => {
    expect(css('screens/stress.css')).toContain('minmax(min(10rem, 40%), 1fr) minmax(0, 2fr)')
    expect(css('screens/grow.css')).toContain('minmax(min(8rem, 30%), 12rem)')
  })
})

describe('M-2: Save\'s facts draw a figure whole', () => {
  const save = css('screens/save.css')
  it('the facts value does not break inside a word', () => {
    const m = /\.sv-auto-facts dd\s*\{([^}]*)\}/.exec(save)
    expect(m?.[1]).not.toMatch(/overflow-wrap:\s*anywhere|word-break:\s*break-all/)
  })
  it('the facts step to one column by a width in rem, which grows with the text', () => {
    const heads = [...save.matchAll(/@container \(max-width:\s*([^)]+)\)\s*\{\s*\.sv-auto-facts \{/g)].map((m) => m[1])
    expect(heads).toEqual(['27.5rem'])
  })
})

describe('W8: the interface draws the server\'s sentences through keepFigure', () => {
  it.each([
    ['ui/goal.tsx', 'keepFigure(g.rule)'],
    ['screens/Record.tsx', 'keepFigure(plain ? plainReason(c.detail) : c.detail)'],
    ['screens/JudgeDemo.tsx', 'keepFigure(c.detail)'],
    ['screens/Ask.tsx', 'keepFigure(c.detail || c.name)'],
    ['screens/WalletInline.tsx', 'keepFigure(plain(c.detail || c.rule))'],
    ['screens/Vault.tsx', 'keepFigure(plain(c.detail))'],
    ['ui/revocation.tsx', 'keepFigure(c.detail)'],
  ])('%s', (f, needle) => { expect(src(f)).toContain(needle) })
})
