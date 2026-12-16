/**
 * R17 hygiene, parts 1 and 2: free space before a backup (server/backup-guard.ts), retention on by default under a public origin
 * (server/backup-retention.ts retentionOn), retention run when a backup was refused for lack of space, and the rules that stop
 * retention removing the newest three backups, a migration copy, a before-restore copy, a damaged-* folder or a wallet-service
 * archive (server/offsite.ts pruneLocal). The disk itself is real in the rehearsal (docs in the lane report); here it is a reader.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { BACKUP_MARGIN_BYTES, backupMarginBytes, backupSpaceCheck, guardedBackup, liveDbBytes, newestBackupBytes, SpaceRefused } from './backup-guard.ts'
import { policyFromEnv, retentionOn } from './backup-retention.ts'
import { openDb } from './core.ts'
import { incidentOpen, incidentsView } from './incidents.ts'
import { pruneLocal } from './offsite.ts'
import { sqliteOnly } from './pg-sql.fixtures.ts'
const only = sqliteOnly('it counts the SQLite file\'s live pages')

const MB = 1024 * 1024
const made: string[] = []
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }) })
const scratch = (): string => { const d = mkdtempSync(join(tmpdir(), 'qed-guard-')); made.push(d); return d }
const bkId = (t: number): string => `bk-${new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')}-abcdef`
/** A backup folder: `n` hourly backups ending at `end`, each pair of files `bytes` in size. */
function backups(dir: string, n: number, end: number, bytes = 10): string[] {
  mkdirSync(dir, { recursive: true })
  const ids: string[] = []
  for (let i = n - 1; i >= 0; i--) {
    const id = bkId(end - i * 3_600_000)
    writeFileSync(join(dir, `${id}.qedbak`), Buffer.alloc(bytes)); writeFileSync(join(dir, `${id}.manifest.json`), '{}')
    ids.push(id)
  }
  return ids
}

describe('retention is on by default under a public origin', () => {
  it('a public origin turns it on unless it is explicitly off; a local installation keeps today\'s default (off)', () => {
    expect(retentionOn({})).toBe(false)
    expect(retentionOn({ QED_BACKUP_RETENTION: '' })).toBe(false)
    expect(retentionOn({ QED_PUBLIC_ORIGIN: 'https://qed.example.tech' })).toBe(true)
    expect(retentionOn({ QED_PUBLIC_ORIGIN: 'https://qed.example.tech', QED_BACKUP_RETENTION: '' })).toBe(true)
    expect(retentionOn({ QED_PUBLIC_ORIGIN: 'https://qed.example.tech', QED_BACKUP_RETENTION: 'off' })).toBe(false)
    expect(retentionOn({ QED_PUBLIC_ORIGIN: 'https://qed.example.tech', QED_BACKUP_RETENTION: ' OFF ' })).toBe(false)
    expect(retentionOn({ QED_BACKUP_RETENTION: 'on' })).toBe(true)
    expect(retentionOn({ QED_PUBLIC_ORIGIN: 'https://qed.example.tech', QED_BACKUP_RETENTION: 'on' })).toBe(true)
    expect(() => retentionOn({ QED_PUBLIC_ORIGIN: 'https://qed.example.tech', QED_BACKUP_RETENTION: 'maybe' })).toThrow('"on" or "off"')
    expect(policyFromEnv({})).toEqual({ hourly: 0, daily: 7, weekly: 4, monthly: 3 })
  })
})

describe('pruneLocal never removes what retention must not', () => {
  const T = Date.parse('2026-12-10T12:00:00Z')
  it('keeps the newest three backups even with every count at 0, and only ever lists bk-* pairs in the backup folder', () => {
    const dir = scratch()
    const ids = backups(dir, 10, T)
    const r = pruneLocal(dir, { hourly: 0, daily: 0, weekly: 0, monthly: 0 }, (p) => rmSync(p), 3, T + 3_600_000 * 24)
    const left = readdirSync(dir).filter((n) => n.endsWith('.qedbak')).map((n) => n.slice(0, -'.qedbak'.length)).sort()
    expect(left).toEqual(ids.slice(-3).sort())
    expect(r.deleted.length).toBe(14) // seven backups, two files each
    expect(readdirSync(dir).length).toBe(6)
  })
  it('keeps a migration copy, a before-restore copy, a damaged-* folder and a wallet-service archive', () => {
    const dir = scratch()
    backups(dir, 6, T)
    const extra = ['mc-20261201T000000Z-abcdef.qedbak', 'mc-20261201T000000Z-abcdef.manifest.json', 'before-restore-20261201T000000Z.qedbak', 'before-restore-20261201T000000Z.manifest.json']
    for (const n of extra) writeFileSync(join(dir, n), 'x')
    for (const d of ['damaged-20261201', 'wallet-service/ar-20261201T000000Z-abcdef']) mkdirSync(join(dir, d), { recursive: true })
    writeFileSync(join(dir, 'damaged-20261201', 'bk-20260101T000000Z-abcdef.qedbak'), 'x'); writeFileSync(join(dir, 'wallet-service', 'ar-20261201T000000Z-abcdef', 'archive.json'), '{}')
    pruneLocal(dir, { hourly: 0, daily: 0, weekly: 0, monthly: 0 }, (p) => rmSync(p), 3, T + 86_400_000)
    const names = readdirSync(dir)
    for (const n of [...extra, 'damaged-20261201', 'wallet-service']) expect(names).toContain(n)
    expect(readdirSync(join(dir, 'damaged-20261201'))).toEqual(['bk-20260101T000000Z-abcdef.qedbak'])
    expect(readdirSync(join(dir, 'wallet-service', 'ar-20261201T000000Z-abcdef'))).toEqual(['archive.json'])
    expect(names.filter((n) => /^bk-.*\.qedbak$/.test(n)).length).toBe(3)
  })
})

