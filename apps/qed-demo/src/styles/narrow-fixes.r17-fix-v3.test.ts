/**
 * R17 FIX-V3 (C-13b, L-2): the narrow-phone rules, read from the stylesheets (the spec measures them in a browser).
 *  - the readiness figures stand one to a row at 400 px and below, and the safeguards level figure is sized to its card
 *    (13cqi) at 479 px and below, inside a size container, so neither runs past its panel at 320 px;
 *  - the trade ticket's terms (Most, Costs, Risk) put the sentence under the label at 479 px and below.
 */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const css = (f: string): string => readFileSync(new URL(`./screens/${f}`, import.meta.url), 'utf8')
const block = (src: string, head: RegExp): string => { const m = head.exec(src); if (!m) return ''; let i = src.indexOf('{', m.index), d = 0, j = i; for (; j < src.length; j++) { if (src[j] === '{') d++; else if (src[j] === '}' && --d === 0) break } return src.slice(i + 1, j) }

it('C-13b: readiness figures stack at 400 px and below', () => {
  const b = block(css('protect.css').slice(css('protect.css').indexOf('R17 FIX-V3: at 320')), /@media \(max-width: 400px\)/)
  expect(b).toMatch(/\.pr-rd-figs\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/)
})
it('C-13b: the safeguards level figure is sized to its container at 479 px and below', () => {
  const b = block(css('protect.css'), /@media \(max-width: 479px\)\s*\{\s*\.pr-sg-level \{/)
  expect(b).toMatch(/\.pr-sg-level\s*\{[^}]*container-type:\s*inline-size/)
  expect(b).toMatch(/\.pr-sg-level-v\s*\{[^}]*font-size:\s*min\(var\(--t-fig-l\),\s*13cqi\)/)
})
it('L-2: the ticket terms stack at 479 px and below', () => {
  const b = block(css('grow.css'), /@media \(max-width: 479px\)\s*\{\s*\.tk-terms/)
  expect(b).toMatch(/\.tk-terms > div\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/)
})
