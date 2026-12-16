/**
 * R17 LEDGER lane, round 2 review B1: a protective sale of a mutual fund is not refused. The floor sells funds; a redemption posts
 * `fund-units-redeemed` with `protective: true`; the ledger decides "a sale" by the side of the fill, not by one entry kind.
 */
import { describe, expect, it } from 'vitest'
import { getAction } from './execute.ts'
import { saveProfile } from './household.ts'
import { balance, ensureAccount, post } from './ledger.ts'
import { activateProgram, requestProgramApproval, saveDraft } from './programs.ts'
import { runTick, schedulerTick, triggerTick } from './runner.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { makeKit, settle } from './testkit.ts'
import { worstCase } from './valuation.ts'

const FUND = 'amfi:120716', DAY = 86_400_000

describe('a protective fund redemption is booked (B1)', () => {
  it('post: a fund redemption that says it is protective is a sale; a purchase that says so is still refused', () => {
    const k = makeKit()
    ensureAccount(k.db, k.userId, 'exp:test', 'expense', 'INR', 'Test')
    const entry = (kind: string, ref: string) => ({ userId: k.userId, ts: k.clock.now(), kind, ref, memo: 'x', lines: [{ account: 'bank', amount: 100n }, { account: 'exp:test', amount: -100n }],
      movement: { at: 'booked' as const, source: 'action' as const, kind: 'fill' as const, counterparty: 'paper-mf', rail: 'registrar', legs: { bank: 'paper-bank' }, protective: true as const } })
    expect(post(k.db, entry('fund-units-redeemed', 'fill:mf-protective')).duplicate).toBe(false)
    expect(() => post(k.db, entry('fund-units-allotted', 'fill:mf-buy'))).toThrow(/only a sale's fill is protective/)
  })
  it('the floor over a fund holding below the line sells the units, and the redemption is in the register', async () => {
    const k = makeKit({ profile: { line: 60_000_000 } })
    k.nav(FUND, '2026-11-17', '178.8713')
  // R17 (the floor lane, P8): signed knowingly for the second floor figure. Old: the setup buy (₹20,000) was allowed with nothing acknowledged. New: with the example household's ₹1,20,000 of instalments due after the next 30 days counted, the worst case is already below this floor, so the owner's buy needs that acknowledgement. Reason: the buy is setup for a test of something else (O-17); the first check and every other check are as they were.
    k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-mf', economicId: 'mf-buy', params: { instrumentId: FUND, side: 'buy', type: 'nav', amount: '2000000', purpose: 'manual' } }, { acknowledged: { belowFloorWithLaterDues: true } })
    await settle(k, 8)
    k.clock.advance(12 * 3600_000); k.nav(FUND, '2026-11-18', '180.0000'); await settle(k, 8)
    expect(balance(k.db, k.userId, `pos:${FUND}`) > 0n).toBe(true)
    const d = saveDraft(k.ctx, k.userId, { kind: 'floor', params: {}, authority: { expiresAt: k.clock.now() + 30 * DAY, runMode: 'auto' } })
    const req = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
    approveWithPasskey(k.db, k.userId, req.approvalId, k.clock.now())
    activateProgram(k.ctx, k.userId, d.programId, req.approvalId)
    saveProfile(k.db, k.userId, { line: worstCase(k.db, k.market, k.userId, k.clock.now()).gHat + 10_000_000_000 })
    for (let i = 0; i < 8; i++) {
      k.clock.advance(5_000); schedulerTick(k.ctx); triggerTick(k.ctx); runTick(k.ctx)
      await settle(k, 2); runTick(k.ctx)
    }
    k.clock.advance(12 * 3600_000); k.nav(FUND, '2026-11-19', '181.0000'); await settle(k, 8) // a redemption fills at the next NAV
    const sold = k.db.all<{ id: string }>(`SELECT id FROM actions WHERE program_id = ? AND kind = 'order'`, d.programId)
    expect(sold.length).toBeGreaterThan(0)
    expect(sold.every((a) => getAction(k.db, a.id)!.state !== 'failed')).toBe(true) // the proceeds settle later, on their day
    expect(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM recon_breaks WHERE kind = 'register-fault'`)!.n).toBe(0)
    expect(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM entries WHERE user_id = ? AND kind = 'fund-units-redeemed'`, k.userId)!.n).toBeGreaterThan(0)
    expect(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM movement_events e JOIN entries x ON x.id = e.entry_id WHERE x.kind = 'fund-units-redeemed'`)!.n).toBeGreaterThan(0)
  })
})
