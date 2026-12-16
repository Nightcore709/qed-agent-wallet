/**
 * R17 RISK round 3 (minor): an operator hold whose money cannot be set aside (a balance that moved between the check and the hold) is refused in the neutral words, as `hold()` refuses a
 * waiting payment, and never leaves a throw in the engine's step.
 */
import { describe, expect, it, vi } from 'vitest'
import { __forceOperatorTier, PAYMENT_CHECK_WORDS } from './assess.ts'
import { getAction, stepAction } from '../execute.ts'
import { makeKit, T0 } from '../testkit.ts'
import type { PaymentParams } from '../types.ts'

vi.mock('../ledger.ts', async (orig) => {
  const real = await orig<typeof import('../ledger.ts')>()
  return { ...real, placeHold: (...a: Parameters<typeof real.placeHold>) => { if (String(a[5]).startsWith('act:')) throw new real.InsufficientFunds('Not enough available in Bank account.'); return real.placeHold(...a) } }
})

describe('an operator hold that cannot set the money aside', () => {
  it('is refused with the neutral sentence, with nothing thrown and nothing sent', async () => {
    const k = makeKit(); __forceOperatorTier(true)
    const H = 3_600_000
    k.db.run('INSERT INTO payees (id, user_id, name, handle, category, created_at, verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)', 'pay_a', k.userId, 'Asha Rao', 'asha@upi', 'family', T0 - 240 * H, T0 - 240 * H)
    for (let i = 0; i < 10; i++) k.db.run(`INSERT INTO actions (id, user_id, origin, kind, venue, economic_id, state, params_json, created_at, updated_at) VALUES (?, ?, 'owner', 'payment', 'paper-rail', ?, 'done', ?, ?, ?)`, `act_e${i}`, k.userId, `ee${i}`, JSON.stringify({ payeeHandle: 'asha@upi', payeeName: 'Asha Rao', amount: '100', purpose: 'spend' }), k.clock.now() - (i + 1) * 60_000, k.clock.now() - (i + 1) * 60_000)
    const a = k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'payment', venue: 'paper-rail', economicId: 'hc1', params: { payeeHandle: 'asha@upi', payeeName: 'Asha Rao', amount: '50000', purpose: 'spend' } satisfies PaymentParams })
    await expect(stepAction(k.ctx, a.id)).resolves.toBeTruthy()
    expect(getAction(k.db, a.id)).toMatchObject({ state: 'blocked', error: PAYMENT_CHECK_WORDS })
    __forceOperatorTier(null)
  })
})
