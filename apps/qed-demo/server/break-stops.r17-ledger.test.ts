/**
 * R17 LEDGER lane, ADR-2 decision 9 and ADR-1 A5: an old, unresolved break on a counterparty stops NEW outgoing movements with
 * it, in plain words, before anything is set aside or sent. It never stops a protective action (the floor and protective
 * selling only ever sell; an emergency stop lets only those through) or a movement that brings money back. The breaks here are
 * made the real way: a counterparty's statement that does not show a booked movement, aged past the limit.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { bankTick } from './bank.ts'
import { getAction } from './execute.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { addAbroadPayee, payAbroad, prepareAbroad } from './abroad.ts'
import { balance } from './ledger.ts'
import { movementByKey } from './movements.ts'
import { reconcileUser } from './recon.ts'
import { OLD_BREAK_AGE_MS, reconcileStatement, type Statement, withOutgoingStop } from './statement-recon.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import { approveWithPasskey } from './test-passkey.ts'
import type { ActionRow, Decision, OrderParams, PaymentParams } from './types.ts'

process.env.QED_BREAK_STOP = 'on' // the stop is off by default (break-stops-limit.r17-ledger.test.ts); these tests are of the stop itself

/** Wednesday 25 Nov 2026, 10:30 IST (as server/abroad.test.ts): an India business day. */
const T1 = Date.parse('2026-11-25T05:00:00Z')
const pay = (k: Kit, eid: string, handle: string) => k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'payment', venue: 'paper-rail', economicId: eid, params: { payeeHandle: handle, payeeName: 'Payee', amount: '100000', purpose: 'spend' } as PaymentParams })
const order = (k: Kit, eid: string, params: OrderParams) => k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: eid, params })
const day = (k: Kit): string => new Date(k.clock.now()).toISOString().slice(0, 10)
const inr = { instrument: 'iso4217:INR', exponent: 2, minor: 0n }
/** A statement of the counterparty for today with no lines: every movement booked with it today becomes a "missing" break. */
const emptyStatement = (k: Kit, counterparty: string): void => {
  const r = reconcileStatement(k.db, counterparty, { providerStatementId: `empty-${counterparty}-${k.clock.now()}`, account: counterparty, from: day(k), to: day(k), opening: inr, closing: inr, lines: [] } as Statement, { now: k.clock.now(), source: 'simulator' })
  expect(r.breaks.some((b) => b.kind === 'missing'), `a break on ${counterparty}`).toBe(true)
}
const PAUSED = /are paused: QED's records and the statement for them disagree/
/** A line the register does not know on the counterparty's statement: an "extra" break (a payment abroad has no line until it is credited). */
const extraLine = (k: Kit, counterparty: string): void => {
  const d = day(k)
  const r = reconcileStatement(k.db, counterparty, { providerStatementId: `extra-${counterparty}`, account: counterparty, from: d, to: d, opening: inr, closing: inr,
    lines: [{ reference: 'NOT-OURS', qedReference: null, batchId: null, postedOn: d, valueDate: d, direction: 'out', amount: { ...inr, minor: 777n }, fee: null, description: 'Unknown' }] } as Statement, { now: k.clock.now(), source: 'simulator' })
  expect(r.breaks.map((b) => b.kind), `a break on ${counterparty}`).toEqual(['extra'])
}

