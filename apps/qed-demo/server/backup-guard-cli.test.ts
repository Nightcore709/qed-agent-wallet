/**
 * The real `scripts/backup.ts create` as its own process (R17 hygiene): retentionOn reads the environment, the prune callback
 * removes only this installation's backup folder, a refusal opens the incident and exits 1. The refusal is forced with
 * QED_BACKUP_MARGIN_MB, a margin no disk can meet (the real disk's free space is read, nothing is faked).
 */
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, describe, expect, it } from 'vitest'
import { buildFixture } from './backup-fixture.ts'
import { APP_ROOT } from './core.ts'
import { sqliteOnly } from './pg-sql.fixtures.ts'
const only = sqliteOnly('it backs up the SQLite store file')

const made: string[] = []
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }) })
const bk = (day: number, h: number): string => `bk-202612${String(day).padStart(2, '0')}T${String(h).padStart(2, '0')}0000Z-abcde${h % 10}`
function world() {
  const root = mkdtempSync(join(tmpdir(), 'qed-guardcli-')); chmodSync(root, 0o700); made.push(root)
  const data = join(root, 'data'); mkdirSync(data, { mode: 0o700 })
  const db = join(data, 'qed.db'); buildFixture(db)
  const backups = join(root, 'backups'), other = join(root, 'elsewhere')
  mkdirSync(backups, { recursive: true, mode: 0o700 }); mkdirSync(other, { recursive: true, mode: 0o700 })
  const env: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: root, QED_DB: db, QED_KEY_DIR: join(root, 'keys'), QED_BACKUP_DIR: backups }
  const run = (args: string[], extra: Record<string, string> = {}) => spawnSync(process.execPath, [join(APP_ROOT, 'scripts', 'backup.ts'), ...args], { encoding: 'utf8', env: { ...env, ...extra } })
  expect(run(['init-keys']).status).toBe(0)
  // ten old hourly backups on four days, in the installation's own folder and in another folder
  const old = (dir: string): string[] => { const ids: string[] = []; for (const [d, h] of [[1, 1], [1, 2], [2, 1], [2, 2], [3, 1], [3, 2], [4, 1], [4, 2], [5, 1], [5, 2]] as const) { const id = bk(d, h); ids.push(id); writeFileSync(join(dir, `${id}.qedbak`), 'x'); writeFileSync(join(dir, `${id}.manifest.json`), '{}') } return ids }
  old(backups); old(other)
  const open = (): { key: string; resolved_at: number | null }[] => { const d = new DatabaseSync(db, { readOnly: true }); try { return d.prepare('SELECT key, resolved_at FROM incidents').all() as never } finally { d.close() } }
  return { run, backups, other, db, open, names: (d: string) => readdirSync(d).filter((n) => n.endsWith('.qedbak')).length }
}
const HUGE = { QED_BACKUP_MARGIN_MB: '900000000' }

describe('scripts/backup.ts create: the free-space guard, as a command', () => {
  describe.skipIf(only.skip)('SQLite file' + only.note, () => { it('local installation, retention unset (off): refused, exit 1, the reason named, an incident opened, nothing pruned', () => {
    const w = world()
    const r = w.run(['create'], HUGE)
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/backup: insufficient_space: Not enough free space for a backup/)
    expect(r.stderr).toMatch(/Backup retention is off/)
    expect(w.names(w.backups)).toBe(10)
    expect(w.open()).toEqual([{ key: 'backup-space', resolved_at: null }])
  }) })
  describe.skipIf(only.skip)('SQLite file' + only.note, () => { it('under a public origin retention is on by default: the old backups are pruned (the newest three kept), then the refusal stands; another folder is never pruned', () => {
    const w = world()
    const r = w.run(['create'], { ...HUGE, QED_PUBLIC_ORIGIN: 'https://qed.example.tech' })
    expect(r.status).toBe(1)
    expect(r.stdout + r.stderr).toMatch(/retention pruned \d+ files from .*backups/)
    expect(w.names(w.backups)).toBeLessThan(10)
    expect(w.names(w.backups)).toBeGreaterThanOrEqual(3)
    expect(existsSync(join(w.backups, `${bk(5, 2)}.qedbak`))).toBe(true) // the newest
    expect(w.names(w.other)).toBe(10)
    expect(w.open()[0]).toMatchObject({ key: 'backup-space', resolved_at: null })
  }) })
  it('QED_BACKUP_RETENTION=off under a public origin prunes nothing', () => {
    const w = world()
    const r = w.run(['create'], { ...HUGE, QED_PUBLIC_ORIGIN: 'https://qed.example.tech', QED_BACKUP_RETENTION: 'off' })
    expect(r.status).toBe(1)
    expect(w.names(w.backups)).toBe(10)
  })
  it('--out another folder: retention never prunes it, nor the installation\'s own folder on its behalf', () => {
    const w = world()
    const r = w.run(['create', '--out', w.other], { ...HUGE, QED_PUBLIC_ORIGIN: 'https://qed.example.tech' })
    expect(r.status).toBe(1)
    expect(r.stdout + r.stderr).toMatch(/retention does not prune .*elsewhere/)
    expect(w.names(w.other)).toBe(10); expect(w.names(w.backups)).toBe(10)
  })
  describe.skipIf(only.skip)('SQLite file' + only.note, () => { it('with room, the backup is made and a refusal\'s incident closes', () => {
    const w = world()
    expect(w.run(['create'], HUGE).status).toBe(1)
    const r = w.run(['create'], { QED_BACKUP_MARGIN_MB: '1' })
    expect(r.status, r.stderr).toBe(0)
    expect(w.open()).toEqual([{ key: 'backup-space', resolved_at: expect.any(Number) }])
  }) })
  it('a bad QED_BACKUP_MARGIN_MB is refused with its name', () => {
    const w = world()
    const r = w.run(['create'], { QED_BACKUP_MARGIN_MB: 'lots' })
    expect(r.status).toBe(1); expect(r.stderr).toContain('QED_BACKUP_MARGIN_MB')
  })
})
