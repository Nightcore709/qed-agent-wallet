/**
 * R17 LEDGER lane, round 2 of the stage 1 review (ADR-2 decision 14, A14): stage 1 made the worst case's figures exact or
 * refused (shared/fixed.ts toNum), so a balance past 2^53 minor units made the worst case throw, and with it the floor's own
 * check: the protection could not sell. Now the worst case never throws; the decisions that are not protective (a payment,
 * a purchase, a purchase's fill) refuse first, in plain words, when a balance is too large to decide on exactly; the floor
 * and protective sales go on.
 */
import { describe, expect, it } from 'vitest'
import { getAction } from './execute.ts'
import { FIGURES_NOT_EXACT, figuresExact } from './exact-figures.ts'
import { balance, ensureAccount, post } from './ledger.ts'
import { activateProgram, requestProgramApproval, saveDraft } from './programs.ts'
import { runTick, schedulerTick, triggerTick } from './runner.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import { approveWithPasskey } from './test-passkey.ts'
import type { PaymentParams } from './types.ts'
import { worstCase } from './valuation.ts'

const DAY = 86_400_000
const HUGE = 2n ** 53n + 1n // one minor unit past what a double holds exactly
const prices = (k: Kit) => { k.btc(6_600_000); k.book('coindcx:BTCINR', [['6599500', '5']], [['6600500', '5']]) }
async function holdingBtcAndHugeCardDebt(): Promise<Kit> {
  const k = makeKit({ profile: { line: 60_000_000 } })
  prices(k)
  // R17 (the floor lane, P8): signed knowingly for the second floor figure. Old: the setup buy (₹90,000) was allowed with nothing acknowledged. New: with the example household's ₹1,20,000 of instalments due after the next 30 days counted, the worst case is already below this floor, so the owner's buy needs that acknowledgement. Reason: the buy is setup for a test of something else (O-17); the first check and every other check are as they were.
  k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: 'ef-buy', params: { instrumentId: 'coindcx:BTCINR', side: 'buy', type: 'market', amount: '9000000', purpose: 'manual' } }, { acknowledged: { belowFloorWithLaterDues: true } })
  await settle(k)
  expect(balance(k.db, k.userId, 'pos:coindcx:BTCINR') > 0n).toBe(true)
  ensureAccount(k.db, k.userId, 'exp:test', 'expense', 'INR', 'Test')
  post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'card-spend', ref: 'ef-card', memo: 'A card debt past 2^53 paise', lines: [{ account: 'card', amount: -HUGE }, { account: 'exp:test', amount: HUGE }], movement: { exempt: 'fixture' } })
  expect(figuresExact(k.db, k.userId)).toBe(false)
  return k
}

describe('a balance too large for a double (review: toNum in the worst case)', () => {
  it('the worst case does not throw, and the floor sells', async () => {
    const k = await holdingBtcAndHugeCardDebt()
    const w = worstCase(k.db, k.market, k.userId, k.clock.now())
    expect(w.gHat).toBeLessThan(0)
    const d = saveDraft(k.ctx, k.userId, { kind: 'floor', params: {}, authority: { expiresAt: k.clock.now() + 30 * DAY, runMode: 'auto' } })
    const req = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
    approveWithPasskey(k.db, k.userId, req.approvalId, k.clock.now())
    activateProgram(k.ctx, k.userId, d.programId, req.approvalId)
    for (let i = 0; i < 8; i++) { k.clock.advance(5_000); prices(k); schedulerTick(k.ctx); triggerTick(k.ctx); runTick(k.ctx); await settle(k, 2); runTick(k.ctx) }
    expect(balance(k.db, k.userId, 'pos:coindcx:BTCINR')).toBe(0n)
    const sold = k.db.all<{ id: string }>(`SELECT id FROM actions WHERE program_id = ?`, d.programId)
    expect(sold.length).toBeGreaterThan(0)
    expect(sold.every((a) => getAction(k.db, a.id)!.state === 'done')).toBe(true)
  })
  it('a purchase and a payment are refused in plain words, before anything is set aside', async () => {
    const k = await holdingBtcAndHugeCardDebt()
    const bank = balance(k.db, k.userId, 'bank')
    prices(k)
    const buy = k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: 'ef-buy2', params: { instrumentId: 'coindcx:BTCINR', side: 'buy', type: 'market', amount: '100000', purpose: 'manual' } })
    const payment = k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'payment', venue: 'paper-rail', economicId: 'ef-pay', params: { payeeHandle: 'citypower@upi', payeeName: 'City Power', amount: '100000', purpose: 'spend' } as PaymentParams })
    await settle(k)
    for (const a of [buy, payment]) {
      const row = getAction(k.db, a.id)!
      expect(row.state).toBe('blocked') // the engine's state for a policy refusal; its notice says refused
      expect(row.policy.checks).toContainEqual({ name: 'figures-exact', ok: false, detail: FIGURES_NOT_EXACT })
      expect(row.error).toBe(FIGURES_NOT_EXACT) // the first reason given
    }
    expect(balance(k.db, k.userId, 'bank')).toBe(bank)
  })
})
