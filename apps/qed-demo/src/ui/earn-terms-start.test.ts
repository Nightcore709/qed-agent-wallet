import { describe, expect, it } from 'vitest'
import { choiceFields, choiceMissing, choiceMissingSentence, defaultChoice, PERIODS } from './earn-terms.tsx'

/** R17 H-FIX (G-FORMS2 item 4): Earn's work terms start empty and are the person's own; QED's usual figure stands beside each (Suggest). */
describe('Earn\'s work terms start empty', () => {
  it('no period, outcome or share is chosen to begin with, and each is asked for by the server\'s own field name', () => {
    const c = defaultChoice()
    for (const k of PERIODS) { expect(c.days[k]).toBeNull(); expect(c.onTimeout[k]).toBeNull() }
    expect(Object.keys(choiceMissing(c)).sort()).toEqual(['answerDays', 'answerOnTimeout', 'decisionDays', 'decisionOnTimeout', 'evidenceDays', 'evidenceOnTimeout', 'reviewDays', 'reviewOnTimeout'])
  })
  it('states nothing the person did not choose', () => {
    const f = choiceFields(defaultChoice(), false)
    expect(f).toEqual({ onTimeout: {} })
  })
  it('a split without its share is still missing; with every choice made nothing is', () => {
    const c = defaultChoice()
    for (const k of PERIODS) { c.days[k] = 3; c.onTimeout[k] = { kind: 'release' } }
    expect(choiceMissing(c)).toEqual({})
    c.onTimeout.review = { kind: 'split' }
    expect(choiceMissing(c)).toEqual({ reviewEarnerPct: 'Enter your share, 1 to 99.' })
    c.onTimeout.review = { kind: 'split', earnerPct: 40 }
    expect(choiceMissing(c)).toEqual({})
    expect(choiceFields(c, false).reviewDays).toBe(3)
  })
  it('names what is missing in one sentence by the button, and says nothing when nothing is', () => {
    expect(choiceMissingSentence(choiceMissing(defaultChoice()))).toBe('Nothing was sent. Choose 4 review periods and 4 outcomes in the terms: each is marked above.')
    expect(choiceMissingSentence({})).toBe('')
  })
})
