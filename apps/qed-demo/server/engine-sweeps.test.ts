/**
 * The engine's household sweeps (R17, ENGINE lane; server/engine-sweeps.ts): the paper bank's tick and reconciliation visit a
 * household only when something they read for it has changed, or its due time has come; in the order of its id; a unit at a
 * time; and where each household was left survives a restart. The differential (engine-sweeps.differential.test.ts) shows the
 * books come out the same as the engine before R17; the writer, the stop and the heartbeat are in engine-writer.test.ts.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { nextBankDue } from './bank.ts'
import { FakeClock, openDb } from './core.ts'
import { Engine, type EngineOptions } from './engine.ts'
import { RECON_FULL_MS } from './engine-sweeps.ts'
import { notice, resolveNotices } from './execute.ts'
import { DEFAULT_OPENING, DEFAULT_PROFILE, getProfile, openHousehold, type Profile, saveProfile } from './household.ts'
import { post } from './ledger.ts'
import { genesis, issueReceipt } from './receipts.ts'
import { T0 } from './testkit.ts'
import { zonedInstant, zonedParts } from '../shared/zone.ts'
import { sqliteOnly } from './pg-sql.fixtures.ts'
const only = sqliteOnly('it replays an older SQLite file\'s trigger definitions, which openDb replaces on SQLite files only')

const engines: Engine[] = [], dirs: string[] = []
afterEach(() => {
  for (const e of engines.splice(0)) { try { e.stop() } catch { /* stopped */ } }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
/** A whole pass inside one tick, no pauses: what a test of decisions wants. */
const WHOLE = { sliceMs: Number.POSITIVE_INFINITY, burstMs: Number.POSITIVE_INFINITY, gapMs: 0 }
/** A disk with room to spare: the engine's low-disk watch would otherwise open an incident whenever this machine's disk is 80 % full. */
const ROOMY = (): { freeBytes: number; totalBytes: number } => ({ freeBytes: 400 * 2 ** 30, totalBytes: 460 * 2 ** 30 })

function boot(n: number, opts: EngineOptions & { dbPath?: string; clock?: FakeClock } = {}): { engine: Engine; clock: FakeClock; ids: string[] } {
  const clock = opts.clock ?? new FakeClock(T0)
  const engine = new Engine({ dbPath: opts.dbPath ?? ':memory:', moneyMode: 'paper' }, { live: false, pacing: WHOLE, space: ROOMY, ...opts, clock })
  engines.push(engine)
  const ids: string[] = []
  for (let i = 0; i < n; i++) {
    const id = `usr_sw${String(i).padStart(3, '0')}`
    if (!engine.db.get('SELECT 1 x FROM users WHERE id = ?', id)) {
      engine.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, `sw${i}`, `Household ${i}`, 'x', clock.now())
      openHousehold(engine.db, id, DEFAULT_OPENING, {}, clock.now())
    }
    ids.push(id)
  }
  return { engine, clock, ids }
}
/** Run the engine for `ms` of its clock, a tick every 10 s (a step over 20 s would be a gap in which it was not running). */
async function run(engine: Engine, clock: FakeClock, ms: number, each?: () => void): Promise<void> {
  for (let t = 0; t < ms; t += 10_000) { clock.advance(Math.min(10_000, ms - t)); await engine.tick(); each?.() }
}
const changes = (e: Engine, id: string): number => e.db.get<{ changes: number }>('SELECT changes FROM engine_households WHERE user_id = ?', id)?.changes ?? 0
const reconRuns = (e: Engine, id: string): number => e.db.get<{ n: number }>('SELECT COUNT(*) n FROM recon_runs WHERE user_id = ?', id)!.n
const cursor = (e: Engine, id: string) => e.db.get<{ changes: number; bank_seen: number | null; bank_due_at: number | null; recon_seen: number | null; recon_at: number | null }>('SELECT * FROM engine_households WHERE user_id = ?', id)
const accountId = (e: Engine, id: string, code: string): string => e.db.get<{ id: string }>('SELECT id FROM accounts WHERE user_id = ? AND code = ?', id, code)!.id

