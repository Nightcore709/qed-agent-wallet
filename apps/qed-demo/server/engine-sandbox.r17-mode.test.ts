/**
 * R17 MODE lane, R3-3: the engine does not throw in sandbox. A sandbox store with two households, the engine ticking through 35 days: no posting, no thrown
 * error, no error line (no tick-error event, no incident), and the ledger verifies. A step that would post an outside kind skips with one kept audit line.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { FakeClock, openDb } from './core.ts'
import { Engine, skippingOutside } from './engine.ts'
import { openHousehold, saveProfile } from './household.ts'
import { NoPartnerBacking, post, verifyLedger } from './ledger.ts'

const DAY = 86_400_000
const dir = mkdtempSync(join(tmpdir(), 'qed-engine-sandbox-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const ZERO = { bank: 0, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }

describe('a sandbox store with two households and the engine ticking for 35 days', () => {
  it('posts nothing, throws nothing, writes no error line, and the ledger verifies', async () => {
    const clock = new FakeClock(Date.parse('2026-12-01T00:00:00Z'))
    const engine = new Engine({ dbPath: join(dir, 'sandbox.db'), moneyMode: 'sandbox' }, { clock, live: false })
    try {
      for (const id of ['usr_one', 'usr_two']) {
        engine.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, id, id, 'x', clock.now())
        openHousehold(engine.db, id, ZERO, {}, clock.now(), 'sandbox')
      }
      // even a household that somehow holds an income figure (it was set around the route) books no salary, no interest, no instalment
      saveProfile(engine.db, 'usr_two', { income: 5_000_000, personalLoanEmi: 100_000 })
      // an action that is already in the store (it cannot have been taken there) is refused by the engine's own step, one action at a time, without an error
      engine.db.run('INSERT INTO actions (id, user_id, origin, kind, venue, economic_id, state, params_json, policy_json, times_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', 'act_e1', 'usr_one', 'owner', 'order', 'paper-crypto', 'eco-e1', 'planned', JSON.stringify({ instrumentId: 'coindcx:BTCINR', side: 'buy', amount: '100000' }), '{}', '{}', clock.now(), clock.now())
      for (let d = 0; d < 35; d++) { clock.advance(DAY); await engine.tick() }
      expect(engine.db.get<{ state: string }>("SELECT state FROM actions WHERE id = 'act_e1'")!.state).toBe('blocked')
      // POWER: only the ledger's guard can refuse this posting (no bank step, door or route stands in front of it): with the guard removed this test fails
      expect(() => post(engine.db, { userId: 'usr_one', ts: clock.now(), kind: 'savings-interest', ref: 'guard-only', memo: 'x', lines: [{ account: 'bank', amount: 5n }, { account: 'inc:interest', amount: -5n }] })).toThrow(NoPartnerBacking)
      expect(engine.db.all<{ kind: string; ref: string }>('SELECT kind, ref FROM entries LIMIT 5')).toEqual([])
      expect(engine.db.get<{ n: number }>('SELECT COUNT(*) n FROM entries')!.n).toBe(0)
            expect(engine.db.get<{ n: number }>("SELECT COUNT(*) n FROM events WHERE LOWER(payload_json) LIKE LOWER('%tick-error%')")!.n).toBe(0)
      expect(engine.db.all<Record<string, unknown>>("SELECT * FROM incidents WHERE key = 'engine-tick'")).toEqual([]) // (a day's jump per tick is an 'engine-down' gap: the fake clock's doing, not an error)
      for (const id of ['usr_one', 'usr_two']) expect(verifyLedger(engine.db, id)).toEqual([])
      expect(engine.db.get<{ n: number }>("SELECT COUNT(*) n FROM audit WHERE action = 'engine.paper-source-skipped'")!.n).toBeGreaterThan(0)
    } finally { engine.stop() }
  })
})

describe('a step that would post an outside kind skips with one kept line', () => {
  it('skippingOutside swallows the typed error once per label and day, and rethrows anything else', async () => {
    const db = openDb(':memory:')
    const refuse = (): never => { throw new NoPartnerBacking('buy') }
    for (let i = 0; i < 3; i++) expect(await skippingOutside(db, Date.now(), 'abroad', refuse)).toBeUndefined()
    expect(db.get<{ n: number }>("SELECT COUNT(*) n FROM audit WHERE action = 'engine.paper-source-skipped' AND subject = 'abroad:buy'")!.n).toBe(1)
    expect(await skippingOutside(db, Date.now(), 'x', async () => 7)).toBe(7)
    await expect(skippingOutside(db, Date.now(), 'x', () => { throw new Error('real fault') })).rejects.toThrow('real fault')
  })
})
