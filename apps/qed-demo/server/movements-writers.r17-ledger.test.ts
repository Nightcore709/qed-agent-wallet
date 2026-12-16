/**
 * R17 LEDGER lane, ADR-2 amendment A3: each register row gets its ordering number under the installation's single writer
 * lock. Two processes (as the API and the engine are) write movements into one database file at the same time; the
 * ordering numbers come out unique, gap-free, and increasing within each writer, and the register verifies.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { openDb } from './core.ts'
import { verifyRegister } from './movements.ts'

const HERE = import.meta.dirname
const N = 300

function writer(path: string, name: string, start: number): Promise<{ code: number | null; err: string }> {
  const script = `
    const { openDb } = await import(${JSON.stringify(pathToFileURL(join(HERE, 'core.ts')).href)})
    const { openMovement } = await import(${JSON.stringify(pathToFileURL(join(HERE, 'movements.ts')).href)})
    const db = openDb(${JSON.stringify(path)})
    while (Date.now() < ${start}) { /* both begin at one instant */ }
    for (let i = 0; i < ${N}; i++) {
      openMovement(db, 'usr_w', { source: 'action', key: ${JSON.stringify(name)} + ':' + i, kind: 'payment', counterparty: 'paper-rail', rail: 'upi', legs: [{ holder: 'paper-bank', asset: 'INR', amount: -1n }] }, { state: 'booked', at: Date.now() })
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1) // a writer pauses between transactions, as the API and the engine do; without it SQLite lets the lock's holder take it again at once
    }
    db.close()`
  return new Promise((done) => {
    const c = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    c.stderr.on('data', (d: Buffer) => { err += d.toString() })
    c.on('exit', (code) => done({ code, err }))
  })
}

describe('two writers interleaving (A3)', () => {
  it('ordering numbers stay unique, gap-free and in each writer\'s own order', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'qed-register-writers-')), 'qed.db')
    const db = openDb(path)
    db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_w', 'writer', 'W', 'x', 1)
    db.close()
    const start = Date.now() + 2_000
    const [a, b] = await Promise.all([writer(path, 'A', start), writer(path, 'B', start)])
    expect(a, a.err).toMatchObject({ code: 0 })
    expect(b, b.err).toMatchObject({ code: 0 })
    const after = openDb(path)
    try {
      const rows = after.all<{ ord: number; key: string }>('SELECT e.ord, m.source_key key FROM movement_events e JOIN movements m ON m.id = e.movement_id ORDER BY e.ord')
      expect(rows.map((r) => r.ord)).toEqual(Array.from({ length: 2 * N }, (_, i) => i + 1))
      for (const w of ['A', 'B']) {
        const mine = rows.filter((r) => r.key.startsWith(`${w}:`)).map((r) => Number(r.key.slice(2)))
        expect(mine).toEqual(Array.from({ length: N }, (_, i) => i)) // each writer's movements in the order it wrote them
      }
      // the two really interleaved: neither wrote all of its rows before the other began (else this proves nothing about two writers)
      const firstB = rows.findIndex((r) => r.key.startsWith('B:')), lastA = rows.map((r) => r.key.startsWith('A:')).lastIndexOf(true)
      const firstA = rows.findIndex((r) => r.key.startsWith('A:')), lastB = rows.map((r) => r.key.startsWith('B:')).lastIndexOf(true)
      expect(firstB < lastA && firstA < lastB, 'the two writers did not overlap in time; run again on a less loaded machine').toBe(true)
      expect(verifyRegister(after)).toEqual([])
    } finally { after.close() }
  }, 60_000)
})
