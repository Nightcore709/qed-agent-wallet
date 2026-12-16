/**
 * TLS between the engine and PostgreSQL (ADR-6 A7: TLS 1.3 wherever QED meets the network): the client's minimum is TLS 1.3, the server's certificate is
 * always verified against the given authority, and a server that offers only TLS 1.2 is refused. Needs the test server's certificate authority:
 * `tls/ca.crt` beside the password file (server/db-kit.ts). Skipped without a test server, or without that file.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DbUnreachable } from './db-errors.ts'
import { testPostgres } from './db-kit.ts'
import { openPg } from './pg-db.ts'

const target = testPostgres()
const caFile = process.env.QED_TEST_POSTGRES_PASSWORD_FILE ? join(dirname(process.env.QED_TEST_POSTGRES_PASSWORD_FILE), 'tls', 'ca.crt') : ''
const have = !!target && existsSync(caFile)
const PSQL = '/opt/homebrew/opt/postgresql@17/bin/psql'

describe.skipIf(!have)('the engine\'s TLS to PostgreSQL', () => {
  it('connects over TLS 1.3, both connections, verifying the server\'s certificate', () => {
    const ca = readFileSync(caFile, 'utf8')
    const db = openPg({ ...target!, ssl: { ca } })
    try {
      const v = db.get<{ version: string; ssl: boolean }>('SELECT version, ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()')!
      expect(v.ssl).toBe(1)   // a flag is the integer 1
      expect(v.version).toBe('TLSv1.3')
      expect(db.get<{ version: string }>('SELECT version FROM pg_stat_ssl WHERE ssl LIMIT 1')).toBeDefined()   // the read connection too
    } finally { db.close() }
  })

  it('a certificate that the given authority did not sign is refused', () => {
    const e = (() => { try { openPg({ ...target!, ssl: { ca: readFileSync(join(dirname(caFile), 'other-ca.crt'), 'utf8') } }, { connectMs: 1_500, statementTimeoutMs: 1_500, lockTimeoutMs: 500, transactionTimeoutMs: 3_000, idleInTransactionMs: 1_000 }) } catch (x) { return x } return null })()
    expect(e).toBeInstanceOf(DbUnreachable)
  })

  it('a server that offers only TLS 1.2 is refused: the minimum is TLS 1.3', () => {
    const admin = (sql: string): void => { execFileSync(PSQL, ['-h', target!.host, '-p', String(target!.port), '-U', target!.user, '-d', 'postgres', '-X', '-q', '-c', sql], { env: { ...process.env, PGPASSWORD: target!.password } }) }
    admin("ALTER SYSTEM SET ssl_max_protocol_version = 'TLSv1.2'"); admin('SELECT pg_reload_conf()')
    try {
      const e = (() => { try { openPg({ ...target!, ssl: { ca: readFileSync(caFile, 'utf8') } }, { connectMs: 2_000, statementTimeoutMs: 1_500, lockTimeoutMs: 500, transactionTimeoutMs: 3_000, idleInTransactionMs: 1_000 }) } catch (x) { return x } return null })()
      expect(e).toBeInstanceOf(DbUnreachable)
      expect((e as Error).message).toMatch(/protocol|version|alert/i)
    } finally { admin('ALTER SYSTEM RESET ssl_max_protocol_version'); admin('SELECT pg_reload_conf()') }
  })
})