describe('the change count: every write the bank and reconciliation read, for that household only', () => {
  it('a person\'s data alone makes no row: the engine makes a household\'s row at its first visit, and only then is it counted', async () => {
    const { engine, ids: [a] } = boot(1)
    expect(engine.db.get('SELECT 1 x FROM engine_households')).toBeUndefined() // a household set up, with its opening entries: no row
    await engine.tick()
    expect(cursor(engine, a!)).toBeTruthy()
  })

  it('counts each table they read, in insert, update and delete, and nothing they do not read', async () => {
    const { engine, clock, ids: [a, b] } = boot(2)
    await engine.tick() // the engine's first visit makes each household's row; from then on the triggers count
    const db = engine.db
    const now = clock.now()
    const bumps = (what: string, write: () => void, expected = true): void => {
      const ca = changes(engine, a!), cb = changes(engine, b!)
      write()
      expect(changes(engine, a!) > ca, `${what} counts for the household it names`).toBe(expected)
      expect(changes(engine, b!), `${what} leaves the other household alone`).toBe(cb)
    }
    bumps('a ledger entry (and its balances)', () => post(db, { userId: a!, ts: now, kind: 'spend', ref: 'sw-1', memo: 'test', lines: [{ account: 'exp:spend', amount: 1000n }, { account: 'bank', amount: -1000n }] }))
    bumps('a balance changed on its own', () => { const id = accountId(engine, a!, 'card'), v = BigInt(db.get<{ t: string }>('SELECT amount_text t FROM balances WHERE account_id = ?', id)!.t) + 1n; db.run('UPDATE balances SET amount = ?, amount_text = ? WHERE account_id = ?', v, v.toString(), id) })
    bumps('an account changed', () => db.run(`UPDATE accounts SET name = name || '.' WHERE id = ?`, accountId(engine, a!, 'card')))
    bumps('a hold placed', () => db.run(`INSERT INTO holds (id, user_id, account_id, amount, amount_text, reason, ref, created_at) VALUES ('hld_sw1', ?, ?, 500, '500', 'test', 'act:none', ?)`, a!, accountId(engine, a!, 'bank'), now))
    bumps('a hold released', () => db.run(`UPDATE holds SET released_at = ? WHERE id = 'hld_sw1'`, now))
    bumps('a hold deleted', () => db.run(`DELETE FROM holds WHERE id = 'hld_sw1'`))
    bumps('a lot opened', () => db.run(`INSERT INTO lots (id, user_id, instrument_id, opened_at, qty, remaining, cost, entry_id) VALUES ('lot_sw1', ?, 'coindcx:BTCINR', ?, 10, 10, 100, 'x')`, a!, now))
    bumps('a lot sold from', () => db.run(`UPDATE lots SET remaining = 5 WHERE id = 'lot_sw1'`))
    bumps('a lot removed', () => db.run(`DELETE FROM lots WHERE id = 'lot_sw1'`))
    bumps('an action recorded', () => db.run(`INSERT INTO actions (id, user_id, origin, kind, venue, economic_id, state, params_json, created_at, updated_at) VALUES ('act_sw1', ?, 'owner', 'payment', 'paper-rail', 'eco_sw1', 'planned', '{}', ?, ?)`, a!, now, now))
    bumps('an action\'s state', () => db.run(`UPDATE actions SET state = 'working', updated_at = ? WHERE id = 'act_sw1'`, now))
    bumps('an action\'s working notes only', () => db.run(`UPDATE actions SET result_json = '{"x":1}', times_json = '{"y":2}', attempt = attempt + 1 WHERE id = 'act_sw1'`), false)
    bumps('a venue order', () => db.run(`INSERT INTO pv_orders (id, venue, client_ref, user_id, instrument_id, side, type, amount, state, created_at, updated_at) VALUES ('ord_sw1', 'paper-mf', 'eco_sw1', ?, 'amfi:120716', 'buy', 'nav', 1000, 'accepted', ?, ?)`, a!, now, now))
    bumps('a venue order\'s state', () => db.run(`UPDATE pv_orders SET state = 'filled' WHERE id = 'ord_sw1'`))
    bumps('a venue fill', () => db.run(`INSERT INTO pv_fills (id, order_id, user_id, instrument_id, side, ts, qty, price, amount, fee, tax) VALUES ('fil_sw1', 'ord_sw1', ?, 'amfi:120716', 'buy', ?, 1, '1', 1000, 0, 0)`, a!, now))
    bumps('a venue fill\'s cash', () => db.run(`UPDATE pv_fills SET cash_done = 1 WHERE id = 'fil_sw1'`))
    bumps('a rail payment', () => db.run(`INSERT INTO pv_payments (id, client_ref, user_id, rail, payee_handle, amount, state, created_at, updated_at) VALUES ('pay_sw1', 'eco_sw1', ?, 'upi', 'x@upi', 1000, 'pending', ?, ?)`, a!, now, now))
    bumps('a rail payment reversed', () => db.run(`UPDATE pv_payments SET state = 'reversed', updated_at = ? WHERE id = 'pay_sw1'`, now))
    bumps('a notice', () => notice(db, a!, { level: 'info', kind: 'test', title: 'T', body: 'B', dedupe: 'sw:1' }, now))
    bumps('the same notice again (ignored)', () => notice(db, a!, { level: 'info', kind: 'test', title: 'T', body: 'B', dedupe: 'sw:1' }, now), false)
    bumps('a notice read (not a change reconciliation reads)', () => db.run(`UPDATE notices SET read_at = ? WHERE user_id = ? AND dedupe = 'sw:1'`, now, a!), false)
    bumps('a notice resolved', () => resolveNotices(db, a!, 'sw:', now))
    bumps('a receipt', () => issueReceipt(db, a!, 'payment', 'sw', { amount: 1 }, now))
    db.run(`INSERT INTO programs (id, user_id, kind, pillar, title, state, origin, created_at, updated_at) VALUES ('prg_sw1', ?, 'bills', 'spend', 'T', 'active', 'owner', ?, ?)`, a!, now, now)
    bumps('a run', () => db.run(`INSERT INTO runs (id, user_id, program_id, version, occurrence, state, due_at, created_at) VALUES ('run_sw1', ?, 'prg_sw1', 1, 'o1', 'awaiting_approval', ?, ?)`, a!, now, now))
    bumps('a run\'s state', () => db.run(`UPDATE runs SET state = 'done' WHERE id = 'run_sw1'`))
    bumps('the chain books', () => db.run(`INSERT INTO chain_books (user_id, network) VALUES (?, 'eip155:31337')`, a!))
    bumps('the chain books compared', () => db.run(`UPDATE chain_books SET compare_json = '{"state":"agrees"}' WHERE user_id = ?`, a!))
    bumps('the profile', () => saveProfile(db, a!, { income: 13_000_000 }))
    // what neither step reads for a household
    bumps('an event', () => db.run(`INSERT INTO events (ts, user_id, type) VALUES (?, ?, 'x')`, now, a!), false)
    bumps('an audit line', () => db.run(`INSERT INTO audit (ts, user_id, actor, action) VALUES (?, ?, 'owner', 'x')`, now, a!), false)
    bumps('a reconciliation result', () => db.run(`INSERT INTO recon_runs (id, user_id, ts, ok, checked_json, breaks_json) VALUES ('rec_sw1', ?, ?, 1, '{}', '[]')`, a!, now), false)
    bumps('a watched price', () => db.run(`INSERT INTO watchlist_items (user_id, instrument_id, added_at, added_role, price_type) VALUES (?, 'coindcx:BTCINR', ?, 'owner', 'last')`, a!, now), false)
  })
})

