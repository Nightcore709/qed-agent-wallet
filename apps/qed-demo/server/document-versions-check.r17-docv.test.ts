/**
 * R17 DOCV (review N1): scripts/document-versions-check.ts, a read-only check of stored documents, on a seeded database with bad rows.
 *
 *   npx vitest run server/document-versions-check.r17-docv.test.ts --maxWorkers=2
 */
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runCheck } from '../scripts/document-versions-check.ts'
import { createApproval } from './approvals.ts'
import { openDb } from './core.ts'
import { makeKit } from './testkit.ts'
import { sqliteOnly } from './pg-sql.fixtures.ts'
const only = sqliteOnly('the script opens the SQLite store file read-only')

const sha = (s: string): string => createHash('sha256').update(s).digest('hex')
function seeded(bad: boolean): { path: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'qed-docv-')), path = join(dir, 'qed.db')
  const db = openDb(path)
  const k = makeKit()  // an in-memory kit only for the clock and ids
  db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_c', 'c', 'C', 'x', k.clock.now())
  createApproval(db, 'usr_c', { purpose: 'fx-conversion', subject: 'fx:ok', document: JSON.stringify({ v: 2, quote: {} }) }, k.clock.now())
  if (bad) {
    const raw = (id: string, purpose: string, document: string, hash = sha(document)) => db.run('INSERT INTO approvals (id, user_id, purpose, subject, document, doc_hash, nonce, requires_stepup, created_at, expires_at, required_signers) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 1)', id, 'usr_c', purpose, `s:${id}`, document, hash, 'n', 1, 2)
    raw('a1', 'action', JSON.stringify({ v: 3, secret: 'MUST-NOT-APPEAR' }))
    raw('a2', 'action', JSON.stringify({ v: 3 }))
    raw('a3', 'fx-conversion', JSON.stringify({ v: '2' }))
    raw('a4', 'mystery', JSON.stringify({ v: 1 }))
    raw('a5', 'run', JSON.stringify({ v: 2 }), 'f'.repeat(64))
  }
  db.close()
  return { path, done: () => rmSync(dir, { recursive: true, force: true }) }
}

describe.skipIf(only.skip)('scripts/document-versions-check.ts' + only.note, () => {
  it('exits 0 and says so on a database whose stored documents are all read', () => {
    const s = seeded(false)
    try { expect(runCheck(s.path)).toEqual({ code: 0, lines: ['every stored document is of a version this build reads'] }) } finally { s.done() }
  })
  it('exits 1 on a seeded database, grouping by purpose, reason and count, and never printing a document\'s content', () => {
    const s = seeded(true)
    try {
      const r = runCheck(s.path)
      expect(r.code).toBe(1)
      expect(r.lines).toEqual([
        'approvals  (unknown purpose: mystery)  a purpose this build does not read  x1',
        'approvals  action  version 3  x2',
        'approvals  fx-conversion  a version of type string  x1',
        'approvals  run  the document does not match its hash  x1',
        '5 stored document(s) this build would refuse. Do not release until each group is understood.',
      ])
      expect(r.lines.join('\n')).not.toContain('MUST-NOT-APPEAR')
    } finally { s.done() }
  })
  it('opens the database read-only: the file is not changed, and a missing file is exit 2', () => {
    const s = seeded(true)
    try {
      const before = [readFileSync(s.path).length, statSync(s.path).mtimeMs]
      runCheck(s.path)
      expect([readFileSync(s.path).length, statSync(s.path).mtimeMs]).toEqual(before)
    } finally { s.done() }
    expect(runCheck(join(tmpdir(), 'qed-docv-missing', 'none.db')).code).toBe(2)
    expect(runCheck(undefined).code).toBe(2)
  })
})
