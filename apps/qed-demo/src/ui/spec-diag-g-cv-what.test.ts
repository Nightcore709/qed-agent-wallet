/**
 * SPEC-DIAG-G (14 Dec 2026): Home's days-money-moves list at 1280 px with the text at 200% drew the amount over its name
 * ("−HKD 2,550.00" over "Loan instalments", and "−₹30,000.00" in a rupee household; r17-text-200.spec.ts:208 on 1ad4cf6f).
 * Cause: G-SMALL (8b0c69bd) set `.cv-what` to overflow-wrap: break-word, which it keeps on purpose (a name is not broken inside a
 * word where it fits, g-small-text200.test.ts). But `.cv-what` is itself a grid: its one implicit column is `auto`, so it cannot
 * shrink below the name's longest word, and in a 236 px cell squeezed by a 200% amount the name ran past its own column under the
 * amount (with `anywhere` that minimum had been one letter). Its column may now shrink to the space it is given; the name then
 * wraps inside it, breaking a word only where the word alone does not fit.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('../styles/components.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const decl = (selector: string): string => [...css.matchAll(/(?<=^|[{}])\s*([^{}@]+)\{([^{}]*)\}/g)].filter((m) => m[1]!.split(',').map((s) => s.trim()).includes(selector)).map((m) => m[2]!).join(' ')

describe('Home: a name in the days-money-moves list stays in its own column', () => {
  it('the name\'s grid has one column that can shrink below its longest word', () => {
    expect(decl('.cv-what')).toMatch(/display:\s*grid/)
    expect(decl('.cv-what')).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\)/)
  })
  it('and still breaks a word only where it must (G-SMALL)', () => expect(decl('.cv-what')).toMatch(/overflow-wrap:\s*break-word/))
})
