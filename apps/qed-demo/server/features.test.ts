/**
 * R15 (D-197): what a household may use is said once, by the server, and the refusal and the interface are built from the same
 * lists (server/features.ts, home-currency.ts RUPEE_ONLY_AREAS). A household outside the rupee is offered only what it may use.
 */
import { describe, expect, it } from 'vitest'
import { featuresOf } from './features.ts'
import { RUPEE_ONLY_AREAS, RUPEE_ONLY_READ_AREAS, rupeeOnlyPattern } from './home-currency.ts'
import { HOME_KINDS } from './programs.ts'

describe('features', () => {
  it('a rupee household may use everything: no area closed, every kind, rupee instruments, US shares, ideas and the lab', () => {
    expect(featuresOf('INR')).toMatchObject({ rupeeHome: true, closed: [], kinds: null, rupeeInstruments: true, usShares: true, ideas: true, lab: true, homeName: 'Indian rupee (INR)' })
  })
  it.each(['USD', 'GBP', 'HKD', 'CNH'] as const)('%s: the rupee-only areas are closed, only the HOME_KINDS may be written, ideas and the lab are closed, and the home currency is named', (c) => {
    const f = featuresOf(c)
    expect(f.rupeeHome).toBe(false)
    expect([...f.closed].sort()).toEqual([...new Set([...RUPEE_ONLY_AREAS, ...RUPEE_ONLY_READ_AREAS])].sort())
    expect(f.kinds!.sort()).toEqual([...HOME_KINDS].sort())
    expect([f.rupeeInstruments, f.ideas, f.lab]).toEqual([false, false, false])
    expect(f.usShares).toBe(c === 'USD') // US shares are bought with US dollars: a rupee or a dollar household
    expect(f.homeName).toMatch(new RegExp(`\\(${c}\\)$`))
  })
  it('the refusal patterns are the lists: the same areas the interface is told are closed', () => {
    expect(rupeeOnlyPattern(RUPEE_ONLY_AREAS).test('/api/ideas/read')).toBe(true)
    expect(rupeeOnlyPattern(RUPEE_ONLY_AREAS).test('/api/lab')).toBe(true)
    expect(rupeeOnlyPattern(RUPEE_ONLY_AREAS).test('/api/home')).toBe(false)
    expect(rupeeOnlyPattern(RUPEE_ONLY_READ_AREAS).test('/api/money')).toBe(true)
    expect(rupeeOnlyPattern(RUPEE_ONLY_AREAS).test('/api/ideasx')).toBe(false)
  })
})
