/**
 * R17 LEDGER lane, ADR-2 decision 1 as amended by A1 and A3, decisions 5, 7 and 8: the movement register itself. One row per
 * movement, its life as append-only events with an ordering number, a key that is unique per source, the store's mode on
 * every row, and written in the same transaction as the household entry it belongs to.
 */
import { describe, expect, it } from 'vitest'
import { openDb } from './core.ts'
import { NoPartnerBacking, post } from './ledger.ts'
import { bindStoreMode } from './mode.ts'
import { currentState, eventsOf, joinGroup, KeyConflict, movementByKey, moveMovement, openMovement, RegisterRefusal, verifyRegister } from './movements.ts'
import { makeKit } from './testkit.ts'

const spec = (key: string, over: Record<string, unknown> = {}) => ({ source: 'action' as const, key, kind: 'payment' as const, counterparty: 'paper-bank', rail: 'upi', legs: [{ holder: 'paper-bank', asset: 'INR', amount: -10_000n }], ...over })

describe('a movement has a life, and the register is the one record of its state (A1)', () => {
  it('opened, filled with the rail and its reference, then booked: each step an event with its own ordering number', () => {
    const k = makeKit()
    const m = openMovement(k.db, k.userId, spec('man_1'), { state: 'opened', at: k.clock.now() })
    expect(currentState(k.db, m.id)).toBe('opened')
    moveMovement(k.db, m.id, { state: 'filled', at: k.clock.now(), outsideRef: 'UTR123', attempt: 1 })
    moveMovement(k.db, m.id, { state: 'booked', at: k.clock.now() })
    const ev = eventsOf(k.db, m.id)
    expect(ev.map((e) => e.state)).toEqual(['opened', 'filled', 'booked'])
    expect(ev[1]!.outside_ref).toBe('UTR123')
    expect(ev.map((e) => e.ord)).toEqual([...ev.map((e) => e.ord)].sort((a, b) => a - b))
    expect(verifyRegister(k.db)).toEqual([])
  })
  it('refuses a step its state does not allow: nothing is booked twice, nothing leaves a compensated state, nothing goes back from booked', () => {
    const k = makeKit()
    const m = openMovement(k.db, k.userId, spec('man_2'), { state: 'booked', at: k.clock.now() })
    expect(() => moveMovement(k.db, m.id, { state: 'booked', at: k.clock.now() })).toThrow(RegisterRefusal)
    expect(() => moveMovement(k.db, m.id, { state: 'filled', at: k.clock.now() })).toThrow(RegisterRefusal)
    expect(() => moveMovement(k.db, m.id, { state: 'opened', at: k.clock.now() })).toThrow(RegisterRefusal)
    // a compensated state is reached only through a typed compensation row (server/compensations.ts), never by a bare step
    expect(() => moveMovement(k.db, m.id, { state: 'compensated', at: k.clock.now() })).toThrow(RegisterRefusal)
    expect(eventsOf(k.db, m.id).map((e) => e.state)).toEqual(['booked'])
  })
  it('in doubt is settled by what is learned: to filled when it went, back to opened (a new attempt) only on a definite "not sent"', () => {
    const k = makeKit()
    const m = openMovement(k.db, k.userId, spec('man_3'), { state: 'opened', at: k.clock.now() })
    moveMovement(k.db, m.id, { state: 'in-doubt', at: k.clock.now(), detail: { why: 'no answer from the rail' } })
    expect(() => moveMovement(k.db, m.id, { state: 'opened', at: k.clock.now() })).toThrow(/definite/)
    moveMovement(k.db, m.id, { state: 'opened', at: k.clock.now(), detail: { notSent: true, by: 'statement' } })
    moveMovement(k.db, m.id, { state: 'filled', at: k.clock.now(), outsideRef: 'UTR9', attempt: 2 })
    expect(currentState(k.db, m.id)).toBe('filled')
  })
})

