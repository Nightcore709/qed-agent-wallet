/**
 * R17 J-QA (the H15 walk, QA-MONEY F1): a first-day payment to a new payee that a monitoring rule refused was recorded with the
 * new-payee wait's words ("It waits until ..., as the terms you approved say"), so its card, record and print read as a scheduled
 * send. The wait is a hold, never a refusal: the refusal now carries the words of the check that refused it.
 */
import { describe, expect, it } from 'vitest'
import { getAction, stepAllActions } from './execute.ts'
import { addPayee, previewAction, submitApprovedAction } from './owner.ts'
import { PAYMENT_CHECK_NAME, PAYMENT_CHECK_WORDS } from './risk/assess.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { type Kit, makeKit, settle } from './testkit.ts'

// earlier payments to an old payee in the last minutes, as server/risk/assess.test.ts makes a monitoring rule refuse
const earlier = (k: Kit, n: number): void => { for (let i = 0; i < n; i++) k.db.run(`INSERT INTO actions (id, user_id, origin, kind, venue, economic_id, state, params_json, created_at, updated_at) VALUES (?, ?, 'owner', 'payment', 'paper-rail', ?, 'done', ?, ?, ?)`, `act_e${i}`, k.userId, `ee_${i}`, JSON.stringify({ payeeHandle: 'asha@upi', payeeName: 'Asha Rao', amount: '100', purpose: 'spend' }), k.clock.now() - (i + 1) * 60_000, k.clock.now() - (i + 1) * 60_000) }

describe('a first-day payment a check refuses says why it was refused, never that it waits (QA-MONEY F1)', () => {
  it('is blocked with the refusing check\'s words; the wait stays on the record among the checks', async () => {
    const k = makeKit()
    const y = addPayee(k.db, k.userId, { name: 'Ravi Kumar', handle: 'ravi.kumar@upi', category: 'family' }, k.clock.now())
    earlier(k, 25)
    const pv = await previewAction(k.ctx, k.userId, { kind: 'payment', purpose: 'spend', payeeId: y.id, amount: 1_500_000 })
    approveWithPasskey(k.db, k.userId, pv.approvalId, k.clock.now())
    const act = submitApprovedAction(k.ctx, k.userId, pv.approvalId)
    await stepAllActions(k.ctx)
    const a = getAction(k.db, act.id)!
    expect(a.state).toBe('blocked')
    expect((a.policy.checks ?? []).filter((c) => !c.ok).map((c) => c.name)).toEqual(expect.arrayContaining(['new-payee-wait', PAYMENT_CHECK_NAME]))
    expect(a.error).toBe(PAYMENT_CHECK_WORDS)
    expect(a.error).not.toMatch(/waits until/i)
  })
})

/**
 * R17 K-FIX (the whole unit suite, 16 Dec 01:13 and 01:39): the F1 rule above was too wide. A payment whose terms gave it no wait (prepared
 * before another to the same new payee was sent) is refused BY the wait: "It did not wait, so it was not sent." When a repeat of an
 * earlier payment also fails, the refusal named the repeat instead, depending on which of the two ran first. Only a wait still running
 * under signed terms is a hold, never a refusal's reason.
 */
describe('a payment the new-payee wait itself refuses keeps the wait\'s words, whatever else fails (R17 K-FIX)', () => {
  it('two payments to a new payee prepared together: the second, sent after the first, is refused by the wait, in its words', async () => {
    const k = makeKit()
    const y = addPayee(k.db, k.userId, { name: 'Ravi Kumar', handle: 'ravi.kumar@upi', category: 'family' }, k.clock.now())
    const p1 = await previewAction(k.ctx, k.userId, { kind: 'payment', purpose: 'spend', payeeId: y.id, amount: 600_000 })
    const p2 = await previewAction(k.ctx, k.userId, { kind: 'payment', purpose: 'spend', payeeId: y.id, amount: 600_000 })
    for (const pv of [p1, p2]) approveWithPasskey(k.db, k.userId, pv.approvalId, k.clock.now())
    const a1 = submitApprovedAction(k.ctx, k.userId, p1.approvalId)
    await settle(k)
    expect(getAction(k.db, a1.id)!.state).toBe('done')
    const a2 = submitApprovedAction(k.ctx, k.userId, p2.approvalId)
    await settle(k)
    const b = getAction(k.db, a2.id)!
    expect(b.state).toBe('blocked')
    expect((b.policy.checks ?? []).filter((c) => !c.ok).map((c) => c.name)).toEqual(expect.arrayContaining(['new-payee-wait', 'duplicate-payment']))
    expect(b.error).toMatch(/It did not wait, so it was not sent\./)
  })
})
