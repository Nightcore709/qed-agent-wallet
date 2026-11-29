/**
 * D-225 at every fill (R3A-1): a fill is a use of the signature an order stands on. The desks' fill gate (policy.ts fillBlocker, through
 * venues.ts setFillGate) checks the proof (policy.ts unsignedReason, the same one the engine's withdrawIfUnsigned uses) before every
 * fill, buy or sell; where it no longer counts nothing fills, the order is withdrawn with the reason and its set-aside released. The
 * reviewer's three desk cases are in authority-r3.r15-review.test.ts; these are the fix lane's. Approvals only through the kit's helpers
 * and the software passkeys. SYNTHETIC.
 */
import { describe, expect, it } from 'vitest'
import { istInstant } from './core.ts'
import { createAction, getAction, stepAllActions } from './execute.ts'
import { makeRecoveryCodes, applyDueChanges, scheduleUnsuspend, suspendPasskeyWithCode } from './passkeys.ts'
import { activateProgram, requestProgramApproval, saveDraft } from './programs.ts'
import { approveWithPasskey, testPasskey } from './test-passkey.ts'
import { type Kit, makeKit } from './testkit.ts'
import type { OrderParams } from './types.ts'
import type { Session } from './auth.ts'
import type { SoftAuthenticator } from './softauthn.ts'

const ETF = 'xchg:NIFTYBEES'
const DAY = 86_400_000
function twoPasskeys(k: Kit) {
  const a = testPasskey(k.db, k.userId, k.clock.now())
  const b = testPasskey(k.db, k.userId, k.clock.now(), { fresh: true })
  return { a, b, codes: makeRecoveryCodes(k.db, k.userId, k.clock.now()) }
}
const sessionOf = (k: Kit, auth: SoftAuthenticator): Session => ({ userId: k.userId, csrf: 'c', sessionHash: `h-${auth.id}`, stepUpFresh: true, passwordStepUpFresh: false, expiresAt: k.clock.now() + DAY, authMethod: 'passkey', credentialId: auth.id, confirmedBy: auth.id, workspaceId: k.userId } as unknown as Session)
const fills = (k: Kit, eid: string, since = 0) => k.db.get<{ n: number }>('SELECT COUNT(*) n FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = ? AND f.ts >= ?', eid, since)!.n
const venue = (k: Kit, eid: string) => k.db.get<{ state: string; r: string | null }>('SELECT state, reject_reason r FROM pv_orders WHERE client_ref = ?', eid)
const openHold = (k: Kit, id: string) => k.db.get<{ n: number }>('SELECT COUNT(*) n FROM holds WHERE ref = ? AND released_at IS NULL', `act:${id}`)!.n
const px = (k: Kit, bid: string, ask: string) => { k.quote(ETF, 'bid', bid); k.quote(ETF, 'ask', ask) }
const step = async (k: Kit) => { await stepAllActions(k.ctx); await k.venues.exchange!.tick(); await stepAllActions(k.ctx); k.clock.advance(1000) }
const order = (k: Kit, eid: string, p: Partial<OrderParams>) => k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(ETF).venue, economicId: eid, params: { purpose: 'manual', instrumentId: ETF, ...p } as OrderParams })

