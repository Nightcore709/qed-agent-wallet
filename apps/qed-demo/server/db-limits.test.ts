/** The Postgres engine's limits, stated in one place (server/db-limits.ts): their order, and what is sent to the server. */
import { describe, expect, it } from 'vitest'
import { checkLimits, expectedSettings, MIN_SERVER_VERSION_NUM, openWaitMs, PG_LIMITS, startupOptions, waitLimitMs, WRITER_LOCK, ENGINE_LOCK } from './db-limits.ts'

describe('the limits', () => {
  it('the stated values keep the server\'s timeouts in the order PostgreSQL needs, and the API\'s transactions well under the 20 s readiness probe (A5)', () => {
    expect(() => checkLimits({ ...PG_LIMITS })).not.toThrow()
    expect(PG_LIMITS.lockTimeoutMs).toBeLessThan(PG_LIMITS.statementTimeoutMs)
    expect(PG_LIMITS.statementTimeoutMs).toBeLessThan(PG_LIMITS.transactionTimeoutMs)
    expect(PG_LIMITS.idleInTransactionMs).toBeLessThan(PG_LIMITS.transactionTimeoutMs)
    expect(PG_LIMITS.transactionTimeoutMs).toBeLessThanOrEqual(10_000)
    // the calling thread outwaits the server's longest limit, so the server's answer always comes first
    expect(waitLimitMs(PG_LIMITS)).toBeGreaterThan(PG_LIMITS.transactionTimeoutMs)
    expect(waitLimitMs(PG_LIMITS)).toBeLessThan(20_000)
    expect(openWaitMs(PG_LIMITS)).toBeGreaterThan(PG_LIMITS.connectMs)
  })

  it('a set that would let one limit silence another, or that is not whole positive milliseconds, is refused', () => {
    const bad = (o: Partial<typeof PG_LIMITS>): string => { try { checkLimits({ ...PG_LIMITS, ...o }) } catch (e) { return (e as Error).message }; return '' }
    expect(bad({ lockTimeoutMs: 9_000 })).toMatch(/lock_timeout must be shorter than statement_timeout/)
    expect(bad({ statementTimeoutMs: 10_000 })).toMatch(/statement_timeout must be shorter than transaction_timeout/)
    expect(bad({ idleInTransactionMs: 10_000 })).toMatch(/idle_in_transaction_session_timeout must be shorter/)
    expect(bad({ reconnectMinMs: 6_000 })).toMatch(/first reconnection pause/)
    expect(bad({ lockTimeoutMs: 0 })).toMatch(/whole number of milliseconds above zero/)
    expect(bad({ connectMs: 1.5 })).toMatch(/whole number/)
    expect(bad({ waitSlackMs: Number.NaN })).toMatch(/whole number/)
  })

  it('what is sent at connect is what is read back: every setting, in milliseconds, with the session pins', () => {
    const want = expectedSettings(PG_LIMITS, 'write')
    expect(want).toMatchObject({ lock_timeout: '8000', statement_timeout: '9000', idle_in_transaction_session_timeout: '5000', transaction_timeout: '10000', standard_conforming_strings: 'on', default_transaction_isolation: 'read committed', bytea_output: 'hex' })
    // PostgreSQL 17 is required (ADR-4 A9): transaction_timeout is always there
    expect(MIN_SERVER_VERSION_NUM).toBe(170000)
    const options = startupOptions(PG_LIMITS, 'write')
    expect(options).toContain('-c lock_timeout=8000')
    expect(options).toContain('-c default_transaction_isolation=read\\ committed')
    expect(options).toContain('-c transaction_timeout=10000')
  })

  it('the writer lock and the engine lock are two keys of the two-integer form, and different', () => {
    expect(WRITER_LOCK[0]).toBe(0x514544)
    expect(ENGINE_LOCK[0]).toBe(WRITER_LOCK[0])
    expect(WRITER_LOCK[1]).not.toBe(ENGINE_LOCK[1])
  })
})
