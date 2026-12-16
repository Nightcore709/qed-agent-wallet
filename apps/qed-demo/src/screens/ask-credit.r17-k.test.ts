/**
 * R17 K-UI (the lead, 16 Dec, from the H15 walks): an answer to "is now a good time to invest" that QED wrote from the records, because
 * the reply it was given did not have the required shape, was credited twice: "Written by a scripted test double, not a model" over it,
 * and "... written by QED" inside it. One true credit only (ask-words.ts writtenByShown).
 */
import { describe, expect, it } from 'vitest'
import { writtenByParts, writtenByShown } from './ask-words.ts'

describe('one writer for what a turn shows', () => {
  it('QED wrote it from the records: the header says so, and whose reply was set aside', () => {
    expect(writtenByShown({ provider: 'scripted', model: 'scripted-test-double', latencyMs: 1 }, 'records'))
      .toEqual({ who: 'Written by QED from your records: the scripted test double\'s reply did not have the required shape', detail: [] })
    const model = writtenByShown({ provider: 'anthropic-sdk', model: 'claude-opus-5-5', latencyMs: 9_100, usage: { tier: 'demanding', costUsd: 0.05 } }, 'records')
    expect(model.who).toBe('Written by QED from your records: the reply of Claude Opus 5.5 did not have the required shape')
    expect(model.detail).toEqual(['in 9.1 seconds', 'a demanding question', 'US$0.05'])
    expect(model.who).not.toMatch(/^Answered by|Written by a scripted/)
  })
  it('otherwise the writer is the one that answered, as before', () => {
    for (const [e, src] of [[{ provider: 'scripted', model: 'scripted-test-double', latencyMs: 1 }, 'model'], [{ provider: 'scripted', model: 'scripted-test-double', latencyMs: 1 }, undefined], [{ provider: 'qed', model: 'records', latencyMs: 0 }, 'records']] as const) {
      expect(writtenByShown(e, src)).toEqual(writtenByParts(e))
    }
  })
})