describe('which households a pass visits', () => {
  it('a new household, one with a change, one whose time has come; and no other', async () => {
    const { engine, clock, ids: [a, b] } = boot(2)
    await engine.tick()
    expect([reconRuns(engine, a!), reconRuns(engine, b!)]).toEqual([1, 1]) // new: both
    expect(cursor(engine, a!)!.recon_seen).not.toBeNull()
    expect(cursor(engine, a!)!.bank_seen).toBe(cursor(engine, a!)!.changes) // the bank's own postings are not a reason to come back

    await run(engine, clock, 40_000)
    expect([reconRuns(engine, a!), reconRuns(engine, b!)]).toEqual([1, 1]) // nothing changed: nobody visited

    post(engine.db, { userId: a!, ts: clock.now(), kind: 'spend', ref: 'sw-2', memo: 'test', lines: [{ account: 'exp:spend', amount: 1000n }, { account: 'bank', amount: -1000n }] })
    await run(engine, clock, 30_000)
    expect([reconRuns(engine, a!), reconRuns(engine, b!)]).toEqual([2, 1]) // only the one that changed

    // a full reconciliation again once RECON_FULL_MS has passed since the last
    const lastB = cursor(engine, b!)!.recon_at!
    await run(engine, clock, lastB + RECON_FULL_MS - 30_000 - clock.now())
    expect(reconRuns(engine, b!)).toBe(1)
    await run(engine, clock, 40_000)
    expect(reconRuns(engine, b!)).toBe(2)
  })

  it('the bank visits a household at its next salary time, and posts it at the first pass after it, as before', async () => {
    // set up at 09:00 IST on the 1st: the salary (the 1st, 09:30) is its next bank event
    const clock = new FakeClock(zonedInstant('2026-12-01', '09:00', 'Asia/Kolkata'))
    const { engine, ids: [a] } = boot(1, { clock })
    await engine.tick()
    const p = getProfile(engine.db, a!)
    const due = cursor(engine, a!)!.bank_due_at!
    expect(due).toBe(zonedInstant('2026-12-01', '09:30', 'Asia/Kolkata'))
    expect(due).toBe(nextBankDue(p, clock.now()))
    // the passes up to its due time visit nobody; the first pass at or after it visits this household
    const visits: number[] = []
    await run(engine, clock, due - clock.now(), () => { if (engine.sweeps.finished.bank?.startedAt === clock.now()) visits.push(engine.sweeps.finished.bank.visited) })
    expect(visits.length).toBe(60) // a pass every half minute from 09:00:30 to 09:30:00
    expect(visits.slice(0, -1).every((v) => v === 0)).toBe(true)
    expect(visits.at(-1)).toBe(1)
    const salary = engine.db.get<{ ts: number; effective_ts: number }>(`SELECT ts, effective_ts FROM entries WHERE user_id = ? AND kind = 'income-salary'`, a!)!
    expect(salary.effective_ts).toBe(due)
    expect(salary.ts).toBe(clock.now()) // the first pass at or after 09:30, as the engine before R17 posted it
    expect(cursor(engine, a!)!.bank_due_at!).toBe(zonedInstant('2026-12-05', '09:00', 'Asia/Kolkata')) // next: the instalments
  })

  it('a household that is not set up is visited once, and again only when its profile changes', async () => {
    const { engine, clock } = boot(0)
    engine.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_new', 'new', 'New', 'x', clock.now())
    await engine.tick()
    expect(cursor(engine, 'usr_new')!.bank_due_at).toBe(Number.MAX_SAFE_INTEGER)
    await run(engine, clock, 40_000)
    expect(cursor(engine, 'usr_new')!.bank_due_at).toBe(Number.MAX_SAFE_INTEGER)
    openHousehold(engine.db, 'usr_new', DEFAULT_OPENING, {}, clock.now())
    expect(cursor(engine, 'usr_new')!.changes).not.toBe(cursor(engine, 'usr_new')!.bank_seen)
    await run(engine, clock, 30_000)
    expect(cursor(engine, 'usr_new')!.bank_due_at).toBeLessThan(Number.MAX_SAFE_INTEGER)
  })
})

