/**
 * R17 LEDGER lane: the one function where the household entry, the register step and the outbox row meet (ADR-2 decision 1,
 * ADR-3 section 3). The writer here has the shape of the adapters lane's `writeOutbox` and checks what it checks: that a
 * transaction is open and the same key again is the same row.
 */
import { describe, expect, it } from 'vitest'
import { bookOutside, type OutboxWriter } from './ledger.ts'
import { movementByKey } from './movements.ts'
import { makeKit } from './testkit.ts'

const entry = (userId: string, ref: string, x = 500n) => ({ userId, ts: 1, kind: 'payment-sent', ref, memo: 'out', lines: [{ account: 'clear:pay', amount: x }, { account: 'bank', amount: -x }],
  movement: { at: 'opened' as const, source: 'action' as const, key: ref, kind: 'payment' as const, counterparty: 'paper-rail', rail: 'paper-rail', legs: { bank: 'paper-bank', 'clear:pay': 'transit:paper-rail' } } })

describe('bookOutside: the entry, its register step and its outbox row, in one transaction or none', () => {
  it('writes all three; the outbox row names the entry and the register row; a replay is one effect', () => {
    const k = makeKit()
    const rows = new Map<string, { ledgerEntryId: string; registerId: string; inTx: boolean }>()
    const write: OutboxWriter = (db, i) => { const have = rows.get(i.idempotencyKey); if (have) return i.idempotencyKey; rows.set(i.idempotencyKey, { ledgerEntryId: i.ledgerEntryId, registerId: i.registerId, inTx: db.inTransaction }); return i.idempotencyKey }
    const out = { port: 'payments', provider: 'sim-bank', operation: 'sendPayout', idempotencyKey: 'key_00000001', request: {}, approvalId: 'apv_1' }
    const b = bookOutside(k.db, entry(k.userId, 'p1'), out, write, 1)
    expect(rows.get('key_00000001')).toEqual({ ledgerEntryId: b.entryId, registerId: movementByKey(k.db, k.userId, 'action', 'p1')!.id, inTx: true })
    const again = bookOutside(k.db, entry(k.userId, 'p1'), out, write, 2)
    expect(again).toEqual({ ...b, duplicate: true })
    expect(rows.size).toBe(1)
  })
  it('an outbox that refuses takes the entry and the register step back with it', () => {
    const k = makeKit()
    const refuse: OutboxWriter = () => { throw new Error('key reused for a different request') }
    expect(() => bookOutside(k.db, entry(k.userId, 'p2'), { port: 'payments', provider: 'sim-bank', operation: 'sendPayout', idempotencyKey: 'key_00000002', request: {}, approvalId: 'apv_1' }, refuse, 1)).toThrow(/key reused/)
    expect(k.db.get('SELECT 1 FROM entries WHERE ref = ?', 'p2')).toBeUndefined()
    expect(movementByKey(k.db, k.userId, 'action', 'p2')).toBeUndefined()
  })
  it('a flow with no outside call is exactly a post with its register step', () => {
    const k = makeKit()
    const b = bookOutside(k.db, entry(k.userId, 'p3'), null, null, 1)
    expect(b.outboxId).toBeNull()
    expect(movementByKey(k.db, k.userId, 'action', 'p3')!.id).toBe(b.movementId)
  })
})
