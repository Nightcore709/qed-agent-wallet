/**
 * ADR-6 decision 9 with A5 and A6 (tests 9 and, for the restore, 7 of "What the tests show"), on the product's code: the
 * signer recomputes every receipt chain and refuses one that does not extend what it signed (an old row rewritten with the
 * chain rebuilt, a cut tail, an older copy put back, all of them also after every checkpoint file beside the backups was
 * deleted); the limits it claims (a row written and rewritten between two checkpoints is NOT caught); the log's rules (a
 * daily checkpoint taken out, a day with none relinked by a holder of the hourly key); the files leave with the off-site
 * push; a restore checks the restored chains against the fetched set (A5), strictly where the start checks the preflight.
 */
import { createHash, createSecretKey, randomBytes } from 'node:crypto'
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildFixture, lateWrite } from './backup-fixture.ts'
import { asWriter, type Writer } from './checkpoint.fixtures.ts'
import {
  backupIdTime, checkpointHash, checkpointStatements, commitCheckpoint, lateness, markRestored, planCheckpoint, readCheckpointFiles, readLog, readMark,
  readReceiptChains, receiptChainId, restoreCheck, signCheckpoint, signedBytes, verifyCheckpointSet, type CheckpointFile,
} from './checkpoints.ts'
import { openDb } from './core.ts'
import { planFiles } from './offsite.ts'
import { ensureSigningKeys, makeInstallation, purposeSigner, readStatements, SealedHalfCustodian } from './signing-keys.ts'
import { canonical } from '../shared/sha256.ts'
import { sqliteOnly } from './pg-sql.fixtures.ts'
const only = sqliteOnly('the checkpoint signer reads the receipt chains from the SQLite store file with new Db (server/checkpoints.ts readReceiptChains), and the tests copy that file')

const root = mkdtempSync(join(tmpdir(), 'qed-checkpoints-'))
afterAll(() => { rmSync(root, { recursive: true, force: true }) })
const kek = createSecretKey(randomBytes(32))
const HOUR = 3_600_000