describe('an old unresolved break stops new outgoing movements on its counterparty, in plain words', () => {
  it('a new payment on the paper rail is refused before anything is set aside; a break younger than the limit, or on another counterparty, stops nothing', async () => {
    const k = makeKit()
    pay(k, 'bs-1', 'citypower@upi'); await settle(k)
    emptyStatement(k, 'paper-rail')
    pay(k, 'bs-young', 'fibre@upi'); await settle(k) // the break is new: nothing is stopped yet
    expect(getAction(k.db, k.db.get<{ id: string }>(`SELECT id FROM actions WHERE economic_id = 'bs-young'`)!.id)!.state).toBe('done')
    k.clock.advance(OLD_BREAK_AGE_MS + 60_000)
    const bank = balance(k.db, k.userId, 'bank')
    const a = pay(k, 'bs-2', 'hardware@upi'); await settle(k)
    const refused = getAction(k.db, a.id)!
    expect(refused.state).toBe('blocked') // the engine's state for a policy refusal: its notice and receipt say refused
    expect(refused.error).toMatch(PAUSED)
    expect(refused.error).toMatch(/Nothing was sent or set aside\. Money coming in, refunds and protective sales go on as usual\./)
    expect(balance(k.db, k.userId, 'bank')).toBe(bank)
    expect(k.db.get('SELECT 1 FROM entries WHERE ref = ?', 'pay:bs-2:out')).toBeUndefined()
    expect(movementByKey(k.db, k.userId, 'action', 'bs-2')).toBeUndefined()
  })
  it('a resolved break stops nothing', async () => {
    const k = makeKit()
    pay(k, 'bs-3', 'citypower@upi'); await settle(k)
    emptyStatement(k, 'paper-rail')
    k.clock.advance(OLD_BREAK_AGE_MS + 60_000)
    for (const b of k.db.all<{ id: string }>('SELECT id FROM recon_breaks')) k.db.tx(() => k.db.run(`INSERT INTO recon_break_events (id, break_id, at, state, by, why) VALUES (?, ?, ?, 'resolved', 'test', 'resolved by the counterparty')`, `bke_${b.id}`, b.id, k.clock.now()))
    const a = pay(k, 'bs-4', 'fibre@upi'); await settle(k)
    expect(getAction(k.db, a.id)!.state).toBe('done')
  })
  it('a purchase at the crypto desk is stopped by an old break on that desk; a sale is never stopped (the floor and protective selling only sell)', async () => {
    const k = makeKit()
    k.btc(6_600_000)
    order(k, 'bs-buy1', { instrumentId: 'coindcx:BTCINR', side: 'buy', type: 'market', amount: '2000000', purpose: 'manual' }); await settle(k)
    emptyStatement(k, 'paper-crypto')
    k.clock.advance(OLD_BREAK_AGE_MS + 60_000); k.btc(6_700_000)
    const buy = order(k, 'bs-buy2', { instrumentId: 'coindcx:BTCINR', side: 'buy', type: 'market', amount: '1000000', purpose: 'manual' }); await settle(k)
    expect(getAction(k.db, buy.id)!).toMatchObject({ state: 'blocked' })
    expect(getAction(k.db, buy.id)!.error).toMatch(PAUSED)
    const sale = order(k, 'bs-sell', { instrumentId: 'coindcx:BTCINR', side: 'sell', type: 'market', sellAll: true, purpose: 'manual' }); await settle(k)
    expect(getAction(k.db, sale.id)!.state).toBe('done')
    expect(balance(k.db, k.userId, 'pos:coindcx:BTCINR')).toBe(0n)
  })
  it('the check never touches a sale, protective or not, whatever else holds (an emergency stop decides those by its own rule)', () => {
    const k = makeKit()
    k.db.tx(() => k.db.run(`INSERT INTO recon_breaks (id, fingerprint, counterparty, kind, found_at, detail, rule) VALUES ('brk_x', 'fp_x', 'paper-crypto', 'missing', ?, 'd', 'r')`, k.clock.now() - 2 * OLD_BREAK_AGE_MS))
    const d: Decision = { allowed: true, needsApproval: false, checks: [{ name: 'not-stopped', ok: true, detail: 'You stopped everything except protective selling.' }], decidedAt: k.clock.now() }
    for (const protective of [true, false]) {
      const sell = { kind: 'order', venue: 'paper-crypto', params: { instrumentId: 'coindcx:BTCINR', side: 'sell', type: 'market', sellAll: true, purpose: 'floor', protective } } as unknown as ActionRow
      expect(withOutgoingStop(k.db, sell, d, k.clock.now())).toBe(d)
    }
  })
})

