/** R17 I-MINOR 3: an instruction's empty "What it has done" says when it next acts, not only that nothing has happened. */
import { describe, expect, it } from 'vitest'
import { noRunsWords } from './Instructions.tsx'

describe('noRunsWords', () => {
  it('names when it next acts, with its sub-line', () => {
    expect(noRunsWords({ text: '17 Jan, 9:00 am', sub: 'in 3 days' })).toBe('It has not been due yet. Next: 17 Jan, 9:00 am (in 3 days). Each time it is due appears here, done, refused or missed, with the reason.')
  })
  it('works without a sub-line', () => {
    expect(noRunsWords({ text: 'When salary or earnings arrive' })).toBe('It has not been due yet. Next: when salary or earnings arrive. Each time it is due appears here, done, refused or missed, with the reason.')
  })
})
