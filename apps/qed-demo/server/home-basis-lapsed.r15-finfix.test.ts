/**
 * The example opening figures of a household in another home currency are converted at the recorded reference's own
 * observation instant, and the basis says the rate and its source. A household opened after that reference has lapsed
 * (9 Dec 2027: a year after the ECB's set of 9 Dec 2026 was observed; 18 Nov 2027 under the set before it) is told, in one clause of the basis sentence, that its starting
 * figures rest on a rate that was by then out of date. One opened before is told nothing more. SYNTHETIC.
 */
import { describe, expect, it } from 'vitest'
import { basisWords, homeBasis } from './home-currency.ts'
import { DEFAULT_OPENING, defaultsFor, getProfile } from './household.ts'
import { makeKit } from './testkit.ts'

const LAPSED = Date.parse('2027-12-20T09:00:00Z'), BEFORE = Date.parse('2026-11-20T09:00:00Z')

describe('the basis of a household opened after its reference lapsed says so', () => {
  it('after the lapse: one clause names the day the rate went out of date', () => {
    const b = homeBasis('GBP', LAPSED)!
    expect(b.lapsedOn).toBe('9 Dec 2027')
    expect(basisWords(b)).toContain('(historical), a rate that had gone out of date on 9 Dec 2027 when these figures were made, rounded')
  })
  it('before the lapse: nothing more is said', () => {
    const b = homeBasis('GBP', BEFORE)!
    expect(b.lapsedOn).toBeNull()
    expect(basisWords(b)).not.toMatch(/out of date/)
  })
  it('a household opened after the lapse keeps that clause with its stored basis', () => {
    const d = defaultsFor('GBP', LAPSED)
    const k = makeKit({ start: LAPSED, opening: d.opening, profile: { ...d.profile, homeCurrency: 'GBP' } })
    expect(getProfile(k.db, k.userId).homeBasis).toMatchObject({ currency: 'GBP', lapsedOn: '9 Dec 2027' })
    expect(DEFAULT_OPENING.bank).toBeGreaterThan(0)
  })
})
