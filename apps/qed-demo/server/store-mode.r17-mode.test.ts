/**
 * R17 MODE lane, R3-1 (ADR-1 decision 6, the unsigned half of amendment A4): a store knows its mode for life. One row in the database's key-value table,
 * written once: a fresh database takes the mode of the configuration that first starts it; one that is not empty and has no row is paper; one with the row
 * must be started by the configuration that equals it. The row is not signed until stage 2.
 */
import { readdirSync, readFileSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { openDb, type Db } from './core.ts'
import { seedRegistry } from './registry.ts'
import { declareDeployment } from './deployment.ts'
import { DEFAULT_OPENING, openHousehold } from './household.ts'
import { bindStoreMode, checkStoreMode, FRESH_META_KEYS, FRESH_TABLES, MODES, storeMode, type MoneyMode } from './mode.ts'
import { onSqlite } from './db-engine.ts'
import { onPostgres } from './pg-sql.fixtures.ts'

const KEY = 'money_mode'
const row = (db: Db): string | undefined => db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', KEY)?.value
const withHousehold = (db: Db): void => { seedRegistry(db); db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_s', 's', 'S', 'x', 1_700_000_000_000); openHousehold(db, 'usr_s', DEFAULT_OPENING, {}, 1_700_000_000_000) }
const quiet = (): void => undefined

describe('a fresh database takes the mode of the configuration that first starts it', () => {
  for (const m of MODES) it(`${m}`, () => {
    const db = openDb(':memory:')
    expect(row(db)).toBeUndefined()
    expect(bindStoreMode(db, m)).toBe(m)
    expect(row(db)).toBe(m)
    expect(storeMode(db)).toBe(m)
  })
  it('a database whose only content is people from paper is NOT fresh: sandbox and live refuse it', () => {
    for (const m of ['sandbox', 'live'] as MoneyMode[]) {
      const db = openDb(':memory:')
      db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_a', 'a', 'A', 'x', 1)
      expect(() => bindStoreMode(db, m), m).toThrow(/Configuration: .*paper.*users|Configuration: .*users.*paper/)
      expect(row(db)).toBeUndefined()
    }
    const db = openDb(':memory:')
    db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_a', 'a', 'A', 'x', 1)
    expect(bindStoreMode(db, 'paper')).toBe('paper')
  })
  it('the static reference data the schema fills is allowed: every name in the closed list has a reason, and a start seeds it before it binds', () => {
    expect(Object.keys(FRESH_TABLES).sort()).toEqual(['assets', 'instruments', 'meta', 'terms'])
    for (const why of Object.values(FRESH_TABLES)) expect(why.length).toBeGreaterThan(20)
    const db = openDb(':memory:'); seedRegistry(db)
    expect(bindStoreMode(db, 'sandbox')).toBe('sandbox')
  })
})

/** One plausible row for a table, built from its own schema: every column without a default gets a value its CHECK accepts (the first of an IN list, a number, a text). */
// R17 PG5: on PostgreSQL the table's text and columns are read from the same schema on SQLite (PostgreSQL's catalogue view has no
// CREATE text), and the foreign keys are lifted for the one insert with ALTER TABLE ... DISABLE TRIGGER ALL (the test server's owner)
let twin: Db | null = null
function oneRow(db: Db, t: string): void {
  const pg = onPostgres(db)
  const lite = pg ? (twin ??= onSqlite(() => openDb(':memory:'))) : db
  if (!pg) db.run('PRAGMA foreign_keys = OFF')
  const sql = lite.get<{ sql: string }>('SELECT sql FROM sqlite_master WHERE name = ?', t)!.sql
  const cols = lite.all<{ name: string; type: string; dflt_value: string | null; pk: number }>(`PRAGMA table_info("${t}")`)
  const single = cols.filter((c) => c.pk).length === 1
  const need = cols.filter((c) => c.dflt_value === null && !(single && c.pk && /^INTEGER$/i.test(c.type)))
  const pick = (c: { name: string; type: string }): unknown => {
    const inList = new RegExp(`\\b${c.name}\\s+IN\\s*\\(\\s*'([^']*)'`).exec(sql)
    if (inList) return inList[1]
    if (/BLOB/i.test(c.type)) return new Uint8Array([1])
    if (/INT|REAL|NUM/i.test(c.type)) return 1
    if (/_text$/.test(c.name)) return '1'
    if (/json/i.test(c.name)) return '{}'
    return c.name
  }
  if (pg) db.exec(`ALTER TABLE "${t}" DISABLE TRIGGER ALL`)
  try {
    if (need.length) db.run(`INSERT INTO "${t}" (${need.map((c) => `"${c.name}"`).join(',')}) VALUES (${need.map(() => '?').join(',')})`, ...need.map(pick) as never[])
    else db.run(`INSERT INTO "${t}" DEFAULT VALUES`)
  } finally { if (pg) db.exec(`ALTER TABLE "${t}" ENABLE TRIGGER ALL`) }
}
describe('fresh means EVERY table is empty but the closed list (generated from the schema)', () => {
  const tables = openDb(':memory:').all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND LOWER(name) NOT LIKE LOWER('sqlite_%') ORDER BY name").map((t) => t.name).filter((t) => !(t in FRESH_TABLES))
  it('the schema has tables outside the list, so a new table is "must be empty" by default', () => { expect(tables.length).toBeGreaterThan(90) })
  for (const t of tables) it(`one row in ${t} makes the database not fresh: sandbox and live refuse it, paper may bind`, () => {
    const db = openDb(':memory:')
    oneRow(db, t)
    expect(db.get(`SELECT 1 FROM "${t}" LIMIT 1`), `a row could be made in ${t}`).toBeTruthy()
    for (const m of ['sandbox', 'live'] as MoneyMode[]) expect(() => bindStoreMode(db, m), `${t} as ${m}`).toThrow(new RegExp(`Configuration: .*${t}`))
    expect(row(db)).toBeUndefined()
    expect(bindStoreMode(db, 'paper')).toBe('paper')
  })
})

describe('meta may hold only the schema, deployment and mode keys in a fresh store (R5-3)', () => {
  const put = (db: Db, key: string): void => { db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING', key, '{}') }
  it('the named keys are allowed: the schema version, a process\'s deployment record, the mode', () => {
    const db = openDb(':memory:')
    for (const k of ['deployment.api', 'deployment.engine']) put(db, k)
    expect(bindStoreMode(db, 'sandbox')).toBe('sandbox')
    expect(Object.keys(FRESH_META_KEYS).sort()).toEqual(['deployment.', 'money_mode', 'schema_version', 'stamp'])
  })
  for (const key of ['vault.workspace:usr_1', 'vault.caps-raise:usr_1:n', 'vault.recovery-request:r1', 'earn.chain.key:ws:k', 'us.guard:xus:SPY', 'rail.device:d1', 'rail-signers:ws', 'left.ws:1', 'anything-else']) {
    it(`a meta key "${key}" makes the store not fresh: sandbox and live refuse it, paper binds`, () => {
      for (const m of ['sandbox', 'live'] as MoneyMode[]) { const db = openDb(':memory:'); put(db, key); expect(() => bindStoreMode(db, m), `${key} as ${m}`).toThrow(/Configuration: .*meta/); expect(row(db)).toBeUndefined() }
      const db = openDb(':memory:'); put(db, key); expect(bindStoreMode(db, 'paper')).toBe('paper')
    })
  }
  it('a table created outside the schema is invisible to a test generated from it, so none may be: only migrations create tables', () => {
    const dir = import.meta.dirname
    const makers = readdirSync(dir).filter((f) => f.endsWith('.ts') && !/\.test\.ts$/.test(f)).filter((f) => /CREATE TABLE/i.test(readFileSync(join(dir, f), 'utf8')))
    // migrate-v6 rebuilds tables the schema already has (and schema-fixture builds an old schema for a test); core.ts holds the schema itself; pg-schema.ts and pg-codemod.ts translate schema text for PostgreSQL and create nothing
    // db-kit.ts is the test kit: its tables are the kit's own copy of the seed rows (schema qed_kit_seed), made in a test server's template, never in a store (R17 PG5)
    expect(makers.filter((f) => !['migrate-v6.ts', 'schema-fixture.ts', 'core.ts', 'pg-schema.ts', 'pg-codemod.ts', 'store-mode-file.ts' /* the wallet service's own meta table, in ITS file */, 'db-kit.ts'].includes(f))).toEqual([])
  })
})

describe('a database that is not empty and has no row is paper', () => {
  it('a paper start writes paper', () => { const db = openDb(':memory:'); withHousehold(db); expect(bindStoreMode(db, 'paper')).toBe('paper'); expect(row(db)).toBe('paper') })
  for (const m of ['sandbox', 'live'] as MoneyMode[]) it(`a ${m} start is refused, naming both`, () => {
    const db = openDb(':memory:'); withHousehold(db)
    expect(() => bindStoreMode(db, m)).toThrow(new RegExp(`^Configuration: .*paper.*${m}|^Configuration: .*${m}.*paper`))
    expect(row(db)).toBeUndefined()
  })
  it('a ledger entry alone also makes it non-empty', () => {
    const db = openDb(':memory:'); withHousehold(db)
    db.run('UPDATE users SET profile_json = ?', '{}') // no household any more, but the opening entry stays
    expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM entries')!.n).toBeGreaterThan(0)
    expect(() => bindStoreMode(db, 'sandbox')).toThrow(/paper/)
  })
})

describe('a database with the row: the configuration must equal it', () => {
  for (const [was, now] of [['paper', 'sandbox'], ['sandbox', 'paper'], ['sandbox', 'live'], ['live', 'sandbox'], ['paper', 'live'], ['live', 'paper']] as [MoneyMode, MoneyMode][]) {
    it(`${was} to ${now}: refused, naming both; the row is unchanged`, () => {
      const db = openDb(':memory:'); bindStoreMode(db, was)
      expect(() => bindStoreMode(db, now)).toThrow(new RegExp(`${was}.*${now}|${now}.*${was}`))
      expect(row(db)).toBe(was)
      expect(bindStoreMode(db, was)).toBe(was) // the same mode starts again
    })
  }
  it('a full stop and a restart in another mode is refused (a file database, closed and reopened)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-store-mode-')); try {
      for (const [was, now] of [['paper', 'sandbox'], ['sandbox', 'paper'], ['sandbox', 'live']] as [MoneyMode, MoneyMode][]) {
        const path = join(dir, `${was}-${now}.db`)
        const a = openDb(path); declareDeployment(a, 'api', {}, quiet, was); a.close()
        const b = openDb(path)
        expect(() => declareDeployment(b, 'api', {}, quiet, now), `${was} to ${now}`).toThrow(/Configuration: .*money mode/)
        expect(() => declareDeployment(b, 'engine', {}, quiet, now)).toThrow(/Configuration: /)
        expect(row(b)).toBe(was); b.close()
      }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  it('an old database with a household started as sandbox is refused through declareDeployment', () => {
    const db = openDb(':memory:'); withHousehold(db)
    expect(() => declareDeployment(db, 'api', {}, quiet, 'sandbox')).toThrow(/Configuration: .*paper.*sandbox|Configuration: .*sandbox.*paper/)
    expect(() => declareDeployment(db, 'api', {}, quiet, 'paper')).not.toThrow()
    expect(row(db)).toBe('paper')
  })
})

describe('nothing ever updates the row', () => {
  it('no source file in server, scripts, chain or shared (recursively) mentions the row except mode.ts, and mode.ts only inserts', () => {
    const root = join(import.meta.dirname, '..')
    const walk = (d: string, out: string[] = []): string[] => { for (const n of readdirSync(d)) { if (['node_modules', 'dist', 'out', 'cache', 'broadcast', 'artifacts'].includes(n) || n.startsWith('.')) continue; const p = join(d, n); if (statSync(p).isDirectory()) walk(p, out); else if (/\.(ts|tsx|mjs|js|sh|sql)$/.test(n) && !/\.(test|spec)\./.test(n)) out.push(p); } return out }
    const writers = ['server', 'scripts', 'chain', 'shared'].flatMap((d) => walk(join(root, d))).filter((f) => /\bmoney_mode\b/.test(readFileSync(f, 'utf8'))).map((f) => f.slice(root.length + 1))
    expect(writers).toEqual(['server/mode.ts'])
    const text = readFileSync(join(root, 'server/mode.ts'), 'utf8')
    expect(text).not.toMatch(/UPDATE\s+meta|DELETE\s+FROM\s+meta|DO UPDATE/i)
    expect(text).toMatch(/INSERT INTO meta[^\n]*money_mode[^\n]*DO NOTHING/)
  })
  it('a second configuration cannot replace it, and a read-only check never writes', () => {
    const db = openDb(':memory:'); bindStoreMode(db, 'sandbox')
    for (const m of MODES) { try { bindStoreMode(db, m) } catch { /* refused */ } }
    expect(row(db)).toBe('sandbox')
    const fresh = openDb(':memory:'); checkStoreMode(fresh, 'live'); expect(row(fresh)).toBeUndefined()
    expect(() => checkStoreMode(db, 'paper')).toThrow(/sandbox/)
  })
})

describe('the mode is read through one function, cached per open database, never from the environment', () => {
  it('storeMode answers the row, or paper for a store with none; QED_MONEY_MODE in process.env is ignored', () => {
    const db = openDb(':memory:')
    process.env.QED_MONEY_MODE = 'live'
    try { expect(storeMode(db)).toBe('paper'); bindStoreMode(db, 'sandbox'); expect(storeMode(db)).toBe('sandbox') } finally { delete process.env.QED_MONEY_MODE }
  })
})
afterAll(() => undefined)