describe('D-225 at every fill (R3A-1), the fix lane\'s cases', () => {
  it('a sale resting on a passkey that is then suspended: nothing is sold, it is withdrawn with the reason, and its units are freed', async () => {
    const k = makeKit({ start: istInstant('2026-11-18', '10:30') }); px(k, '99.95', '100.00')
    const { a, b, codes } = twoPasskeys(k)
    order(k, 'own', { side: 'buy', type: 'market', amount: '1000000', maxSlippageBps: 100 }); for (let i = 0; i < 3; i++) { px(k, '99.95', '100.00'); await step(k) }
    const units = k.db.get<{ t: string }>(`SELECT b.amount_text t FROM balances b JOIN accounts x ON x.id = b.account_id WHERE x.user_id = ? AND x.code = ?`, k.userId, `pos:${ETF}`)!.t
    const s = order(k, 'sale', { side: 'sell', type: 'limit', qty: units, limitPrice: '105.00', validity: { kind: 'gtc' } })
    await step(k)
    expect(getAction(k.db, s.id)!.state).toBe('working')
    const at = k.clock.now()
    await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0], at)
    px(k, '105.00', '105.05'); await k.venues.exchange!.tick(); await stepAllActions(k.ctx)
    expect(fills(k, 'sale', at)).toBe(0)
    expect(venue(k, 'sale')!.state).toBe('cancelled')
    expect(venue(k, 'sale')!.r).toMatch(/^Withdrawn from the market: .*suspended/)
    expect(getAction(k.db, s.id)!.error).toMatch(/^Withdrawn from the market: .*suspended/)
    expect(openHold(k, s.id)).toBe(0)
  }, 60_000)
  it('a part fill, then the suspension, then the price reaches the rest: the part stays booked, the rest is withdrawn, its money released', async () => {
    const k = makeKit({ start: istInstant('2026-11-18', '10:30') }); px(k, '99.95', '100.00')
    k.venues.exchange!.partFillPaise = 2_000_000n
    const { a, b, codes } = twoPasskeys(k)
    const o = order(k, 'part', { side: 'buy', type: 'limit', amount: '10000000', limitPrice: '95.00', validity: { kind: 'gtc' } })
    await step(k)
    px(k, '94.90', '95.00'); await step(k)
    expect(fills(k, 'part')).toBe(1)
    const at = k.clock.now()
    await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0], at)
    for (let i = 0; i < 4; i++) { px(k, '94.90', '95.00'); await k.venues.exchange!.tick(); await stepAllActions(k.ctx); k.clock.advance(1000) }
    expect(fills(k, 'part', at)).toBe(0)
    expect(fills(k, 'part')).toBe(1)
    expect(venue(k, 'part')!.state).toBe('partially_filled')
    expect(getAction(k.db, o.id)!.state).toBe('partial')
    expect(getAction(k.db, o.id)!.error).toMatch(/^Withdrawn from the market: .*suspended/)
    expect(openHold(k, o.id)).toBe(0)
  }, 60_000)
  it('a suspension undone before the fill: the old signature still does not count, so nothing fills', async () => {
    const k = makeKit({ start: istInstant('2026-11-18', '10:30') }); px(k, '99.95', '100.00')
    const { a, b, codes } = twoPasskeys(k)
    const o = order(k, 'undone', { side: 'buy', type: 'limit', amount: '1000000', limitPrice: '95.00', validity: { kind: 'gtc' } })
    await step(k)
    const at = k.clock.now()
    await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0], at)
    const u = scheduleUnsuspend(k.db, sessionOf(k, b), a.id, k.clock.now()); k.clock.set(u.effectiveAt); applyDueChanges(k.db, u.effectiveAt)
    px(k, '94.90', '95.00'); await k.venues.exchange!.tick(); await stepAllActions(k.ctx)
    expect(fills(k, 'undone', at)).toBe(0)
    expect(['cancelled', 'partially_filled']).toContain(venue(k, 'undone')!.state)
    expect(getAction(k.db, o.id)!.error).toMatch(/^Withdrawn from the market/)
    expect(openHold(k, o.id)).toBe(0)
  }, 60_000)
  it('an instruction\'s order whose signer\'s passkey is suspended between its decision and its fill is withdrawn at the fill', async () => {
    const k = makeKit(); k.btc(6_600_000)
    const { a, b, codes } = twoPasskeys(k)
    const d = saveDraft(k.ctx, k.userId, { kind: 'invest', params: { instrumentId: 'coindcx:BTCINR', amount: 100_000, schedule: { type: 'every', minutes: 60 } }, authority: { expiresAt: k.clock.now() + 30 * DAY, runMode: 'auto', maxPerRun: 100_000, maxPerMonth: 1_000_000 } })
    const req = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
    approveWithPasskey(k.db, k.userId, req.approvalId, k.clock.now(), { auth: a })
    activateProgram(k.ctx, k.userId, d.programId, req.approvalId)
    k.db.run(`INSERT INTO runs (id, program_id, user_id, version, occurrence, due_at, state, trigger_json, decision_json, created_at) VALUES ('run_s', ?, ?, 1, 1, ?, 'executing', '{}', '{}', ?)`, d.programId, k.userId, k.clock.now(), k.clock.now())
    const act = createAction(k.ctx, { userId: k.userId, runId: 'run_s', programId: d.programId, origin: 'program', kind: 'order', venue: 'paper-crypto', economicId: 'prog-1', params: { instrumentId: 'coindcx:BTCINR', side: 'buy', type: 'market', amount: '100000', maxSlippageBps: 100, purpose: 'invest' } as OrderParams, approvalId: null })
    await stepAllActions(k.ctx) // decided and sent to the desk
    expect(getAction(k.db, act.id)!.state).toBe('working')
    const at = k.clock.now()
    await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0], at)
    k.btc(6_600_000); await k.venues.crypto.tick(); await stepAllActions(k.ctx)
    expect(fills(k, 'prog-1', at)).toBe(0)
    expect(venue(k, 'prog-1')!.r ?? '').toMatch(/^Withdrawn from the market/)
    expect(openHold(k, act.id)).toBe(0)
  }, 60_000)
})
