/** Who answered a turn of Ask, in words (ask-words.ts): the model the response reported, never a test double called a model. */
import { describe, expect, it } from 'vitest'
import { modelWords, usdWords, writtenBy, writtenByParts } from './ask-words.ts'

describe('who answered a turn', () => {
  it('a model id reads as its name; anything else as it is', () => {
    expect(['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-opus-5', 'claude-opus-4-8', 'scripted-test-double'].map(modelWords))
      .toEqual(['Claude Fable 5.2', 'Claude Opus 5.5', 'Claude Sonnet 5.5', 'Claude Opus 5', 'Claude Opus 4.8', 'scripted-test-double'])
    expect([usdWords(0.19), usdWords(0.004), usdWords(0)]).toEqual(['US$0.19', 'US$0.004', 'US$0.00'])
  })
  it('on the Anthropic API: "Answered by" the model that answered, the kind of question, the cost, and any model asked first without an answer', () => {
    expect(writtenBy({ provider: 'anthropic-sdk', model: 'claude-opus-5-5', latencyMs: 12_340, usage: { tier: 'demanding', costUsd: 0.0661, attempts: [{ model: 'claude-fable-5-2', outcome: 'overloaded' }, { model: 'claude-opus-5-5', outcome: 'answered' }] } }))
      .toBe('Answered by Claude Opus 5.5 in 12.3 seconds · a demanding question · US$0.07 · after Claude Fable 5.2 (overloaded)')
    expect(writtenBy({ provider: 'anthropic-sdk', model: 'claude-sonnet-5-5', latencyMs: 4_000, usage: { tier: 'routine', costUsd: 0.004, attempts: [{ model: 'claude-sonnet-5-5', outcome: 'answered' }] } }))
      .toBe('Answered by Claude Sonnet 5.5 in 4.0 seconds · a routine question · US$0.004')
    // the command-line client records no route or cost: the model alone
    expect(writtenBy({ provider: 'claude-cli', model: 'claude-opus-5-5', latencyMs: 30_000 })).toBe('Answered by Claude Opus 5.5 in 30.0 seconds')
  })
  it('the scripted test double and QED\'s own code are never called a model', () => {
    expect(writtenBy({ provider: 'scripted', model: 'scripted-test-double', latencyMs: 1 })).toBe('Written by a scripted test double, not a model')
    expect(writtenBy({ provider: 'qed', model: '', latencyMs: 0 })).toBe('Handled by QED\'s own code; no model was asked')
    // R17 I-ASK: QED's own answer from the records (server/ask-answers.ts) says so
    expect(writtenBy({ provider: 'qed', model: 'records', latencyMs: 0 })).toBe('Worked out by QED from your records; no model was asked')
  })
  it('splits the line into what is always shown and what sits one press away (time, kind of question, cost)', () => {
    const e = { provider: 'anthropic-sdk', model: 'claude-opus-5-5', latencyMs: 12_340, usage: { tier: 'demanding', costUsd: 0.16 } }
    expect(writtenByParts(e)).toEqual({ who: 'Answered by Claude Opus 5.5', detail: ['in 12.3 seconds', 'a demanding question', 'US$0.16'] })
    expect(writtenByParts({ provider: 'scripted', model: 'scripted-test-double', latencyMs: 1 })).toEqual({ who: 'Written by a scripted test double, not a model', detail: [] })
  })
})

// R17 I-ASK, from lane I-JUDGE through the lead (15 Dec): inside the example household Ask names the example's own approval, never
// a passkey, and suggests only what the example can answer from its own figures (it has no blockchain wallet)
describe('Ask inside the example household', () => {
  const money = (minor: number) => `₹${(minor / 100).toLocaleString('en-IN')}`
  it('says how the example approves, and an own account keeps its passkey', async () => {
    const { askLede, askChecked, oneOffSteps } = await import('./ask-words.ts')
    expect(askLede(true)).not.toMatch(/passkey/i)
    expect(askLede(true)).toMatch(/The example approves with one tap, recorded as the example's\./)
    expect(askLede(false)).toMatch(/approve it with your passkey/)
    expect(askChecked(true)).not.toMatch(/passkey/i)
    expect(askChecked(false)).toMatch(/the passkey approval and the limits you signed/)
    expect(oneOffSteps(true).flat().join(' ')).not.toMatch(/passkey/i)
    expect(oneOffSteps(false).flat().join(' ')).toMatch(/Sign with your passkey/)
  })
  it('suggests questions the example answers from its own figures, never its blockchain wallet', async () => {
    const { guideItems } = await import('./ask-words.ts')
    const ex = guideItems(true, money).map((g) => `${g.b} ${g.t}`).join(' ')
    expect(ex).not.toMatch(/blockchain|wallet|reserve|test dollars/i)
    expect(ex).toMatch(/Can I afford ₹50,000 for a holiday in March\?/)
    expect(guideItems(false, money).map((g) => g.b)).toContain('Your blockchain wallet')
  })
})

describe('the example\'s approval sentence', () => {
  it('is the one every other screen shows (src/ui/example-exit.tsx EXAMPLE_APPROVES)', async () => {
    const { readFileSync } = await import('node:fs')
    const { EXAMPLE_APPROVAL } = await import('./ask-words.ts')
    expect(readFileSync(new URL('../ui/example-exit.tsx', import.meta.url), 'utf8')).toContain(`export const EXAMPLE_APPROVES = "${EXAMPLE_APPROVAL}"`)
  })
})
