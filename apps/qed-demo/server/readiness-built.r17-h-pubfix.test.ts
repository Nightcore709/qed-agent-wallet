/**
 * R17 H-PUBFIX (CLAIMS-H, item 3): what /readiness says QED does today is true for every home. The parts that work in rupees
 * only are closed to a household whose home currency is another (server/parts-table.ts, RUPEE_HOME rows: earning through
 * escrow, paying abroad, the blockchain wallet among them), so "every money task works today" is said of a rupee household,
 * and a household in another currency is told what it uses.
 */
import { describe, expect, it } from 'vitest'
import { PARTS } from './parts-table.ts'
import { personReadiness, readiness } from './readiness.ts'

describe('what /readiness says is built holds for every home currency', () => {
  it('some parts work in rupees only, so the "every money task" line names the rupee household and what another home uses', () => {
    const rupeesOnly = PARTS.filter((p) => !p.homes.USD.open && p.homes.INR.open).map((p) => p.id)
    expect(rupeesOnly).toContain('earn.change')
    const p = personReadiness(readiness()) as { built: { title: string; says: string }[] }
    const every = p.built.find((b) => b.title === 'Every money task, end to end')!
    expect(every.says).toBe('Paying, saving, investing, earning and protecting a rupee household all work end to end today; a household in another currency uses every part that works in its own currency.')
  })
})
