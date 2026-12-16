/**
 * What the independent review of stage 1 found (10 Dec, M1 to M6 and m1 to m10), pinned without a server: the pure halves.
 * The ones that need a server are in server/pg-engine-review.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { DbEngineFault, DbStatementError, DbUnreachable, DbValueRefused } from './db-errors.ts'
import { checkServerVersion, ENGINE_LOCK, expectedSettings, startupOptions, PG_LIMITS, waitLimitMs, WRITER_LOCK } from './db-limits.ts'
import { classifyStatement, splitStatements, tokenize, writeCheck } from './db-sql.ts'
import { encodeParam, OID } from './db-values.ts'
import { abandonRequest, claimCommit, GATE, openGate, SLOT } from './pg-wire.ts'
import { assertPlaintextIsLocal } from './pg-db.ts'

const refusal = (fn: () => unknown): string => { try { fn() } catch (e) { return (e as { reason?: string }).reason ?? String(e) } return 'not refused' }

describe('M1: a -- comment ends at a carriage return as well, as PostgreSQL ends it', () => {
  it('the text after --\\r is read, not skipped', () => {
    expect(tokenize('SELECT 1 --\rSELECT 2').map((t) => t.kind)).toEqual(['word', 'space', 'number', 'space', 'comment', 'space', 'word', 'space', 'number'])
  })
  it('the statement that hid a DELETE behind --\\r is several statements, and is refused', () => {
    expect(refusal(() => classifyStatement('SELECT a FROM t WHERE x = ? --\r; DELETE FROM t'))).toBe('several-statements')
    expect(refusal(() => writeCheck('SELECT a FROM t WHERE x = ? --\r; DELETE FROM t'))).toBe('several-statements')
  })
  it('a data-changing WITH after --\\r is a write', () => {
    expect(classifyStatement('WITH d AS (SELECT 1 --\r), x AS (DELETE FROM t RETURNING id) SELECT * FROM x').kind).toBe('write')
  })
  it('set_config and DO are refused, anywhere in a statement or a script', () => {
    expect(refusal(() => classifyStatement("SELECT set_config('default_transaction_read_only', 'off', false)"))).toBe('session-state')
    expect(refusal(() => writeCheck("SELECT SET_CONFIG('a', 'b', true)"))).toBe('session-state')
    expect(refusal(() => writeCheck("DO $$ BEGIN DELETE FROM t; END $$"))).toBe('session-state')
    expect(refusal(() => splitStatements("INSERT INTO t VALUES (1); DO $$ BEGIN NULL; END $$"))).toBe('session-state')
    expect(refusal(() => splitStatements("SELECT set_config('x', 'y', false)"))).toBe('session-state')
    // as a name inside a string it is only text
    expect(classifyStatement("SELECT 'set_config' AS w").kind).toBe('read')
  })
})

describe('M1: the read connection is pinned read-only', () => {
  it('its start-up options carry default_transaction_read_only=on, and the write connection\'s do not', () => {
    expect(startupOptions(PG_LIMITS, 'read')).toContain('-c default_transaction_read_only=on')
    expect(startupOptions(PG_LIMITS, 'write')).toContain('-c default_transaction_read_only=off')
    expect(expectedSettings(PG_LIMITS, 'read').default_transaction_read_only).toBe('on')
    expect(expectedSettings(PG_LIMITS, 'write').default_transaction_read_only).toBe('off')
  })
})

describe('M2: the commit gate, both orders of the race', () => {
  it('claimed first: the bridge finds the COMMIT claimed (outcome unknown) and cannot abandon it', () => {
    const view = new Int32Array(new SharedArrayBuffer(32))
    openGate(view)
    expect(claimCommit(view)).toBe(true)
    expect(abandonRequest(view)).toBe('claimed')
  })
  it('abandoned first: the worker is refused its claim, so no COMMIT is ever sent', () => {
    const view = new Int32Array(new SharedArrayBuffer(32))
    openGate(view)
    expect(abandonRequest(view)).toBe('abandoned')
    expect(claimCommit(view)).toBe(false)
    expect(abandonRequest(view)).toBe('abandoned')
  })
  it('a request that never had a COMMIT is abandoned at once; an answered one says so', () => {
    const view = new Int32Array(new SharedArrayBuffer(32))
    openGate(view)
    expect(claimCommit(view)).toBe(true)
    Atomics.store(view, SLOT.gate, GATE.done)
    expect(abandonRequest(view)).toBe('done')
  })
})

describe('M3: PostgreSQL 17 is required, and the limits fit under the wait', () => {
  it('a PostgreSQL 16 server is refused, by name', () => {
    expect(() => checkServerVersion(160004)).toThrow(/PostgreSQL 16\.4.*PostgreSQL 17 or later is required/s)
    expect(() => checkServerVersion(150010)).toThrow(/PostgreSQL 15\.10/)
    expect(() => checkServerVersion(170000)).not.toThrow()
    expect(() => checkServerVersion(170012)).not.toThrow()
    expect(() => checkServerVersion(180001)).not.toThrow()
  })
  it('transaction_timeout is always set and always read back', () => {
    expect(expectedSettings(PG_LIMITS, 'write').transaction_timeout).toBe('10000')
    expect(startupOptions(PG_LIMITS, 'write')).toContain('-c transaction_timeout=10000')
  })
  it('everything one call can wait for (the lock, then the statement, within the transaction\'s limit, then the COMMIT) is under the calling thread\'s wait', () => {
    // the server ends a transaction at transaction_timeout, so lock + statement can never pass it; COMMIT needs the slack
    expect(PG_LIMITS.lockTimeoutMs + 0).toBeLessThan(PG_LIMITS.statementTimeoutMs)
    expect(PG_LIMITS.transactionTimeoutMs + PG_LIMITS.waitSlackMs).toBe(waitLimitMs(PG_LIMITS))
    expect(PG_LIMITS.waitSlackMs).toBeGreaterThanOrEqual(2_000)
    expect(waitLimitMs(PG_LIMITS)).toBeLessThan(20_000)
    expect(WRITER_LOCK).not.toEqual(ENGINE_LOCK)
  })
})

describe('m2: plaintext only to this computer', () => {
  it('ssl false to a loopback host passes; to any other host it is refused', () => {
    for (const host of ['127.0.0.1', 'localhost', '::1', '127.0.0.5']) expect(() => assertPlaintextIsLocal(host, false)).not.toThrow()
    for (const host of ['db.example.com', '10.0.0.5', '192.168.1.2', '0.0.0.0', '127.evil.example']) expect(() => assertPlaintextIsLocal(host, false)).toThrow(DbValueRefused)
    expect(() => assertPlaintextIsLocal('db.example.com', { ca: 'x' })).not.toThrow()
  })
})

describe('m8: FATAL and PANIC keep their storage kind', () => {
  it('an unreachable error that the server gave a disk-full code carries the kind and the words incidents.ts looks for', () => {
    const e = new DbUnreachable('lost', 'The write connection ended: could not extend file: No space left on device', '53100')
    expect(e.storageKind).toBe('full')
    expect(e.message).toMatch(/no space left/i)
    expect(new DbUnreachable('lost', 'could not read: Input/output error', '58030').storageKind).toBe('io')
    expect(new DbUnreachable('lost', 'connection refused', null).storageKind).toBeNull()
  })
})

describe('m6: an error carries no row values', () => {
  it('detail is never kept, and a data error\'s message has the value cut out', () => {
    const e = new DbStatementError({ sqlstate: '23505', message: 'duplicate key value violates unique constraint "t_v_key"', detail: 'Key (v)=(secret@example.com) already exists.' })
    expect(e.detail).toBeNull()
    expect(JSON.stringify(e)).not.toContain('secret')
  })
})

describe('m9: ids, NUL, and typed faults', () => {
  it('a NUL in bound text is refused before it is sent (SQLite stores it; PostgreSQL cannot)', () => {
    expect(refusal(() => encodeParam('a\0b', OID.text, 1))).toBe('nul-in-text')
    expect(encodeParam('ab', OID.text, 1)).toBe('ab')
  })
  it('an engine fault is typed, never a plain Error', () => {
    const e = new DbEngineFault('no-transaction', 'x')
    expect(e).toBeInstanceOf(Error)
    expect(e.reason).toBe('no-transaction')
  })
})

describe('round 3: the read-only pin cannot be undone from inside a statement', () => {
  it('the subscript that hid set_config is refused: a bracket that holds a call, anywhere a statement is read', () => {
    const sql = "SELECT ('{1}'::int[])[length(set_config('default_transaction_read_only','off',false))]"
    expect(refusal(() => classifyStatement(sql))).not.toBe('not refused')
    expect(refusal(() => writeCheck(sql))).not.toBe('not refused')
    expect(refusal(() => classifyStatement("SELECT ('{1}'::int[])[abs(1)]"))).toBe('bracket-call')
    expect(refusal(() => splitStatements("SELECT a[abs(1)] FROM t"))).toBe('bracket-call')
    // a plain subscript or a name in brackets is not a call
    expect(classifyStatement("SELECT a[1] FROM t").kind).toBe('read')
  })
  it('a quoted "set_config" is refused as the bare word is', () => {
    expect(refusal(() => classifyStatement(`SELECT "set_config"('x', 'y', false)`))).toBe('session-state')
    expect(refusal(() => writeCheck(`SELECT "SET_CONFIG"('x', 'y', false)`))).toBe('session-state')
    expect(refusal(() => classifyStatement("SELECT pg_catalog.\"set_config\"('x', 'y', false)"))).toBe('session-state')
  })
  it('a back-quoted name is refused on PostgreSQL (it is MySQL and SQLite only)', () => {
    expect(refusal(() => classifyStatement('SELECT `a` FROM t'))).toBe('backtick')
    expect(refusal(() => writeCheck('UPDATE t SET `a` = 1'))).toBe('backtick')
  })
})
