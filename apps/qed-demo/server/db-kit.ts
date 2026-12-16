/**
 * A fresh database for a test, on either engine (R17, ADR-4 decision 16, stage 1). On SQLite it is a new in-memory
 * database. On PostgreSQL it is a clone of a template database: the template is built once per schema text (and kept), and
 * a clone is one CREATE DATABASE ... TEMPLATE, which copies files and runs no schema.
 *
 * The schema is given once per engine, because the schema is the one place where the two engines' text differs
 * (decision 6). Everything a test then does goes through the port with one SQL text.
 *
 * PostgreSQL is used only when a test server is configured:
 *   QED_TEST_POSTGRES                 postgres://user@127.0.0.1:14920/postgres   (the maintenance database to create from)
 *   QED_TEST_POSTGRES_PASSWORD_FILE   a file holding that user's password (or QED_TEST_POSTGRES_PASSWORD)
 * Without it, tests that need PostgreSQL are SKIPPED and say so (POSTGRES_SKIPPED). The kit creates and drops databases,
 * so it refuses any server that is not on this computer.
 *
 * Running the whole unit suite on PostgreSQL is stage 2: this kit does not build the application's schema.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { SqliteDb } from './core.ts'
import { READ_ROLE, READ_ROLE_SQL, type PgLimits } from './db-limits.ts'
import type { Db } from './db-port.ts'
import { openPg, type PgConnect, PgDb } from './pg-db.ts'

export type Engine = 'sqlite' | 'postgres'
export interface TestSchema { sqlite: string; postgres: string }
export interface FreshDb { engine: Engine; db: Db; close(): void }

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

/** The configured test server, or null. Throws when it is configured wrongly: a wrong setting must not look like "no server". */
export function testPostgres(env: NodeJS.ProcessEnv = process.env): PgConnect | null {
  const url = env.QED_TEST_POSTGRES
  if (!url) return null
  const u = new URL(url)
  if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') throw new Error('QED_TEST_POSTGRES must be a postgres:// address.')
  if (!LOOPBACK.has(u.hostname)) throw new Error(`QED_TEST_POSTGRES names ${u.hostname}: the test kit creates and drops databases and only ever uses a server on this computer (127.0.0.1).`)
  if (u.password) throw new Error('QED_TEST_POSTGRES must not carry a password: name a file in QED_TEST_POSTGRES_PASSWORD_FILE.')
  const password = env.QED_TEST_POSTGRES_PASSWORD_FILE ? readFileSync(env.QED_TEST_POSTGRES_PASSWORD_FILE, 'utf8').trim() : env.QED_TEST_POSTGRES_PASSWORD ?? ''
  return { host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port || 5432), user: decodeURIComponent(u.username), password, database: decodeURIComponent(u.pathname.slice(1)) || 'postgres', ssl: false, application: 'qed-test', read: { user: READ_ROLE, password } }
}

/** What a skipped PostgreSQL test says, in its name. */
export const POSTGRES_SKIPPED = 'SKIPPED: no PostgreSQL test server is configured (set QED_TEST_POSTGRES and QED_TEST_POSTGRES_PASSWORD_FILE; server/db-kit.ts)'
/** The engines a both-engine test runs on here, with the name each run is shown under. */
export function engines(env: NodeJS.ProcessEnv = process.env): { engine: Engine; name: string; skip: boolean }[] {
  const pg = testPostgres(env)
  return [{ engine: 'sqlite', name: 'SQLite', skip: false }, { engine: 'postgres', name: pg ? 'PostgreSQL' : `PostgreSQL ${POSTGRES_SKIPPED}`, skip: !pg }]
}

