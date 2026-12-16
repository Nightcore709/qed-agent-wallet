/**
 * SEC-I's review (read at a0ecc7b7), Major 2: an example ended with a held payment was never erased (R17 round I, H-SECFIX).
 * The visitor paid a lived-in payee (every payee under a day old) more than 10,000 rupees, so the payment waited 24 hours; End set
 * stop_at and cancelled nothing; release() never frees a held payment while its household is stopped; the hold counted as money in
 * flight, so every pass retried it, and 800 such examples filled endDueExamples' LIMIT, so no later example was ever erased. Queued
 * orders still ran after End (the example's approval refused only an erased example), and an example whose time ran out with money
 * in flight was never stopped.
 * Now an example that ends, by the visitor or at its time, cancels in one transaction what nothing has sent (held, planned, awaiting
 * its approval) and is stopped; its approval proves nothing once it is stopped or ended; money already at a provider (paper)
 * settles or is refused as the rails do, and the erasure still waits until nothing is in flight (SEC-H m1); and the pass visits the
 * ended examples that wait in turn, so stuck ones never starve the others.
 */
import { describe, expect, it } from 'vitest'
import { approvalProofById } from './approval-proof.ts'
import { type Db, FakeClock } from './core.ts'
import { Engine } from './engine.ts'
import { approveInExample, EXAMPLE_MS, endDueExamples, endExampleNow, startExample } from './example-account.ts'
import { getAction, stepAllActions } from './execute.ts'
import { addPayee, previewAction, submitApprovedAction } from './owner.ts'
import { moneyInFlight } from './records.ts'

const T0 = Date.parse('2026-12-14T15:00:00Z')
const HOUR = 3600_000
function engine(): { e: Engine; db: Db; clock: FakeClock; close: () => void } {
  const clock = new FakeClock(T0)
  const e = new Engine({ dbPath: ':memory:', moneyMode: 'paper' }, { clock, live: false })
  return { e, db: e.db, clock, close: () => e.db.close() }
}
/** A payment or order the example approves with its own tap and hands to the engine, as its screens do. */
async function approved(e: Engine, personId: string, req: Record<string, unknown>): Promise<{ id: string; approvalId: string }> {
  const pv = await previewAction(e.ctx, personId, req as Parameters<typeof previewAction>[2])
  approveInExample(e.db, personId, personId, pv.approvalId, pv.docHash, undefined, e.ctx.clock.now())
  return { id: submitApprovedAction(e.ctx, personId, pv.approvalId).id, approvalId: pv.approvalId }
}
const payee = (db: Db, personId: string, handle: string): string => db.get<{ id: string }>('SELECT id FROM payees WHERE user_id = ? AND handle = ?', personId, handle)!.id
/** R17 K-EXAMPLE: the example's own payees were added at its opening, months ago; a payee added today is the one a large payment waits for. */
const addedToday = (db: Db, personId: string): string => addPayee(db, personId, { name: 'Ravi Kumar', handle: 'ravi.kumar@upi', category: 'family' }, T0).id
const erased = (db: Db, id: string): boolean => !!db.get('SELECT 1 FROM erasures WHERE person_id = ?', id)
const stopAt = (db: Db, id: string): number | null => db.get<{ stop_at: number | null }>('SELECT stop_at FROM users WHERE id = ?', id)!.stop_at
const sentFor = (db: Db, id: string): number => db.get<{ n: number }>('SELECT COUNT(*) n FROM pv_payments WHERE user_id = ?', id)!.n
const ordersFor = (db: Db, id: string): number => db.get<{ n: number }>('SELECT COUNT(*) n FROM pv_orders WHERE user_id = ?', id)!.n
const openHold = (db: Db, id: string, actionId: string): boolean => !!db.get('SELECT 1 FROM holds WHERE user_id = ? AND ref = ? AND released_at IS NULL', id, `act:${actionId}`)