describe('a household set up between the query of what is due and its visit', () => {
  it('is not lost: read again under the writer, it is left due and its events are posted at the next pass', async () => {
    const { engine, clock } = boot(0)
    engine.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_race', 'race', 'Race', 'x', clock.now())
    const stale = engine.sweeps.dueForBank('', clock.now(), 64) // read while it is not set up
    openHousehold(engine.db, 'usr_race', DEFAULT_OPENING, {}, clock.now()) // set up by the API before the sweep reaches it
    const sweeps = engine.sweeps as unknown as { dueForBank: (after: string, now: number, limit: number) => unknown[] }
    const real = sweeps.dueForBank.bind(engine.sweeps)
    let once = true
    sweeps.dueForBank = (after, now, limit) => { if (once) { once = false; return stale.filter((r) => r.id > after) } return real(after, now, limit) }
    await engine.sweeps.bank({ startedAt: clock.now(), after: '', visited: 0, failed: 0, firstError: undefined }, clock.now())
    expect(cursor(engine, 'usr_race')?.bank_due_at ?? null).toBeNull() // not marked as a household that is not set up
    expect(engine.sweeps.dueForBank('', clock.now(), 64).map((r) => r.id)).toEqual(['usr_race']) // still due
    await engine.sweeps.bank({ startedAt: clock.now(), after: '', visited: 0, failed: 0, firstError: undefined }, clock.now())
    expect(cursor(engine, 'usr_race')!.bank_due_at).toBeLessThan(Number.MAX_SAFE_INTEGER)
  })
})

describe('a bounded step paced like the sweeps (for the house books\' projection, ADR-2 decision 2)', () => {
  it('is called a few units at a time, each unit its own transaction, until a call finds less than it asked for', async () => {
    const { engine } = boot(0)
    let left = 23
    const asked: number[] = []
    const step = (limit: number): number => {
      const n = Math.min(limit, left)
      for (let i = 0; i < n; i++) engine.db.tx(() => engine.db.run('INSERT INTO rate_limits (key, window_start, count) VALUES (?, 0, 1)', `paced-${left - i}`))
      left -= n
      asked.push(limit)
      return n
    }
    expect(await engine.sweeps.paced(step, 5)).toBe(true)
    expect(asked).toEqual([5, 5, 5, 5, 5]) // 5, 5, 5, 5, then 3: nothing left
    expect(engine.db.get<{ n: number }>(`SELECT COUNT(*) n FROM rate_limits WHERE key >= 'paced-' AND key < 'paced.'`)!.n).toBe(23)
  })
  it('stops when the tick\'s slice is spent and goes on at the next tick', async () => {
    const { engine } = boot(0, { pacing: { sliceMs: 0, burstMs: Number.POSITIVE_INFINITY, gapMs: 0 } })
    let left = 12
    const step = (limit: number): number => { const n = Math.min(limit, left); left -= n; return n }
    expect([await engine.sweeps.paced(step, 5), left]).toEqual([false, 7])
    expect([await engine.sweeps.paced(step, 5), left]).toEqual([false, 2])
    expect([await engine.sweeps.paced(step, 5), left]).toEqual([true, 0])
  })
})