/** A short name for a schema text: FNV-1a, 64 bits. Not a security function: it only names a template database. */
function schemaName(text: string): string {
  let h = 0xcbf29ce484222325n
  for (const byte of Buffer.from(text, 'utf8')) { h ^= BigInt(byte); h = (h * 0x100000001b3n) & 0xffffffffffffffffn }
  return h.toString(16).padStart(16, '0')
}
let serial = 0
/**
 * This run's identity: process id, start time and a random part. A clone's name carries it, and only a run's own identity may
 * drop its clones (m10): a process id alone is reused by the system, and could name another run's live database.
 */
export const RUN_ID = `${process.pid}x${Date.now().toString(36)}x${Math.random().toString(36).slice(2, 8)}`
const unique = (): string => `${RUN_ID}_${++serial}`

let admin: PgDb | null = null
let roleReady = false
/** Makes the read role on the test server once per process: a login that can only SELECT (server/db-limits.ts READ_ROLE_SQL). It shares the test password. */
function ensureReadRole(target: PgConnect): void {
  if (roleReady) return
  const boot = openPg({ ...target, read: undefined })   // as the test user, which owns the server
  try {
    if (!boot.get('SELECT 1 AS one FROM pg_roles WHERE rolname = ?', READ_ROLE)) {
      try { boot.exec(`CREATE ROLE ${READ_ROLE} LOGIN PASSWORD '${target.read!.password.replaceAll("'", "''")}' NOSUPERUSER NOCREATEDB NOCREATEROLE`) }
      catch (e) { if (sqlstate(e) !== '42710' && sqlstate(e) !== '23505') throw e }   // another test file made it first
    }
  } finally { boot.close() }
  roleReady = true
}
function adminDb(target: PgConnect): PgDb {
  ensureReadRole(target)
  if (!admin || admin.state === 'closed') admin = openPg(target)
  return admin
}
/**
 * Drops the clones and half-built templates of THIS run that are still there (a test that threw before it closed its
 * database). A database whose name does not carry this run's identity is never touched, whoever it belonged to: a
 * killed run's leftovers are listed by `leftovers` for a person to drop.
 */
export function dropAbandoned(a: PgDb, runId: string = RUN_ID): number {
  let dropped = 0
  for (const { datname } of a.all<{ datname: string }>('SELECT datname FROM pg_database WHERE datname LIKE ? ESCAPE \'\\\' OR datname LIKE ? ESCAPE \'\\\' ORDER BY datname', `qed_kit_${runId}\\_%`, `qed_kit_build_${runId}\\_%`)) {
    try { a.maintenance(`DROP DATABASE IF EXISTS ${datname} WITH (FORCE)`); dropped++ } catch { /* already gone */ }
  }
  return dropped
}
/** Clones and builds on the server that belong to no live run of this process: for a person to look at, never dropped by the kit. */
export function leftovers(a: PgDb): string[] {
  return a.all<{ datname: string }>("SELECT datname FROM pg_database WHERE datname ~ '^qed_kit_(build_)?[0-9]' ORDER BY datname").map((r) => r.datname).filter((n) => !n.startsWith(`qed_kit_${RUN_ID}_`) && !n.startsWith(`qed_kit_build_${RUN_ID}_`))
}
const sqlstate = (e: unknown): string => (e as { sqlstate?: string } | null)?.sqlstate ?? ''
/**
 * Another process made the database first. PostgreSQL says 42P04 (duplicate_database) when the name was taken before this statement
 * looked, and 23505 on pg_database's name index when two statements for one name both passed that look: CREATE DATABASE and ALTER
 * DATABASE ... RENAME check the name first and take it later (R17 PG6: two engines started at the same moment on one store path,
 * server/engine-lock.test.ts; server/db-kit.test.ts holds that race open).
 */
const madeByAnother = (e: unknown): boolean => sqlstate(e) === '42P04' || (sqlstate(e) === '23505' && (e as { constraint?: string | null }).constraint === 'pg_database_datname_index')