describe('SEC-I Major 2: an example that ends cancels what nothing has sent, and is erased once nothing is in flight', () => {
  it('a held new-payee payment: End cancels it and frees its money in the same transaction, the example is erased at once, and nothing is ever sent', async () => {
    const { e, db, clock, close } = engine()
    try {
      const ex = startExample(db, 'paper', { ip: '203.0.113.121', ua: 'test' }, T0)
      const pay = await approved(e, ex.personId, { kind: 'payment', purpose: 'spend', payeeId: addedToday(db, ex.personId), amount: 1_500_000 })
      await stepAllActions(e.ctx)
      expect(getAction(db, pay.id)!.state).toBe('held') // a payee under a day old and more than 10,000 rupees: it waits 24 hours
      expect(moneyInFlight(db, ex.personId).join('; ')).toMatch(/reservation is held/)
      expect(endExampleNow(db, ex.personId, T0 + 1000)).toBe(true)
      expect(getAction(db, pay.id)!.state).toBe('cancelled')
      expect(openHold(db, ex.personId, pay.id)).toBe(false)
      expect(db.get<{ n: number }>(`SELECT COUNT(*) n FROM notices WHERE user_id = ? AND dedupe = ? AND resolved_at IS NULL`, ex.personId, `held:${pay.id}`)?.n ?? 0).toBe(0)
      expect(moneyInFlight(db, ex.personId)).toEqual([])
      expect(erased(db, ex.personId)).toBe(true)
      // its time comes and goes: nothing is ever sent for it
      clock.set(T0 + 25 * HOUR)
      await stepAllActions(e.ctx); await e.ctx.venues.rail.tick(); await stepAllActions(e.ctx)
      expect(sentFor(db, ex.personId)).toBe(0)
    } finally { close() }
  })

  it('a planned order: End with money still at the rail stops the example, cancels the order, and its approval proves nothing; the order never reaches a desk', async () => {
    const { e, db, clock, close } = engine()
    try {
      const ex = startExample(db, 'paper', { ip: '203.0.113.122', ua: 'test' }, T0)
      const first = await approved(e, ex.personId, { kind: 'payment', purpose: 'spend', payeeId: payee(db, ex.personId, 'meera.nair@upi'), amount: 150_000 })
      await stepAllActions(e.ctx)
      expect(getAction(db, first.id)!.state).toBe('working') // at the paper rail, not yet settled: money in flight
      const order = await approved(e, ex.personId, { kind: 'order', instrumentId: 'coindcx:BTCINR', side: 'buy', type: 'market', amount: 500_000 })
      expect(getAction(db, order.id)!.state).toBe('planned')
      expect(approvalProofById(db, ex.personId, order.approvalId).ok).toBe(true)
      expect(endExampleNow(db, ex.personId, T0 + 1000)).toBe(true)
      expect(stopAt(db, ex.personId)).toBe(T0 + 1000)
      expect(erased(db, ex.personId)).toBe(false) // the payment at the rail is still in flight (SEC-H m1)
      expect(getAction(db, order.id)!.state).toBe('cancelled')
      expect(approvalProofById(db, ex.personId, order.approvalId)).toMatchObject({ ok: false, detail: expect.stringMatching(/example household that has ended or been stopped/) })
      await stepAllActions(e.ctx)
      expect(ordersFor(db, ex.personId)).toBe(0)
      // the rail settles the payment already sent, at its time; the next pass erases the example
      clock.set(T0 + HOUR)
      await e.ctx.venues.rail.tick(); await stepAllActions(e.ctx)
      expect(moneyInFlight(db, ex.personId)).toEqual([])
      expect(endDueExamples(db, T0 + HOUR + 1000)).toBe(1)
      expect(erased(db, ex.personId)).toBe(true)
    } finally { close() }
  })

  it('an example whose time runs out with money in flight is stopped at once, its waiting payment cancelled, and erased once that money has settled', async () => {
    const { e, db, clock, close } = engine()
    try {
      const ex = startExample(db, 'paper', { ip: '203.0.113.123', ua: 'test' }, T0)
      const sent = await approved(e, ex.personId, { kind: 'payment', purpose: 'spend', payeeId: payee(db, ex.personId, 'meera.nair@upi'), amount: 150_000 })
      await stepAllActions(e.ctx)
      const waits = await approved(e, ex.personId, { kind: 'payment', purpose: 'spend', payeeId: addedToday(db, ex.personId), amount: 1_500_000 })
      await stepAllActions(e.ctx)
      expect([getAction(db, sent.id)!.state, getAction(db, waits.id)!.state]).toEqual(['working', 'held'])
      const end = T0 + EXAMPLE_MS + 1000
      clock.set(end)
      expect(endDueExamples(db, end)).toBe(0)
      expect(stopAt(db, ex.personId)).toBe(end)
      expect(getAction(db, waits.id)!.state).toBe('cancelled')
      expect(openHold(db, ex.personId, waits.id)).toBe(false)
      expect(erased(db, ex.personId)).toBe(false)
      await e.ctx.venues.rail.tick(); await stepAllActions(e.ctx)
      expect(endDueExamples(db, end + 1000)).toBe(1)
      expect(erased(db, ex.personId)).toBe(true)
      expect(sentFor(db, ex.personId)).toBe(1) // only the payment that was already at the rail
    } finally { close() }
  })

  it('800 and more ended examples stuck with money in flight do not starve a new one: it is erased at its time, and one that settles is reached within two passes', () => {
    const { db, close } = engine()
    try {
      const STUCK = 801
      const old = T0 - 10 * HOUR
      db.tx(() => {
        for (let i = 0; i < STUCK; i++) {
          const id = `usr_stuck${String(i).padStart(4, '0')}`
          db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at, kind, stop_at, stop_reason) VALUES (?, ?, 'Example household', '!', ?, 'example', ?, 'Example ended')`, id, `stuck-${i}`, old + i, old + i + 1000)
          db.run(`INSERT INTO pv_payments (id, client_ref, user_id, rail, payee_handle, amount, state, created_at, updated_at) VALUES (?, ?, ?, 'upi', 'meera.nair@upi', 150000, 'pending', ?, ?)`, `pp_${id}`, `ref_${id}`, id, old + i, old + i)
        }
      })
      const fresh = startExample(db, 'paper', { ip: '203.0.113.124', ua: 'test' }, T0)
      const end = T0 + EXAMPLE_MS + 1000
      endDueExamples(db, end)
      expect(erased(db, fresh.personId)).toBe(true)
      // one of the stuck ones, late in the order, settles: a pass or two later it is erased, whatever waits before it
      db.run(`UPDATE pv_payments SET state = 'settled' WHERE user_id = 'usr_stuck0800'`)
      endDueExamples(db, end + 1000); endDueExamples(db, end + 2000)
      expect(erased(db, 'usr_stuck0800')).toBe(true)
      expect(db.all<{ person_id: string }>('SELECT person_id FROM erasures').filter((r) => r.person_id.startsWith('usr_stuck')).length).toBe(1)
    } finally { close() }
  })
})
