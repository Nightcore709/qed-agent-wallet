/**
 * R15 (D-197): what a household may use is said once, by the server, and the refusal and the interface are built from the same
 * lists (server/features.ts). A household outside the rupee is offered only what it may use.
 *
 * R17 (ADR-5 decision 14): the lists are rows of one table now (server/parts-table.ts), so nothing exports them. The two below are
 * the lists as they stood in home-currency.ts, written out: the first step that opens an area changes them here on purpose.
 */
import { describe, expect, it } from 'vitest'
import { featuresOf } from './features.ts'
import { gate, partOfRoute } from './parts-table.ts'
import { HOME_KINDS } from './programs.ts'

const RUPEE_ONLY_AREAS = ['fx', 'abroad', 'desk', 'vault', 'earn', 'bounties', 'chain-books', 'commerce', 'ideas', 'lab', 'wallet-proposals', 'revocations']
const RUPEE_ONLY_READ_AREAS = ['fx', 'money', 'abroad', 'desk', 'bounties', 'chain-books', 'commerce', 'ideas', 'lab']
/** R17 CARDS (the review of 10 Dec, M4): the card programme is a US card in US dollars, so its area is closed to every home but the US dollar. */
const DOLLAR_ONLY_AREAS = ['cards']

describe('features', () => {
  it('a rupee household may use everything but the dollar-only card programme: every kind, rupee instruments, US shares, ideas and the lab', () => {
    expect(featuresOf('INR')).toMatchObject({ rupeeHome: true, closed: DOLLAR_ONLY_AREAS, kinds: null, rupeeInstruments: true, usShares: true, ideas: true, lab: true, homeName: 'Indian rupee (INR)' })
  })
  it.each(['USD', 'GBP', 'HKD', 'CNH'] as const)('%s: the rupee-only areas are closed, only the HOME_KINDS may be written, ideas and the lab are closed, and the home currency is named', (c) => {
    const f = featuresOf(c)
    expect(f.rupeeHome).toBe(false)
    expect([...f.closed].sort()).toEqual([...new Set([...RUPEE_ONLY_AREAS, ...RUPEE_ONLY_READ_AREAS, ...(c === 'USD' ? [] : DOLLAR_ONLY_AREAS)])].sort())
    expect(f.kinds!.sort()).toEqual([...HOME_KINDS].sort())
    expect([f.rupeeInstruments, f.ideas, f.lab]).toEqual([false, false, false])
    expect(f.usShares).toBe(c === 'USD') // US shares are bought with US dollars: a rupee or a dollar household
    expect(f.homeName).toMatch(new RegExp(`\\(${c}\\)$`))
  })
  it('the refusal is read off the same table: the same areas the interface is told are closed', () => {
    // a change, or a read, by a household whose home currency is the US dollar
    const refused = (method: string, path: string): boolean => gate(partOfRoute(method, path, 'operator'), true, { home: () => 'USD', country: () => 'IN' })?.code === 'rupees_only'
    expect(refused('POST', '/api/ideas/read')).toBe(true)
    expect(refused('POST', '/api/lab')).toBe(true)
    expect(refused('POST', '/api/home')).toBe(false)
    expect(refused('GET', '/api/money')).toBe(true)
    expect(refused('POST', '/api/ideasx')).toBe(false) // not the ideas area; the table has no part for it at all, so it is refused as a route with none
    expect(partOfRoute('POST', '/api/ideasx', 'operator')).toBeNull()
  })
})
