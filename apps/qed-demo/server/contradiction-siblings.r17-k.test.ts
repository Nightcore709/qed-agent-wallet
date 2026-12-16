/**
 * R17 K-FIX (QA-JOURNEYS m1): "I want to invest ₹2,000 a month and park idle cash" gave two proposals; signing the park-cash one was
 * held by "You wrote ₹2,000 when you asked, and this instruction does not use that figure anywhere", though the ₹2,000 was the
 * monthly investment's, its sibling's. A figure a sibling proposal of the same question uses is not one this proposal dropped; a
 * proposal that drops the owner's figure on its own is still held.
 */
import { describe, expect, it } from 'vitest'
import { ask, draftProposals, type ModelFn, type ProposalOutput } from './ai.ts'
import { loadConfig } from './core.ts'
import { contradictionsOf } from './programs.ts'
import { type Kit, makeKit } from './testkit.ts'

type Proposal = ProposalOutput['proposals'][number]
const cfg = loadConfig({})
const reply = (o: Partial<ProposalOutput>): ProposalOutput => ({ answer: '', proposals: [], questions: [], withdraw: [], cites: [], links: [], ...o })
const proposal = (o: Partial<Proposal>): Proposal => ({ kind: 'invest', title: 'Invest', rationale: 'Why.', paramsJson: '{}', runMode: 'approve', supersedes: null, limits: { maxPerRun: null, maxPerMonth: null, maxRuns: null, endsInDays: null }, ...o } as Proposal)
const model = (out: ProposalOutput): ModelFn => async () => ({ output: out, refusal: null, provider: 'test-double', model: 'double', responseId: null, latencyMs: 1, usage: null } as unknown as Awaited<ReturnType<ModelFn>>)
const contradictionIds = (k: Kit, programId: string): string[] => {
  const v = k.db.get<{ kind: string; params_json: string; authority_json: string }>(`SELECT p.kind, v.params_json, v.authority_json FROM program_versions v JOIN programs p ON p.id = v.program_id WHERE v.program_id = ? AND v.state = 'draft' ORDER BY v.version DESC LIMIT 1`, programId)!
  return contradictionsOf(k.db, k.userId, programId, v.kind, JSON.parse(v.params_json), JSON.parse(v.authority_json)).map((c) => c.id)
}
const invest = (amount: number) => proposal({ kind: 'invest', paramsJson: JSON.stringify({ instrumentId: 'amfi:120716', amount, schedule: { type: 'monthly', day: 5, at: '10:00' } }) })
const parkCash = proposal({ kind: 'sweep', title: 'Park idle cash', paramsJson: JSON.stringify({ instrumentId: 'amfi:118701', keep: 5_000_000, minMove: 1_000_000 }) })

describe('a figure the owner wrote for a sibling proposal (QA-JOURNEYS m1)', () => {
  it('does not hold the park-cash proposal; a proposal that drops the owner\'s figure alone is still held', async () => {
    const k = makeKit()
    const r = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'I want to invest ₹2,000 a month and park idle cash' }, model(reply({ answer: 'Two proposals.', proposals: [invest(200_000), parkCash] })))
    expect(r.proposals.map((p) => p.state)).toEqual(['new', 'new'])
    const park = draftProposals(k.ctx, k.userId, [r.proposals[1]!.id]).drafted[0]!.programId
    expect(contradictionIds(k, park).filter((id) => id.startsWith('dropped-figure-'))).toEqual([])
    const r2 = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Invest ₹2,000 a month in the index fund' }, model(reply({ answer: 'One.', proposals: [invest(1_000_000)] })))
    const alone = draftProposals(k.ctx, k.userId, [r2.proposals[0]!.id]).drafted[0]!.programId
    expect(contradictionIds(k, alone)).toContain('dropped-figure-200000')
  })
})
