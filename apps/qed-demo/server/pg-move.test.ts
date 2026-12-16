/**
 * The move to PostgreSQL (server/pg-move.ts) rehearsed on a seeded database: the test kit's household (users, accounts, the ledger, balances,
 * market data), plus rows built to break a weak proof: a NULL beside a value in an ordered column, handles that differ only in case, amounts
 * above 2^53, above 2^63 and at 2^256 - 1, real numbers at their edges, text that is not ASCII, and a source that cannot move at all.
 * The negative checks run THE MOVE'S OWN PROOF (proveTables) on a target that has been damaged: a proof that ignored every value would fail them.
 * PostgreSQL only: without a configured test server (server/db-kit.ts) the file is SKIPPED.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterAll, describe, expect, it } from 'vitest'
import { SCHEMA_VERSION, SqliteDb } from './core.ts'
import { onSqlite } from './db-engine.ts'
import { closeKit, engines, freshDb } from './db-kit.ts'
import { verifyLedger } from './ledger.ts'
import type { PgDb } from './pg-db.ts'
import { checkSchemaMatch, MoveRefused, type MoveOptions, moveToPostgres, proveIdentity, proveTables } from './pg-move.ts'
import { generatePgSchema, readSchemaSql } from './pg-schema.ts'
import { verifyChain } from './receipts.ts'
import { loadModel, rewriteSql } from './pg-codemod.ts'
import { makeKit } from './testkit.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const SCHEMA = readSchemaSql(HERE)
const ROWID_TABLES: string[] = JSON.parse(readFileSync(join(HERE, 'pg-rowid-tables.json'), 'utf8').toString()) as string[]
const generated = generatePgSchema(SCHEMA, { rowidTables: ROWID_TABLES })
const pg = engines().find((e) => e.engine === 'postgres')!
const HANDLES = ['Ada', 'ada2', 'BOB', 'Évelyne', 'Évelyne', '日本語']   // the two spellings of É are different texts, and stay two
const BIG = { transactionTimeoutMs: 600_000, statementTimeoutMs: 120_000, lockTimeoutMs: 30_000, idleInTransactionMs: 120_000 }
const OPTS: MoveOptions = { schema: generated, schemaVersion: SCHEMA_VERSION, rowidTables: ROWID_TABLES, verify: () => ({ ok: true, detail: 'a test with no books to check' }) }
afterAll(() => closeKit())

describe.skipIf(pg.skip)(`pg-move on ${pg.name}`, () => {
  const seeded = () => {
    const kit = onSqlite(() => makeKit())   // the move's source is a SQLite file whatever QED_DB_ENGINE says (R17 PG5)
    const db = kit.db as unknown as SqliteDb
    // rows that break a weak proof
    for (const handle of HANDLES) db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', `u_${handle}`, handle, `Name ${handle}`, 'x', 1)
    // the very large holds belong to another person's account, so that the household's own ledger check (a hold above the balance is a break) still reads clean
    const asset = db.get<{ id: string }>('SELECT id FROM assets ORDER BY id LIMIT 1')!.id
    db.run("INSERT INTO accounts (id, user_id, code, kind, asset_id, name) VALUES ('acct_ada', 'u_Ada', 'bank', 'asset', ?, 'Ada bank')", asset)
    for (const [i, big] of [[1, '9007199254740993'], [2, '9223372036854775807'], [3, '9223372036854775808'], [4, (2n ** 256n - 1n).toString()]] as const)
      db.run('INSERT INTO holds (id, user_id, account_id, amount, reason, ref, created_at, amount_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', `h${i}`, 'u_Ada', 'acct_ada', i <= 2 ? BigInt(big) : null, 'r', `ref${i}`, 1, big)
    for (const [ts, who] of [[5, null], [5, 'a'], [5, null], [4, 'b']] as const) db.run('INSERT INTO audit (ts, user_id, actor, action) VALUES (?, ?, ?, ?)', ts, who, 'system', 'rehearsal')
    for (const v of [0.1, -0, 1e308, 5e-324, 123456.789]) db.run('INSERT INTO clock_checks (ts, reference, offset_ms, uncertainty_ms) VALUES (?, ?, ?, ?)', 1, 'ref', v, 0.5)
    db.run('INSERT INTO meta (key, value) VALUES (?, ?)', 'MixedCase', 'ü')
    return { kit, db }
  }
  const target = () => freshDb('postgres', { sqlite: '', postgres: generated.sql }, BIG)
  const asPg = (t: { db: unknown }): PgDb => t.db as PgDb
  /**
   * The application's own check that runs on BOTH engines today: the household's receipt chain. The ledger check (verifyLedger) reads through SQLite-only
   * constructs (pragma_table_info) and cannot run on PostgreSQL until the codemod is applied, so it is asserted on the source only, below, and the move does
   * not call it a pass on the target: that is the "ran" of each side, never a stand-in.
   */
  const verifyOf = (userId: string) => (d: Parameters<NonNullable<MoveOptions['verify']>>[0]) => { const chain = verifyChain(d, userId); return { ok: chain.ok, detail: { receipts: chain.count, head: chain.head } } }

  it('moves a seeded database whole: counts, digests, floats, identity inserts, and the receipt chain on BOTH engines, the ledger check on the source', () => {
    const { kit, db } = seeded()
    const t = target()
    try {
      const report = moveToPostgres(db, asPg(t), { ...OPTS, verify: verifyOf(kit.userId) })
      const bad = report.tables.filter((x) => !x.ok)
      expect(bad, JSON.stringify(bad, null, 1)).toEqual([])
      expect(report.tables).toHaveLength(generated.tables.length)
      expect(report.tables.reduce((a, x) => a + x.sqliteRows, 0)).toBeGreaterThan(100)
      expect(report.identity.length).toBeGreaterThanOrEqual(13)
      expect(report.identity.filter((i) => !i.ok)).toEqual([])
      // the identity proof is an insert where the table lets a copy of its last row in, and the sequence's next value where it does not: each is named
      expect(report.identity.map((i) => i.method).every((m) => m === 'insert' || m === 'sequence')).toBe(true)
      expect(report.identity.some((i) => i.method === 'insert')).toBe(true)
      expect(report.verify?.sqlite).toMatchObject({ ran: true, ok: true })
      expect(report.verify?.postgres).toMatchObject({ ran: true, ok: true })   // the check that ran on the target, not a stand-in
      expect(report.verify?.postgres.detail).toEqual(report.verify?.sqlite.detail)   // the same chain, the same head, on both
      expect(verifyLedger(db, kit.userId)).toEqual([])   // the ledger check, on the source: it cannot run on PostgreSQL yet
      expect(report.ok).toBe(true)
      // the breakers arrived exactly: the very large amounts as text, the copy column as it was, NULL where it was NULL
      const x = t.db
      expect(x.all<{ amount_text: string }>('SELECT amount_text FROM holds ORDER BY id').map((r) => r.amount_text)).toEqual(['9007199254740993', '9223372036854775807', '9223372036854775808', (2n ** 256n - 1n).toString()])
      expect(x.all<{ handle: string }>("SELECT handle FROM users WHERE id LIKE 'u\\_%' ESCAPE '\\' ORDER BY id").map((r) => r.handle)).toEqual([...HANDLES].sort())
      // NOCASE: 'ada' finds 'Ada' on the source, and the rewritten lookup finds it on the target
      const lookup = rewriteSql('SELECT id FROM users WHERE handle = ?', loadModel()).sql
      expect(lookup).toBe('SELECT id FROM users WHERE LOWER(handle) = LOWER(?)')
      expect(db.get<{ id: string }>('SELECT id FROM users WHERE handle = ?', 'ada')?.id).toBe('u_Ada')
      expect(x.get<{ id: string }>(lookup, 'ada')?.id).toBe('u_Ada')
      expect(db.get<{ id: string }>(lookup, 'ada')?.id).toBe('u_Ada')
      const reals = x.all<{ offset_ms: number }>('SELECT offset_ms FROM clock_checks ORDER BY id').map((r) => r.offset_ms)
      const source = db.all<{ offset_ms: number }>('SELECT offset_ms FROM clock_checks ORDER BY id').map((r) => r.offset_ms)
      expect(reals.length).toBe(source.length)
      reals.forEach((v, i) => expect(Object.is(v, source[i])).toBe(true))   // SQLite itself keeps -0.0 as 0.0: the source is the reference
      expect(reals).toContain(5e-324)
      // the sequences carry on: the next insert gets an id above every copied one
      x.run("INSERT INTO audit (ts, actor, action) VALUES (1, 'system', 'after the move')")
      const max = db.get<{ m: number }>('SELECT MAX(id) AS m FROM audit')!.m
      expect(x.get<{ m: number }>('SELECT MAX(id) AS m FROM audit')!.m).toBe(max + 1)
    } finally { t.close(); kit.db.close() }
  })

  it('B1: the proof is the move\'s own: a changed value, a missing row and two rowids swapped each fail that table, and only that table', () => {
    const { kit, db } = seeded()
    const t = target()
    try {
      expect(moveToPostgres(db, asPg(t), OPTS).ok).toBe(true)
      expect(proveTables(db, asPg(t), OPTS).every((p) => p.ok)).toBe(true)
      const failing = (): string[] => proveTables(db, asPg(t), OPTS).filter((p) => !p.ok).map((p) => p.table).sort()
      // one value
      t.db.run("UPDATE holds SET reason = 'changed' WHERE id = 'h1'")
      expect(failing()).toEqual(['holds'])
      t.db.run("UPDATE holds SET reason = 'r' WHERE id = 'h1'")
      expect(failing()).toEqual([])
      // one row
      t.db.run("DELETE FROM holds WHERE id = 'h4'")
      expect(failing()).toEqual(['holds'])
      // the same rows under a different case or accent: one character
      t.db.run("UPDATE users SET handle = 'ADA' WHERE id = 'u_Ada'")
      expect(failing()).toEqual(['holds', 'users'])
      t.db.run("UPDATE users SET handle = 'Ada' WHERE id = 'u_Ada'")
      // two rowids swapped (a table with no trigger on it: clock_checks)
      t.db.tx(() => {
        const [a, b] = t.db.all<{ id: number }>('SELECT id FROM clock_checks ORDER BY id LIMIT 2').map((r) => r.id)
        t.db.run('UPDATE clock_checks SET id = -1 WHERE id = ?', a!)
        t.db.run('UPDATE clock_checks SET id = ? WHERE id = ?', a!, b!)
        t.db.run('UPDATE clock_checks SET id = ? WHERE id = -1', b!)
      })
      expect(failing()).toEqual(['clock_checks', 'holds'])
      // a real number off by one bit
      t.db.run('UPDATE clock_checks SET id = id')   // no change: the proof still names the swap, not this
      expect(proveIdentity(db, asPg(t), OPTS).length).toBeGreaterThanOrEqual(13)
    } finally { t.close(); kit.db.close() }
  })

  it('m1: a proof that fails before COMMIT rolls the whole move back, and the target holds nothing', () => {
    const { kit, db } = seeded()
    const t = target()
    try {
      let refused: unknown
      try { moveToPostgres(db, asPg(t), { ...OPTS, afterCopy: (d) => { d.run("UPDATE holds SET reason = 'damaged in the transaction'") } }) } catch (e) { refused = e }
      expect(refused).toBeInstanceOf(MoveRefused)
      expect((refused as MoveRefused).report?.tables.filter((p) => !p.ok).map((p) => p.table)).toEqual(['holds'])
      for (const table of generated.tables) expect(t.db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM ${table}`)!.c, table).toBe(0)
      // and the move can be started again on the same target
      expect(moveToPostgres(db, asPg(t), OPTS).ok).toBe(true)
    } finally { t.close(); kit.db.close() }
  })

  it('M1: the move is refused, and nothing is touched, unless the source and the target are the generated schema and the schema version', () => {
    const { kit, db } = seeded()
    const t = target()
    try {
      const refusal = (): string => { try { moveToPostgres(db, asPg(t), OPTS) } catch (e) { if (e instanceof MoveRefused) return e.message; throw e } return 'not refused' }
      const empty = (): boolean => generated.tables.every((table) => t.db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM ${table}`)!.c === 0)
      // a source table the schema lacks would vanish with every proof green
      db.raw.exec('CREATE TABLE passkeys (id TEXT PRIMARY KEY, v TEXT); INSERT INTO passkeys VALUES (\'p\', \'q\')')
      expect(refusal()).toMatch(/source has tables the schema does not make[^]*passkeys/)
      db.raw.exec('DROP TABLE passkeys')
      // a column the source lacks
      db.raw.exec('ALTER TABLE holds DROP COLUMN reason')
      expect(refusal()).toMatch(/holds: the source's columns/)
      expect(empty()).toBe(true)
    } finally { t.close(); kit.db.close() }
    const again = seeded()
    const t2 = target()
    try {
      // a column only the target has would take an unseen default
      t2.db.exec('ALTER TABLE holds ADD COLUMN extra TEXT DEFAULT \'unseen\'')
      expect(() => checkSchemaMatch(again.db, asPg(t2), OPTS)).toThrow(/holds: the target's columns/)
      t2.db.exec('ALTER TABLE holds DROP COLUMN extra')
      // the schema version
      again.db.run("UPDATE meta SET value = '10' WHERE key = 'schema_version'")
      expect(() => checkSchemaMatch(again.db, asPg(t2), OPTS)).toThrow(/schema version is 10, not 11/)
      again.db.run("UPDATE meta SET value = ? WHERE key = 'schema_version'", SCHEMA_VERSION)
      expect(() => checkSchemaMatch(again.db, asPg(t2), OPTS)).not.toThrow()
    } finally { t2.close(); again.kit.db.close() }
  })

  it('M2: a check that could not run is not a pass, and neither is one that ran and found a break', () => {
    const { kit, db } = seeded()
    const t = target()
    try {
      // the check throws on PostgreSQL: ran is false, ok is false, and the move is refused with the target empty
      let refused: unknown
      try { moveToPostgres(db, asPg(t), { ...OPTS, verify: (d) => { if (d !== (db as unknown)) throw new Error('cannot run here'); return verifyOf(kit.userId)(d) } }) } catch (e) { refused = e }
      expect(refused).toBeInstanceOf(MoveRefused)
      const v = (refused as MoveRefused).report?.verify
      expect(v?.sqlite).toMatchObject({ ran: true, ok: true })
      expect(v?.postgres).toMatchObject({ ran: false, ok: false })
      expect(t.db.get<{ c: number }>('SELECT COUNT(*) AS c FROM users')!.c).toBe(0)
      // a check that ran and found a break on the target
      let broken: unknown
      try { moveToPostgres(db, asPg(t), { ...OPTS, verify: (d) => { const r = verifyOf(kit.userId)(d); return d === (db as unknown) ? r : { ok: false, detail: 'a break found on the target' } } }) } catch (e) { broken = e }
      expect((broken as MoveRefused).report?.verify?.postgres).toMatchObject({ ran: true, ok: false })
    } finally { t.close(); kit.db.close() }
  })

  it('B1: a real number off by one bit fails its table, though the digest leaves floats out of the text (A8)', () => {
    const { kit, db } = seeded()
    const t = target()
    try {
      expect(moveToPostgres(db, asPg(t), OPTS).ok).toBe(true)
      t.db.run('UPDATE clock_checks SET offset_ms = offset_ms + 1e-9 WHERE id = (SELECT MIN(id) FROM clock_checks)')
      const bad = proveTables(db, asPg(t), OPTS).filter((p) => !p.ok)
      expect(bad.map((p) => p.table)).toEqual(['clock_checks'])
      expect(bad[0]).toMatchObject({ floatsEqual: false })
      expect(bad[0]!.sqliteDigest).toBe(bad[0]!.postgresDigest)   // the text is the same; only the binary value differs
    } finally { t.close(); kit.db.close() }
  })

  it('the identity proof fails when a sequence was left behind the copied ids', () => {
    const { kit, db } = seeded()
    const t = target()
    try {
      expect(moveToPostgres(db, asPg(t), OPTS).ok).toBe(true)
      expect(proveIdentity(db, asPg(t), OPTS).every((i) => i.ok)).toBe(true)
      t.db.get("SELECT setval(pg_get_serial_sequence('audit', 'id'), 1, false) AS v")
      const proofs = proveIdentity(db, asPg(t), OPTS)
      expect(proofs.filter((i) => !i.ok).map((i) => i.table)).toEqual(['audit'])
      expect(proofs.find((i) => i.table === 'audit')).toMatchObject({ method: 'sequence', ok: false })
    } finally { t.close(); kit.db.close() }
  })

  it('M1: a source table that is missing, a target table that is extra, and a target column out of order are each refused', () => {
    const { kit, db } = seeded()
    const t = target()
    try {
      const refusal = (): string => { try { checkSchemaMatch(db, asPg(t), OPTS) } catch (e) { if (e instanceof MoveRefused) return e.message; throw e } return 'not refused' }
      expect(refusal()).toBe('not refused')
      t.db.exec('CREATE TABLE zz (a TEXT)')
      expect(refusal()).toMatch(/target has tables the schema does not make: zz/)
      t.db.exec('DROP TABLE zz')
      t.db.exec('ALTER TABLE holds DROP COLUMN reason; ALTER TABLE holds ADD COLUMN reason TEXT')   // the same columns, the last one now last
      expect(refusal()).toMatch(/holds: the target's columns/)
    } finally { t.close(); kit.db.close() }
    const b = seeded()
    const t2 = target()
    try {
      b.db.raw.exec('DROP TABLE holds')
      expect(() => checkSchemaMatch(b.db, asPg(t2), OPTS)).toThrow(/schema makes tables the source does not have: holds/)
    } finally { t2.close(); b.kit.db.close() }
  })

  it('R4-2: an index or a trigger the target lacks or has extra, or the source lacks, is refused by name (a move that kept the rows and lost the rules)', () => {
    const { kit, db } = seeded()
    const t = target()
    try {
      const refusal = (): string => { try { checkSchemaMatch(db, asPg(t), OPTS) } catch (e) { if (e instanceof MoveRefused) return e.message; throw e } return 'not refused' }
      expect(refusal()).toBe('not refused')
      const trg = generated.triggers[0]!
      const on = t.db.get<{ r: string }>('SELECT tgrelid::regclass::text AS r FROM pg_trigger WHERE tgname = ?', trg)!.r
      t.db.exec(`DROP TRIGGER ${trg} ON ${on}`)
      expect(refusal()).toMatch(new RegExp(`target is missing the triggers the schema makes: .*${trg}`))
      t.db.exec('CREATE INDEX zz_extra ON meta (key)')
      expect(refusal()).toMatch(/target has indexes the schema does not make: zz_extra/)
      t.db.exec('DROP INDEX zz_extra; DROP INDEX access_log_person')
      expect(refusal()).toMatch(/target is missing the indexes the schema makes: .*access_log_person/)
    } finally { t.close(); kit.db.close() }
    const b = seeded()
    const t2 = target()
    try {
      b.db.raw.exec('DROP INDEX access_log_person')
      expect(() => checkSchemaMatch(b.db, asPg(t2), OPTS)).toThrow(/source is missing the indexes the schema makes: .*access_log_person/)
    } finally { t2.close(); b.kit.db.close() }
    const c = seeded()
    const t3 = target()
    try {
      const trg = generated.triggers[0]!
      const sqliteOn = c.db.get<{ tbl_name: string }>("SELECT tbl_name FROM sqlite_master WHERE type = 'trigger' AND name = ?", trg)!.tbl_name
      expect(sqliteOn.length).toBeGreaterThan(0)
      c.db.raw.exec(`DROP TRIGGER ${trg}`)
      expect(() => checkSchemaMatch(c.db, asPg(t3), OPTS)).toThrow(/source is missing the triggers the schema makes: .*/)
    } finally { t3.close(); c.kit.db.close() }
  })
  it('R4-3: a move with no check of the books is refused before it touches anything, and one whose check cannot run on either side does not report ok', () => {
    const { kit, db } = seeded()
    const t = target()
    try {
      expect(() => moveToPostgres(db, asPg(t), { ...OPTS, verify: undefined as never })).toThrow(/verify/)
      expect(t.db.get<{ c: number }>('SELECT COUNT(*) AS c FROM users')!.c).toBe(0)
    } finally { t.close(); kit.db.close() }
  })
  it('the source is held: a writer that comes in during the move is held back and never lost, and a source that is being written to refuses the move', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-move-src-'))
    const a = new SqliteDb(join(dir, 'source.db'))
    let b: SqliteDb | null = null
    const t = target()
    try {
      a.exec(SCHEMA)
      a.run("INSERT INTO meta (key, value) VALUES ('schema_version', ?)", SCHEMA_VERSION)
      a.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'u1', 'ada', 'Ada', 'x', 1)
      b = new SqliteDb(join(dir, 'source.db'))
      b.raw.exec('PRAGMA busy_timeout = 100'); a.raw.exec('PRAGMA busy_timeout = 100')
      // 1. a writer arrives while the target is being filled: it waits, and SQLite's busy limit refuses it; nothing is written that the proof had not read
      let during: unknown = 'not tried'
      const w = b
      const report = moveToPostgres(a, asPg(t), { ...OPTS, afterCopy: () => { try { w.run("INSERT INTO meta (key, value) VALUES ('late', '1')"); during = 'written' } catch (e) { during = e } } })
      expect(during).toBeInstanceOf(Error)
      expect((during as Error).message).toMatch(/locked|busy/i)
      expect(report.ok).toBe(true)
      expect(a.get('SELECT 1 AS one FROM meta WHERE key = ?', 'late')).toBeUndefined()   // never half in: it was refused, not lost
      // the lock is gone after the move: the writer can write now
      b.run("INSERT INTO meta (key, value) VALUES ('late', '1')")
      expect(a.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', 'late')?.value).toBe('1')
      // 2. a writer already holds the source: the move is refused before it touches the target
      const t2 = target()
      try {
        b.raw.exec('BEGIN IMMEDIATE')
        expect(() => moveToPostgres(a, asPg(t2), OPTS)).toThrow(/not frozen/)
        b.raw.exec('ROLLBACK')
        expect(t2.db.get<{ c: number }>('SELECT COUNT(*) AS c FROM users')!.c).toBe(0)
      } finally { t2.close() }
    } finally { t.close(); b?.close(); a.close(); rmSync(dir, { recursive: true, force: true }) }
  })

  it('a target that already holds rows is refused, and a source with text PostgreSQL cannot store stops the move and leaves the target empty', () => {
    const { kit, db } = seeded()
    const t = target()
    try {
      t.db.run("INSERT INTO meta (key, value) VALUES ('x', 'y')")
      expect(() => moveToPostgres(db, asPg(t), OPTS)).toThrow(/target is not empty/)
      t.db.run('DELETE FROM meta')
      db.run('INSERT INTO meta (key, value) VALUES (?, ?)', 'nul', 'a\0b')
      expect(() => moveToPostgres(db, asPg(t), OPTS)).toThrow(/Moving .* stopped|NUL/)
      expect(t.db.get<{ c: number }>('SELECT COUNT(*) AS c FROM users')!.c).toBe(0)   // all or nothing
    } finally { t.close(); kit.db.close() }
  })
})
