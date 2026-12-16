/**
 * R17 LEDGER lane, round 2 of the stage 1 review: a protective action is never refused by a register fault. The floor's sale,
 * or any protective sale, is booked even when its register step is refused, and the fault is raised as a break for an
 * operator; a sale that is not protective is refused by the same fault, as every other posting is (the entry and its register
 * step in one transaction, or neither). The fault is planted in the register's one entry point from the ledger.
 */
import { describe, expect, it, vi } from 'vitest'
import { getAction } from './execute.ts'
import { balance, ensureAccount, post } from './ledger.ts'
import { activateProgram, requestProgramApproval, saveDraft } from './programs.ts'
import { runTick, schedulerTick, triggerTick } from './runner.ts'
import { saveProfile } from './household.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { worstCase } from './valuation.ts'

const fault = vi.hoisted(() => ({ on: false }))
vi.mock('./movements.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('./movements.ts')>()
  return {
    ...real,
    registerFromEntry: (...args: Parameters<typeof real.registerFromEntry>) => {
      const [, , d, entry] = args
      if (fault.on && 'at' in d && d.kind === 'fill' && entry.ref.startsWith('fill:')) throw new real.RegisterRefusal('a planted register fault (test)')
      return real.registerFromEntry(...args)
    },
  }
})

const DAY = 86_400_000
const breaks = (k: Kit) => k.db.all<{ counterparty: string; detail: string }>(`SELECT counterparty, detail FROM recon_breaks WHERE kind = 'register-fault'`)
async function cycle(k: Kit): Promise<void> {
  k.btc(6_600_000); k.book('coindcx:BTCINR', [['6599500', '5']], [['6600500', '5']])
  schedulerTick(k.ctx); triggerTick(k.ctx); runTick(k.ctx)
  await settle(k, 2)
  runTick(k.ctx)
}
function startFloor(k: Kit): string {
  const d = saveDraft(k.ctx, k.userId, { kind: 'floor', params: {}, authority: { expiresAt: k.clock.now() + 30 * DAY, runMode: 'auto' } })
  const req = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
  approveWithPasskey(k.db, k.userId, req.approvalId, k.clock.now())
  activateProgram(k.ctx, k.userId, d.programId, req.approvalId)
  return d.programId
}
async function holdingBtc(): Promise<Kit> {
  const k = makeKit({ profile: { line: 60_000_000 } })
  k.btc(6_600_000); k.book('coindcx:BTCINR', [['6599500', '5']], [['6600500', '5']])
  // R17 (the floor lane, P8): signed knowingly for the second floor figure. Old: the setup buy (₹90,000) was allowed with nothing acknowledged. New: with the example household's ₹1,20,000 of instalments due after the next 30 days counted, the worst case is already below this floor, so the owner's buy needs that acknowledgement. Reason: the buy is setup for a test of something else (O-17); the first check and every other check are as they were.
  k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: 'pr-buy', params: { instrumentId: 'coindcx:BTCINR', side: 'buy', type: 'market', amount: '9000000', purpose: 'manual' } }, { acknowledged: { belowFloorWithLaterDues: true } })
  await settle(k)
  expect(balance(k.db, k.userId, 'pos:coindcx:BTCINR') > 0n).toBe(true)
  return k
}

describe('a register fault never stops a protective sale (review)', () => {
  it('the floor\'s sale is booked although its register step is refused, and a break names the fault', async () => {
    const k = await holdingBtc()
    const id = startFloor(k)
    saveProfile(k.db, k.userId, { line: worstCase(k.db, k.market, k.userId, k.clock.now()).gHat + 10_000_000_000 }) // the floor far above the worst case: it sells all that can fall
    fault.on = true
    try { for (let i = 0; i < 8; i++) { k.clock.advance(5_000); await cycle(k) } } finally { fault.on = false }
    const sold = k.db.all<{ id: string; state: string }>(`SELECT id, state FROM actions WHERE program_id = ? AND kind = 'order'`, id)
    expect(sold.length).toBeGreaterThan(0)
    expect(sold.every((a) => getAction(k.db, a.id)!.state === 'done')).toBe(true)
    expect(balance(k.db, k.userId, 'pos:coindcx:BTCINR')).toBe(0n) // sold: the protection ran
    const sells = k.db.all<{ ref: string }>(`SELECT ref FROM entries WHERE user_id = ? AND kind = 'sell'`, k.userId)
    expect(sells.length).toBeGreaterThan(0)
    expect(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM movement_events e JOIN entries x ON x.id = e.entry_id WHERE x.kind = 'sell'`)!.n).toBe(0) // the register lacks them
    const b = breaks(k)
    expect(b).toHaveLength(sells.length)
    expect(b.every((x) => x.counterparty === 'paper-crypto' && /planted register fault/.test(x.detail))).toBe(true)
  })
  it('a sale that is not protective is refused by the same fault: neither its entry nor its step is written, and it is booked once the fault is gone', async () => {
    const k = await holdingBtc()
    const a = k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: 'pr-sell', params: { instrumentId: 'coindcx:BTCINR', side: 'sell', type: 'market', sellAll: true, purpose: 'manual' } })
    fault.on = true
    try { await settle(k).catch(() => undefined) } finally { fault.on = false }
    expect(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM entries WHERE user_id = ? AND kind = 'sell'`, k.userId)!.n).toBe(0)
    expect(breaks(k)).toEqual([])
    await settle(k)
    expect(getAction(k.db, a.id)!.state).toBe('done')
    expect(balance(k.db, k.userId, 'pos:coindcx:BTCINR')).toBe(0n)
  })
  it('post itself: a protective step refused by the register books the entry and raises the break; the same step not protective books nothing', () => {
    const k = makeKit()
    ensureAccount(k.db, k.userId, 'exp:test', 'expense', 'INR', 'Test')
    const entry = (ref: string, protective: boolean) => ({
      userId: k.userId, ts: k.clock.now(), kind: 'sell', ref, memo: 'x', lines: [{ account: 'bank', amount: 100n }, { account: 'exp:test', amount: -100n }],
      movement: { at: 'booked' as const, source: 'action' as const, kind: 'fill' as const, counterparty: 'paper-crypto', rail: 'paper-crypto', legs: { bank: 'paper-bank' }, ...(protective ? { protective: true } : {}) },
    })
    fault.on = true
    try {
      expect(() => post(k.db, entry('fill:plain', false))).toThrow(/planted register fault/)
      expect(k.db.get(`SELECT 1 FROM entries WHERE ref = 'fill:plain'`)).toBeUndefined()
      const e = post(k.db, entry('fill:protective', true))
      expect(e.duplicate).toBe(false)
      expect(breaks(k)).toHaveLength(1)
    } finally { fault.on = false }
  })
})