describe('money coming back is never stopped by a break', () => {
  it('with an old break on the paper rail: a reversal, a returned payment, money in by hand and the salary all arrive', async () => {
    const k = makeKit()
    pay(k, 'bs-rev', 'reverse@paper'); pay(k, 'bs-to', 'timeout@paper'); await settle(k) // sent before the break
    emptyStatement(k, 'paper-rail')
    k.clock.advance(OLD_BREAK_AGE_MS + 130_000)
    await k.venues.rail.tick()
    reconcileUser(k.ctx, k.userId) // the rail reversed the settled payment: booked back
    await settle(k) // the unanswered one failed: its money comes back
    expect(k.db.get(`SELECT 1 FROM entries WHERE ref = 'pay:bs-rev:reversal'`)).toBeTruthy()
    expect(k.db.get(`SELECT 1 FROM entries WHERE ref = 'pay:bs-to:return'`)).toBeTruthy()
    const before = k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM entries WHERE kind = 'income-salary'`)!.n
    k.clock.advance(31 * 86_400_000)
    bankTick(k.ctx)
    expect(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM entries WHERE kind = 'income-salary'`)!.n).toBeGreaterThan(before)
  })
})

describe('the desks outside the action engine ask too', () => {
  it('a conversion at the exchange desk and a payment abroad are stopped by an old break on their desk; nothing is booked', () => {
    const k = makeKit({ start: T1 })
    const q1 = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '100.00', fixed: 'buy' })
    approveWithPasskey(k.db, k.userId, q1.approvalId, k.clock.now()); convertApproved(k.ctx, k.userId, q1.approvalId)
    emptyStatement(k, 'paper-fx-desk')
    const p = addAbroadPayee(k.db, k.userId, { name: 'Anita Rao', country: 'US', currency: 'USD', routing: '021000021', account: '123456789' }, k.clock.now())
    const a1 = prepareAbroad(k.ctx, k.userId, { payeeId: p.id, amount: '10.00', purpose: 'family', from: 'INR' })
    approveWithPasskey(k.db, k.userId, a1.approvalId, k.clock.now()); payAbroad(k.ctx, k.userId, a1.approvalId)
    extraLine(k, 'paper-abroad')
    k.clock.advance(OLD_BREAK_AGE_MS + 60_000)
    const fills = k.db.get<{ n: number }>('SELECT COUNT(*) n FROM fx_fills')!.n
    const q2 = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '100.00', fixed: 'buy' })
    approveWithPasskey(k.db, k.userId, q2.approvalId, k.clock.now())
    expect(() => convertApproved(k.ctx, k.userId, q2.approvalId)).toThrow(PAUSED)
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM fx_fills')!.n).toBe(fills)
    const a2 = prepareAbroad(k.ctx, k.userId, { payeeId: p.id, amount: '10.00', purpose: 'family', from: 'INR' })
    approveWithPasskey(k.db, k.userId, a2.approvalId, k.clock.now())
    expect(() => payAbroad(k.ctx, k.userId, a2.approvalId)).toThrow(PAUSED)
    expect(convertApproved(k.ctx, k.userId, q1.approvalId)).toMatchObject({ duplicate: true }) // a replay of what was done still answers
  })
  it('every place where an outgoing movement starts asks: the action engine\'s plan, the exchange desk, payments abroad, the China and Hong Kong desk\'s purchases', () => {
    const read = (f: string): string => readFileSync(join(import.meta.dirname, f), 'utf8')
    expect(read('execute.ts')).toContain('const d = withOutgoingStop(db, a, decide(ctx, a, now), now)')
    expect(read('fx.ts')).toContain("assertNoOutgoingStop(db, 'paper-fx-desk', 'conversion', null, now)")
    expect(read('abroad.ts')).toContain("assertNoOutgoingStop(db, 'paper-abroad', 'abroad-payment', null, now)")
    expect(read('cn-hk-desk.ts')).toMatch(/assertNoOutgoingStop\(this\.db, 'paper-cnhk', 'cnhk-fill', 'buy', /)
  })
})