describe('nextBankDue: the next instant a paper-bank event can fall due by time alone', () => {
  const at = (date: string, hm: string, zone = 'Asia/Kolkata'): number => zonedInstant(date, hm, zone)
  it('walks the month: interest at 00:10 on the 1st, salary at 09:30 on its day, instalments at 09:00 on theirs', () => {
    const p: Profile = { ...DEFAULT_PROFILE, setup: true } // salary on the 1st, instalments on the 5th
    expect(nextBankDue(p, at('2026-12-10', '12:00'))).toBe(at('2027-01-01', '00:10'))
    expect(nextBankDue(p, at('2027-01-01', '00:10'))).toBe(at('2027-01-01', '09:30'))
    expect(nextBankDue(p, at('2027-01-01', '09:30'))).toBe(at('2027-01-05', '09:00'))
    expect(nextBankDue(p, at('2027-01-05', '09:00'))).toBe(at('2027-02-01', '00:10'))
  })
  it('in the household\'s own zone', () => {
    const p: Profile = { ...DEFAULT_PROFILE, setup: true, incomeDay: 15, emiDay: 20, timeZone: 'America/New_York' }
    expect(nextBankDue(p, at('2026-12-16', '00:00', 'America/New_York'))).toBe(at('2026-12-20', '09:00', 'America/New_York'))
    expect(nextBankDue(p, at('2026-12-20', '09:00', 'America/New_York'))).toBe(at('2027-01-01', '00:10', 'America/New_York'))
  })
  it('never skips an instant: no salary, instalment or interest time lies between a time and its answer (random profiles, zones and times)', () => {
    let seed = 7
    const rnd = (): number => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed / 2_147_483_648 }
    const zones = ['Asia/Kolkata', 'America/New_York', 'Europe/London', 'Asia/Tokyo', 'Australia/Sydney', 'America/Los_Angeles']
    for (let i = 0; i < 400; i++) {
      const p: Profile = { ...DEFAULT_PROFILE, setup: true, incomeDay: 1 + Math.floor(rnd() * 28), emiDay: 1 + Math.floor(rnd() * 28), timeZone: zones[Math.floor(rnd() * zones.length)]! }
      const t = Date.parse('2026-01-01T00:00:00Z') + Math.floor(rnd() * 800 * 86_400_000)
      const next = nextBankDue(p, t)
      expect(next).toBeGreaterThan(t)
      // every candidate instant within the months around t, as monthEvents computes them
      const zp = zonedParts(t, p.timeZone!)
      for (let k = -2; k <= 2; k++) {
        const d = new Date(Date.UTC(zp.y, zp.m - 1 + k, 1)), m = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
        for (const c of [at(`${m}-${String(p.incomeDay).padStart(2, '0')}`, '09:30', p.timeZone!), at(`${m}-${String(p.emiDay).padStart(2, '0')}`, '09:00', p.timeZone!), at(`${m}-01`, '00:10', p.timeZone!)]) {
          expect(c > t && c < next, `${p.timeZone} ${new Date(t).toISOString()}: ${new Date(c).toISOString()} lies before the answer ${new Date(next).toISOString()}`).toBe(false)
        }
      }
    }
  })
})