/** The name of the template database for a schema text. */
export const templateName = (schema: string): string => `qed_kit_tpl_${schemaName(schema + READ_ROLE_SQL(READ_ROLE))}`
/** The template database for a schema, built if this server has none yet. Safe when several test files start at once. */
function template(target: PgConnect, schema: string): string {
  const a = adminDb(target)
  const name = templateName(schema)
  if (a.get('SELECT 1 one FROM pg_database WHERE datname = ?', name)) return name
  const build = `qed_kit_build_${unique()}`
  a.maintenance(`CREATE DATABASE ${build} TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C'`)
  try {
    const b = openPg({ ...target, database: build })
    try { b.exec(schema); b.exec(READ_ROLE_SQL(READ_ROLE)) } finally { b.close() }
    // no connections from here on: a template that something is connected to cannot be cloned
    a.maintenance(`ALTER DATABASE ${build} WITH ALLOW_CONNECTIONS false`)
    a.maintenance(`ALTER DATABASE ${build} RENAME TO ${name}`)
  } catch (e) {
    try { a.maintenance(`DROP DATABASE IF EXISTS ${build} WITH (FORCE)`) } catch { /* left for the next clean-up */ }
    if (!madeByAnother(e)) throw e   // another test file built the same template first
  }
  return name
}

/**
 * The clones this process holds, each with the scope it was made in: a test's id, or '' outside any test (a file's
 * beforeAll or top level). R17 PG5: the whole suite on PostgreSQL left every database a test never closed behind, and
 * filled the disk (11 Dec, 17:22 IST). The test setup (server/pg-test-cleanup.ts) drops a test's clones when the test
 * ends and the rest when its file ends, so a clone outlives neither.
 */
const live = new Map<string, { scope: string; drop(): void }>()
/** Handles opened on a store path's database (openPathDb), each with the scope it was opened in: closed when that scope ends. */
const handles = new Set<{ scope: string; close(): void }>()
let scope = ''
/** Sets the scope new clones belong to ('' for the file) and returns the one it replaces. */
export function kitScope(next: string): string { const was = scope; scope = next; return was }
/** Drops this process's clones made in the given scope, or every one of them when no scope is given, after closing that scope's handles. Returns how many clones. */
export function dropClones(which?: string): number {
  for (const h of [...handles]) if (which === undefined || h.scope === which) h.close()
  let n = 0
  for (const c of [...live.values()]) if (which === undefined || c.scope === which) { c.drop(); n++ }
  return n
}

/**
 * A store file under the engine switch (R17 PG5). openDb(path) on SQLite opens one file whoever opens it: the API and a test, the engine
 * after a restart, a command the test starts as a process of its own. Under QED_DB_ENGINE=postgres each path names one database of this
 * run, the same for every open in this process and in the processes it starts (QED_KIT_RUN, set by server/pg-test-cleanup.ts, names the
 * run they belong to). The first open makes it, from a clone a test is done with or from the template, and leaves an empty file at the
 * path, as SQLite would, so that the path exists; an open after that file was removed makes the database again, as SQLite would make a
 * new file. A folder that does not exist is made, as SqliteDb makes it. The database is dropped when the test file that made
 * it ends; one a started process made, by the run's closeKit.
 */
