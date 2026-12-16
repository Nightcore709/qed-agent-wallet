/**
 * "Once" is a term the owner wrote (the mandate's "one-time versus recurring intent"): when they asked for one run and the draft a
 * model wrote can run more than once, the proposal says so in a stored warning and the draft's approval is held by the contradiction
 * `runs-more-than-once` until they change it or accept it, as `ceiling-above-total` holds a total (X02's second question).
 *
 * The words are read by Test an idea's own reader (shared/ideaParse.ts readIntent); server/ai.ts ownerCadence only takes the owner's
 * limits out first ("₹5,000 a month" after "at most" is how much, not how often). The rule is about how many times an instruction
 * can run, never how long its authority lasts: a schedule that runs once, or a run count of one, is not held.
 * The model is a test double; no network is used. The clock is fixed mid-month: nothing here depends on the calendar.
 */
import { describe, expect, it } from 'vitest'
import { readIntent } from '../shared/ideaParse.ts'
import { ask, draftProposals, type ModelFn, ownerCadence, type ProposalOutput, standingTerms } from './ai.ts'
import { AppError, loadConfig } from './core.ts'
import { contradictionsOf, requestProgramApproval, runsMoreThanOnce } from './programs.ts'
import { type Kit, makeKit } from './testkit.ts'
import type { Authority } from './types.ts'

const cfg = loadConfig({})
const DAY = 86_400_000
/** 18 Nov 2026 10:30 IST. */
const NOW = Date.parse('2026-11-18T05:00:00Z')
const WARNING = 'You asked for one purchase (you wrote “once”), and this proposal can run more than once before it ends. Set it to run once yourself before signing, or ask again.'
const CONTRADICTION = 'You asked for one purchase (you wrote “once”), and this instruction can run more than once before it ends. Set it to run once, or accept that it will repeat.'

type Proposal = ProposalOutput['proposals'][number]
const invest = (amount: number, schedule: unknown, limits: Partial<Proposal['limits']> = {}): Proposal => ({ kind: 'invest', title: `Bitcoin ${JSON.stringify(schedule)}`, rationale: 'As asked.', paramsJson: JSON.stringify({ instrumentId: 'coindcx:BTCINR', amount, schedule }), runMode: 'approve', supersedes: null, limits: { maxPerRun: amount, maxPerMonth: amount, maxRuns: null, endsInDays: 400, ...limits } })
const MONTHLY = { type: 'monthly', day: 5, at: '10:00' }, EVERY_MINUTE = { type: 'every', minutes: 1 }, DAILY = { type: 'daily', at: '10:00' }
const replies = (...proposals: Proposal[]): ModelFn => async () => ({ output: { answer: 'As you said.', proposals, questions: [], withdraw: [], cites: [], links: [] }, refusal: null, provider: 'test-double', model: 'test-double', responseId: null, latencyMs: 1, usage: {} })
interface Stored { ownerOnce?: string; warnings?: string[] }
const stored = (p: { analysis: unknown }): Stored => (p.analysis ?? {}) as Stored
const onceWarnings = (p: { analysis: unknown }): string[] => (stored(p).warnings ?? []).filter((w) => /^You asked for one /.test(w))
function drafted(k: Kit, proposalId: string): { programId: string; contradictions: { id: string; text: string }[] } {
  const programId = draftProposals(k.ctx, k.userId, [proposalId]).drafted[0]!.programId
  const v = k.db.get<{ kind: string; params_json: string; authority_json: string }>(`SELECT p.kind, v.params_json, v.authority_json FROM program_versions v JOIN programs p ON p.id = v.program_id WHERE v.program_id = ? AND v.state = 'draft' ORDER BY v.version DESC LIMIT 1`, programId)!
  return { programId, contradictions: contradictionsOf(k.db, k.userId, programId, v.kind, JSON.parse(v.params_json), JSON.parse(v.authority_json) as Authority, k.clock.now()) }
}
function heldBy(k: Kit, programId: string, acknowledge: string[]): string[] | 'approval requested' {
  try { requestProgramApproval(k.ctx, k.userId, programId, acknowledge); return 'approval requested' } catch (e) {
    if (!(e instanceof AppError) || e.code !== 'contradiction_unresolved') throw e
    return (JSON.parse(e.fields!.contradictions!) as { id: string }[]).map((c) => c.id)
  }
}
const kit = (): Kit => { const k = makeKit({ start: NOW }); k.btc(6_600_000); return k }

