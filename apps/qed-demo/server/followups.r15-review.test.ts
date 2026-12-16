/**
 * R15 FIN-A review of the closing round (claude/r14 at 584cb311): the one rate rule, the capacity figure, and a daylight-saving
 * day window. Same-model-family reviewer, not an external audit. Expectations are worked by hand in the comments; a failing
 * test is a finding, kept failing. All inputs are SYNTHETIC.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { maxOrder } from './capacity.ts'
import { makeQuote } from './fx.ts'
import { withHome } from './home-currency.ts'
import { dayStart } from './liquidity.ts'
import { previewAction } from './owner.ts'
import { type Kit, makeKit } from './testkit.ts'
import { money } from '../shared/currency.ts'

describe('FINDING R15-FA-17 (new, Medium): the FX desk prices an executable conversion from a reference outside its usable window', () => {
  // rateProblem (fx-rates.ts) is meant to be the one rule: a reference is usable from its observation until it lapses. makeQuote
  // (fx.ts:306-307) takes referenceRates(...).get(foreign) and prices from it with no such check, and usdCents (the remittance
  // count) does the same. The recorded dollar reference was observed at 07:30 UTC on 18 Nov 2026 and lapses at 07:30 UTC on
  // 18 Nov 2027. At 05:00 UTC on 18 Nov 2026 the desk quotes 93.822579 from it (a rate from the future), and on 1 Dec 2027 it
  // still quotes it, 13 days after it lapsed, while the worst case already counts the dollars bought for nothing.
  const quote = (iso: string) => { const t = Date.parse(iso); const k = makeKit({ start: t }); return () => makeQuote(k.ctx, k.userId, { sell: 'INR', buy: 'USD', foreign: 'USD', fixed: 'buy', amount: money('USD', 10_000n) }, t) }
  it('inside the window the desk quotes (passes)', () => { expect(quote('2026-11-18T09:00:00Z')).not.toThrow() })
  it('before the reference was observed, the desk refuses (FAILS today: it quotes)', () => { expect(quote('2026-11-18T05:00:00Z')).toThrow() })
  it('after the reference lapsed, the desk refuses (FAILS today: it quotes)', () => { expect(quote('2027-12-20T09:00:00Z')).toThrow() })
})

describe('capacity (server/capacity.ts maxOrder): exact and monotone against the real preview, over random households (property)', () => {
  const FUND = 'amfi:120716'
  async function accepted(k: Kit, amount: bigint): Promise<'clean' | 'needs-acknowledgement' | 'refused'> {
    try {
      const p = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: FUND, side: 'buy', amount: Number(amount) })
      if (p.refusal) return 'refused'
      // R17 (P8): belowFloorWithLaterDues is the second floor figure's acknowledgement: a purchase that needs it needs the owner's word like the others
      const ack = (JSON.parse(p.document) as { acknowledged: { belowFloor: boolean; intoReserve: boolean; belowFloorWithLaterDues?: boolean } }).acknowledged
      return ack.belowFloor || ack.intoReserve || ack.belowFloorWithLaterDues ? 'needs-acknowledgement' : 'clean'
    } catch { return 'refused' }
  }
  const household = (bank: number, line: number, spending: number) => { const k = makeKit({ opening: { bank, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, profile: { line, spending, income: 0, personalLoanEmi: 0, homeLoanEmi: 0 } }); k.nav(FUND, '2026-11-17', '205.0000'); return k }
  it('the figure is accepted clean and one paisa more is not; raising the floor never raises it', async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 100_000, max: 50_000_000 }), fc.integer({ min: 0, max: 40_000_000 }), fc.integer({ min: 0, max: 3_000_000 }), fc.integer({ min: 1, max: 10_000_000 }), async (bank, line, spending, more) => {
      const k = household(bank, line, spending)
      const c = BigInt((await maxOrder(k.ctx, k.userId, FUND, 'buy', k.clock.now())).max)
      if (c > 0n && (await accepted(k, c)) !== 'clean') return false
      if ((await accepted(k, c + 1n)) === 'clean') return false
      const higher = household(bank, line + more, spending)
      return BigInt((await maxOrder(higher.ctx, higher.userId, FUND, 'buy', higher.clock.now())).max) <= c
    }), { numRuns: 12, seed: 20261128 })
  }, 120_000)
})

describe('a New York household\'s day window across the end of daylight saving (1 Nov 2026: a 25-hour day)', () => {
  it('23:30 EST on 1 Nov (04:30 UTC on 2 Nov) is in 1 Nov, whose day began at 00:00 EDT (04:00 UTC on 1 Nov)', () => {
    const k = makeKit({ start: Date.parse('2026-11-02T04:30:00Z') })
    k.db.run(`UPDATE users SET profile_json = json_set(profile_json, '$.timeZone', 'America/New_York') WHERE id = ?`, k.userId)
    expect(withHome(k.db, k.userId, () => dayStart(Date.parse('2026-11-02T04:30:00Z')))).toBe(Date.parse('2026-11-01T04:00:00Z'))
    expect(withHome(k.db, k.userId, () => dayStart(Date.parse('2026-11-02T05:00:00Z')))).toBe(Date.parse('2026-11-02T05:00:00Z')) // 00:00 EST
  })
})

describe('FA-17 re-review: the life of a quote, through convertApproved (the path the fixer\'s own test does not cover)', () => {
  // The recorded dollar reference lapses at 07:30 UTC on 18 Nov 2027. A conversion prepared 30 s before that and approved 10 s
  // after it is inside its quote's 60 s, but its reference is no longer usable: the fill must be refused, nothing booked, and the
  // approval left unspent (the transaction that consumed it is rolled back).
  it('a conversion prepared while its reference was usable is refused at the fill once the reference has lapsed, leaving nothing', async () => {
    const { approveWithPasskey } = await import('./test-passkey.ts')
    const { convertApproved, prepareConversion } = await import('./fx.ts')
    const LAPSES = Date.parse('2027-12-09T14:56:32Z') // R17 G-RATES: the ECB's set of 9 Dec 2026 lapses a year after its observation, 14:56:32 UTC on 9 Dec 2027 (FBIL's lapsed on 18 Nov 2027)
    const k = makeKit({ start: LAPSES - 30_000 })
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '100.00', fixed: 'buy' })
    approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now())
    k.clock.advance(40_000)
    expect(() => convertApproved(k.ctx, k.userId, q.approvalId)).toThrow(/out of date|lapsed|fills nothing/)
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM fx_fills WHERE user_id = ?', k.userId)!.n).toBe(0)
    expect(k.db.get<{ c: number | null }>('SELECT consumed_at c FROM approvals WHERE id = ?', q.approvalId)!.c).toBeNull()
  })
})

describe('the preview\'s count (liquidity.ts LATER_UNDECIDED): an action not stored counts every stored planned row', () => {
  it('programUsage and runUsage with an unstored id count both planned rows; with the first stored id, the later one is left out', async () => {
    const { approveWithPasskey } = await import('./test-passkey.ts')
    const { createAction } = await import('./execute.ts')
    const { programUsage, runUsage } = await import('./liquidity.ts')
    const { activateProgram, requestProgramApproval, saveDraft } = await import('./programs.ts')
    const { sha256hex } = await import('./receipts.ts')
    const k = makeKit(); k.nav('amfi:120716', '2026-11-17', '178.8713')
    const d = saveDraft(k.ctx, k.userId, { kind: 'invest', params: { instrumentId: 'amfi:120716', amount: 100_000, schedule: { type: 'monthly', day: 5, at: '10:00' } }, authority: { expiresAt: k.clock.now() + 10 * 86_400_000, runMode: 'auto', maxPerRun: 1_000_000, maxPerMonth: 5_000_000 } })
    const req = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
    approveWithPasskey(k.db, k.userId, req.approvalId, k.clock.now())
    activateProgram(k.ctx, k.userId, d.programId, req.approvalId)
    k.db.run(`INSERT INTO runs (id, program_id, user_id, version, occurrence, due_at, state, trigger_json, decision_json, created_at) VALUES ('r1', ?, ?, 1, 1, ?, 'executing', '{}', '{}', ?)`, d.programId, k.userId, k.clock.now(), k.clock.now())
    const mk = (eid: string, amt: number) => createAction(k.ctx, { userId: k.userId, runId: 'r1', programId: d.programId, origin: 'program', kind: 'order', venue: 'paper-mf', economicId: eid, params: { instrumentId: 'amfi:120716', side: 'buy', type: 'nav', amount: String(amt), purpose: 'invest' } as never }).id
    const first = mk('p1', 100_000); mk('p2', 200_000)
    expect(programUsage(k.db, d.programId, 0, 'preview-not-stored')).toBe(300_000n)
    expect(runUsage(k.db, 'r1', 'preview-not-stored')).toBe(300_000n)
    expect(programUsage(k.db, d.programId, 0, first)).toBe(0n) // the later planned one is decided in its turn
    expect(runUsage(k.db, 'r1', first)).toBe(0n)
  })
})

describe('the stays-liquid sentence: the shortfall it names is what must stay less what is left, to the paisa (property)', () => {
  it('for random households and payments, plain and as a loan prepayment', async () => {
    const { staysLiquid } = await import('./liquidity.ts')
    const { homeMoneyExact } = await import('../shared/home-money.ts')
    await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 30_000_000 }), fc.integer({ min: 0, max: 12_000_000 }), fc.integer({ min: 1, max: 30_000_000 }), fc.boolean(), async (bank, spending, out, prepay) => {
      const k = makeKit({ opening: { bank, fd: 0, card: 0, personalLoan: 30_000_000, homeLoan: 0 }, profile: { spending, income: 0 } })
      const s = staysLiquid(k.db, k.userId, k.clock.now(), out, prepay ? { prepays: { code: 'loan:personal', amount: out } } : {})
      const short = s.needAfter - s.leftAfter
      if (!s.detail.startsWith(`${homeMoneyExact(s.before.available)} is available in the bank and this takes ${homeMoneyExact(out)}, leaving ${homeMoneyExact(s.leftAfter)}; `)) return false
      if (s.before.binding === null && !s.detail.includes('must stay')) return true
      return short > 0 ? s.detail.includes(`is ${homeMoneyExact(short)} too little`) : s.detail.includes('covers it') || !s.detail.includes('must stay')
    }), { numRuns: 60, seed: 20261128 })
  })
})

describe('capacity for a US share, independently: exact to the cent against the real preview (property, few runs: each is ~30 previews)', () => {
  it('for random dollar balances and floors', async () => {
    const { confirmPrepared } = await import('./us-test-helpers.ts')
    const { convertApproved, prepareConversion } = await import('./fx.ts')
    const at = Date.parse('2026-11-18T16:00:00Z') // Wednesday 11:00 New York, after the dollar reference was observed
    // R17 (P8): the sheet's acknowledgement now has a third part, belowFloorWithLaterDues (the second floor figure); `state` reads it as it reads the other two
    const state = async (k: Kit, x: bigint) => { try { const p = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: 'xus:SPY', side: 'buy', amount: Number(x), type: 'market' }); if (p.refusal) return 'refused'; const a = (JSON.parse(p.document) as { acknowledged: { belowFloor: boolean; intoReserve: boolean; belowFloorWithLaterDues?: boolean } }).acknowledged; return a.belowFloor || a.intoReserve || a.belowFloorWithLaterDues ? 'ack' : 'clean' } catch { return 'refused' } }
    await fc.assert(fc.asyncProperty(fc.integer({ min: 600, max: 4_000 }), fc.integer({ min: 0, max: 60_000_000 }), async (dollars, line) => {
      const k = makeKit({ start: at, profile: { line } })
      for (const [t, p] of [['bid', '500.00'], ['ask', '500.05']] as const) k.market.update({ instrumentId: 'xus:SPY', type: t, price: p, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' })
      const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: `${dollars}.00`, fixed: 'buy' }); confirmPrepared(k, q); convertApproved(k.ctx, k.userId, q.approvalId)
      const c = BigInt((await maxOrder(k.ctx, k.userId, 'xus:SPY', 'buy', k.clock.now())).max)
      if (c > 0n && (await state(k, c)) !== 'clean') return false
      return (await state(k, c + 1n)) !== 'clean'
    }), { numRuns: 5, seed: 7 })
  }, 120_000)
})
