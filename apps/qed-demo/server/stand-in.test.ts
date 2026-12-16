/**
 * R15 finding (D-232 follow-up, item 2): what a public installation does to a household that already holds an instrument bought at a denied provider's
 * price, AFTER the purge and a public start, when the instrument's market is the synthetic stand-in. This file RECORDS what happens, with the figures; it does not
 * say it is right. It states the facts a decision needs, and fails if they change, so the owner's decision is made on what the code does.
 */
import { writeFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { approveWithPasskey } from './test-passkey.ts'
import { saveProfile } from './household.ts'
import { Market } from './market.ts'
import { notifyTick } from './notify.ts'
import { activateProgram, requestProgramApproval, saveDraft } from './programs.ts'
import { runTick, schedulerTick, triggerTick } from './runner.ts'
import { SyntheticProvider } from './synthetic.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import { buildVenues } from './venues.ts'
import { holdings, overview, worstCase } from './valuation.ts'
import { stepAllActions } from './execute.ts'

const BTC = 'coindcx:BTCINR'
afterEach(() => { delete process.env.QED_PUBLIC_ORIGIN })
const DAY = 86_400_000

describe('a household that holds an instrument bought at a denied provider\'s price, after the purge and a public start', () => {
  it('records the holding\'s worth, the net position, the worst case, what the engine does, and what Home reads', async () => {
    const k = makeKit(); k.btc(6_600_000)
    k.book(BTC, [['6599000', '0.5'], ['6598000', '0.5']], [['6601000', '0.5'], ['6602000', '0.5']])
    // R17 (P8): signed knowingly for the second floor figure (the worst case less the ₹1,20,000 of instalments due after the next 30 days),
    // which this ₹3,00,000 purchase goes below; this test is about a holding bought at a denied provider's price
    k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: 'b1', params: { instrumentId: BTC, side: 'buy', type: 'market', purpose: 'manual', amount: '30000000', maxSlippageBps: 100 } as never }, { acknowledged: { belowFloorWithLaterDues: true } })
    await settle(k, 6)
    const now0 = k.clock.now()
    const before = { holding: holdings(k.db, k.market, k.userId, now0).find((h) => h.instrumentId === BTC)!, o: overview(k.db, k.market, k.userId, now0), w: worstCase(k.db, k.market, k.userId, now0) }
    expect(before.holding.value).toBeGreaterThan(29_000_000) // about ₹3,00,000 of Bitcoin, at the real (here: test) price
    // a protective-sale instruction ("floor") is in force, with the line set just under the worst case the household has now
    saveProfile(k.db, k.userId, { line: before.w.gHat - 500_000 })
    const d = saveDraft(k.ctx, k.userId, { kind: 'floor', params: {}, authority: { expiresAt: now0 + 30 * DAY, runMode: 'auto' } })
    const req = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
    approveWithPasskey(k.db, k.userId, req.approvalId, now0)
    activateProgram(k.ctx, k.userId, d.programId, req.approvalId)

    // the purge, and a public start: CoinDCX's rows are gone, its market is the generator's
    k.db.run("DELETE FROM quotes WHERE provider != 'synthetic'"); k.db.run("DELETE FROM quote_history"); k.db.run("DELETE FROM daily_values WHERE source != 'synthetic'")
    process.env.QED_PUBLIC_ORIGIN = 'https://qed.example.test'
    const m = new Market(k.db, k.clock)
    const gen = new SyntheticProvider(m, { only: m.denied })
    k.clock.advance(60_000); gen.tick(k.clock.now()); m.flush()
    const ctx = { ...k.ctx, market: m, venues: buildVenues(k.db, m, k.clock, async (mk, inst) => { const b = mk.book(inst.id); if (!b) throw new Error('no generated book'); return b }) } // the generated book, never a live fetch
    const now1 = k.clock.now()
    const after = { holding: holdings(k.db, m, k.userId, now1).find((h) => h.instrumentId === BTC)!, o: overview(k.db, m, k.userId, now1), w: worstCase(k.db, m, k.userId, now1) }
    const standIn = m.get(BTC, 'bid')!
    // what the engine does over the next minutes
    const actionsBefore = k.db.get<{ n: number }>('SELECT COUNT(*) n FROM actions')!.n
    for (let i = 0; i < 12; i++) { k.clock.advance(5000); gen.tick(k.clock.now()); m.flush(); schedulerTick(ctx); triggerTick(ctx); runTick(ctx); await stepAllActions(ctx); await ctx.venues.crypto.tick(); await stepAllActions(ctx); notifyTick(k.db, k.clock.now()) }
    const acts = k.db.all<{ kind: string; venue: string; state: string; params_json: string }>('SELECT kind, venue, state, params_json FROM actions ORDER BY created_at')
    const notices = k.db.all<{ kind: string; level: string; title: string }>('SELECT kind, level, title FROM notices')
    const facts = {
      boughtAtBid: '6599000 (the book the fill used)', qtyAtoms: before.holding.qtyAtomsText,
      standInProvider: standIn.provider, standInBid: standIn.price,
      worthBefore: before.holding.value, worthAfter: after.holding.value, costShown: after.holding.cost, costHidden: after.holding.costHidden ?? null,
      netWorthBefore: before.o.netWorth, netWorthAfter: after.o.netWorth,
      worstBefore: before.w.gHat, worstAfter: after.w.gHat, line: before.w.line - 0, cushionBefore: before.w.cushion, cushionAfter: after.w.cushion,
      actionsPlacedByTheEngine: acts.slice(actionsBefore).map((a) => `${a.kind} ${a.venue} ${a.state} ${a.params_json.slice(0, 90)}`),
      notices: notices.map((n) => `${n.level}: ${n.title}`),
    }
    writeFileSync(process.env.QED_STANDIN_OUT ?? '/dev/null', JSON.stringify(facts, null, 1))
    expect(standIn.provider).toBe('synthetic') // labelled synthetic, never the real price
    expect(after.holding.costHidden).toBeDefined() // the cost is not shown (B-1)
    // The finding, as the code behaves today: the holding is VALUED at the stand-in's price, which has nothing to do with the price it was bought at.
    expect(after.holding.value).not.toBe(before.holding.value)
    // FINDING (pending the lead's decision; recorded, not endorsed): the stand-in's price moved the household's worth, took its worst case from above its floor to
    // below it, and the household's own protective-sale instruction then SOLD part of the holding against the generated book. A figure that reads as real worth and an
    // engine action driven by a price that is not the household's market.
    expect(after.w.cushion).toBeLessThan(0); expect(before.w.cushion).toBeGreaterThan(0)
    expect(facts.actionsPlacedByTheEngine).toHaveLength(1); expect(facts.actionsPlacedByTheEngine[0]).toMatch(/^order paper-crypto done .*"side":"sell"/)
  })
})