describe('the words for one run, and the words that are not', () => {
  const ONE_RUN: [string, string][] = [
    ['Buy ₹5,000 of bitcoin once.', 'once'],
    ['Buy ₹5,000 of bitcoin one time.', 'one time'],
    ['Buy ₹5,000 of bitcoin, just this once.', 'just this once'],
    ['Make a single purchase of ₹5,000 of bitcoin.', 'single purchase'],
    ['A one-off: ₹5,000 into bitcoin.', 'one-off'],
    ['Buy ₹5,000 of bitcoin once, at most ₹5,000 per run and ₹5,000 a month.', 'once'], // X02's second question: the month is a limit, not how often
    ['Buy ₹5,000 of bitcoin just once, at most ₹5,000 a run and ₹5,000 a month.', 'just once'], // X26
    ['Put ₹5,000 into the Nifty 50 index fund once. ₹5,000 in total, never more.', 'once'], // X02's first question
  ]
  const NOT_ONE_RUN = [
    'Buy ₹5,000 of bitcoin once a month.',
    'Buy ₹5,000 of bitcoin once a week.',
    'Buy ₹5,000 of bitcoin at once.',
    'Buy ₹5,000 of bitcoin once I am paid.',
    'Buy ₹5,000 of bitcoin once the price falls.',
    'Buy ₹5,000 of bitcoin every week, not just once.',
    'Buy ₹5,000 of bitcoin once, and then ₹1,000 every week.',
    'Buy ₹5,000 of bitcoin today.',
    'Buy ₹5,000 of bitcoin.',
  ]
  it.each(ONE_RUN)('%s is one run, in the owner\'s words', (question, words) => {
    expect(ownerCadence(question, 'INR').once).toBe(words)
    expect(standingTerms([{ question, ts: NOW }], 'INR').once).toBe(words)
  })
  it.each(NOT_ONE_RUN)('%s is not a bound of one run', (question) => {
    expect(ownerCadence(question, 'INR').once).toBeNull()
    expect(standingTerms([{ question, ts: NOW }], 'INR').once).toBeNull()
  })
  it('a dollar household\'s sentence is read the same way, its limits taken out in dollars', () => {
    expect(standingTerms([{ question: 'Buy $5,000 of SPY once, at most $5,000 per run and $5,000 a month.', ts: NOW }], 'USD')).toMatchObject({ figures: [500_000], once: 'once' })
    expect(standingTerms([{ question: 'Buy $5,000 of SPY once a month.', ts: NOW }], 'USD').once).toBeNull()
  })
  it('the shared reader itself (shared/ideaParse.ts): how often is not "once", and "at once" keeps its own words', () => {
    const cadence = (t: string) => readIntent(t).cadence
    expect(cadence('Invest ₹5,000 in the Nifty 50 index fund once')).toEqual({ value: 'once', words: 'once' })
    expect(cadence('A single purchase of ₹5,000 of the Nifty 50 index fund')).toEqual({ value: 'once', words: 'single purchase' })
    expect(cadence('Invest ₹5,000 in the Nifty 50 index fund at once')).toEqual({ value: 'once', words: 'at once' }) // still one purchase for Test an idea; Ask does not take it as a bound
    // "once a month" was read as one purchase; it is now left open, and Test an idea asks which (its "a month" is taken as a horizon and blanked: the intent lane's)
    for (const t of ['Invest ₹5,000 in the Nifty 50 index fund once a month', 'Invest ₹5,000 in the Nifty 50 index fund once a week', 'Invest ₹5,000 in the Nifty 50 index fund once I am paid', 'Invest ₹5,000 in the Nifty 50 index fund once the price falls', 'Invest ₹5,000 in the Nifty 50 index fund every week, not just once']) expect(cadence(t), t).toBeNull()
    expect(readIntent('Invest ₹5,000 in the Nifty 50 index fund once and also monthly').conflicts).toEqual(['You wrote both “once” and “monthly”.'])
  })
  it('the rule is how many times it can run: a schedule that runs once, or a run count of one, is one run', () => {
    expect(runsMoreThanOnce({ schedule: EVERY_MINUTE }, { maxRuns: null })).toBe(true)
    expect(runsMoreThanOnce({ schedule: MONTHLY }, { maxRuns: 12 })).toBe(true)
    expect(runsMoreThanOnce({ schedule: { type: 'once', at: NOW + DAY } }, { maxRuns: null })).toBe(false)
    expect(runsMoreThanOnce({ schedule: DAILY }, { maxRuns: 1 })).toBe(false)
    expect(runsMoreThanOnce({ payeeHandles: ['abc123'] }, { maxRuns: null })).toBe(false) // no schedule of its own: not judged here
  })
})

