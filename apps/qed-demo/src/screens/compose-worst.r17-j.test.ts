/**
 * R17 J-POLISH (RISK-237, DELTA-I): the goal preview's worst-case line. It gave a large figure with no word of what it is, and "(illustrative
 * limits)", next to a goal of a few thousand: it now says what the worst case is, in the sign sheet's own words (src/ui/instrument.tsx),
 * and why a goal leaves it as it is. Other kinds keep their line.
 */
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Draft } from '../lib/types.ts'
import { BoundPreview } from './Compose.tsx'

const draft = (o: { illustrative: boolean; before?: number; after?: number; line?: number }): Draft => ({
  kind: 'goal', pillar: 'save', title: 'Save ₹90,000 for New laptop', params: {}, contentHash: 'x',
  authority: { maxPerRun: 1_285_800, maxPerMonth: 1_285_800, expiresAt: Date.parse('2027-07-31T18:29:59Z'), runMode: 'approve', noticeSec: 0 },
  doc: { ceilingPaise: 9_000_000 },
  analysis: { worst: { before: o.before ?? 243_929_000, after: o.after ?? o.before ?? 243_929_000, line: o.line ?? 50_000_000, illustrative: o.illustrative, valid: true } },
} as unknown as Draft)
const text = (kind: string, d: Draft): string => renderToStaticMarkup(createElement(BoundPreview, { draft: d, sellOnly: false, kind, stated: { limits: true, end: true } }))
  .replace(/<[^>]+>/g, '').replace(/ /g, ' ').replace(/\s+/g, ' ')

// the worst-case line alone, as read
const worstLine = (kind: string, d: Draft): string => {
  const m = renderToStaticMarkup(createElement(BoundPreview, { draft: d, sellOnly: false, kind, stated: { limits: true, end: true } })).match(/<p class="pr-cw-worst-line">(.*?)<\/p>/)
  return (m?.[1] ?? '').replace(/<[^>]+>/g, '').replace(/ /g, ' ').replace(/\s+/g, ' ').trim()
}

describe('the goal preview says what its worst-case figure is', () => {
  // R17 J-WORDS: the line grew to 49 words (the definition, then J-FIX-D's list of what it subtracts) and took amending a signed goal to
  // 327 words in view, past the R16 word goal of 300 (browser/tests/r17-i-ux.spec.ts:79). A goal never changes the worst case, so its line
  // says that in words, with no figure; the worst case's definition stays under "All figures" (Follows). A figure is named only when it
  // matters to the goal: when it is below the floor and a run would be refused.
  it('a goal: says in words that it leaves the worst case as it is, with no figure and no "(illustrative limits)"', () => {
    for (const illustrative of [true, false]) {
      const t = worstLine('goal', draft({ illustrative }))
      expect(t).toBe('A goal does not change your worst case: its money stays yours.')
      expect(t).not.toMatch(/₹|illustrative/)
    }
  })
  it('a goal below the floor names the worst case and the floor, and that a run would be refused today', () => {
    expect(worstLine('goal', draft({ illustrative: false, before: 40_000_000, line: 50_000_000 }))).toBe('A goal does not change your worst case: its money stays yours. Your worst case, ₹4,00,000, is below your floor of ₹5,00,000, so a run would be refused today.')
  })
  it('another kind keeps its line', () => {
    expect(text('invest', draft({ illustrative: true, before: 243_929_000, after: 242_929_000 }))).toContain('Worst case ₹24,39,290 now, ₹24,29,290 after one run; ₹19,29,290 above your floor (illustrative limits).')
  })
})

/**
 * R17 J-FIX-D: the worst case (server/valuation.ts, gHat) subtracts the card, what certainly falls due in the next 30 days and the orders
 * waiting to fill, not the loans: "less what you owe" was untrue for a household with a loan (Home's net worth ₹1,80,000 beside a worst
 * case of ₹24,46,050). The goal line, the preview's "How these are worked out" and the sign sheet (src/ui/instrument.tsx) say what it subtracts.
 */
describe('the worst case says what it subtracts, wherever it is explained', () => {
  const SAYS = 'less what you owe on your card, what falls due in the next 30 days and any order waiting to fill'
  it('the goal line, the preview\'s explanation and the sign sheet name the card, what falls due and the orders waiting, not "what you owe"', () => {
    for (const file of ['./Compose.tsx', '../ui/instrument.tsx']) {
      const src = readFileSync(new URL(file, import.meta.url), 'utf8')
      expect(src, file).not.toMatch(/less what you owe[.<]/)
      expect(src, file).toContain(SAYS)
    }
    expect(readFileSync(new URL('./Compose.tsx', import.meta.url), 'utf8')).toContain(`<p>The worst case is all you have if prices fall to your limits, ${SAYS}.</p>`)
  })
})
