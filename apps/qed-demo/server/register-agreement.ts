/**
 * R17 LEDGER lane, ADR-2 amendment A1: "a test compares the register's state with each of them". The stores that hold a
 * movement's working state today keep doing their own work; this reads each beside the register and names every disagreement.
 * For a movement's state the register wins, so nothing here repairs anything: a disagreement is a fault to look at.
 *
 * Compared: an owner's or instruction's payment (`actions`) and the paper rail's own record of it (`pv_payments`); a payment
 * abroad (`xb_payments`); a booked chain log (`chain_movements`). Not compared yet, and named: the wallet service's jobs (in its
 * own store, which the main database cannot read) and the outbox (the adapters lane's, not merged).
 */
import type { Db } from './core.ts'
import { currentState, movementByKey, type MovementState } from './movements.ts'

export interface Disagreement { store: string; ref: string; storeState: string; register: MovementState | 'none'; detail: string }

/** What the register may say while a store says this. 'none' is allowed only where the money had not moved yet. */
const PAYMENT_ACTION: Record<string, readonly (MovementState | 'none')[]> = {
  planned: ['none'], held: ['none'], awaiting_approval: ['none'], refused: ['none'], cancelled: ['none'], expired: ['none'],
  submitting: ['opened', 'in-doubt'], working: ['opened', 'filled', 'in-doubt', 'compensated'],
  done: ['booked', 'compensated'], failed: ['none', 'compensated'],
}
const RAIL: Record<string, readonly (MovementState | 'none')[]> = {
  pending: ['filled', 'opened'], unknown: ['in-doubt', 'opened'], settled: ['filled', 'booked', 'compensated'], failed: ['opened', 'in-doubt', 'filled', 'compensated'], reversed: ['booked', 'compensated'],
}
const ABROAD: Record<string, readonly (MovementState | 'none')[]> = { in_transit: ['opened'], credited: ['booked'] }

/** Every disagreement between the register and the working stores, for movements the register holds (those after the cut-over). */
export function registerAgreement(db: Db): Disagreement[] {
  const out: Disagreement[] = []
  const since = db.get<{ at: number }>('SELECT at FROM register_cutover WHERE id = 1')?.at
  if (since === undefined) return out // no register yet: nothing to compare
  const state = (userId: string, source: string, key: string): MovementState | 'none' => { const m = movementByKey(db, userId, source, key); return m ? (currentState(db, m.id) ?? 'none') : 'none' }
  for (const a of db.all<{ user_id: string; economic_id: string; state: string; created_at: number }>(`SELECT user_id, economic_id, state, created_at FROM actions WHERE kind = 'payment' AND created_at >= ?`, since)) {
    const r = state(a.user_id, 'action', a.economic_id)
    if (!(PAYMENT_ACTION[a.state] ?? []).includes(r)) out.push({ store: 'actions', ref: a.economic_id, storeState: a.state, register: r, detail: `the action is ${a.state}; the register says ${r}` })
  }
  for (const p of db.all<{ user_id: string; client_ref: string; state: string; created_at: number }>('SELECT user_id, client_ref, state, created_at FROM pv_payments WHERE created_at >= ?', since)) {
    const r = state(p.user_id, 'action', p.client_ref)
    if (r !== 'none' && !(RAIL[p.state] ?? []).includes(r)) out.push({ store: 'pv_payments', ref: p.client_ref, storeState: p.state, register: r, detail: `the rail says ${p.state}; the register says ${r}` })
  }
  for (const x of db.all<{ id: string; user_id: string; state: string; created_at: number }>('SELECT id, user_id, state, created_at FROM xb_payments WHERE created_at >= ?', since)) {
    const r = state(x.user_id, 'desk:abroad', `xb:${x.id}`)
    if (!(ABROAD[x.state] ?? []).includes(r)) out.push({ store: 'xb_payments', ref: x.id, storeState: x.state, register: r, detail: `the payment abroad is ${x.state}; the register says ${r}` })
  }
  for (const c of db.all<{ user_id: string; entry_id: string; reversed_at: number | null; posted_at: number }>('SELECT user_id, entry_id, reversed_at, posted_at FROM chain_movements WHERE posted_at >= ?', since)) {
    const m = db.get<{ id: string }>(`SELECT m.id FROM movements m JOIN movement_events e ON e.movement_id = m.id WHERE e.entry_id = ? AND m.source = 'chain' LIMIT 1`, c.entry_id)
    const r = m ? (currentState(db, m.id) ?? 'none') : 'none'
    const want: MovementState = c.reversed_at === null ? 'booked' : 'compensated'
    // a booking taken out of the live set by an owner-approved closing is not a reorganisation: its row stays booked, and the closing is its own movement
    if (r !== want && !(want === 'compensated' && r === 'booked' && db.get('SELECT 1 FROM chain_closings WHERE user_id = ?', c.user_id))) out.push({ store: 'chain_movements', ref: c.entry_id, storeState: c.reversed_at === null ? 'live' : 'reversed', register: r, detail: `the chain books say ${c.reversed_at === null ? 'live' : 'reversed'}; the register says ${r}` })
  }
  return out
}