const pathRun = (): string => process.env.QED_KIT_RUN || RUN_ID
export const pathDbName = (path: string): string => `qed_kit_${pathRun()}_p${schemaName(path)}`
export function openPathDb(path: string, schema: TestSchema, limits: Partial<PgLimits> = {}): { db: PgDb; made: boolean; close(): void } {
  const target = testPostgres()
  if (!target) throw new Error(POSTGRES_SKIPPED)
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })   // as SqliteDb does: a new data folder is private
  ensureReadRole(target)
  // one name for one file, however the path reaches it (a symbolic link: /var against /private/var; another letter case on this disk)
  const name = pathDbName(join(realpathSync.native(dirname(path)), basename(path)))
  const a = adminDb(target)
  const there = !!a.get('SELECT 1 AS one FROM pg_database WHERE datname = ?', name)
  let made = false
  if (!there || !existsSync(path)) {
    if (there) { live.delete(name); dropByName(target, name) }   // its file was removed: so is the database it stood for
    made = makeNamed(target, template(target, schema.postgres), name, limits)
    if (!existsSync(path)) writeFileSync(path, '', { mode: 0o600 })
    if (made && pathRun() === RUN_ID) live.set(name, { scope: '', drop: () => { live.delete(name); dropByName(target, name) } })
  }
  const db = openPg({ ...target, database: name }, limits)
  const closeConnections = db.close.bind(db)
  const h = { scope, close: (): void => { handles.delete(h); closeConnections() } }
  handles.add(h)
  return { db, made, close: h.close }
}
/** A database named `name`, a clone of `from`: a clone a test is done with, renamed and put back as new, or a new one. False when another process made it first. */
function makeNamed(target: PgConnect, from: string, name: string, limits: Partial<PgLimits>): boolean {
  const a = adminDb(target)
  const free = pool.get(from)
  while (free?.length) {
    const old = free.pop()!
    try { a.maintenance(`ALTER DATABASE ${old} RENAME TO ${name}`) } catch (e) { dropByName(target, old); if (madeByAnother(e)) return false; continue }
    let d: PgDb | null = null
    try { d = openPg({ ...target, database: name }, limits); const c = d; c.tx(() => c.get(RESTORE)); if (printOf(d) === newPrint.get(from)) { d.close(); return true } } catch { /* dropped below */ }
    try { d?.close() } catch { /* closed */ }
    dropByName(target, name)
  }
  try { a.maintenance(`CREATE DATABASE ${name} TEMPLATE ${from}`) } catch (e) { if (madeByAnother(e)) return false; throw e }
  return true
}
/** How many clones this process holds now. */
export function liveClones(): number { return live.size }

/**
 * Reuse (R17 PG5). A clone is about 1,100 files: making and dropping one per kit (a property makes one in each of its
 * hundreds of runs) kept fseventsd at two cores and slowed every lane (measured: 180% with the run going, 0.3% with it
 * paused). A schema that ends with SEED_SQL keeps, in its template, a copy of the rows the schema itself writes and of its
 * sequences; a clone of it that a test is done with keeps its files, and the next freshDb of that schema in this process
 * gets it back as new: every table of `public` emptied, the copied rows put back, each sequence set back. The triggers do
 * not fire while that runs (session_replication_role = replica, set by the function alone, as the test server's owner). A
 * clone is used again only while the fingerprint of its catalogue (tables, columns, defaults, triggers and whether they are
 * enabled, constraints, indexes, functions, sequences, grants, schemas, database settings) equals that of a new clone of the
 * template; one a test changed (a trigger dropped, a table added) is dropped instead.
 */
