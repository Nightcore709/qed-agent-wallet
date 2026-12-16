/** The test stack's forced action intent exists only on an isolated test stack answering from a script (R15 review item 7). */
import { describe, expect, it } from 'vitest'
import { ask, forcedIntent, type ModelFn } from './ai.ts'
import { loadConfig } from './core.ts'
import { makeKit } from './testkit.ts'

describe('forcedIntent', () => {
  it('is on only with QED_TEST_STACK=1 AND the scripted provider AND the switch', () => {
    expect(forcedIntent({ QED_TEST_STACK: '1', QED_TEST_FORCE_INTENT: 'action' }, 'scripted')).toBe('action')
    for (const [env, provider] of [[{ QED_TEST_FORCE_INTENT: 'action' }, 'scripted'], [{ QED_TEST_STACK: '1', QED_TEST_FORCE_INTENT: 'action' }, 'anthropic-sdk'], [{ QED_TEST_STACK: '1', QED_TEST_FORCE_INTENT: 'action' }, 'claude-cli'], [{ QED_TEST_STACK: '1', QED_TEST_FORCE_INTENT: 'action' }, 'injected'], [{ QED_TEST_STACK: '1' }, 'scripted'], [{ QED_TEST_STACK: '1', QED_TEST_FORCE_INTENT: 'research' }, 'scripted'], [{ QED_TEST_STACK: '0', QED_TEST_FORCE_INTENT: 'action' }, 'scripted']] as const) expect(forcedIntent(env as never, provider)).toBeNull()
  })
  it('does nothing in ask() without the test stack: a question still withholds the draft, whatever the environment says', async () => {
    const k = makeKit()
    const model: ModelFn = async () => ({ output: { answer: 'Here.', proposals: [{ kind: 'floor', title: 'Floor', rationale: 'Why.', paramsJson: '{"buffer":0}', runMode: 'auto', supersedes: null, limits: { maxPerRun: null, maxPerMonth: null, maxRuns: null, endsInDays: null } }], questions: [], withdraw: [], cites: [], links: [] }, refusal: null, provider: 'test-double', model: 'test-double', responseId: null, latencyMs: 1, usage: {} })
    process.env.QED_TEST_FORCE_INTENT = 'action'; delete process.env.QED_TEST_STACK
    try {
      const r = await ask(k.ctx, loadConfig({}), k.userId, k.userId, { question: 'What should I do about my floor?' }, model)
      expect(r.proposals).toEqual([]); expect(r.grounding.intent).toBe('research')
    } finally { delete process.env.QED_TEST_FORCE_INTENT }
  })
})
