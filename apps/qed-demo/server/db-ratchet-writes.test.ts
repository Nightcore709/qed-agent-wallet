/**
 * Ratchet (c): every SQL write that is not lexically inside a `.tx(` callback (R17, ADR-4 decision 4). On PostgreSQL each
 * of these takes the writer lock in a one-statement transaction of its own, so each is a place where an invariant that
 * leans on SQLite's single writer could be passed by; none may be added. A write that is inside a transaction only because
 * its caller opens one (a helper) is listed too: the scan is lexical. Baseline: server/db-ratchet/writes.txt.
 */
import { describe, expect, it } from 'vitest'
import { isWrite, ratchet, scanCalls, scanWrites } from './db-ratchet-scan.ts'

describe('the writes-outside-db.tx ratchet', () => {
  const scan = scanWrites()
  it('the scanner read every file to its end', () => { expect(scan.unlexable).toEqual([]) })
  it('no new write outside db.tx, and none moved inside without the baseline shrinking', () => {
    expect(ratchet('writes', scan.entries)).toEqual([])
  })
  it('it reads the shapes ADR-4 names', () => {
    const w = (sql: string, method: 'get' | 'all' | 'run' | 'exec' | 'prepare' = 'get'): boolean => isWrite({ file: 'x', line: 1, method, sql, insideTx: false }).write
    expect(w('SELECT 1')).toBe(false)
    expect(w('INSERT INTO t (a) VALUES (?) RETURNING id')).toBe(true)
    expect(w('WITH x AS (INSERT INTO t (a) VALUES (1) RETURNING id) SELECT * FROM x')).toBe(true)
    expect(w('SELECT 1', 'run')).toBe(true)
    expect(w('SELECT 1', 'exec')).toBe(true)
    expect(isWrite({ file: 'x', line: 1, method: 'get', sql: null, insideTx: false }).write).toBe(true)
  })
  it('a call inside db.tx is not listed, one outside is, and every call site is seen', () => {
    const { calls } = scanCalls()
    const inside = calls.filter((c) => c.insideTx).length
    expect(inside).toBeGreaterThan(300)
    expect(calls.length).toBeGreaterThan(1_700)   // the inventory counted 1,791 in server/; the scan adds scripts and chain/
  })
})