describe('backupSpaceCheck', () => {
  const dir = scratch()
  const T = Date.parse('2026-12-10T12:00:00Z')
  backups(dir, 3, T, 100 * MB)
  it('the newest backup\'s size is read from the folder; with no backup yet the database\'s size stands in', () => {
    expect(newestBackupBytes(dir, 0)).toBe(100 * MB + 2)
    expect(newestBackupBytes(join(dir, 'nothing-here'), 7 * MB)).toBe(7 * MB)
  })
  it('needs twice the newest backup plus the margin, and says so in plain words', () => {
    const need = 2 * (100 * MB + 2) + BACKUP_MARGIN_BYTES
    const read = (free: number) => () => ({ freeBytes: free, totalBytes: 5000 * MB })
    expect(backupSpaceCheck({ backupDir: dir, tempDir: dir, dbBytes: 0, read: read(need) }).ok).toBe(true)
    const no = backupSpaceCheck({ backupDir: dir, tempDir: dir, dbBytes: 0, read: read(need - 1) })
    expect(no.ok).toBe(false)
    expect(no.reason).toMatch(/Not enough free space for a backup/)
    expect(no.reason).toContain(`${Math.floor((need - 1) / MB)} MB free`)
    expect(no.reason).toMatch(/No backup was made/)
    expect(no.reason).toMatch(/services keep running/)
  })
  it('M2: a database far larger than its newest backup sets the need (twice the larger, plus the margin)', () => {
    const read = (free: number) => () => ({ freeBytes: free, totalBytes: 9000 * MB })
    const need = 2 * 1000 * MB + BACKUP_MARGIN_BYTES // a 1,000 MB database, a 100 MB newest backup
    expect(backupSpaceCheck({ backupDir: dir, tempDir: dir, dbBytes: 1000 * MB, read: read(need) }).ok).toBe(true)
    const no = backupSpaceCheck({ backupDir: dir, tempDir: dir, dbBytes: 1000 * MB, read: read(need - 1) })
    expect(no.ok).toBe(false)
    expect(no.neededBytes).toBe(need)
    expect(no.reason).toContain('live database')
    expect(backupSpaceCheck({ backupDir: dir, tempDir: dir, dbBytes: 10 * MB, read: read(2 * (100 * MB + 2) + BACKUP_MARGIN_BYTES) }).ok).toBe(true) // a small database: the newest backup still sets it
  })
  describe.skipIf(only.skip)('SQLite file' + only.note, () => { it('M2: the live pages are counted, not the file: a big file with free pages inside is small', () => {
    const d = scratch(), path = join(d, 'x.db')
    const db = openDb(path)
    db.exec("CREATE TABLE bulk (v TEXT)")
    db.tx(() => { for (let i = 0; i < 4000; i++) db.run('INSERT INTO bulk VALUES (?)', 'x'.repeat(2000)) })
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    const full = liveDbBytes(path)
    db.exec('DELETE FROM bulk'); db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    const fileSize = statSync(path).size, live = liveDbBytes(path)
    db.close()
    expect(fileSize).toBeGreaterThan(full * 0.9) // the file did not shrink
    expect(live).toBeLessThan(full / 4) // the live pages did
    expect(liveDbBytes(join(d, 'nothing.db'))).toBe(0)
  }) })
  it('the margin can be set (QED_BACKUP_MARGIN_MB) and is checked', () => {
    expect(backupMarginBytes({})).toBe(256 * MB)
    expect(backupMarginBytes({ QED_BACKUP_MARGIN_MB: '10' })).toBe(10 * MB)
    expect(() => backupMarginBytes({ QED_BACKUP_MARGIN_MB: '-1' })).toThrow('QED_BACKUP_MARGIN_MB')
  })
  it('checks the folder the snapshot is made in as well, when it is on another file system', () => {
    const other = scratch()
    const read = (p: string) => ({ freeBytes: p === other ? 1 * MB : 5000 * MB, totalBytes: 5000 * MB })
    const c = backupSpaceCheck({ backupDir: dir, tempDir: other, dbBytes: 0, read })
    expect(c.ok).toBe(false)
    expect(c.reason).toContain(other)
  })
})

