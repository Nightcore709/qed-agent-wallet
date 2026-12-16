/**
 * R15-FA-10: a payment the rail settles and then reverses before the engine looks is booked as settled at the instant the
 * rail settled it (recorded on the rail row when it settles), not at the row's last update, which the reversal overwrote.
 * So a payment sent 31 Oct 23:59:56 IST, settled 23:59:58 and reversed 1 Nov 00:00:58 shows in October as spent and in
 * November as returned. A row that settled before this change carries no settle time and keeps the old reading (its last
 * update), as the comment in execute.ts says. SYNTHETIC inputs only.
 */
import { describe, expect, it } from 'vitest'
import { createAction, getAction, stepAction } from './execute.ts'
import { reconcileUser } from './recon.ts'
import { makeKit, type Kit } from './testkit.ts'
import type { PaymentParams } from './types.ts'

const SENT = Date.parse('2026-10-31T18:29:56Z') // 23:59:56 IST, 31 Oct
const OCT_END = Date.parse('2026-10-31T18:30:00Z') // 00:00 IST, 1 Nov
function pay(k: Kit, eid: string) {
  const params: PaymentParams = { payeeHandle: 'reverse@paper', payeeName: 'Test reverse', amount: '100000', purpose: 'spend' }
  return k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'payment', venue: 'paper-rail', economicId: eid, params })
}
const effective = (k: Kit, ref: string) => k.db.get<{ effective_ts: number }>('SELECT effective_ts FROM entries WHERE user_id = ? AND ref = ?', k.userId, ref)?.effective_ts

describe('R15-FA-10: a settlement is booked when the rail settled it, not when its row last changed', () => {
  it('settled at 23:59:58 on 31 Oct and reversed at 00:00:58 on 1 Nov: the spend is in October, the return in November', async () => {
    const k = makeKit({ start: SENT })
    const a = pay(k, 'fa10-1')
    await stepAction(k.ctx, a.id)
    k.clock.advance(2_000)
    await k.venues.rail.tick() // settles at 23:59:58
    k.clock.advance(60_000)
    await k.venues.rail.tick() // reversed at 00:00:58, before the engine looked
    expect(k.ctx.venues.rail.get('fa10-1')!.state).toBe('reversed')
    await stepAction(k.ctx, a.id)
    expect(getAction(k.db, a.id)!.state).toBe('done')
    expect(effective(k, 'pay:fa10-1:settle')).toBe(SENT + 2_000)
    expect(effective(k, 'pay:fa10-1:settle')! < OCT_END).toBe(true)
    reconcileUser(k.ctx, k.userId)
    expect(effective(k, 'pay:fa10-1:reversal')).toBe(SENT + 62_000)
  })
  it('a row settled before this change, with no recorded settle time, keeps the old reading: its last update', async () => {
    const k = makeKit({ start: SENT })
    const a = pay(k, 'fa10-2')
    await stepAction(k.ctx, a.id)
    k.clock.advance(2_000)
    await k.venues.rail.tick()
    k.db.run(`UPDATE pv_payments SET meta_json = json_remove(meta_json, '$.settledAt') WHERE client_ref = 'fa10-2'`)
    k.clock.advance(60_000)
    await k.venues.rail.tick()
    await stepAction(k.ctx, a.id)
    expect(effective(k, 'pay:fa10-2:settle')).toBe(SENT + 62_000)
  })
})