describe('order, restarts and failures', () => {
  it('a restarted engine carries on from where the last one left each household', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-sweeps-')); dirs.push(dir)
    const dbPath = join(dir, 'qed.db')
    const clock = new FakeClock(T0)
    const first = boot(3, { dbPath, clock })
    await first.engine.tick()
    const runs = first.ids.map((id) => reconRuns(first.engine, id))
    expect(runs).toEqual([1, 1, 1])
    first.engine.stop(); engines.splice(engines.indexOf(first.engine), 1)

    clock.advance(10_000)
    const second = boot(3, { dbPath, clock })
    await second.engine.tick()
    await run(second.engine, clock, 40_000)
    expect(second.ids.map((id) => reconRuns(second.engine, id))).toEqual([1, 1, 1]) // nothing had changed: nobody visited again
    post(second.engine.db, { userId: second.ids[1]!, ts: clock.now(), kind: 'spend', ref: 'sw-3', memo: 'test', lines: [{ account: 'exp:spend', amount: 1000n }, { account: 'bank', amount: -1000n }] })
    await run(second.engine, clock, 30_000)
    expect(second.ids.map((id) => reconRuns(second.engine, id))).toEqual([1, 2, 1])
  })

  it('a household whose reconciliation fails does not hold up the ones after it, stays due, and the failure is reported as before', async () => {
    const { engine, clock, ids: [a, b, c] } = boot(3)
    // a receipt that cannot be read, in its right place in the chain: verifyChain throws on it
    const unreadable = (e: Engine, userId: string, now: number): void => {
      const last = e.db.get<{ seq: number; hash: string }>('SELECT seq, hash FROM receipts WHERE user_id = ? ORDER BY seq DESC LIMIT 1', userId)
      e.db.run(`INSERT INTO receipts (id, user_id, seq, ts, kind, subject, body_json, prev_hash, hash) VALUES ('rcp_bad', ?, ?, ?, 'payment', 'x', '{not json', ?, 'h')`, userId, (last?.seq ?? 0) + 1, now, last?.hash ?? genesis(userId))
    }
    unreadable(engine, b!, clock.now())
    await engine.tick()
    expect([reconRuns(engine, a!), reconRuns(engine, b!), reconRuns(engine, c!)]).toEqual([1, 0, 1])
    expect(engine.db.get<{ detail: string }>(`SELECT e.detail FROM incidents i JOIN incident_events e ON e.incident_id = i.id WHERE i.key = 'engine-tick' AND i.resolved_at IS NULL`)?.detail).toMatch(/JSON/)
    expect(cursor(engine, b!)?.recon_seen ?? null).toBeNull() // still due
    const before = engine.sweeps.finished.recon
    await run(engine, clock, 30_000)
    expect([reconRuns(engine, a!), reconRuns(engine, b!), reconRuns(engine, c!)]).toEqual([1, 0, 1])
    expect(engine.sweeps.finished.recon).not.toBe(before)
    expect([engine.sweeps.finished.recon!.visited, engine.sweeps.finished.recon!.failed]).toEqual([1, 1]) // only b was tried again

    // the engine before R17 stopped at b: c was never reconciled while b failed
    const old = boot(3, { sweeps: 'every' })
    unreadable(old.engine, old.ids[1]!, old.clock.now())
    await old.engine.tick()
    expect(old.ids.map((id) => reconRuns(old.engine, id))).toEqual([1, 0, 0])
  })

  it('a pass spans ticks when its slice is spent, visits each due household once in id order, and every tick still runs its other steps', async () => {
    // a slice of 0 ms: one household per tick and sweep, so the pass is spread over ticks deterministically
    const { engine, clock, ids } = boot(6, { pacing: { sliceMs: 0, burstMs: Number.POSITIVE_INFINITY, gapMs: 0 } })
    const banked: string[] = [], reconciled: string[] = []
    for (let i = 0; i < 20; i++) {
      await engine.tick()
      const b = engine.db.all<{ user_id: string }>('SELECT user_id FROM engine_households WHERE NOT (bank_seen IS NULL) ORDER BY user_id').map((r) => r.user_id)
      const r = engine.db.all<{ user_id: string }>('SELECT user_id FROM recon_runs').map((x) => x.user_id)
      // at most one household more per tick in each sweep: the tick never waited for the whole pass
      expect(b.length - banked.length).toBeLessThanOrEqual(1)
      expect(r.length - reconciled.length).toBeLessThanOrEqual(1)
      for (const u of b) if (!banked.includes(u)) banked.push(u)
      for (const u of r) if (!reconciled.includes(u)) reconciled.push(u)
      clock.advance(1000)
    }
    expect(banked).toEqual(ids) // in id order, each once
    expect(reconciled).toEqual(ids)
    expect(engine.db.get<{ n: number }>('SELECT COUNT(*) n FROM recon_runs')!.n).toBe(6)
    // reconciliation began only once the bank's pass was complete, as before (the bank first, then what follows it)
    expect(engine.sweeps.finished.bank?.visited).toBe(6)
    expect(engine.sweeps.finished.recon?.visited).toBe(6)
  })
})