export const SEED_SQL = `
CREATE SCHEMA qed_kit_seed;
CREATE TABLE qed_kit_seed.tables (name text PRIMARY KEY, cols text NOT NULL);
CREATE TABLE qed_kit_seed.sequences (name text PRIMARY KEY, last_value bigint NOT NULL, is_called boolean NOT NULL);
CREATE FUNCTION qed_kit_seed.snapshot() RETURNS integer LANGUAGE plpgsql AS $k$
DECLARE t record; has boolean; n integer := 0;
BEGIN
  FOR t IN SELECT c.relname, string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) AS cols FROM pg_class c
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' GROUP BY c.relname LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I)', t.relname) INTO has;
    IF has THEN
      EXECUTE format('CREATE TABLE qed_kit_seed.%I AS SELECT %s FROM public.%I', 'rows_' || t.relname, t.cols, t.relname);
      INSERT INTO qed_kit_seed.tables VALUES (t.relname, t.cols); n := n + 1;
    END IF;
  END LOOP;
  INSERT INTO qed_kit_seed.sequences SELECT format('%I.%I', schemaname, sequencename), COALESCE(last_value, start_value), last_value IS NOT NULL
    FROM pg_sequences WHERE schemaname = 'public';
  RETURN n;
END $k$;
CREATE FUNCTION qed_kit_seed.restore() RETURNS integer LANGUAGE plpgsql SET session_replication_role = replica AS $k$
DECLARE t record; n integer := 0;
BEGIN
  FOR t IN SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' LOOP
    EXECUTE format('DELETE FROM public.%I', t.relname);
  END LOOP;
  FOR t IN SELECT name, cols FROM qed_kit_seed.tables LOOP
    EXECUTE format('INSERT INTO public.%I (%s) OVERRIDING SYSTEM VALUE SELECT %s FROM qed_kit_seed.%I', t.name, t.cols, t.cols, 'rows_' || t.name);
    n := n + 1;
  END LOOP;
  FOR t IN SELECT name, last_value, is_called FROM qed_kit_seed.sequences LOOP PERFORM setval(t.name, t.last_value, t.is_called); END LOOP;
  RETURN n;
END $k$;
SELECT qed_kit_seed.snapshot() AS seeded;
`
/** Built from the schema's name: it is planned only against a template that has that schema (server/pg-corpus.ts plans the literals against the store's). */
const SEED_SCHEMA = 'qed_kit_seed'
const RESTORE = `SELECT ${SEED_SCHEMA}.restore() AS restored`
const FINGERPRINT = `SELECT md5(string_agg(x, ' | ' ORDER BY x)) AS fp FROM (
  SELECT 'c ' || c.relname || ' ' || c.relkind::text || ' ' || c.relrowsecurity::text || ' ' || COALESCE(c.relacl::text, '') FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace
  UNION ALL SELECT 'a ' || c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' ' || a.attnotnull::text || ' ' || a.attidentity::text || a.attgenerated::text || ' ' || COALESCE(pg_get_expr(d.adbin, d.adrelid), '')
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE c.relnamespace = 'public'::regnamespace AND a.attnum > 0 AND NOT a.attisdropped
  UNION ALL SELECT 't ' || g.tgname || ' ' || g.tgenabled::text || ' ' || pg_get_triggerdef(g.oid) FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid WHERE c.relnamespace = 'public'::regnamespace AND NOT g.tgisinternal
  UNION ALL SELECT 'k ' || k.conname || ' ' || pg_get_constraintdef(k.oid) FROM pg_constraint k WHERE k.connamespace = 'public'::regnamespace
  UNION ALL SELECT 'f ' || p.proname || ' ' || md5(p.prosrc) || ' ' || COALESCE(p.proconfig::text, '') FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace, to_regnamespace('qed_kit_seed'))
  UNION ALL SELECT 'i ' || pg_get_indexdef(x.indexrelid) FROM pg_index x JOIN pg_class c ON c.oid = x.indrelid WHERE c.relnamespace = 'public'::regnamespace
  UNION ALL SELECT 's ' || q.seqrelid::regclass::text || ' ' || q.seqstart || ' ' || q.seqincrement || ' ' || q.seqmax || ' ' || q.seqmin || ' ' || q.seqcycle::text FROM pg_sequence q JOIN pg_class c ON c.oid = q.seqrelid WHERE c.relnamespace = 'public'::regnamespace
  UNION ALL SELECT 'n ' || nspname FROM pg_namespace WHERE left(nspname, 3) <> 'pg_' AND nspname <> 'information_schema'
  UNION ALL SELECT 'g ' || COALESCE(s.setconfig::text, '') FROM pg_db_role_setting s WHERE s.setdatabase = (SELECT oid FROM pg_database WHERE datname = current_database())
) f(x)`
/** Clones put back for reuse, by template: no connection is open to any of them. */
const pool = new Map<string, string[]>()
/** The catalogue fingerprint of a new clone of each template whose clones are reused. */
const newPrint = new Map<string, string>()
const printOf = (db: PgDb): string => db.tx(() => db.get<{ fp: string }>(FINGERPRINT)!.fp)
/** Drops the clones put back for reuse. Returns how many. */
export function drainPool(): number {
  const target = testPostgres()
  let n = 0
  for (const names of pool.values()) for (const name of names.splice(0)) { if (target) dropByName(target, name); n++ }
  return n
}
/** How many clones wait for reuse. */
export function pooledClones(): number { let n = 0; for (const names of pool.values()) n += names.length; return n }
function dropByName(target: PgConnect, name: string): void {
  try { adminDb(target).maintenance(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`) } catch { /* a leftover of this run: closeKit drops it */ }
}
/** A clone of `from` that a test is done with, put back as new; null when none waits or none passes the fingerprint. */
function reused(target: PgConnect, from: string, limits: Partial<PgLimits>): { name: string; db: PgDb } | null {
  const free = pool.get(from)
  while (free?.length) {
    const name = free.pop()!
    let db: PgDb | null = null
    try {
      const c = db = openPg({ ...target, database: name }, limits)
      c.tx(() => c.get(RESTORE))
      if (printOf(db) === newPrint.get(from)) return { name, db }
    } catch { /* not usable: dropped below */ }
    try { db?.close() } catch { /* closed */ }
    dropByName(target, name)
  }
  return null
}

/**
 * A fresh database with the given schema. Close it when the test is done: on PostgreSQL that drops the clone, or, with
 * `reuse` and a schema that ends with SEED_SQL, keeps it for the next freshDb of that schema in this process (see SEED_SQL).
 */
export function freshDb(engine: Engine, schema: TestSchema, limits: Partial<PgLimits> = {}, opts: { reuse?: boolean } = {}): FreshDb {
  if (engine === 'sqlite') {
    const db = new SqliteDb(':memory:')
    db.exec(schema.sqlite)
    return { engine, db, close: () => db.close() }
  }
  const target = testPostgres()
  if (!target) throw new Error(POSTGRES_SKIPPED)
  ensureReadRole(target)
  const from = template(target, schema.postgres)
  let got = opts.reuse ? reused(target, from, limits) : null
  if (!got) {
    const name = `qed_kit_${unique()}`
    adminDb(target).maintenance(`CREATE DATABASE ${name} TEMPLATE ${from}`)
    let db: PgDb
    try { db = openPg({ ...target, database: name }, limits) } catch (e) { dropByName(target, name); throw e }   // a clone nobody can reach is not kept
    if (opts.reuse && !newPrint.has(from)) {
      try { newPrint.set(from, printOf(db)) } catch (e) { db.close(); dropByName(target, name); throw e }
    }
    got = { name, db }
  }
  const { name, db } = got
  // the handle's own close, taken before a caller wraps db.close (server/db-engine.ts does): the connections end before the drop, or their worker
  // would reconnect to a database that is gone
  const closeConnections = db.close.bind(db)
  let gone = false
  const close = (): void => {
    if (gone) return
    gone = true
    live.delete(name)
    closeConnections()
    if (opts.reuse && newPrint.has(from)) { const free = pool.get(from) ?? []; free.push(name); pool.set(from, free) }
    else dropByName(target, name)
  }
  live.set(name, { scope, drop: close })
  return { engine, db, close }
}

/** A PgDb on the test server's own maintenance database, for a test that needs a second session. The caller closes it. */
export function openTestPostgres(database: string, limits: Partial<PgLimits> = {}): PgDb {
  const target = testPostgres()
  if (!target) throw new Error(POSTGRES_SKIPPED)
  ensureReadRole(target)
  return openPg({ ...target, database }, limits)
}

/** Closes the kit's own connection. Call it once, after a test file's last database is closed. */
export function closeKit(): void {
  if (admin && admin.state !== 'closed') { drainPool(); dropAbandoned(admin) }
  for (const names of pool.values()) names.length = 0   // whatever drainPool could not reach, dropAbandoned did
  admin?.close(); admin = null
}