describe('guardedBackup', () => {
  const T = Date.parse('2026-12-10T12:00:00Z')
  const policy = { hourly: 0, daily: 1, weekly: 0, monthly: 0 }
  /** A fake disk: free space shrinks as the folder fills and grows when files go (1 byte of file = 1 byte of disk). */
  function world(opts: { retention: boolean; freeMb: number; backupMb?: number; count?: number }) {
    const dir = scratch()
    const ids = backups(dir, opts.count ?? 8, T, (opts.backupMb ?? 100) * MB)
    const db = openDb(':memory:')
    const log: string[] = []
    let freed = 0
    const w = {
      dir, db, log, ids, made: 0,
      read: () => ({ freeBytes: opts.freeMb * MB + freed, totalBytes: 5000 * MB }),
      create: () => { w.made++; backups(dir, 1, T + 3_600_000 * (w.made + 10), 1) ; return 'created' },
      prune: () => { const r = pruneLocal(dir, policy, (p) => { freed += 100 * MB / 2; rmSync(p) }, 3, T + 7_200_000_000 / 100); return { deleted: r.deleted.length } },
      run: () => guardedBackup({ backupDir: dir, tempDir: dir, dbBytes: 0, read: w.read, retention: opts.retention, prune: w.prune, create: w.create, db, now: () => T, log: (l) => log.push(l) }),
    }
    return w
  }

  it('enough room: the backup is made and no incident is opened', () => {
    const w = world({ retention: true, freeMb: 2000 })
    expect(w.run()).toBe('created')
    expect(w.made).toBe(1)
    expect(incidentOpen(w.db, 'backup-space')).toBe(false)
  })

  it('not enough room and retention off: refused with the reason, an incident is opened, nothing is created, nothing is deleted', () => {
    const w = world({ retention: false, freeMb: 300 })
    expect(() => w.run()).toThrow(SpaceRefused)
    try { w.run() } catch (e) { expect((e as SpaceRefused).message).toMatch(/Not enough free space for a backup/); expect((e as SpaceRefused).message).toMatch(/retention is off/i) }
    expect(w.made).toBe(0)
    expect(readdirSync(w.dir).length).toBe(16) // every file is still there
    expect(incidentOpen(w.db, 'backup-space')).toBe(true)
    const inc = incidentsView(w.db).open.find((i) => i.key === 'backup-space')!
    expect(inc).toMatchObject({ source: 'backup', resolvedAt: null })
    expect(inc.events.length).toBe(2) // opened, and again on the second refusal: one incident, not two
  })

  it('refused with retention on: the old backups are pruned first, then the backup is tried once more and made; the incident is not left open', () => {
    const w = world({ retention: true, freeMb: 300 })
    expect(w.run()).toBe('created')
    expect(w.made).toBe(1)
    expect(w.log.some((l) => /pruned/i.test(l))).toBe(true)
    expect(incidentOpen(w.db, 'backup-space')).toBe(false)
    expect(readdirSync(w.dir).filter((n) => n.endsWith('.qedbak')).length).toBeLessThan(9)
  })

  it('refused with retention on, and pruning frees too little: refused once more, with the incident open and the newest three backups still there', () => {
    const w = world({ retention: true, freeMb: 10, count: 4 })
    expect(() => w.run()).toThrow(SpaceRefused)
    expect(w.made).toBe(0)
    expect(incidentOpen(w.db, 'backup-space')).toBe(true)
    const left = readdirSync(w.dir).filter((n) => n.endsWith('.qedbak')).sort()
    expect(left.length).toBeGreaterThanOrEqual(3)
    expect(left.slice(-3).map((n) => n.slice(0, -7))).toEqual(w.ids.slice(-3))
  })

  it('the incident closes itself when a later backup succeeds', () => {
    const w = world({ retention: false, freeMb: 300 })
    expect(() => w.run()).toThrow(SpaceRefused)
    expect(incidentOpen(w.db, 'backup-space')).toBe(true)
    const enough = guardedBackup({ backupDir: w.dir, tempDir: w.dir, dbBytes: 0, read: () => ({ freeBytes: 4000 * MB, totalBytes: 5000 * MB }), retention: false, prune: w.prune, create: w.create, db: w.db, now: () => T + 3_600_000, log: () => {} })
    expect(enough).toBe('created')
    expect(incidentOpen(w.db, 'backup-space')).toBe(false)
    expect(incidentsView(w.db).recent[0]).toMatchObject({ key: 'backup-space', resolution: expect.stringMatching(/backup was made/i) })
  })

  it('a backup that fails for another reason is not an incident of this kind, and the error passes through', () => {
    const w = world({ retention: false, freeMb: 4000 })
    expect(() => guardedBackup({ backupDir: w.dir, tempDir: w.dir, dbBytes: 0, read: w.read, retention: false, prune: w.prune, create: () => { throw new Error('boom') }, db: w.db, now: () => T, log: () => {} })).toThrow('boom')
    expect(incidentOpen(w.db, 'backup-space')).toBe(false)
  })

  it('works without a database to record the incident in (a file the tool cannot open): the refusal still stands', () => {
    const w = world({ retention: false, freeMb: 300 })
    expect(() => guardedBackup({ backupDir: w.dir, tempDir: w.dir, dbBytes: 0, read: w.read, retention: false, prune: w.prune, create: w.create, db: null, now: () => T, log: () => {} })).toThrow(SpaceRefused)
  })
})