describe('R17 round 1 review: one bank visit reaches its fixed point', () => {
  /** A household set up on 1 Nov with ₹60,000, ₹50,100 of it spent on the morning of the 28th (₹9,900 left), a ₹10,000 instalment due on the 28th. */
  async function refusedInstalment(): Promise<{ engine: Engine; clock: FakeClock; a: string }> {
    const clock = new FakeClock(zonedInstant('2026-11-01', '08:00', 'Asia/Kolkata'))
    const { engine, ids: [a] } = boot(0, { clock })
    const id = 'usr_fp0'
    engine.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, 'fp0', 'Fixed point', 'x', clock.now())
    openHousehold(engine.db, id, { bank: 6_000_000, fd: 0, card: 0, personalLoan: 30_000_000, homeLoan: 0 }, { income: 0, personalLoanEmi: 1_000_000, homeLoanEmi: 0, emiDay: 28, incomeDay: 2 }, clock.now())
    void a
    await engine.tick()
    return { engine, clock, a: id }
  }
  const emi = (e: Engine, id: string): number => e.db.get<{ n: number }>(`SELECT COUNT(*) n FROM entries WHERE user_id = ? AND kind = 'loan-instalment'`, id)!.n

  it('an instalment refused for ₹100 is taken at the next pass after the same visit credits the month\'s interest, as before', async () => {
    const { engine, clock, a } = await refusedInstalment()
    clock.set(zonedInstant('2026-11-28', '08:00', 'Asia/Kolkata')); await engine.tick()
    post(engine.db, { userId: a, ts: clock.now(), kind: 'spend', ref: 'fp-spend', memo: 'test', lines: [{ account: 'exp:spend', amount: 5_010_000n }, { account: 'bank', amount: -5_010_000n }] })
    clock.set(zonedInstant('2026-11-28', '09:00', 'Asia/Kolkata') + 5_000); await engine.tick() // refused: ₹9,900 free
    expect(emi(engine, a)).toBe(0)
    clock.set(zonedInstant('2026-12-01', '00:10', 'Asia/Kolkata') - 31_000); await engine.tick() // a day's gap noted
    await run(engine, clock, 20_000) // the pass that ends before the turn of the month
    expect(emi(engine, a)).toBe(0)
    await run(engine, clock, 40_000) // the turn of the month: the one visit refuses the instalment again and credits the interest
    const interest = engine.db.get<{ n: number }>(`SELECT COUNT(*) n FROM entries WHERE user_id = ? AND kind = 'savings-interest'`, a)!.n
    expect(interest).toBe(1)
    await run(engine, clock, 60_000) // the next pass or two
    expect(emi(engine, a)).toBe(1)
  })

  it('a posting inserted by SQL into an old entry, and a row moved from one household to another, are counted (R17 round 1 review, item 2)', async () => {
    const { engine, clock, ids: [a, b] } = boot(2)
    await engine.tick()
    await run(engine, clock, 40_000) // both visited, nothing changed since
    const db = engine.db
    const entry = db.get<{ id: string }>(`SELECT id FROM entries WHERE user_id = ? ORDER BY seq LIMIT 1`, a!)!.id
    const ra = reconRuns(engine, a!), rb = reconRuns(engine, b!)
    const bank = db.get<{ id: string; asset_id: string }>('SELECT id, asset_id FROM accounts WHERE user_id = ? AND code = ?', a!, 'bank')!
    db.run(`INSERT INTO postings (entry_id, account_id, asset_id, amount, amount_text) VALUES (?, ?, ?, 7, '7')`, entry, bank.id, bank.asset_id)
    await run(engine, clock, 30_000)
    expect(reconRuns(engine, a!)).toBe(ra + 1) // reconciled at the next pass, though no entry was inserted
    expect(reconRuns(engine, b!)).toBe(rb)
    // a row moved to another household counts for the one it left and the one it joined
    db.run(`INSERT INTO notices (id, user_id, ts, level, kind, title, body, dedupe) VALUES ('ntc_sw9', ?, ?, 'info', 'x', 't', 'b', 'sw9')`, a!, clock.now())
    const ca = changes(engine, a!), cb = changes(engine, b!)
    db.run(`UPDATE notices SET user_id = ?, kind = 'y' WHERE id = 'ntc_sw9'`, b!)
    expect(changes(engine, a!)).toBeGreaterThan(ca)
    expect(changes(engine, b!)).toBeGreaterThan(cb)
  })
})