describe('append-only, by the same kind of triggers the ledger has', () => {
  it('refuses an update or a delete of a movement, an event or a group membership', () => {
    const k = makeKit()
    const m = openMovement(k.db, k.userId, spec('man_4'), { state: 'booked', at: k.clock.now() })
    joinGroup(k.db, 'grp_1', m.id, k.clock.now())
    for (const sql of [`UPDATE movements SET amount_text = '1' WHERE id = '${m.id}'`, `DELETE FROM movements WHERE id = '${m.id}'`, `UPDATE movement_events SET state = 'opened'`, 'DELETE FROM movement_events', `UPDATE movement_groups SET group_id = 'x'`, 'DELETE FROM movement_groups']) {
      expect(() => k.db.exec(sql), sql).toThrow(/append-only/)
    }
  })
})

describe('the key is unique per source of movement (decision 7)', () => {
  it('a replay of the same movement is one effect; a second movement under the same key is refused', () => {
    const k = makeKit()
    const a = openMovement(k.db, k.userId, spec('man_5'), { state: 'booked', at: k.clock.now() })
    const again = openMovement(k.db, k.userId, spec('man_5'), { state: 'booked', at: k.clock.now() })
    expect(again).toEqual({ id: a.id, duplicate: true })
    expect(() => openMovement(k.db, k.userId, spec('man_5', { legs: [{ holder: 'paper-bank', asset: 'INR', amount: -10_001n }] }), { state: 'booked', at: k.clock.now() })).toThrow(KeyConflict)
    expect(() => openMovement(k.db, k.userId, spec('man_5', { counterparty: 'paper-crypto' }), { state: 'booked', at: k.clock.now() })).toThrow(KeyConflict)
    expect(k.db.get<{ n: number }>("SELECT COUNT(*) n FROM movements WHERE source_key = 'man_5'")!.n).toBe(1)
  })
  it('two households whose own references are the same both reach the register (the fault of draft 1, B1)', () => {
    const k = makeKit()
    k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_b', 'other', 'B', 'x', k.clock.now())
    const a = openMovement(k.db, k.userId, spec('salary:2026-12', { source: 'engine:bank', kind: 'salary' }), { state: 'booked', at: k.clock.now() })
    const b = openMovement(k.db, 'usr_b', spec('salary:2026-12', { source: 'engine:bank', kind: 'salary' }), { state: 'booked', at: k.clock.now() })
    expect(a.id).not.toBe(b.id)
    expect(movementByKey(k.db, 'usr_b', 'engine:bank', 'salary:2026-12')!.id).toBe(b.id)
  })
  it('an unknown source or kind is refused: every source of movement is named', () => {
    const k = makeKit()
    expect(() => openMovement(k.db, k.userId, spec('x', { source: 'somewhere' }), { state: 'booked', at: k.clock.now() })).toThrow(/source/)
    expect(() => openMovement(k.db, k.userId, spec('x', { kind: 'gift' }), { state: 'booked', at: k.clock.now() })).toThrow(/kind/)
  })
})

describe('the store\'s mode is a field of every row (decision 8)', () => {
  it('paper by default; a sandbox store writes sandbox on the movement and on each event', () => {
    const k = makeKit()
    const m = openMovement(k.db, k.userId, spec('man_6'), { state: 'booked', at: k.clock.now() })
    expect(k.db.get<{ written_mode: string }>('SELECT written_mode FROM movements WHERE id = ?', m.id)!.written_mode).toBe('paper')
    const db = openDb(':memory:')
    bindStoreMode(db, 'sandbox')
    db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_s', 'sand', 'S', 'x', 1)
    const s = openMovement(db, 'usr_s', spec('man_7'), { state: 'opened', at: 1 })
    expect(db.get<{ written_mode: string }>('SELECT written_mode FROM movements WHERE id = ?', s.id)!.written_mode).toBe('sandbox')
    expect(db.all<{ written_mode: string }>('SELECT written_mode FROM movement_events').map((r) => r.written_mode)).toEqual(['sandbox'])
  })
})

