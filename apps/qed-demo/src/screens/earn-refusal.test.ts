import { describe, expect, it } from 'vitest'
import { earnRefusal, milestoneEmpty } from './earn-refusal.ts'

// R17 DELTA-G D-05: Earn's refusal by "Open this job" names the fields it needs, as the composers do ("3 fields need your answer"
// named none), and an empty milestone field is marked red where the milestones' message is shown.
describe('earnRefusal (D-05)', () => {
  it('names each field the job needs', () => {
    expect(earnRefusal({ title: 'x', client: 'x', milestones: 'x' })).toBe('Nothing was opened. Fill in the work, the client and the milestones: each is marked above.')
    expect(earnRefusal({ client: 'x' })).toBe('Nothing was opened. Fill in the client: it is marked above.')
  })
  it('counts a term it has no name for, never drops it', () => {
    expect(earnRefusal({ title: 'x', reviewDays: 'x' })).toBe('Nothing was opened. Fill in the work and one term: each is marked above.')
    expect(earnRefusal({ a: 'x', b: 'x' })).toBe('Nothing was opened. Fill in 2 terms: each is marked above.')
  })
  it('says nothing when nothing is refused', () => {
    expect(earnRefusal({})).toBe('')
  })
})

describe('milestoneEmpty (D-05)', () => {
  it('marks an empty title or a missing or zero amount', () => {
    expect(milestoneEmpty({ title: '', amount: 500 })).toEqual({ title: true, amount: false })
    expect(milestoneEmpty({ title: 'Design', amount: null })).toEqual({ title: false, amount: true })
    expect(milestoneEmpty({ title: 'Design', amount: 0 })).toEqual({ title: false, amount: true })
    expect(milestoneEmpty({ title: 'Design', amount: 500 })).toEqual({ title: false, amount: false })
  })
})