describe('R17 round 1 review, item 3: a gap is removed from the queue only once every owner is told', () => {
  it('a failure to tell an owner is logged, opens an incident, keeps the gap queued, and the next tick finishes telling, then resolves the incident', async () => {
    const { engine, clock, ids } = boot(3)
    await engine.tick()
    const told = (id: string): number => engine.db.get<{ n: number }>(`SELECT COUNT(*) n FROM notices WHERE user_id = ? AND kind = 'engine-was-down'`, id)!.n
    // the second owner's notice cannot be written (a fault injected for one tick)
    const real = (engine as unknown as { tellOne: (u: string, f: number, t: number, h: string) => void }).tellOne.bind(engine)
    let broken = true
    ;(engine as unknown as { tellOne: unknown }).tellOne = (u: string, f: number, t: number, h: string): void => { if (broken && u === ids[1]) throw new Error('injected'); real(u, f, t, h) }
    clock.advance(47 * 60_000)
    await engine.tick() // the gap is recorded; telling fails at the second owner
    expect(engine.db.get<{ n: number }>('SELECT COUNT(*) n FROM downtime')!.n).toBe(1)
    expect(told(ids[1]!)).toBe(0)
    expect(engine.db.get('SELECT 1 x FROM incidents WHERE key = ? AND resolved_at IS NULL', 'engine-gap-notices')).toBeTruthy()
    broken = false
    clock.advance(10_000)
    await engine.tick()
    expect(ids.map(told)).toEqual([1, 1, 1])
    expect(engine.db.get('SELECT 1 x FROM incidents WHERE key = ? AND resolved_at IS NULL', 'engine-gap-notices')).toBeUndefined()
    expect(engine.db.get('SELECT 1 x FROM incidents WHERE key = ? AND resolved_at > 0', 'engine-gap-notices')).toBeTruthy()
  })
})

describe('R17 round 1 review, item 5: reconciliation reads a household in its own currency', () => {
  it('a US-dollar household with money showing in flight that the rail does not have: the break is written in cents, never in paise', async () => {
    const { engine, clock } = boot(0)
    const id = 'usr_usd'
    engine.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, 'usd', 'Dollar', 'x', clock.now())
    openHousehold(engine.db, id, { bank: 1_000_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, { homeCurrency: 'USD', income: 0, personalLoanEmi: 0, homeLoanEmi: 0 }, clock.now())
    const clr = accountId(engine, id, 'clear:pay')
    const v = BigInt(engine.db.get<{ t: string }>('SELECT amount_text t FROM balances WHERE account_id = ?', clr)!.t) + 1n
    engine.db.run('UPDATE balances SET amount = ?, amount_text = ? WHERE account_id = ?', v, v.toString(), clr)
    await run(engine, clock, 40_000)
    const r = engine.db.get<{ ok: number; breaks_json: string }>('SELECT ok, breaks_json FROM recon_runs WHERE user_id = ? ORDER BY ts DESC LIMIT 1', id)!
    expect(r.ok).toBe(0)
    expect(r.breaks_json).toMatch(/Payments in progress show 1 cents/)
    expect(engine.db.get('SELECT 1 x FROM incidents WHERE key = ?', 'engine-reconciliation')).toBeUndefined()
  })
})

describe.skipIf(only.skip)('R17 ENGINE: the change-count triggers of an older file' + only.note, () => {
  it('an older definition (new owner only) is replaced at the next open; an open of an up-to-date file replaces nothing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-eh-')); dirs.push(dir)
    const path = join(dir, 'a.db')
    const a = openDb(path)
    a.exec('DROP TRIGGER eh_notices_upd')
    a.exec('CREATE TRIGGER eh_notices_upd AFTER UPDATE OF user_id, kind, subject, dedupe, resolved_at ON notices BEGIN UPDATE engine_households SET changes = changes + 1 WHERE user_id = NEW.user_id; END')
    a.run(`DELETE FROM meta WHERE key = 'deployment.change_triggers'`) // a file made before the mark
    a.close()
    const moved = (d: ReturnType<typeof openDb>): number => {
      d.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES ('u1', 'u1', 'U', 'x', 1), ('u2', 'u2', 'U', 'x', 1)`)
      d.run(`INSERT INTO engine_households (user_id) VALUES ('u1'), ('u2')`)
      d.run(`INSERT INTO notices (id, user_id, ts, level, kind, title, body, dedupe) VALUES ('n1', 'u1', 1, 'info', 'x', 't', 'b', 'd')`)
      const before = d.get<{ c: number }>(`SELECT changes c FROM engine_households WHERE user_id = 'u1'`)!.c
      d.run(`UPDATE notices SET user_id = 'u2' WHERE id = 'n1'`)
      return d.get<{ c: number }>(`SELECT changes c FROM engine_households WHERE user_id = 'u1'`)!.c - before
    }
    const b = openDb(path)
    expect(moved(b), 'the household a row leaves is counted').toBeGreaterThan(0)
    expect(b.get<{ value: string }>(`SELECT value FROM meta WHERE key = 'deployment.change_triggers'`)?.value).toBe('2')
    b.close()
  })
})