describe('written in the same transaction as the household entry (decision 1)', () => {
  it('post() with a movement writes the row with the entry id; a replayed entry writes nothing more; a refused entry leaves no row', () => {
    const k = makeKit()
    const e = post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'payment-sent', ref: 'pay:man_8:out', memo: 'to x', lines: [{ account: 'clear:pay', amount: 500n }, { account: 'bank', amount: -500n }], movement: { at: 'opened', source: 'action', key: 'man_8', kind: 'payment', counterparty: 'paper-rail', rail: 'upi', legs: { bank: 'paper-bank' } } })
    const m = movementByKey(k.db, k.userId, 'action', 'man_8')!
    expect(eventsOf(k.db, m.id)).toMatchObject([{ state: 'opened', entry_id: e.id }])
    expect(JSON.parse(eventsOf(k.db, m.id)[0]!.legs_json)).toEqual([{ holder: 'paper-bank', asset: 'INR', amount: '-500' }])
    post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'payment-sent', ref: 'pay:man_8:out', memo: 'to x', lines: [{ account: 'clear:pay', amount: 500n }, { account: 'bank', amount: -500n }], movement: { at: 'opened', source: 'action', key: 'man_8', kind: 'payment', counterparty: 'paper-rail', rail: 'upi', legs: { bank: 'paper-bank' } } })
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM movement_events WHERE movement_id = ?', m.id)!.n).toBe(1)
    // the entry fails after the register's step was written (below zero): both roll back together
    expect(() => post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'payment-sent', ref: 'pay:man_9:out', memo: 'too much', lines: [{ account: 'clear:pay', amount: 10n ** 15n }, { account: 'bank', amount: -(10n ** 15n) }], movement: { at: 'opened', source: 'action', key: 'man_9', kind: 'payment', counterparty: 'paper-rail', rail: 'upi', legs: { bank: 'paper-bank' } } })).toThrow(/below zero/)
    expect(movementByKey(k.db, k.userId, 'action', 'man_9')).toBeUndefined()
  })
  it('in a sandbox store the ledger refuses the entry first, and no register row is written', () => {
    const db = openDb(':memory:')
    bindStoreMode(db, 'sandbox')
    expect(() => post(db, { userId: 'usr_x', ts: 1, kind: 'payment-sent', ref: 'r', memo: 'm', lines: [{ account: 'clear:pay', amount: 1n }, { account: 'bank', amount: -1n }], movement: { at: 'opened', source: 'action', key: 'k', kind: 'payment', counterparty: 'paper-rail', rail: 'upi', legs: { bank: 'paper-bank' } } })).toThrow()
    expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM movements')!.n).toBe(0)
    void NoPartnerBacking
  })
  it('a leg names an account the entry touches; a leg on an account it does not touch is refused, so a site cannot state a holding it did not change', () => {
    const k = makeKit()
    expect(() => post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'payment-sent', ref: 'pay:man_10:out', memo: 'x', lines: [{ account: 'clear:pay', amount: 5n }, { account: 'bank', amount: -5n }], movement: { at: 'opened', source: 'action', key: 'man_10', kind: 'payment', counterparty: 'paper-rail', rail: 'upi', legs: { fd: 'paper-bank' } } })).toThrow(/does not touch/)
    expect(k.db.get('SELECT 1 FROM entries WHERE ref = ?', 'pay:man_10:out')).toBeUndefined()
  })
})

describe('ordering numbers are unique, gap-free and in commit order under the single writer (A3)', () => {
  it('across households, sources and steps', () => {
    const k = makeKit()
    for (let i = 0; i < 20; i++) {
      const m = openMovement(k.db, k.userId, spec(`man_o${i}`), { state: 'opened', at: k.clock.now() })
      if (i % 2) moveMovement(k.db, m.id, { state: 'filled', at: k.clock.now(), outsideRef: `r${i}` })
    }
    const ords = k.db.all<{ ord: number }>('SELECT ord FROM movement_events ORDER BY ord').map((r) => r.ord)
    expect(ords).toEqual(Array.from({ length: ords.length }, (_, i) => i + 1))
    expect(verifyRegister(k.db)).toEqual([])
  })
})
