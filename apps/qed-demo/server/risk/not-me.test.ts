/**
 * "This was not me" (R17 RISK lane, RR-7.1): it only reduces what can move, opens the person's own claim, and never says a suspicion case exists.
 */
import { describe, expect, it } from 'vitest'
import { getAction, stepAction } from '../execute.ts'
import { available } from '../ledger.ts'
import { bindStoreMode } from '../mode.ts'
import { makeKit, T0 } from '../testkit.ts'
import { __forceOperatorTier } from './assess.ts'
import { reportNotMe } from './not-me.ts'

const H = 3_600_000
describe('this was not me', () => {
  it('pauses what QED does on its own (protective selling keeps running), cancels a payment not yet sent, frees its money, and opens the person\'s own claim', async () => {
    const k = makeKit()
    k.db.run('INSERT INTO payees (id, user_id, name, handle, category, created_at, verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)', 'pay_a', k.userId, 'Asha Rao', 'asha@upi', 'family', T0 - 10 * 24 * H, T0 - 10 * 24 * H)
    for (let i = 0; i < 10; i++) k.db.run(`INSERT INTO actions (id, user_id, origin, kind, venue, economic_id, state, params_json, created_at, updated_at) VALUES (?, ?, 'owner', 'payment', 'paper-rail', ?, 'done', ?, ?, ?)`, `e${i}`, k.userId, `ee${i}`, JSON.stringify({ payeeHandle: 'asha@upi', payeeName: 'Asha Rao', amount: '100', purpose: 'spend' }), T0 - (i + 1) * 60_000, T0 - (i + 1) * 60_000)
    __forceOperatorTier(true) // a payment held for an operator, to be cancelled by the person
    const before = available(k.db, k.userId, 'bank')
    const a = k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'payment', venue: 'paper-rail', economicId: 'nm1', params: { payeeHandle: 'asha@upi', payeeName: 'Asha Rao', amount: '60000', purpose: 'spend' } })
    await stepAction(k.ctx, a.id) // held for a check
    expect(getAction(k.db, a.id)!.state).toBe('held')
    const r = reportNotMe(k.ctx, k.userId, a.id, k.clock.now())
    expect(r).toMatchObject({ ok: true, paused: true, cancelled: true })
    expect(getAction(k.db, a.id)!.state).toBe('cancelled')
    expect(available(k.db, k.userId, 'bank')).toBe(before)
    expect(k.db.get<{ stop_at: number | null; stop_protective: number }>('SELECT stop_at, stop_protective FROM users WHERE id = ?', k.userId)).toMatchObject({ stop_protective: 1 })
    expect(k.db.get<{ stop_at: number | null }>('SELECT stop_at FROM users WHERE id = ?', k.userId)!.stop_at).not.toBeNull()
    // O-25 (round 3): a paper store keeps no operator-only case; the person's own claim is kept
    expect(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM cases`)!.n).toBe(0)
    expect(k.db.get<{ case_id: string | null }>(`SELECT case_id FROM risk_not_me WHERE subject_id = ?`, a.id)).toEqual({ case_id: null })
    // what it says to the person says nothing of a suspicion case or why a check was made
    expect(r.words).not.toMatch(/suspic|\bcase\b|launder|rule|velocity/i)
    __forceOperatorTier(null)
    // saying it twice changes nothing more
    reportNotMe(k.ctx, k.userId, a.id, k.clock.now())
    expect(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM risk_not_me`)!.n).toBe(1)
  })
  it('a payment already sent is pointed to the problem report, a stranger\'s payment is not found, and no id is refused', async () => {
    const k = makeKit()
    k.db.run(`INSERT INTO actions (id, user_id, origin, kind, venue, economic_id, state, params_json, created_at, updated_at) VALUES ('done1', ?, 'owner', 'payment', 'paper-rail', 'e1', 'done', '{}', ?, ?)`, k.userId, T0, T0)
    const r = reportNotMe(k.ctx, k.userId, 'done1', T0)
    expect(r.cancelled).toBe(false)
    expect(r.words).toMatch(/already been sent\. Open it and report a problem/)
    expect(() => reportNotMe(k.ctx, 'someone-else', 'done1', T0)).toThrowError(/not found/)
    expect(() => reportNotMe(k.ctx, k.userId, undefined, T0)).toThrowError(/Say which/)
  })
})

describe('"this was not me" never touches protection', () => {
  it('a planned protective sale is not cancelled by it', () => {
    const k = makeKit()
    k.db.run(`INSERT INTO actions (id, user_id, origin, kind, venue, economic_id, state, params_json, created_at, updated_at) VALUES ('sale1', ?, 'program', 'order', 'paper-crypto', 'e1', 'planned', ?, ?, ?)`, k.userId, JSON.stringify({ side: 'sell', protective: true, instrumentId: 'coindcx:BTCINR', qty: '1' }), T0, T0)
    const r = reportNotMe(k.ctx, k.userId, 'sale1', T0)
    expect(r.cancelled).toBe(false)
    expect(getAction(k.db, 'sale1')!.state).toBe('planned')
  })
})
describe('this was not me, in a store that keeps cases', () => {
  it('a sandbox store opens the fraud-claim case with the payment as evidence', () => {
    const k = makeKit({ user: false }); bindStoreMode(k.db, 'sandbox')
    k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', k.userId, 'sbx', 'Sandbox Owner', 'x', T0)
    k.db.run(`INSERT INTO actions (id, user_id, origin, kind, venue, economic_id, state, params_json, created_at, updated_at) VALUES ('done2', ?, 'owner', 'payment', 'paper-rail', 'e2', 'done', '{}', ?, ?)`, k.userId, T0, T0)
    reportNotMe(k.ctx, k.userId, 'done2', T0)
    expect(k.db.all(`SELECT kind FROM cases WHERE kind = 'fraud-claim' AND subject_id = 'done2'`)).toEqual([{ kind: 'fraud-claim' }])
  })
})
