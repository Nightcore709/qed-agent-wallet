/**
 * R17 (14 Dec): a household's daily statement costs that household's own history, not the register's. Until this date
 * expected() (server/statement-recon.ts) read every movement the counterparty ever had, for every household's statement, with
 * queries for each; once the backup fixture wrote its register steps, the engine's daily statements held its one writer about
 * 550 ms per statement at 1,200 households (server/engine-writer.test.ts). Counted, not timed: the number of store reads one
 * statement makes is the same in a register of 8 households and of 48 holding the same first household.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { buildFixture, FIXTURE_T0 } from './backup-fixture.ts'
import { openDb, type Db } from './core.ts'
import { post } from './ledger.ts'
import { dailyStatements, paperRailStatement, reconcileStatement } from './statement-recon.ts'

const dir = mkdtempSync(join(tmpdir(), 'qed-recon-scale-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** Payments each household made on the paper rail on the fixture's day, as the action engine leaves them settled: the booked step with the
 * rail's reference, and the rail's own record (what paperRailStatement reads). The fixture's own spends are the paper bank's. */
function railPayments(db: Db, users: readonly string[], each: number): void {
  for (const u of users) for (let k = 0; k < each; k++) {
    const ref = `rail-${u}-${k}`, at = FIXTURE_T0 + 3_600_000 + k * 60_000, amount = 1_000n + BigInt(k)
    db.tx(() => {
      db.run(`INSERT INTO pv_payments (id, client_ref, user_id, rail, payee_handle, amount, state, reference, created_at, updated_at, meta_json) VALUES (?, ?, ?, 'upi', 'shop@paperupi', ?, 'settled', ?, ?, ?, ?)`,
        `pvp_${ref}`, ref, u, Number(amount), `PAPER-${ref}`, at, at, JSON.stringify({ settledAt: at }))
      post(db, { userId: u, ts: at, kind: 'spend', ref, memo: 'A payment on the rail (test)', lines: [{ account: 'exp:spend', amount }, { account: 'bank', amount: -amount }],
        movement: { at: 'booked', source: 'action', kind: 'payment', counterparty: 'paper-rail', rail: 'paper-rail', legs: { bank: 'paper-bank' }, outsideRef: `PAPER-${ref}` } })
    })
  }
}

/** The store reads (get and all) made inside the first statement dailyStatements reconciles, and that statement's result. */
function readsOfFirstStatement(households: number): { reads: number; matched: number; breaks: number; lines: number; user: string } {
  const fx = buildFixture(join(dir, `h${households}.db`), { households, entries: 12, start: FIXTURE_T0 })
  const db = openDb(fx.path)
  try {
    railPayments(db, fx.users, 6)
    let reads = 0, matched = -1, breaks = -1, lines = -1, user = ''
    const r = dailyStatements(db, FIXTURE_T0 + 3 * 86_400_000, { limit: 1, reconcile: (d, cp, s, o) => {
      // count on the store itself (a copy of it would lose PostgreSQL's private state), then put its methods back
      const store = d as unknown as { get: Db['get']; all: Db['all'] }, get = store.get, all = store.all
      store.get = ((...a: Parameters<Db['get']>) => { reads++; return get.apply(d, a) }) as Db['get']
      store.all = ((...a: Parameters<Db['all']>) => { reads++; return all.apply(d, a) }) as Db['all']
      try {
        const res = reconcileStatement(d, cp, s, o)
        matched = res.matched; breaks = res.breaks.length; lines = s.lines.length; user = o.household ?? ''
        return res
      } finally { store.get = get; store.all = all }
    } })
    expect(r.reconciled).toHaveLength(1)
    return { reads, matched, breaks, lines, user }
  } finally { db.close() }
}

describe('a household\'s daily statement reads its own history, not the register (R17, 14 Dec)', () => {
  it('the same household\'s statement makes the same reads in a register of 8 households and of 48', () => {
    const small = readsOfFirstStatement(8), large = readsOfFirstStatement(48)
    expect(small.user).toBe('usr_fx0')
    expect(large.user).toBe('usr_fx0')
    // the household's own payments are on its statement, each matched, nothing missing
    expect(small.lines).toBeGreaterThan(0)
    expect({ matched: small.matched, breaks: small.breaks }).toEqual({ matched: small.lines, breaks: 0 })
    expect({ matched: large.matched, breaks: large.breaks, lines: large.lines }).toEqual({ matched: small.matched, breaks: small.breaks, lines: small.lines })
    expect(large.reads).toBe(small.reads)
  })
  it('the paper rail\'s statement of one household reads that household\'s payments only', () => {
    const fx = buildFixture(join(dir, 'rail.db'), { households: 5, entries: 1, start: FIXTURE_T0 }) // a salary each: no payments of the fixture's own
    const db = openDb(fx.path)
    try {
      const at = FIXTURE_T0 + 3_600_000
      for (const u of fx.users) for (let k = 0; k < 3; k++) db.run(`INSERT INTO pv_payments (id, client_ref, user_id, rail, payee_handle, amount, state, reference, created_at, updated_at, meta_json) VALUES (?, ?, ?, 'upi', 'shop@paperupi', ?, 'settled', ?, ?, ?, ?)`,
        `pv_${u}_${k}`, `ref_${u}_${k}`, u, 1000 + k, `UPI${u}${k}`, at + k, at + k, JSON.stringify({ settledAt: at + k }))
      const asset = db.get<{ a: string }>(`SELECT asset_id a FROM accounts WHERE user_id = ? AND code = 'bank'`, 'usr_fx0')!.a
      let rows = 0
      const store = db as unknown as { all: Db['all'] }, all = store.all
      store.all = ((...a: Parameters<Db['all']>) => { const r = all.apply(db, a); if (/pv_payments/.test(String(a[0]))) rows += r.length; return r }) as Db['all']
      let s: ReturnType<typeof paperRailStatement>
      try { s = paperRailStatement(db, asset, '2026-11-18', '2026-11-18', 'usr_fx0') } finally { store.all = all }
      expect(s.lines.map((l) => l.qedReference)).toEqual(['ref_usr_fx0_0', 'ref_usr_fx0_1', 'ref_usr_fx0_2'])
      expect(rows).toBe(3)
      // a statement of no one household's account still reads them all
      expect(paperRailStatement(db, asset, '2026-11-18', '2026-11-18', null).lines).toHaveLength(15)
    } finally { db.close() }
  })
})