/** One installation with its own database, signing folder and backup folder. */
function world(name: string, households = 2) {
  const base = join(root, name), db = join(base, 'app', 'qed.db'), signing = join(base, 'signing'), backups = join(base, 'backups')
  const fx = buildFixture(db, { households, entries: 3 })
  const inst = makeInstallation(signing, 'paper')
  const sealed = new SealedHalfCustodian(signing, kek)
  let keys: Promise<unknown> | null = null
  const sign = async (at: Date, copies: string[] = []): Promise<CheckpointFile> => {
    await (keys ??= ensureSigningKeys(signing, sealed, inst))
    const r = readReceiptChains(db)
    try {
      const plan = planCheckpoint(readMark(signing, inst.id), r, { installation: inst, now: at, copies, intervalMs: HOUR })
      if (!plan.ok) throw new Error(plan.refusals.join('\n'))
      const file = await signCheckpoint(plan.body, await purposeSigner(signing, plan.body.kind === 'daily' ? 'qed/checkpoint-daily/v1' : 'qed/checkpoint/v1', sealed))
      commitCheckpoint(signing, backups, file, r, plan.body.copies, readStatements(signing))
      return file
    } finally { r.close() }
  }
  const refusals = (at: Date): string[] => { const r = readReceiptChains(db); try { const p = planCheckpoint(readMark(signing, inst.id), r, { installation: inst, now: at, copies: [], intervalMs: HOUR }); return p.ok ? [] : p.refusals } finally { r.close() } }
  const write = (user: string, at: number, ref: string) => { const d = openDb(db); try { lateWrite(d, user, at, ref) } finally { d.close() } }
  const raw = (fn: (d: Writer) => void) => asWriter(db, fn)
  const signed = (user: string): number => readMark(signing, inst.id).chains[receiptChainId(user)]!.length
  return { base, db, signing, backups, inst, sealed, users: fx.users, sign, refusals, write, raw, signed }
}
const T = (s: string) => new Date(s)
describe.skipIf(only.skip)('the signer (decision 9)' + only.note, () => {
  it('signs the first checkpoint as a daily one listing every chain, both signatures, and keeps its mark in the signing folder', async () => {
    const w = world('first')
    const f = await w.sign(T('2026-12-10T01:00:00Z'))
    expect(f.body).toMatchObject({ sequence: 1, kind: 'daily', full: true, count: 2, previous: null, previousDaily: null })
    expect(f.purpose).toBe('qed/checkpoint-daily/v1')
    expect(f.signatures.slh).not.toBeNull()
    expect(f.body.chains.map((c) => c.id)).toEqual(w.users.map(receiptChainId).sort())
    expect(JSON.stringify(f.body)).not.toMatch(/usr_fx/)
    expect(readMark(w.signing, w.inst.id).sequence).toBe(1)
    expect(readdirSync(join(w.backups, 'checkpoints'))).toContain('cp-00000001-20261210T010000Z-daily.json')
  }, 60_000)
  it('an hourly one the same day lists only the chains that changed and names the one before it', async () => {
    const w = world('hourly')
    const d = await w.sign(T('2026-12-10T01:00:00Z'))
    w.write(w.users[0]!, Date.parse('2026-12-10T01:30:00Z'), 'late-1')
    const h = await w.sign(T('2026-12-10T02:00:00Z'))
    expect(h.body).toMatchObject({ sequence: 2, kind: 'hourly', full: false, count: 2, previous: checkpointHash(d.body) })
    expect(h.body.chains.map((c) => c.id)).toEqual([receiptChainId(w.users[0]!)])
    expect(h.purpose).toBe('qed/checkpoint/v1')
    expect(h.signatures.slh).toBeNull()
  }, 60_000)
  it('refuses an old row rewritten with the whole chain rebuilt to be consistent, naming the chain', async () => {
    const w = world('rewrite')
    await w.sign(T('2026-12-10T01:00:00Z'))
    w.raw((d) => {
      // rewrite receipt 1 of the first household and rebuild every hash after it, as a careful writer of the database would
      const rows = d.all<{ seq: number; body_json: string }>('SELECT seq, body_json FROM receipts WHERE user_id = ? ORDER BY seq', w.users[0]!)
      let prev = d.get<{ prev_hash: string }>('SELECT prev_hash FROM receipts WHERE user_id = ? AND seq = 1', w.users[0]!)!.prev_hash
      for (const r of rows) {
        const body = JSON.parse(r.body_json) as Record<string, unknown>
        if (r.seq === 1) body.memo = 'rewritten'
        const hash = createHashHex(`${prev}\n${canonicalOf(body)}`)
        d.run('UPDATE receipts SET body_json = ?, prev_hash = ?, hash = ? WHERE user_id = ? AND seq = ?', JSON.stringify(body), prev, hash, w.users[0]!, r.seq)
        prev = hash
      }
    })
    const r = readReceiptChains(w.db); expect(r.broken).toEqual([]); r.close() // the chain is consistent in itself
    expect(w.refusals(T('2026-12-10T02:00:00Z')).join('\n')).toMatch(new RegExp(`chain ${receiptChainId(w.users[0]!)}: its row ${w.signed(w.users[0]!)} no longer has the head that was signed`))
  }, 60_000)
  it('refuses a cut tail, alone or replaced by other rows', async () => {
    const w = world('tail')
    await w.sign(T('2026-12-10T01:00:00Z'))
    const n = w.signed(w.users[1]!)
    w.raw((d) => { d.run('DELETE FROM receipts WHERE user_id = ? AND seq = ?', w.users[1]!, n) })
    expect(w.refusals(T('2026-12-10T02:00:00Z')).join('\n')).toMatch(new RegExp(`has ${n - 1} rows where ${n} were signed`))
    w.write(w.users[1]!, Date.parse('2026-12-10T01:40:00Z'), 'replacement')
    expect(w.refusals(T('2026-12-10T02:00:00Z')).join('\n')).toMatch(new RegExp(`its row ${n} no longer has the head that was signed`))
  }, 60_000)
  it('refuses an older copy of the whole store put back, also after every checkpoint file beside the backups was deleted', async () => {
    const w = world('older')
    copyFileSync(w.db, `${w.db}.old`)
    await w.sign(T('2026-12-10T01:00:00Z'))
    w.write(w.users[0]!, Date.parse('2026-12-10T01:20:00Z'), 'after')
    await w.sign(T('2026-12-10T02:00:00Z'))
    const n = w.signed(w.users[0]!)
    copyFileSync(`${w.db}.old`, w.db); rmSync(`${w.db}-wal`, { force: true }); rmSync(`${w.db}-shm`, { force: true })
    rmSync(join(w.backups, 'checkpoints'), { recursive: true, force: true })
    expect(w.refusals(T('2026-12-10T03:00:00Z')).join('\n')).toMatch(new RegExp(`has ${n - 1} rows where ${n} were signed`))
  }, 60_000)
  it('refuses a chain whose rows do not follow from each other', async () => {
    const w = world('broken')
    await w.sign(T('2026-12-10T01:00:00Z'))
    w.raw((d) => { d.run(`UPDATE receipts SET body_json = '{"edited":true}' WHERE user_id = ? AND seq = 2`, w.users[0]!) })
    expect(w.refusals(T('2026-12-10T02:00:00Z')).join('\n')).toMatch(/its rows do not follow from each other \(broken at 2\)/)
  }, 60_000)
  it('NOT caught, as the record says: a row written after the last signed head and rewritten before the next checkpoint', async () => {
    const w = world('limit')
    await w.sign(T('2026-12-10T01:00:00Z'))
    w.write(w.users[0]!, Date.parse('2026-12-10T01:10:00Z'), 'tail')
    w.raw((d) => {
      const r = d.get<{ seq: number; prev_hash: string; body_json: string }>('SELECT seq, prev_hash, body_json FROM receipts WHERE user_id = ? ORDER BY seq DESC LIMIT 1', w.users[0]!)!
      expect(r.seq).toBe(w.signed(w.users[0]!) + 1)
      const body = { ...(JSON.parse(r.body_json) as Record<string, unknown>), memo: 'rewritten in the unsigned tail' }
      d.run('UPDATE receipts SET body_json = ?, hash = ? WHERE user_id = ? AND seq = ?', JSON.stringify(body), createHashHex(`${r.prev_hash}\n${canonicalOf(body)}`), w.users[0]!, r.seq)
    })
    expect(w.refusals(T('2026-12-10T02:00:00Z'))).toEqual([])
  }, 60_000)
  it('the owner reads the unsigned-tail limit where the operator\'s notes are (docs/ENCRYPTION.md, section 11)', () => {
    const doc = readFileSync(join(import.meta.dirname, '..', 'docs', 'ENCRYPTION.md'), 'utf8')
    const s11 = doc.slice(doc.indexOf('## 11.'))
    expect(s11).toMatch(/do NOT catch[^]*written after the last checkpoint and changed before the next/)
    expect(s11).toMatch(/the supervisor's own user or root/)
  })
  it('a late checkpoint carries its gap; the interval is the backup interval and at most an hour', async () => {
    const w = world('late')
    await w.sign(T('2026-12-10T01:00:00Z'))
    expect(lateness(readMark(w.signing, w.inst.id), T('2026-12-10T03:30:00Z'), HOUR).late).toBe(true)
    const f = await w.sign(T('2026-12-10T03:30:00Z'))
    expect(f.body.late).toEqual({ since: '2026-12-10T01:00:00.000Z', ms: 2.5 * HOUR })
  }, 60_000)
})

describe.skipIf(only.skip)('the log (decision 9) and the off-site push' + only.note, () => {
  const w = world('log')
  const files: CheckpointFile[] = []
  let statements: ReturnType<typeof checkpointStatements> = []
  beforeAll(async () => {
    files.push(await w.sign(T('2026-12-10T01:00:00Z')))
    w.write(w.users[0]!, Date.parse('2026-12-10T01:30:00Z'), 'a'); files.push(await w.sign(T('2026-12-10T02:00:00Z')))
    w.write(w.users[1]!, Date.parse('2026-12-12T00:30:00Z'), 'b'); files.push(await w.sign(T('2026-12-12T01:00:00Z')))
    w.write(w.users[1]!, Date.parse('2026-12-12T01:30:00Z'), 'c'); files.push(await w.sign(T('2026-12-12T02:00:00Z')))
    statements = checkpointStatements(readStatements(w.signing))
  }, 120_000)
  it('the set verifies; a skipped day is named as a gap by the next daily one', () => {
    expect(verifyCheckpointSet(files, statements, { installation: w.inst.id })).toMatchObject({ ok: true, problems: [] })
    expect(files[2]!.body).toMatchObject({ kind: 'daily', gapDays: ['2026-12-11'], previousDaily: checkpointHash(files[0]!.body) })
    expect(readCheckpointFiles(join(w.backups, 'checkpoints'))).toHaveLength(4)
    expect(readLog(w.signing).map((e) => e.hash)).toEqual(files.map((f) => checkpointHash(f.body)))
  })
  it('a daily checkpoint taken out is refused', () => {
    expect(verifyCheckpointSet([files[0]!, files[1]!, files[3]!], statements).problems.join('\n')).toMatch(/checkpoints 3 to 3 are missing/)
  })
  it('a day with none, relinked around it by a holder of the hourly key only, is refused', async () => {
    const hourly = await purposeSigner(w.signing, 'qed/checkpoint/v1', w.sealed)
    const body = { ...files[3]!.body, sequence: 3, previous: checkpointHash(files[1]!.body) }
    const s = await hourly.sign(signedBytes(body))
    const forged: CheckpointFile = { ...files[3]!, body, signatures: { composite: s.composite.toString('base64'), slh: null } }
    expect(verifyCheckpointSet([files[0]!, files[1]!, forged], statements).problems.join('\n')).toMatch(/is the first of 2026-12-12 and is not a daily checkpoint/)
  })
  it('an edited checkpoint and one under a stamp-labelled or unknown key are refused', () => {
    const edited = { ...files[1]!, body: { ...files[1]!.body, count: 99 } }
    expect(verifyCheckpointSet([files[0]!, edited], statements).problems.join('\n')).toMatch(/checkpoint 2: its signature does not verify/)
    expect(verifyCheckpointSet(files, []).problems.join('\n')).toMatch(/no statement of this installation for its composite key/)
  })
  it('the checkpoints and their keys\' public statements leave with the off-site push; the refusal and restore records do not', () => {
    const plan = planFiles({ backupDir: w.backups, keyring: join(w.base, 'none.keyring.json') }, 'qed/').files.map((f) => f.remote)
    expect(plan.filter((r) => r.startsWith('qed/checkpoints/'))).toEqual([...files.map((f) => `qed/checkpoints/${readLog(w.signing).find((e) => e.sequence === f.body.sequence)!.file}`), 'qed/checkpoints/statements.json'].sort())
  })
})

describe.skipIf(only.skip)('a restore brings its checkpoints (A5)' + only.note, () => {
  const w = world('restore')
  copyFileSync(w.db, join(w.base, 'backup-at-1.db'))
  const set: CheckpointFile[] = []
  let statements: ReturnType<typeof checkpointStatements> = []
  beforeAll(async () => {
    set.push(await w.sign(T('2026-12-10T01:00:00Z')))
    w.write(w.users[0]!, Date.parse('2026-12-10T01:30:00Z'), 'after-backup'); set.push(await w.sign(T('2026-12-10T02:00:00Z')))
    statements = checkpointStatements(readStatements(w.signing))
  }, 120_000)
  const restored = (p: string) => readReceiptChains(p)
  const backupAt = backupIdTime('bk-20261210T010500Z-abcdef')!
  it('without the set: refused where the start checks the preflight (live), a recorded warning otherwise', () => {
    const r = restored(join(w.base, 'backup-at-1.db'))
    try {
      expect(restoreCheck({ set: null, statements, log: [], restored: r, backupAt, strict: true })).toMatchObject({ refused: true, ok: false })
      const p = restoreCheck({ set: null, statements, log: [], restored: r, backupAt, strict: false })
      expect(p.refused).toBe(false)
      expect(p.warnings.join('\n')).toMatch(/could not be fetched or is empty/)
    } finally { r.close() }
  })
  it('the backup extends the checkpoint signed before it; the rows signed after it are named as lost', () => {
    const r = restored(join(w.base, 'backup-at-1.db'))
    try {
      const c = restoreCheck({ set, statements, log: readLog(w.signing), restored: r, backupAt, installation: w.inst.id, strict: true })
      expect(c).toMatchObject({ ok: true, refused: false, against: 1, lostRows: 1 })
      expect(c.warnings.join('\n')).toMatch(/1 rows signed after the backup are not in it/)
    } finally { r.close() }
  })
  it('a restored copy with a rewritten row is refused in live and recorded in paper', () => {
    const bad = join(w.base, 'tampered.db')
    copyFileSync(join(w.base, 'backup-at-1.db'), bad)
    asWriter(bad, (d) => { d.run(`UPDATE receipts SET body_json = '{"edited":true}' WHERE user_id = ? AND seq = 2`, w.users[1]!) })
    const r = restored(bad)
    try {
      expect(restoreCheck({ set, statements, log: readLog(w.signing), restored: r, backupAt, strict: true }).refused).toBe(true)
      expect(restoreCheck({ set, statements, log: readLog(w.signing), restored: r, backupAt, strict: false }).warnings.join('\n')).toMatch(/its rows do not follow/)
    } finally { r.close() }
  })
  it('a set that differs from this host\'s log is refused in live', async () => {
    const other = world('restore-other')
    const theirs = [await other.sign(T('2026-12-10T01:00:00Z'))]
    const r = restored(join(w.base, 'backup-at-1.db'))
    try { expect(restoreCheck({ set: theirs, statements, log: readLog(w.signing), restored: r, backupAt, strict: true }).problems.join('\n')).toMatch(/differs from the local log|another installation|no statement/) } finally { r.close() }
  })
  it('after a restore that passed, the mark follows the restored chains and the next checkpoint lists every chain and names the restore', async () => {
    copyFileSync(join(w.base, 'backup-at-1.db'), w.db); rmSync(`${w.db}-wal`, { force: true }); rmSync(`${w.db}-shm`, { force: true })
    expect(w.refusals(T('2026-12-10T03:00:00Z')).length).toBeGreaterThan(0) // before the mark follows: the older copy is refused
    const r = restored(w.db)
    try { markRestored(w.signing, w.inst.id, r, 'bk-20261210T010500Z-abcdef', T('2026-12-10T03:00:00Z'), 1) } finally { r.close() }
    const f = await w.sign(T('2026-12-10T03:10:00Z'))
    expect(f.body).toMatchObject({ full: true, restored: { backup: 'bk-20261210T010500Z-abcdef', lostRows: 1 } })
    expect(verifyCheckpointSet([...set, f], statements).ok).toBe(true)
  }, 60_000)
})

function createHashHex(s: string): string { return createHash('sha256').update(s, 'utf8').digest('hex') }
function canonicalOf(v: unknown): string { return canonical(v) }
