/**
 * R17 H-PUBFIX (DELTA-H H-05): the foot of /readiness, "what each one needs", said in plain words. The research's own words carry
 * its internal statuses ("(Hypothesis-NV)", "(NV)", "unresolved: not researched", register ids, "off in this build"); a person
 * reads what each route needs instead, and the research stays the source an operator reads at GET /api/legal.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { legalView } from '../../server/legal.ts'
import { routeNeeds } from './legal-routes.tsx'

type Cell = { jurisdiction: string; open: boolean; verdicts: string[]; missing: string; labels: string[] }
const RESEARCH_STATUS = /\bNV\b|Hypothesis|Verified|Analysis|\(S\)|\(R\)|not researched|unresolved|\bR\d+\b|\bN-\d+|this build|\bv1\b|legal review|Not offered|Unclassified|Architecture only/

describe('the foot of /readiness says what each route needs, never a research status', () => {
  const v = legalView() as { capabilities: { id: string; cells: Cell[] }[] }
  const cells = v.capabilities.flatMap((c) => c.cells)

  it('every route of the research, in plain words', () => {
    expect(cells.length).toBeGreaterThan(30)
    for (const cell of cells) {
      const w = routeNeeds(cell)
      expect(w.length, cell.jurisdiction).toBeGreaterThan(10)
      expect(w, `${cell.jurisdiction}: ${w}`).not.toMatch(RESEARCH_STATUS)
    }
  })

  it('each kind of route says what it needs', () => {
    const c = (verdicts: string[], open = false): Cell => ({ jurisdiction: 'IN', open, verdicts, missing: 'x (NV)', labels: ['Hypothesis-NV'] })
    expect(routeNeeds(c(['P']))).toBe('An agreement with a licensed partner.')
    expect(routeNeeds(c(['L']))).toBe('A licence or registration of QED\'s own.')
    expect(routeNeeds(c(['P', 'C']))).toBe('An agreement with a licensed partner, or counsel\'s confirmation of how the law classifies it.')
    expect(routeNeeds(c(['L', 'C']))).toBe('A licence or registration of QED\'s own, or counsel\'s confirmation of how the law classifies it.')
    expect(routeNeeds(c(['L', 'P']))).toBe('A licence or registration of QED\'s own, or an agreement with a licensed partner.')
    expect(routeNeeds(c(['C']))).toBe('Counsel\'s confirmation of how the law classifies it.')
    expect(routeNeeds(c(['X']))).toBe('By design, QED never holds client money or takes deposits: your bank does.')
    expect(routeNeeds(c(['O']))).toBe('Shown to its owner only, under the provider\'s terms.')
    expect(routeNeeds(c(['build']))).toBe('QED\'s own software, the same in every country.')
    expect(routeNeeds(c([]))).toBe('Counsel\'s confirmation of the route.')
    expect(routeNeeds(c(['P'], true))).toBe('Open under a recorded agreement.')
  })

  it('the page renders neither the research\'s labels nor its own words', () => {
    const src = readFileSync(join(import.meta.dirname, 'legal-routes.tsx'), 'utf8')
    expect(src).not.toMatch(/cell\.labels/)
    expect(src).not.toMatch(/cell\.missing/)
    expect(src).not.toMatch(/in the research's words/)
  })
})
