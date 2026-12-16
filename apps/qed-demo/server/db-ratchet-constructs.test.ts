/**
 * Ratchet (a): every SQLite-only construct outside the shared subset, by file and kind (R17, ADR-4 decision 6). No lane can
 * make the job of moving to PostgreSQL bigger while it waits: a new one fails here with its line. Fixing one asks for the
 * baseline (server/db-ratchet/constructs.txt) to shrink. How and what it scans: server/db-ratchet-scan.ts.
 */
import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { APP, CONSTRUCTS, ratchet, scanConstructs, sqlLike } from './db-ratchet-scan.ts'

describe('the SQLite-only constructs ratchet', () => {
  const scan = scanConstructs()
  it('the scanner read every file to its end', () => { expect(scan.unlexable).toEqual([]) })
  it('no construct outside the shared subset is new, and none was fixed without the baseline shrinking', () => {
    expect(ratchet('constructs', scan.entries)).toEqual([])
  })
  it('the scanner finds each kind it names, except the few the code does not use today (a first use would fail the ratchet)', () => {
    const kinds = new Set([...scan.entries.keys()].map((k) => k.split('\t')[1]))
    const notUsedToday = ['insert-or-replace', 'last-insert-rowid', 'without-rowid']   // insert-or-replace: the codemod turned every site into ON CONFLICT DO UPDATE
    expect(CONSTRUCTS.map((c) => c.kind).filter((k) => !kinds.has(k)).sort()).toEqual(notUsedToday)
    for (const k of ['mixed-case-alias', 'mixed-case-identifier', 'scalar-min-max', 'sqlite-function', 'json-other', 'is-null-safe']) expect(kinds.has(k), k).toBe(true)
  })
  it('matching ignores case inside SQL, and the SQL of a .sql file is counted whole: instr( and substr( in schema.sql are seen', () => {
    expect(scan.entries.get('server/schema.sql\tsqlite-function')?.count).toBeGreaterThan(0)
  })
  it('server/core.ts is counted for constructs (it is exempt from the openers ratchet only)', () => {
    expect(scan.entries.get('server/core.ts\tpragma')?.count).toBeGreaterThan(0)
  })
  it('lowercase SQL and the fragments a statement is built from are read as SQL; an alias that is not all lower case is flagged', () => {
    expect(sqlLike(['select a from t where handle li', 'ke ?'].join(''))).toBe(true)   // written in two parts so that the codemod does not turn this fixture into the portable form
    expect(sqlLike(['handle LI', 'KE ?'].join(''))).toBe(true)
    expect(sqlLike('the person likes the list of cards')).toBe(false)
    const rel = relative(APP, join(mkdtempSync(join(tmpdir(), 'qed-aliases-')), 'a.ts'))
    mkdirSync(dirname(join(APP, rel)), { recursive: true })
    writeFileSync(join(APP, rel), "export const q = ['SELECT a AS Total, b AS N, c AS ok, d AS escalatedAt FROM t', 'handle LIKE ?', \"select x from y where z like 'a%'\"]\n")
    try {
      const e = scanConstructs([rel]).entries
      expect(e.get(`${rel}\tmixed-case-alias`)?.count).toBe(3)
      expect(e.get(`${rel}\tlike`)?.count).toBe(2)
    } finally { rmSync(dirname(join(APP, rel)), { recursive: true, force: true }) }
  })
  it('the null-safe IS is caught between two expressions, and IS NULL, IS NOT NULL and IS NOT DISTINCT FROM (portable) are not', () => {
    const rel = relative(APP, join(mkdtempSync(join(tmpdir(), 'qed-isnull-')), 'a.ts'))
    mkdirSync(dirname(join(APP, rel)), { recursive: true })
    const IS = 'I' + 'S'   // spelled in parts so that this file's own text is not scanned as three new null-safe comparisons
    writeFileSync(join(APP, rel), `export const q = ['SELECT 1 FROM t WHERE x ${IS} NOT NULL AND y ${IS} NULL AND z ${IS} TRUE AND w ${IS} NOT DISTINCT FROM v AND u ${IS} DISTINCT FROM v', 'SELECT 1 FROM t WHERE a ${IS} b', 'SELECT 1 FROM t WHERE a ${IS} NOT ?', "SELECT 1 FROM t WHERE a ${IS} NOT 'x'"]\n`)
    try {
      expect(scanConstructs([rel]).entries.get(`${rel}\tis-null-safe`)?.count).toBe(3)
    } finally { rmSync(dirname(join(APP, rel)), { recursive: true, force: true }) }
  })
  it('a mixed-case alias is a kind of its own: PostgreSQL would return escalatedat, and JavaScript would read undefined', () => {
    expect(scan.entries.get('server/notify.ts\tmixed-case-alias')?.count).toBeGreaterThanOrEqual(3)
  })
  it('it sees what it is meant to see', () => {
    const { entries } = scan
    expect(entries.get('server/sealed.ts\tvacuum')?.count).toBeGreaterThan(0)
    expect(entries.get('server/schema.sql\traise')?.count).toBeGreaterThan(20)
    expect(entries.get('server/schema.sql\tstrict-table')?.count).toBeGreaterThan(100)
  })
})