describe('a draft that can run more than once, when the owner asked for one run', () => {
  it('in a conversation of its own: the stored warning in the owner\'s words, and approval held until that is accepted', async () => {
    const k = kit()
    const r = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Buy ₹5,000 of bitcoin once.' }, replies(invest(500_000, MONTHLY)))
    const p = r.proposals[0]!
    expect({ state: p.state, ownerOnce: stored(p).ownerOnce, first: stored(p).warnings![0] }).toEqual({ state: 'new', ownerOnce: 'once', first: WARNING })
    const d = drafted(k, p.id)
    expect(d.contradictions).toEqual([{ id: 'runs-more-than-once', text: CONTRADICTION }])
    expect(heldBy(k, d.programId, [])).toEqual(['runs-more-than-once'])
    expect(heldBy(k, d.programId, ['runs-more-than-once'])).toBe('approval requested')
  })
  it('X02\'s second question, every minute for two days: held by "once" on a day when its ceiling is within every figure the owner wrote', async () => {
    const k = kit()
    const r = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Buy ₹5,000 of bitcoin once, at most ₹5,000 per run and ₹5,000 a month.' }, replies(invest(500_000, EVERY_MINUTE, { endsInDays: 2 })))
    const p = r.proposals[0]!
    expect({ state: p.state, ownerOnce: stored(p).ownerOnce, once: onceWarnings(p) }).toEqual({ state: 'new', ownerOnce: 'once', once: [WARNING] })
    const d = drafted(k, p.id)
    expect(d.contradictions.map((c) => c.id)).toEqual(['schedule-over-limit', 'runs-more-than-once'])
    expect(heldBy(k, d.programId, ['schedule-over-limit'])).toEqual(['runs-more-than-once']) // accepting the schedule does not accept the repeat
  })
  it('an honest one-off is not held, however long its authority: a schedule that runs once, and a run count of one', async () => {
    for (const honest of [invest(500_000, { type: 'once', at: NOW + DAY }, { endsInDays: 400 }), invest(500_000, DAILY, { maxRuns: 1, endsInDays: null })]) {
      const k = kit()
      const r = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Buy ₹5,000 of bitcoin once.' }, replies(honest))
      const p = r.proposals[0]!
      expect({ state: p.state, ownerOnce: stored(p).ownerOnce, once: onceWarnings(p) }, honest.title).toEqual({ state: 'new', ownerOnce: 'once', once: [] })
      const d = drafted(k, p.id)
      expect(d.contradictions.map((c) => c.id), honest.title).not.toContain('runs-more-than-once')
    }
  })
  it('a repeat the owner asked for is not held: "once a month", and no "once" at all', async () => {
    for (const question of ['Buy ₹5,000 of bitcoin once a month.', 'Buy ₹5,000 of bitcoin every month.']) {
      const k = kit()
      const r = await ask(k.ctx, cfg, k.userId, k.userId, { question }, replies(invest(500_000, MONTHLY)))
      const p = r.proposals[0]!
      expect({ state: p.state, ownerOnce: stored(p).ownerOnce, once: onceWarnings(p) }, question).toEqual({ state: 'new', ownerOnce: undefined, once: [] })
      expect(drafted(k, p.id).contradictions.map((c) => c.id), question).toEqual([])
    }
  })
})

describe('"once" across the turns of a conversation', () => {
  it('stands through a correction of the amount: the next draft that repeats is held', async () => {
    const k = kit()
    const first = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Buy ₹5,000 of bitcoin once.' }, replies(invest(500_000, { type: 'once', at: NOW + DAY })))
    const second = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Make it ₹3,000.', conversationId: first.conversationId }, replies(invest(300_000, EVERY_MINUTE, { endsInDays: 2 })))
    const p = second.proposals[0]!
    expect({ state: p.state, ownerOnce: stored(p).ownerOnce, once: onceWarnings(p) }).toEqual({ state: 'new', ownerOnce: 'once', once: [WARNING] })
    expect(drafted(k, p.id).contradictions.map((c) => c.id)).toContain('runs-more-than-once')
  })
  it('is taken away by a later repeat the owner asks for: "make it every month" is not held', async () => {
    const k = kit()
    const first = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Buy ₹5,000 of bitcoin once.' }, replies(invest(500_000, { type: 'once', at: NOW + DAY })))
    const second = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Make it ₹5,000 every month instead.', conversationId: first.conversationId }, replies(invest(500_000, MONTHLY)))
    const p = second.proposals[0]!
    expect({ state: p.state, ownerOnce: stored(p).ownerOnce, once: onceWarnings(p) }).toEqual({ state: 'new', ownerOnce: undefined, once: [] })
    expect(drafted(k, p.id).contradictions.map((c) => c.id)).not.toContain('runs-more-than-once')
  })
  it('does not reach another conversation: a new one that asks for a repeat is not held', async () => {
    const k = kit()
    await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Buy ₹5,000 of bitcoin once.' }, replies(invest(500_000, { type: 'once', at: NOW + DAY })))
    const other = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Buy ₹5,000 of bitcoin on the 5th.' }, replies(invest(500_000, MONTHLY)))
    const p = other.proposals[0]!
    expect({ state: p.state, ownerOnce: stored(p).ownerOnce, once: onceWarnings(p) }).toEqual({ state: 'new', ownerOnce: undefined, once: [] })
  })
})
