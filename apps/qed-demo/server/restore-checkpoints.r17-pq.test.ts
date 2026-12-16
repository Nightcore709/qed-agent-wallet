/**
 * Review B (ADR-6 A5): a restore's checkpoint check never stops a start AFTER the live database was replaced.
 *   - The check runs on the backup BEFORE the live database is touched (`restore-check --manifest`: the backup is opened
 *     in a private scratch folder; the live file is not read or written). In `live` its refusal stops the start there,
 *     with nothing changed. Outside `live` any failure (a refusal, a failed self-test, a refused configuration, a crash) is
 *     recorded and the restore goes on.
 *   - After the restore, the mark follows the restored chains (`mark-restored`); its failure is recorded, never fatal.
 * The decisions are server/restore-checkpoints.ts's, tested with every outcome; the supervisor's order is read from its file.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { buildFixture } from './backup-fixture.ts'
import { asWriter } from './checkpoint.fixtures.ts'
import { initKeys } from './key-config.ts'
import { FileKekProvider } from './keys.ts'
import { checkBeforeRestore, markAfterRestore } from './restore-checkpoints.ts'
import { sqliteOnly } from './pg-sql.fixtures.ts'
const only = sqliteOnly('it backs up and restores the SQLite store file')

const APP = join(import.meta.dirname, '..')
const root = mkdtempSync(join(tmpdir(), 'qed-restore-checkpoints-'))
afterAll(() => { rmSync(root, { recursive: true, force: true }) })
const lines: string[] = []
const say = (level: string, event: string): void => { lines.push(`${level}: ${event}`) }
const exits = (code: number | null) => async () => ({ code })
const throws = async (): Promise<{ code: number | null }> => { throw new Error('spawn failed') }

describe('the decisions (server/restore-checkpoints.ts)', () => {
  it('outside live, every failure of the check is recorded and the restore goes on', async () => {
    for (const run of [exits(1), exits(2), exits(null), throws]) {
      const r = await checkBeforeRestore({ strict: false, run, say })
      expect(r.stop).toBe(false)
      expect(r.record).toMatch(/did not pass or could not run/)
    }
    expect(lines.some((l) => /^warn: .*recorded, and the restore goes on/.test(l))).toBe(true)
  })
  it('in live, any failure stops BEFORE the live database is touched; a pass goes on', async () => {
    for (const run of [exits(1), exits(null), throws]) expect((await checkBeforeRestore({ strict: true, run, say })).stop).toBe(true)
    expect(await checkBeforeRestore({ strict: true, run: exits(0), say })).toEqual({ stop: false, record: 'checked against the checkpoints' })
  })
  it('round 3: no room for the scratch copy stops a live restore before anything is touched; elsewhere it is recorded and the check is skipped', async () => {
    let ran = 0
    const run = async () => { ran++; return { code: 0 } }
    const short = async () => ({ stop: true, reason: 'no room on /tmp for the scratch copy' })
    expect((await checkBeforeRestore({ strict: true, room: short, run, say })).stop).toBe(true)
    const p = await checkBeforeRestore({ strict: false, room: short, run, say })
    expect(p.stop).toBe(false)
    expect(p.record).toMatch(/not checked: no room/)
    expect(ran).toBe(0)
    expect((await checkBeforeRestore({ strict: true, room: async () => ({ stop: false }), run, say })).stop).toBe(false)
    expect(ran).toBe(1)
  })
  it('after the restore, a failure to set the mark is recorded and never stops', async () => {
    for (const run of [exits(1), throws]) expect((await markAfterRestore({ run, say })).record).toMatch(/not set/)
    expect((await markAfterRestore({ run: exits(0), say })).record).toBe('the mark follows the restored chains')
  })
})

describe('the supervisor\'s order (scripts/deploy/supervise.ts restoreIfAsked)', () => {
  const t = readFileSync(join(APP, 'scripts', 'deploy', 'supervise.ts'), 'utf8')
  const f = t.slice(t.indexOf('async function restoreIfAsked('), t.indexOf('\n}\n', t.indexOf('async function restoreIfAsked(')))
  it('round 3: the room check counts the scratch copy first, with the backup\'s manifest, before the check', () => {
    expect(f).toMatch(/roomCheck\([^\n]*\['restore-check', '--manifest', m\]\)/)
    expect(f.indexOf("['restore-check', '--manifest', m]")).toBeLessThan(f.indexOf('checkBeforeRestore('))
  })
  it('the check runs before the live database is overwritten, and only its stop is fatal', () => {
    expect(f.indexOf('checkBeforeRestore(')).toBeGreaterThan(0)
    expect(f.indexOf('checkBeforeRestore(')).toBeLessThan(f.indexOf("runOnce('restore'"))
    expect(f).toMatch(/if \(before\.stop\) fatal\(/)
  })
  it('after the overwrite nothing about checkpoints is fatal; the mark is set after the verify and the record is written either way', () => {
    const after = f.slice(f.indexOf("runOnce('restore'"))
    expect(after).not.toMatch(/checkpoint[^\n]*fatal|fatal\([^\n]*checkpoint/i)
    expect(after.indexOf('markAfterRestore(')).toBeGreaterThan(after.indexOf("runOnce('verify'"))
    expect(after.indexOf('markAfterRestore(')).toBeLessThan(after.indexOf('writeFileSync(marker'))
    expect(after).toMatch(/checkpoints: before\.record/)
  })
})

describe.skipIf(only.skip)('scripts/checkpoint.ts restore-check --manifest: on the backup, before the live database' + only.note, () => {
  const data = join(root, 'host')
  const env = { PATH: process.env.PATH ?? '', HOME: data, TMPDIR: join(data, 'tmp'), QED_DB: join(data, 'app', 'qed.db'), QED_KEY_DIR: join(data, 'keys'), QED_BACKUP_DIR: join(data, 'backups') }
  mkdirSync(env.TMPDIR, { recursive: true, mode: 0o700 })
  buildFixture(env.QED_DB, { households: 2, entries: 3 })
  FileKekProvider.generate(join(data, 'keys', 'qed.kek'))
  initKeys({ env, purposes: ['backup', 'migration-copy'] })
  const node = (script: string, args: string[]) => { const r = spawnSync(process.execPath, [join(APP, 'scripts', script), ...args], { encoding: 'utf8', env, cwd: data, timeout: 300_000 }); return { code: r.status, out: `${r.stdout}${r.stderr}` } }
  const live = () => createHash('sha256').update(readFileSync(env.QED_DB)).digest('hex')
  it('paper, no checkpoint set: exit 0, the warning recorded beside the backups, the live database untouched', () => {
    const c = node('backup.ts', ['create'])
    expect(c.code, c.out).toBe(0)
    const manifest = readdirSync(env.QED_BACKUP_DIR).find((n) => n.endsWith('.manifest.json'))!
    const id = manifest.replace('.manifest.json', '')
    const before = live(), scratchBefore = readdirSync(env.TMPDIR)
    const r = node('checkpoint.ts', ['restore-check', '--manifest', join(env.QED_BACKUP_DIR, manifest), '--backup', id])
    expect(r.code, r.out).toBe(0)
    expect(readFileSync(join(env.QED_BACKUP_DIR, 'checkpoints', 'restores.jsonl'), 'utf8')).toMatch(/could not be fetched or is empty/)
    expect(live()).toBe(before)
    const s = node('checkpoint.ts', ['restore-check', '--manifest', join(env.QED_BACKUP_DIR, manifest), '--backup', id, '--strict'])
    expect(s.code).toBe(1)
    expect(s.out).toMatch(/refused/)
    expect(live()).toBe(before)
    expect(readdirSync(env.TMPDIR)).toEqual(scratchBefore) // the scratch copy of the backup is gone
  }, 300_000)
  it('round 3: a backup whose restored copy does not verify is refused by name in live (--strict) before anything is restored, and recorded elsewhere', () => {
    const broken = join(root, 'broken')
    const benv = { ...env, HOME: broken, TMPDIR: join(broken, 'tmp'), QED_DB: join(broken, 'app', 'qed.db'), QED_KEY_DIR: join(broken, 'keys'), QED_BACKUP_DIR: join(broken, 'backups') }
    mkdirSync(benv.TMPDIR, { recursive: true, mode: 0o700 })
    const fx = buildFixture(benv.QED_DB, { households: 2, entries: 3 })
    asWriter(benv.QED_DB, (d) => { d.run(`UPDATE receipts SET body_json = '{"edited":true}' WHERE user_id = ? AND seq = 2`, fx.users[0]!) })
    FileKekProvider.generate(join(broken, 'keys', 'qed.kek'))
    initKeys({ env: benv, purposes: ['backup', 'migration-copy'] })
    const bnode = (script: string, args: string[]) => { const r = spawnSync(process.execPath, [join(APP, 'scripts', script), ...args], { encoding: 'utf8', env: benv, cwd: broken, timeout: 300_000 }); return { code: r.status, out: `${r.stdout}${r.stderr}` } }
    expect(bnode('backup.ts', ['create']).code).toBe(0)
    const manifest = readdirSync(benv.QED_BACKUP_DIR).find((n) => n.endsWith('.manifest.json'))!
    const id = manifest.replace('.manifest.json', '')
    const strict = bnode('checkpoint.ts', ['restore-check', '--manifest', join(benv.QED_BACKUP_DIR, manifest), '--backup', id, '--strict'])
    expect(strict.code).toBe(1)
    expect(strict.out).toMatch(/the backup's restored copy does not verify/)
    const paper = bnode('checkpoint.ts', ['restore-check', '--manifest', join(benv.QED_BACKUP_DIR, manifest), '--backup', id])
    expect(paper.code, paper.out).toBe(0)
    expect(readFileSync(join(benv.QED_BACKUP_DIR, 'checkpoints', 'restores.jsonl'), 'utf8')).toMatch(/the backup's restored copy does not verify/)
  }, 300_000)
  it('round 3: the room helper counts the scratch copy of a backup (start-room.ts restore-check --manifest)', () => {
    const manifest = readdirSync(env.QED_BACKUP_DIR).find((n) => n.endsWith('.manifest.json'))!
    const ok = node('start-room.ts', ['restore-check', '--manifest', join(env.QED_BACKUP_DIR, manifest)])
    expect(ok.code, ok.out).toBe(0)
    expect(ok.out).toMatch(/room to start/)
    const m = JSON.parse(readFileSync(join(env.QED_BACKUP_DIR, manifest), 'utf8')) as { plaintext: { bytes: number } }
    m.plaintext.bytes = Number.MAX_SAFE_INTEGER
    const huge = join(data, 'huge', manifest); mkdirSync(join(data, 'huge'), { recursive: true }); writeFileSync(huge, JSON.stringify(m))
    const short = node('start-room.ts', ['restore-check', '--manifest', huge])
    expect(short.code).toBe(75)
    expect(short.out).toMatch(/no room/)
  }, 120_000)
  it('round 4: in live, a paper backup is refused by its store\'s money mode (ADR-1 A4) on the scratch copy, before anything is restored; the live database is byte-identical', () => {
    const manifest = readdirSync(env.QED_BACKUP_DIR).find((n) => n.endsWith('.manifest.json'))!
    const id = manifest.replace('.manifest.json', '')
    const before = live()
    const liveEnv = { ...env, QED_MONEY_MODE: 'live', QED_PUBLIC_ORIGIN: 'https://qed-test.example.tech' }
    const r = spawnSync(process.execPath, [join(APP, 'scripts', 'checkpoint.ts'), 'restore-check', '--manifest', join(env.QED_BACKUP_DIR, manifest), '--backup', id], { encoding: 'utf8', env: liveEnv, cwd: data, timeout: 300_000 })
    expect(r.status).toBe(1)
    expect(`${r.stdout}${r.stderr}`).toMatch(/the backup is not a live store/)
    expect(live()).toBe(before)
  }, 300_000)
  it('mark-restored lets the mark follow the restored chains', () => {
    expect(node('checkpoint.ts', ['sign']).code).toBe(0)
    const m = node('checkpoint.ts', ['mark-restored', '--db', env.QED_DB, '--backup', 'bk-20990101T000000Z-abcdef'])
    expect(m.code, m.out).toBe(0)
    expect(JSON.parse(readFileSync(join(data, 'signing', 'checkpoint-mark.json'), 'utf8')).restored).toMatchObject({ backup: 'bk-20990101T000000Z-abcdef' })
  }, 300_000)
})
