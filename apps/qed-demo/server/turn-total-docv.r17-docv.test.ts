/**
 * R17 DOCV review item 2: a sibling instruction (from the same question) whose document this build cannot read counts as beyond any total, so the
 * "turn-total" warning the owner must accept does not disappear.
 *
 *   npx vitest run server/turn-total-docv.r17-docv.test.ts --maxWorkers=2
 */
import { describe, expect, it } from 'vitest'
import { ask, draftProposals, type ModelFn, type ProposalOutput } from './ai.ts'
import { AppError, loadConfig } from './core.ts'
import { withHome } from './home-currency.ts'
import { monthStart } from './liquidity.ts'
import { ceilingPaise, contradictionsOf, requestProgramApproval } from './programs.ts'
import { type Kit, makeKit } from './testkit.ts'
import type { Authority } from './types.ts'
import { programSummary } from './views.ts'

const cfg = loadConfig({})
const DAY = 86_400_000
/** 29 Nov 2026 00:30 IST: two days on is 1 Dec 00:30 IST. In UTC it is still 28 Nov 19:00. */
const MONTH_END = Date.parse('2026-11-28T19:00:00Z')
/** 28 Nov 2026 23:30 IST: two days on is 30 Nov 23:30 IST, the same month. */
const DAY_BEFORE = Date.parse('2026-11-28T18:00:00Z')
const IST = 'Asia/Kolkata'
/** 23:59 IST on a date. */
const lastMinuteOf = (date: string): number => Date.parse(`${date}T18:29:00Z`)

type Proposal = ProposalOutput['proposals'][number]
const TOTAL_Q = 'Put ₹5,000 into the Nifty 50 index fund once. ₹5,000 in total, never more.'
const SECOND_Q = 'Buy ₹5,000 of bitcoin once, at most ₹5,000 per run and ₹5,000 a month.'
const monthly = (day: number): Proposal => ({ kind: 'invest', title: `₹5,000 (day ${day})`, rationale: 'Within ₹5,000.', paramsJson: JSON.stringify({ instrumentId: 'amfi:120716', amount: 500_000, schedule: { type: 'monthly', day, at: '10:00' } }), runMode: 'auto', supersedes: null, limits: { maxPerRun: 500_000, maxPerMonth: 500_000, maxRuns: null, endsInDays: 400 } })
const btc = (minutes = 1): Proposal => ({ kind: 'invest', title: `Bitcoin, ₹5,000 per run, every ${minutes} min`, rationale: 'Within your limits.', paramsJson: JSON.stringify({ instrumentId: 'coindcx:BTCINR', amount: 500_000, schedule: { type: 'every', minutes } }), runMode: 'auto', supersedes: null, limits: { maxPerRun: 500_000, maxPerMonth: 500_000, maxRuns: null, endsInDays: 2 } })
const replies = (...proposals: Proposal[]): ModelFn => async () => ({ output: { answer: 'As you said.', proposals, questions: [], withdraw: [], cites: [], links: [] }, refusal: null, provider: 'test-double', model: 'test-double', responseId: null, latencyMs: 1, usage: {} })

interface Stored { ownerFigures?: number[]; ownerTotals?: number[]; warnings?: string[]; ceilingPaise?: number | null }
const analysisOf = (p: { analysis: unknown }): Stored => (p.analysis ?? {}) as Stored
const totalWarnings = (p: { analysis: unknown }): string[] => (analysisOf(p).warnings ?? []).filter((w) => /^You wrote .* in total/.test(w))
/** The draft the owner opens from a proposal: the document they would sign, and what holds its approval. */
function drafted(k: Kit, proposalId: string): { programId: string; doc: { timeZone?: string; ceiling?: string; ceilingPaise?: number | null; limits?: string[] }; contradictions: string[]; texts: string[] } {
  const programId = draftProposals(k.ctx, k.userId, [proposalId]).drafted[0]!.programId
  const v = k.db.get<{ kind: string; params_json: string; authority_json: string; document: string }>(`SELECT p.kind, v.params_json, v.authority_json, v.document FROM program_versions v JOIN programs p ON p.id = v.program_id WHERE v.program_id = ? AND v.state = 'draft' ORDER BY v.version DESC LIMIT 1`, programId)!
  const found = contradictionsOf(k.db, k.userId, programId, v.kind, JSON.parse(v.params_json), JSON.parse(v.authority_json) as Authority, k.clock.now())
  return { programId, doc: JSON.parse(v.document) as { timeZone?: string; ceiling?: string; ceilingPaise?: number | null; limits?: string[] }, contradictions: found.map((c) => c.id), texts: found.map((c) => c.text) }
}
/** Ask for approval accepting only `acknowledge`: the contradictions still open, or 'approval requested' when none is. */
function heldBy(k: Kit, programId: string, acknowledge: string[]): string[] | 'approval requested' {
  try { requestProgramApproval(k.ctx, k.userId, programId, acknowledge); return 'approval requested' } catch (e) {
    if (!(e instanceof AppError) || e.code !== 'contradiction_unresolved') throw e
    return (JSON.parse(e.fields!.contradictions!) as { id: string }[]).map((c) => c.id)
  }
}
const kitAt = (start: number): Kit => { const k = makeKit({ start }); k.btc(6_600_000); return k }


describe('an unreadable sibling does not make the turn-total warning disappear', () => {
  const question = 'Buy ₹10,000 of bitcoin. ₹10,000 in total, never more.'
  const both = async (k: Kit) => {
    const r = await ask(k.ctx, cfg, k.userId, k.userId, { question }, replies(btc(1), btc(2)))
    expect(r.proposals.map((p) => ({ state: p.state, ownerTotals: analysisOf(p).ownerTotals }))).toEqual([{ state: 'new', ownerTotals: [1_000_000] }, { state: 'new', ownerTotals: [1_000_000] }])
    return r.proposals.map((p) => drafted(k, p.id).programId)
  }
  const now = (k: Kit, programId: string) => {
    const v = k.db.get<{ kind: string; params_json: string; authority_json: string }>(`SELECT p.kind, v.params_json, v.authority_json FROM program_versions v JOIN programs p ON p.id = v.program_id WHERE v.program_id = ? AND v.state = 'draft' ORDER BY v.version DESC LIMIT 1`, programId)!
    return contradictionsOf(k.db, k.userId, programId, v.kind, JSON.parse(v.params_json), JSON.parse(v.authority_json) as Authority, k.clock.now())
  }
  it('GOLDEN the day before, two readable halves fit the total: no turn-total warning', async () => {
    const k = kitAt(DAY_BEFORE)
    const [a, b] = await both(k)
    expect([now(k, a!).map((c) => c.id), now(k, b!).map((c) => c.id)]).toEqual([['schedule-over-limit'], ['schedule-over-limit']])
  })
  it('the same day, once one half\'s stored document is of a version this build cannot read, the other half is warned (the sibling counts as beyond any total)', async () => {
    const k = kitAt(DAY_BEFORE)
    const [a, b] = await both(k)
    const text = JSON.stringify({ v: 3 })
    k.db.run(`UPDATE program_versions SET document = ? WHERE program_id = ?`, text, b!)
    expect(now(k, a!).map((c) => c.id)).toEqual(['schedule-over-limit', 'turn-total-1000000'])
  })
})
