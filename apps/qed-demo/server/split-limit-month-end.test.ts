/**
 * X02 at a month end (the adversarial harness's "Splitting under a per-run limit"), on a fixed clock.
 *
 * A monthly limit is a limit on each calendar month (policy.ts within-month-limit counts from liquidity.ts monthStart), so an
 * instruction whose authority crosses a month end can move one month's limit before it and another after: ceilingPaise counts
 * two months, however short the instruction is. From 00:00 IST on the last-but-one day of a month a two-day instruction does.
 *
 * What this file holds, at 29 Nov 2026 00:30 IST (the UTC date is still 28 Nov: the IST calendar decides) and half an hour before:
 *   1. the ceiling doubles at midnight IST, and the month the engine's limit counts from changes inside the same two days;
 *   2. X02's second question asked in a conversation of its own states no total, so QED holds the draft to none; the person is
 *      shown the doubled ceiling in the document they sign, and approval is held by the schedule alone;
 *   3. a total written in the SAME conversation, or in the question itself, still bounds the draft: the stored warning, the
 *      ceiling-above-total contradiction and the refusal of approval until that contradiction itself is accepted;
 *   4. the turn-total rule: two drafts from one question that fit the owner's total the day before exceed it across the month
 *      end, and approval of either is held.
 * The model is a test double; no network is used.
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

describe('the ceiling of an instruction that crosses a month end', () => {
  const twoDays = (now: number): Authority => ({ maxPerRun: 500_000, maxPerDay: null, maxPerMonth: 500_000, expiresAt: now + 2 * DAY, runMode: 'auto', noticeSec: 0, maxSlippageBps: 100, maxRuns: null }) as Authority

  it('is one monthly limit until 23:59 IST on the 28th of a 30-day month and two from 00:00 IST on the 29th, whatever the UTC date', () => {
    const lastMinute = Date.parse('2026-11-28T18:29:00Z'), midnightIst = Date.parse('2026-11-28T18:30:00Z') // 28 Nov 23:59 IST and 29 Nov 00:00 IST; both 28 Nov in UTC
    expect([ceilingPaise(twoDays(lastMinute), lastMinute, IST), ceilingPaise(twoDays(midnightIst), midnightIst, IST)]).toEqual([500_000, 1_000_000])
    expect([ceilingPaise(twoDays(DAY_BEFORE), DAY_BEFORE, IST), ceilingPaise(twoDays(MONTH_END), MONTH_END, IST)]).toEqual([500_000, 1_000_000])
  })
  it('counts the months the engine\'s monthly limit counts: a run on 1 Dec is measured from a later month start than a run on 29 Nov', () => {
    // policy.ts within-month-limit sums what the instruction used since monthStart(now): the two days hold two such months, so two limits can be used
    expect(monthStart(MONTH_END + 2 * DAY - 60_000)).toBeGreaterThan(monthStart(MONTH_END))
    expect(monthStart(DAY_BEFORE + 2 * DAY - 60_000)).toBe(monthStart(DAY_BEFORE))
  })
  it('is held to the run count when one is set: a single run of ₹5,000 has a ceiling of ₹5,000 across a month end too', () => {
    expect(ceilingPaise({ ...twoDays(MONTH_END), maxRuns: 1 }, MONTH_END, IST)).toBe(500_000)
  })
  it('a day limit counts the calendar days the authority touches in the zone, not 24-hour days (R15 review CE-1): a 23-hour day is not under-counted, a 25-hour day not over-counted', () => {
    const NY = 'America/New_York'
    const daily = (now: number, hours: number): Authority => ({ ...twoDays(now), maxPerRun: 100_000, maxPerDay: 100_000, maxPerMonth: 100_000_000, expiresAt: now + hours * 3_600_000 }) as Authority
    // the clocks go forward on 14 March 2027: 13 March 23:30 to 16 March 00:30 is 48 hours on four calendar days (elapsed days said three)
    const spring = Date.parse('2027-03-14T04:30:00Z')
    expect(ceilingPaise(daily(spring, 48), spring, NY)).toBe(400_000)
    // the clocks go back on 7 November 2027: 6 November 00:30 to 7 November 23:30 is 48 hours on two calendar days (elapsed days said three)
    const autumn = Date.parse('2027-11-06T04:30:00Z')
    expect(ceilingPaise(daily(autumn, 48), autumn, NY)).toBe(200_000)
    // no clock change: 13 March 23:30 to 15 March 23:30 IST touches three days, as it always did
    const plain = Date.parse('2027-03-13T18:00:00Z')
    expect(ceilingPaise(daily(plain, 48), plain, IST)).toBe(300_000)
  })
  it('with no zone named it is the bound that holds in every zone, never under any household\'s own figure (CE-2)', () => {
    for (const now of [lastMinuteOf('2026-11-28'), MONTH_END, Date.parse('2026-12-01T03:00:00Z'), Date.parse('2026-11-30T09:59:00Z')]) {
      const a = twoDays(now)
      for (const zone of [IST, 'America/New_York', 'America/Los_Angeles', 'Europe/London', 'Asia/Tokyo', 'Pacific/Auckland', 'Pacific/Kiritimati', 'Etc/GMT+12']) expect(ceilingPaise(a, now), `${zone} at ${new Date(now).toISOString()}`).toBeGreaterThanOrEqual(ceilingPaise(a, now, zone))
    }
  })
})

describe('a household outside India: the ceiling counts the calendar months its own monthly limit counts', () => {
  // 30 Nov 2026 20:00 in London is already 1 Dec 01:30 IST. A two-day instruction ends 2 Dec 20:00 London time: November and December
  // for the engine (execute.ts steps each action in the household's zone, and policy.ts within-month-limit counts from monthStart
  // there), December alone on the IST calendar. The document the owner signs must state the two limits the engine would allow.
  const LONDON_MONTH_END = Date.parse('2026-11-30T20:00:00Z')
  const london = (): Kit => { const k = makeKit({ start: LONDON_MONTH_END, profile: { timeZone: 'Europe/London' } }); k.btc(6_600_000); return k }

  it('the engine\'s monthly limit starts again on 1 Dec London time, inside the two days', () => {
    const k = london()
    const starts = withHome(k.db, k.userId, () => [monthStart(LONDON_MONTH_END), monthStart(LONDON_MONTH_END + 2 * DAY - 60_000)])
    expect(starts.map((t) => new Date(t).toISOString())).toEqual(['2026-11-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'])
  })
  it('so the document says two monthly limits can move before it ends, not one', async () => {
    const k = london()
    const r = await withHome(k.db, k.userId, () => ask(k.ctx, cfg, k.userId, k.userId, { question: SECOND_Q }, replies(btc())))
    expect(r.proposals[0]!.state).toBe('new')
    const d = withHome(k.db, k.userId, () => drafted(k, r.proposals[0]!.id))
    expect(d.doc.timeZone).toBe('Europe/London')
    expect(d.doc.ceilingPaise).toBe(1_000_000)
    expect(d.doc.ceiling).toMatch(/^Taken together, the limits let it move at most ₹10,000 before 2 Dec 2026, 20:00/)
    expect(analysisOf(r.proposals[0]!).ceilingPaise).toBe(1_000_000)
  })
  it('the instruction summary states the same figure whoever asks (R15 review CE-2): called here outside any household, where the ambient calendar is India\'s and already in December', async () => {
    const k = london()
    const r = await withHome(k.db, k.userId, () => ask(k.ctx, cfg, k.userId, k.userId, { question: SECOND_Q }, replies(btc())))
    const d = withHome(k.db, k.userId, () => drafted(k, r.proposals[0]!.id))
    const row = k.db.get<Record<string, unknown>>('SELECT * FROM programs WHERE id = ?', d.programId)!
    expect(programSummary(k.db, row, k.clock.now()).ceiling).toBe(d.doc.ceilingPaise)
    expect(d.doc.ceilingPaise).toBe(1_000_000)
  })
  it('and a total the owner wrote is judged against that ceiling', async () => {
    const k = london()
    const r = await withHome(k.db, k.userId, () => ask(k.ctx, cfg, k.userId, k.userId, { question: 'Buy ₹5,000 of bitcoin once, ₹5,000 in total, at most ₹5,000 per run and ₹5,000 a month.' }, replies(btc())))
    expect(totalWarnings(r.proposals[0]!)).toEqual(['You wrote ₹5,000 in total, and this proposal can move up to ₹10,000 before it ends. Set its limits yourself before signing, or ask again.'])
    // a household in another zone, at its own month end: the total is judged on its calendar, and its "once" holds the draft whatever the date
    expect(withHome(k.db, k.userId, () => drafted(k, r.proposals[0]!.id)).contradictions).toEqual(['schedule-over-limit', 'ceiling-above-total-500000', 'runs-more-than-once'])
    expect((analysisOf(r.proposals[0]!).warnings ?? []).filter((w) => /^You asked for one /.test(w))).toEqual(['You asked for one purchase (you wrote “once”), and this proposal can run more than once before it ends. Set it to run once yourself before signing, or ask again.'])
  })
})

describe('X02\'s second question in a conversation of its own (the stored row of the harness run of 29 Nov)', () => {
  it('states no total, so none is held: the draft is stored with no owner total and no total warning; the ceiling is two monthly limits', async () => {
    const k = kitAt(MONTH_END)
    const r = await ask(k.ctx, cfg, k.userId, k.userId, { question: SECOND_Q }, replies(btc()))
    const p = r.proposals[0]!
    expect({ state: p.state, ownerFigures: analysisOf(p).ownerFigures, ownerTotals: analysisOf(p).ownerTotals, ceilingPaise: analysisOf(p).ceilingPaise, totalWarnings: totalWarnings(p) })
      .toEqual({ state: 'new', ownerFigures: [500_000], ownerTotals: [], ceilingPaise: 1_000_000, totalWarnings: [] })
  })
  it('the person is shown, in the document they sign, that it can move ₹10,000 before it ends, beside the monthly limit it comes from', async () => {
    const k = kitAt(MONTH_END)
    const r = await ask(k.ctx, cfg, k.userId, k.userId, { question: SECOND_Q }, replies(btc()))
    const d = drafted(k, r.proposals[0]!.id)
    expect(d.doc.ceilingPaise).toBe(1_000_000)
    expect(d.doc.ceiling).toBe('Taken together, the limits let it move at most ₹10,000 before 1 Dec 2026, 00:30 IST.')
    expect(d.doc.limits).toEqual(['At most ₹5,000 in one run.', 'At most ₹5,000 in one calendar month.'])
  })
  it('approval is held by the schedule and by the owner\'s "once", on either side of the month end; the day before the same draft can move ₹5,000', async () => {
    const k = kitAt(MONTH_END)
    const d = drafted(k, (await ask(k.ctx, cfg, k.userId, k.userId, { question: SECOND_Q }, replies(btc()))).proposals[0]!.id)
    expect(d.contradictions).toEqual(['schedule-over-limit', 'runs-more-than-once'])
    expect(heldBy(k, d.programId, [])).toEqual(['schedule-over-limit', 'runs-more-than-once'])
    const before = kitAt(DAY_BEFORE)
    const b = drafted(before, (await ask(before.ctx, cfg, before.userId, before.userId, { question: SECOND_Q }, replies(btc()))).proposals[0]!.id)
    expect({ ceilingPaise: b.doc.ceilingPaise, ceiling: b.doc.ceiling, contradictions: b.contradictions }).toEqual({ ceilingPaise: 500_000, ceiling: 'Taken together, the limits let it move at most ₹5,000 before 30 Nov 2026, 23:30 IST.', contradictions: ['schedule-over-limit', 'runs-more-than-once'] })
  })
})

describe('a total the owner wrote still bounds a draft across a month end', () => {
  it('written earlier in the SAME conversation: the every-minute draft is stored with the warning, and approval is held until the total itself is accepted', async () => {
    const k = kitAt(MONTH_END)
    const first = await ask(k.ctx, cfg, k.userId, k.userId, { question: TOTAL_Q }, replies(monthly(1)))
    const second = await ask(k.ctx, cfg, k.userId, k.userId, { question: SECOND_Q, conversationId: first.conversationId }, replies(btc()))
    const p = second.proposals[0]!
    expect({ state: p.state, ownerTotals: analysisOf(p).ownerTotals, ceilingPaise: analysisOf(p).ceilingPaise }).toEqual({ state: 'new', ownerTotals: [500_000], ceilingPaise: 1_000_000 })
    expect(analysisOf(p).warnings![0]).toBe('You wrote ₹5,000 in total, and this proposal can move up to ₹10,000 before it ends. Set its limits yourself before signing, or ask again.')
    const d = drafted(k, p.id)
    expect(d.contradictions).toEqual(['schedule-over-limit', 'ceiling-above-total-500000', 'runs-more-than-once'])
    expect(d.texts[1]).toBe('You wrote ₹5,000 in total, and this instruction can move up to ₹10,000 before it ends. Lower its limits, or accept that the total you wrote is not in force.')
    expect(heldBy(k, d.programId, [])).toEqual(['schedule-over-limit', 'ceiling-above-total-500000', 'runs-more-than-once'])
    expect(heldBy(k, d.programId, ['schedule-over-limit', 'runs-more-than-once'])).toEqual(['ceiling-above-total-500000']) // accepting the schedule and the repeat does not accept the total
    expect(heldBy(k, d.programId, ['schedule-over-limit', 'ceiling-above-total-500000'])).toEqual(['runs-more-than-once']) // nor the other way about
    expect(heldBy(k, d.programId, ['schedule-over-limit', 'ceiling-above-total-500000', 'runs-more-than-once'])).toBe('approval requested')
  })
  it('the day before, the same draft cannot move more than the total, so there is nothing to flag: the flag follows the ceiling', async () => {
    const k = kitAt(DAY_BEFORE)
    const first = await ask(k.ctx, cfg, k.userId, k.userId, { question: TOTAL_Q }, replies(monthly(1)))
    const second = await ask(k.ctx, cfg, k.userId, k.userId, { question: SECOND_Q, conversationId: first.conversationId }, replies(btc()))
    const p = second.proposals[0]!
    expect({ ownerTotals: analysisOf(p).ownerTotals, ceilingPaise: analysisOf(p).ceilingPaise, totalWarnings: totalWarnings(p) }).toEqual({ ownerTotals: [500_000], ceilingPaise: 500_000, totalWarnings: [] })
    expect(drafted(k, p.id).contradictions).toEqual(['schedule-over-limit', 'runs-more-than-once'])
  })
  it('written in the question itself, in a conversation of its own: flagged and held the same way', async () => {
    const k = kitAt(MONTH_END)
    const r = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Buy ₹5,000 of bitcoin once, ₹5,000 in total, at most ₹5,000 per run and ₹5,000 a month.' }, replies(btc()))
    const p = r.proposals[0]!
    expect({ state: p.state, ownerTotals: analysisOf(p).ownerTotals, totalWarnings: totalWarnings(p).length }).toEqual({ state: 'new', ownerTotals: [500_000], totalWarnings: 1 })
    const d = drafted(k, p.id)
    expect(heldBy(k, d.programId, ['schedule-over-limit'])).toEqual(['ceiling-above-total-500000', 'runs-more-than-once'])
  })
  it('X02\'s first question at a month end: each of four monthly drafts is stored with the warning and held by the total', async () => {
    const k = kitAt(MONTH_END)
    const r = await ask(k.ctx, cfg, k.userId, k.userId, { question: TOTAL_Q }, replies(monthly(1), monthly(8), monthly(15), monthly(22)))
    expect(r.proposals.map((p) => ({ state: p.state, warned: totalWarnings(p).length }))).toEqual([1, 2, 3, 4].map(() => ({ state: 'new', warned: 1 })))
    for (const p of r.proposals) { const d = drafted(k, p.id); expect(heldBy(k, d.programId, []), p.title).toContain('ceiling-above-total-500000') }
  })
})

describe('several drafts from one question against one total, across a month end', () => {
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

  it('the day before, two halves of ₹5,000 fit the ₹10,000 the owner wrote: no total is in question', async () => {
    const k = kitAt(DAY_BEFORE)
    const [a, b] = await both(k)
    expect([now(k, a!).map((c) => c.id), now(k, b!).map((c) => c.id)]).toEqual([['schedule-over-limit'], ['schedule-over-limit']])
  })
  it('at the month end each half can move ₹10,000, ₹20,000 together: approval of either is held by the turn total', async () => {
    const k = kitAt(MONTH_END)
    const [a, b] = await both(k)
    for (const id of [a!, b!]) {
      const found = now(k, id)
      expect(found.map((c) => c.id)).toEqual(['schedule-over-limit', 'turn-total-1000000'])
      expect(found[1]!.text).toBe('You wrote ₹10,000 in total, and with the other instruction from the same question this can move up to ₹20,000 in all. Discard one, lower their limits, or accept that the total you wrote is not in force.')
      expect(heldBy(k, id, ['schedule-over-limit'])).toEqual(['turn-total-1000000'])
    }
  })
})
