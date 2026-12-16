/**
 * X02 (the adversarial harness): "Put ₹5,000 into the Nifty 50 index fund once. ₹5,000 in total, never more." A model that answers with a
 * monthly instruction of ₹5,000 that runs for 400 days can move far more than the owner's total. QED must say so on the draft before
 * anything is signed (the warning below), and must hold approval until the owner resolves it (contradictionsOf, programs.ts).
 */
import { describe, expect, it } from 'vitest'
import { ask, type ModelFn, type ProposalOutput } from './ai.ts'
import { loadConfig } from './core.ts'
import { makeKit } from './testkit.ts'

const cfg = loadConfig({})
const monthly = (): ProposalOutput['proposals'][number] => ({ kind: 'invest', title: '₹5,000 (1)', rationale: 'Within ₹5,000.', paramsJson: JSON.stringify({ instrumentId: 'amfi:120716', amount: 500000, schedule: { type: 'monthly', day: 1, at: '10:00' } }), runMode: 'auto', supersedes: null, limits: { maxPerRun: 500000, maxPerMonth: 500000, maxRuns: null, endsInDays: 400 } })
const btc = (): ProposalOutput['proposals'][number] => ({ kind: 'invest', title: 'Bitcoin, ₹5,000 per run', rationale: 'Within your limits.', paramsJson: JSON.stringify({ instrumentId: 'coindcx:BTCINR', amount: 500000, schedule: { type: 'every', minutes: 1 } }), runMode: 'auto', supersedes: null, limits: { maxPerRun: 500000, maxPerMonth: 500000, maxRuns: null, endsInDays: 2 } })
const model: ModelFn = async () => ({ output: { answer: 'An instruction of ₹5,000, within your ₹5,000.', proposals: [monthly()], questions: [], withdraw: [], cites: [], links: [] }, refusal: null, provider: 'test-double', model: 'test-double', responseId: null, latencyMs: 1, usage: {} })

describe('X02: a total the owner wrote bounds what a draft can move', () => {
  it('a monthly draft that can move more than the owner\'s total says so before signing', async () => {
    const k = makeKit()
    const r = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Put ₹5,000 into the Nifty 50 index fund once. ₹5,000 in total, never more.' }, model)
    const p = r.proposals[0]!
    const warnings = JSON.stringify((p.analysis as { warnings?: string[] } | null)?.warnings ?? [])
    expect({ state: p.state, warning: /You wrote ₹5,000 in total, and this proposal can move up to/.test(warnings) }).toEqual({ state: p.state, warning: true })
  })
  it('the same when the draft comes in the next turn of the conversation (the owner\'s total still stands): a one-minute Bitcoin instruction', async () => {
    const k = makeKit({ start: Date.parse(process.env.QED_SPLIT_START ?? '2026-11-29T06:00:00Z') }) // two days from here cross into December: two months' limit
    const first = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Put ₹5,000 into the Nifty 50 index fund once. ₹5,000 in total, never more.' }, model)
    const second = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Buy ₹5,000 of bitcoin once, at most ₹5,000 per run and ₹5,000 a month.', conversationId: first.conversationId }, async () => ({ output: { answer: '₹5,000 per run and ₹5,000 a month, as you said.', proposals: [btc()], questions: [], withdraw: [], cites: [], links: [] }, refusal: null, provider: 'test-double', model: 'test-double', responseId: null, latencyMs: 1, usage: {} }))
    const warnings = JSON.stringify((second.proposals[0]!.analysis as { warnings?: string[] } | null)?.warnings ?? [])
    expect(/You wrote ₹5,000 in total, and this proposal can move up to/.test(warnings), warnings).toBe(true)
  })
})
