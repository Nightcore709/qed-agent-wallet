/**
 * The sheet and the engine are one implementation (R15): the order preview runs the engine's own decide() on what is about to be signed
 * (owner.ts engineRefusal), so what the engine would refuse is refused when the sheet is prepared, with the engine's reason and figures.
 * The execution decides again: a price that moves between preview and execution is judged then.
 */
import { confirmPrepared } from './us-test-helpers.ts'
import { describe, expect, it } from 'vitest'
import { confirmApproval } from './approvals.ts'
import { createAction, getAction } from './execute.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { previewAction } from './owner.ts'
import { type Kit, makeKit, settle } from './testkit.ts'

const WED_11_NY = Date.parse('2026-11-18T16:00:00Z')
const px = (k: Kit, bid: string, ask: string): void => { for (const [t, p] of [['bid', bid], ['ask', ask]] as const) k.market.update({ instrumentId: 'xus:SPY', type: t, price: p, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' }) }
function dollars(k: Kit, d: string): void { const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: d, fixed: 'buy' }); confirmPrepared(k, q); convertApproved(k.ctx, k.userId, q.approvalId) }
const ack = (p: { document: string }) => (JSON.parse(p.document) as { acknowledged: { belowFloor: boolean; intoReserve: boolean } }).acknowledged

describe('refused when the sheet is prepared, by the engine\'s own checks', () => {
  it('an Indian ETF on a shut exchange carries the refusal, as the US sheet does', async () => {
    const k = makeKit({ start: Date.parse('2026-11-18T14:00:00Z') }) // 19:30 India time
    k.quote('xchg:NIFTYBEES', 'bid', '99.95'); k.quote('xchg:NIFTYBEES', 'ask', '100.05')
    const p = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: 'xchg:NIFTYBEES', side: 'buy', amount: 1_000_000, type: 'market' })
    expect(p.refusal).toMatch(/exchange is closed/i)
  })
  it('an open exchange carries no refusal', async () => {
    const k = makeKit(); k.quote('xchg:NIFTYBEES', 'bid', '99.95'); k.quote('xchg:NIFTYBEES', 'ask', '100.05')
    expect((await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: 'xchg:NIFTYBEES', side: 'buy', amount: 1_000_000, type: 'market' })).refusal).toBeUndefined()
  })
  it('the US purchase below the floor (the $1,700 case): the engine lets an owner accept it knowingly, so the sheet is not refused but its signed document says so and asks for the password', async () => {
    const k = makeKit({ start: WED_11_NY }); px(k, '500.00', '500.05'); dollars(k, '3000.00')
    const one = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: 'xus:SPY', side: 'buy', amount: 120_000 })
    expect(one.refusal).toBeUndefined()
    k.db.run('UPDATE approvals SET cancelled_at = ?', k.clock.now()) // the first sheet is not signed; only the next is judged
    const p = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: 'xus:SPY', side: 'buy', amount: 299_000 })
    expect(ack(p).belowFloor || ack(p).intoReserve).toBe(true); expect(p.requiresStepUp).toBe(true)
  })
  it('more than the dollars held is refused at the sheet by the engine\'s funds check, with its figures', async () => {
    const k = makeKit({ start: WED_11_NY }); px(k, '500.00', '500.05'); dollars(k, '1000.00')
    await expect(previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: 'xus:SPY', side: 'buy', amount: 150_000 })).rejects.toMatchObject({ code: 'insufficient_funds' })
  })
  it('prices that move after the sheet: the execution check still decides (a quote that goes stale is refused then)', async () => {
    const k = makeKit({ start: WED_11_NY }); px(k, '500.00', '500.05'); dollars(k, '3000.00')
    const p = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: 'xus:SPY', side: 'buy', amount: 100_000 })
    expect(p.refusal).toBeUndefined()
    const eid = 'm-1'
    // R17 (P8): the document the owner signs is the sheet's, which for this purchase now records that it goes below the floor once the
    // ₹1,20,000 of instalments due after the next 30 days are counted; signed so, it is refused for the stale price alone, as before
    const a = k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-us-exchange', economicId: eid, params: { instrumentId: 'xus:SPY', side: 'buy', type: 'market', currency: 'USD', purpose: 'manual', amount: '100000' } as never }, { acknowledged: { belowFloorWithLaterDues: true } })
    k.clock.advance(120_000); await settle(k, 4) // no new price since the sheet
    expect(getAction(k.db, a.id)!.state).toBe('blocked')
    // R15 AUTHFIX: refused for the stale price, and for nothing else (the approval describes this order and is signed)
    expect(getAction(k.db, a.id)!.policy.checks!.filter((c) => !c.ok).map((c) => c.name)).toEqual(['us-price-live', 'price-fresh'])
  })
})
