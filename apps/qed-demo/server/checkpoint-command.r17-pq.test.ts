/**
 * ADR-6 decision 9 with A5 and A6, end to end: the supervisor's command (scripts/checkpoint.ts) in a folder of its own
 * (never the real ~/.qed): the first run makes the installation and its four signing keys and signs; `verify` checks the
 * set; a cut tail is refused with exit 1, recorded beside the backups and raised as an incident in the database; a
 * restore checks against a set read from a folder. And the supervisor's wiring: a checkpoint before each scheduled
 * backup that the backup never waits on for long (A6), the restore's check (A5), and the clock for rarer backups.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { buildFixture } from './backup-fixture.ts'
import { asWriter } from './checkpoint.fixtures.ts'
import { openDb } from './core.ts'
import { FileKekProvider } from './keys.ts'
import { sqliteOnly } from './pg-sql.fixtures.ts'
const only = sqliteOnly('it signs and checks the backups of the SQLite store file')

const APP = join(import.meta.dirname, '..')
const root = mkdtempSync(join(tmpdir(), 'qed-checkpoint-command-'))
afterAll(() => { rmSync(root, { recursive: true, force: true }) })
const db = join(root, 'app', 'qed.db'), keys = join(root, 'keys'), backups = join(root, 'backups')
const fx = buildFixture(db, { households: 2, entries: 3 })
FileKekProvider.generate(join(keys, 'qed.kek'))
const env = { PATH: process.env.PATH ?? '', HOME: root, QED_DB: db, QED_KEY_DIR: keys, QED_BACKUP_DIR: backups }
const run = (...args: string[]) => {
  const r = spawnSync(process.execPath, [join(APP, 'scripts', 'checkpoint.ts'), ...args], { encoding: 'utf8', cwd: root, env, timeout: 120_000 })
  return { code: r.status, lines: `${r.stdout}${r.stderr}`.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) as Record<string, unknown> } catch { return { raw: l } } }) }
}

describe.skipIf(only.skip)('scripts/checkpoint.ts' + only.note, () => {
  it('the first run makes the installation and one key per purpose, says each fingerprint, and signs', () => {
    const r = run('sign')
    expect(r.code, JSON.stringify(r.lines)).toBe(0)
    const made = r.lines.filter((l) => /signing key made/.test(String(l.event)))
    expect(made.map((l) => [l.purpose, l.algorithm])).toEqual([['qed/stamp/v1', 'id-MLDSA65-Ed25519-SHA512'], ['qed/checkpoint/v1', 'id-MLDSA65-Ed25519-SHA512'], ['qed/checkpoint-daily/v1', 'id-MLDSA65-Ed25519-SHA512'], ['qed/checkpoint-daily/v1', 'SLH-DSA-SHA2-192s']])
    for (const l of made) expect(l.fingerprint).toMatch(/^[0-9a-f]{64}$/)
    expect(r.lines.find((l) => l.event === 'checkpoint signed')).toMatchObject({ sequence: 1, kind: 'daily', chains: 2 })
    expect(existsSync(join(root, 'signing', 'installation.json'))).toBe(true)
  }, 120_000)
  it('verify checks the set beside the backups against this host\'s statements and log', () => {
    expect(run('verify').lines.find((l) => l.event === 'the checkpoints verify')).toMatchObject({ count: 1 })
  }, 120_000)
  it('a cut tail: exit 1, nothing signed, the refusal recorded beside the backups and an incident open in the database', () => {
    asWriter(db, (d) => { d.run('DELETE FROM receipts WHERE user_id = ? AND seq = (SELECT MAX(seq) FROM receipts WHERE user_id = ?)', fx.users[0]!, fx.users[0]!) })
    const r = run('sign')
    expect(r.code).toBe(1)
    expect(r.lines.find((l) => /checkpoint refused/.test(String(l.event)))).toBeTruthy()
    expect(readFileSync(join(backups, 'checkpoints', 'refused.jsonl'), 'utf8')).toMatch(/rows where/)
    const i = openDb(db); try { expect(i.get<{ title: string }>(`SELECT title FROM incidents WHERE key = 'checkpoint-refused' AND resolved_at IS NULL`)?.title).toMatch(/A checkpoint was refused/) } finally { i.close() }
    expect(JSON.parse(readFileSync(join(root, 'signing', 'checkpoint-mark.json'), 'utf8')).sequence).toBe(1)
  }, 120_000)
  it('a restore in paper checks against a set read from a folder, warns and records; mark-restored then lets the mark follow', () => {
    const r = run('restore-check', '--db', db, '--backup', 'bk-20990101T000000Z-abcdef', '--from', join(backups, 'checkpoints'))
    expect(r.code, JSON.stringify(r.lines)).toBe(0)
    expect(r.lines.filter((l) => l.level === 'warn').map((l) => String(l.warning)).join('\n')).toMatch(/has \d+ rows where checkpoint 1 signed/)
    expect(readFileSync(join(backups, 'checkpoints', 'restores.jsonl'), 'utf8')).toMatch(/bk-20990101T000000Z-abcdef/)
    expect(run('sign').code).toBe(1) // the check marks nothing: until mark-restored, the cut tail is still refused
    expect(run('mark-restored', '--db', db, '--backup', 'bk-20990101T000000Z-abcdef').code).toBe(0)
    expect(run('sign').lines.find((l) => l.event === 'checkpoint signed')).toMatchObject({ sequence: 2 })
  }, 120_000)
})

describe('the supervisor\'s wiring (A5, A6)', () => {
  const t = readFileSync(join(APP, 'scripts', 'deploy', 'supervise.ts'), 'utf8')
  const fn = (name: string) => t.slice(t.indexOf(`async function ${name}(`), t.indexOf('\n}\n', t.indexOf(`async function ${name}(`)))
  it('a checkpoint before each scheduled backup, which the backup waits on for two minutes at most and whatever its result', () => {
    const b = fn('scheduledBackup')
    expect(b.indexOf("Promise.race([scheduledCheckpoint('before the backup'), sleep(120_000)])")).toBeGreaterThan(0)
    expect(b.indexOf('Promise.race')).toBeLessThan(b.indexOf("runOnce('backup'"))
    expect(t).toMatch(/\.then\(\(c\) => \{ if \(c\.code !== 0\) say\('error', 'checkpoint refused or failed/)
  })
  it('the restore checks its checkpoints BEFORE the live database is touched, and sets the mark after its verify (review B)', () => {
    const r = fn('restoreIfAsked')
    expect(r.indexOf("'restore-check', '--manifest'")).toBeLessThan(r.indexOf("runOnce('restore'"))
    expect(r.indexOf("'mark-restored'")).toBeGreaterThan(r.indexOf("runOnce('verify'"))
    expect(r.indexOf("'mark-restored'")).toBeLessThan(r.indexOf('writeFileSync(marker'))
  })
  it('a clock signs hourly when backups are off or rarer than hourly', () => {
    expect(t).toMatch(/if \(BACKUP_EVERY_MIN === 0 \|\| BACKUP_EVERY_MIN > 60\) setInterval\(\(\) => \{ if \(running\) void scheduledCheckpoint\('hourly'\) \}, 3_600_000\)\.unref\(\)/)
  })
})
