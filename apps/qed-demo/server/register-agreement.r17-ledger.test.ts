/**
 * R17 LEDGER lane, ADR-2 amendment A1 and decision 7. The register agrees with each working store (the action, the paper rail's
 * record); a planted disagreement is named, not repaired. Every named source of movement, replayed, is one effect, and a second
 * movement under its key is refused; the engine's own sources (the paper bank's tick, reconciliation) replayed write nothing more.
 */
import { describe, expect, it } from 'vitest'
import { bankTick } from './bank.ts'
import { post } from './ledger.ts'
import { KeyConflict, openMovement, SOURCES } from './movements.ts'
import { reconcileUser } from './recon.ts'
import { registerAgreement } from './register-agreement.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import type { PaymentParams } from './types.ts'

const pay = (k: Kit, eid: string, handle: string) => k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'payment', venue: 'paper-rail', economicId: eid, params: { payeeHandle: handle, payeeName: 'Payee', amount: '100000', purpose: 'spend' } as PaymentParams })
const rows = (k: Kit) => k.db.get<{ m: number; e: number }>('SELECT (SELECT COUNT(*) FROM movements) m, (SELECT COUNT(*) FROM movement_events) e')!

describe('the register agrees with the working stores (A1)', () => {
  it('payments settled, declined, unanswered and reversed: the action, the rail and the register say the same', async () => {
    const k = makeKit()
    pay(k, 'g-ok', 'citypower@upi'); pay(k, 'g-dec', 'decline@paper'); pay(k, 'g-to', 'timeout@paper'); pay(k, 'g-rev', 'reverse@paper')
    await settle(k)
    expect(registerAgreement(k.db)).toEqual([])
    k.clock.advance(70_000)
    await k.venues.rail.tick()
    reconcileUser(k.ctx, k.userId)
    await settle(k)
    expect(registerAgreement(k.db)).toEqual([])
  })
  it('a planted disagreement is named, with both states, and nothing is repaired', async () => {
    const k = makeKit()
    pay(k, 'g-hold', 'timeout@paper')
    await settle(k) // the action works, the rail has not answered, the register says in doubt
    // a stray booking of the same movement, as a faulty site would write it
    post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'payment-settled', ref: 'stray', memo: 'stray', lines: [{ account: 'exp:spend', amount: 1n }, { account: 'bank', amount: -1n }], movement: { at: 'booked', source: 'action', key: 'g-hold', kind: 'payment', counterparty: 'paper-rail', rail: 'paper-rail', legs: { bank: 'paper-bank' } } })
    const d = registerAgreement(k.db)
    expect(d.map((x) => [x.store, x.storeState, x.register])).toEqual([['actions', 'working', 'booked'], ['pv_payments', 'unknown', 'booked']])
  })
})

describe('every source of movement, replayed, is one effect (decision 7)', () => {
  it('each named source: the same movement again is the row that exists; another under its key is refused', () => {
    const k = makeKit()
    const before = rows(k)
    for (const source of Object.keys(SOURCES)) {
      const spec = { source, key: `replay-${source}`, kind: 'money-in', counterparty: 'paper-bank', rail: 'paper-bank', legs: [{ holder: 'paper-bank', asset: 'INR', amount: 5n }] }
      const a = openMovement(k.db, k.userId, spec, { state: 'booked', at: k.clock.now() })
      expect(openMovement(k.db, k.userId, spec, { state: 'booked', at: k.clock.now() }), source).toEqual({ id: a.id, duplicate: true })
      expect(() => openMovement(k.db, k.userId, { ...spec, legs: [{ holder: 'paper-bank', asset: 'INR', amount: 6n }] }, { state: 'booked', at: k.clock.now() }), source).toThrow(KeyConflict)
    }
    expect(rows(k).m - before.m).toBe(Object.keys(SOURCES).length)
  })
  it('the engine\'s own sources replayed write nothing more: the paper bank\'s tick, reconciliation, the action engine', async () => {
    const k = makeKit()
    pay(k, 'g-rev2', 'reverse@paper')
    await settle(k)
    k.clock.advance(31 * 86_400_000)
    bankTick(k.ctx)
    k.clock.advance(70_000)
    await k.venues.rail.tick()
    reconcileUser(k.ctx, k.userId)
    const once = rows(k)
    bankTick(k.ctx); reconcileUser(k.ctx, k.userId); await settle(k)
    expect(rows(k)).toEqual(once)
  })
})
