/**
 * The disaster-recovery drill (R17 platform lane, mandate section 11): take a backup of a running database, destroy the
 * scratch copy, restore the backup into a NEW path with only the backups and the key (in the environment), run `verify` (every
 * household's ledger and receipt chain), and state the recovery point and the recovery time it measured.
 *
 *   node scripts/dr-drill.ts [--households 200] [--entries 40] [--gap-seconds 2] [--out report.json] [--keep] [--seed-fail]
 *
 * Isolated: a new scratch folder, a fixture of paper data built with the application's own code, scratch keys; it never opens the
 * review database or any file outside the scratch folder. SQLite today; the database lane adds the Postgres drill beside this one.
 * What it states:
 *   recovery point (RPO): the backup's snapshot time. Everything committed after it is lost; the drill commits writes after the
 *     backup, waits --gap-seconds, "loses the disk", and counts how many of them the restore lacks and how old the oldest is. In
 *     service the loss is bounded by the backup interval (QED_BACKUP_EVERY_MIN) plus the time to take a backup: the report
 *     carries both the measured loss and that bound.
 *   recovery time (RTO): from the loss to a verified database at the new path: the restore process, then `verify`.
 * --seed-fail breaks one receipt in the live copy BEFORE the backup (the drill's proof that it can fail): `verify` must then
 * exit 1, and the drill exits 1.
 * Exit 0 only if every check passed.
 */
import './lib/scratch-first.ts'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { createBackup, type BackupResult } from '../server/backup.ts'
import { buildFixture, FIXTURE_T0, lateWrite } from '../server/backup-fixture.ts'
import { APP_ROOT, openDb } from '../server/core.ts'
import { FileKekProvider, Keyring } from '../server/keys.ts'
import { requireScratch } from './lib/scratch-only.ts'

requireScratch('dr-drill')

const { values: v } = parseArgs({ options: { households: { type: 'string' }, entries: { type: 'string' }, 'gap-seconds': { type: 'string' }, out: { type: 'string' }, keep: { type: 'boolean' }, 'seed-fail': { type: 'boolean' }, 'backup-every-min': { type: 'string' } } })
const households = Number(v.households ?? 200), entries = Number(v.entries ?? 40), gapS = Number(v['gap-seconds'] ?? 2)
const everyMin = Number(v['backup-every-min'] ?? 60)
const MAIN = join(APP_ROOT, 'server', 'main.ts'), BACKUP_CLI = join(APP_ROOT, 'scripts', 'backup.ts')
const ms = (t0: number): number => Math.round((performance.now() - t0) * 10) / 10
const sleep = (n: number): Promise<void> => new Promise((r) => setTimeout(r, n))
const checks: { name: string; ok: boolean; detail: string }[] = []
const check = (name: string, ok: boolean, detail: string): void => { checks.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${detail}`) }
const countRef = (p: string, like: string): number => { const d = new DatabaseSync(p, { readOnly: true }); try { return Number((d.prepare('SELECT COUNT(*) n FROM entries WHERE ref LIKE ?').get(like) as { n: number }).n) } finally { d.close() } }
const receiptsIn = (p: string): number => { const d = new DatabaseSync(p, { readOnly: true }); try { return Number((d.prepare('SELECT COUNT(*) n FROM receipts').get() as { n: number }).n) } finally { d.close() } }

const root = mkdtempSync(join(tmpdir(), 'qed-dr-drill-'))
const live = join(root, 'host-a', 'data', 'qed.db'), backups = join(root, 'backups'), keys = join(root, 'host-a', 'keys')
mkdirSync(join(root, 'host-a', 'data'), { recursive: true, mode: 0o700 })
try {
  console.log(`DR drill in ${root} (isolated; paper data; node ${process.version}, SQLite ${process.versions.sqlite}; ${households} households x ${entries} entries)`)
  let t0 = performance.now()
  const fx = buildFixture(live, { households, entries, start: FIXTURE_T0 })
  console.log(`fixture: ${fx.receipts} receipts, ${statSync(live).size} bytes, built in ${ms(t0)} ms`)
  if (v['seed-fail']) {
    // break one receipt in place: drop its append-only guard on a raw connection (the application's own never could)
    const raw = new DatabaseSync(live)
    raw.exec('DROP TRIGGER receipts_no_update')
    raw.exec(`UPDATE receipts SET body_json = '{"amount":1,"tampered":true}' WHERE user_id = 'usr_fx0' AND seq = 3`)
    raw.close()
    console.log('SEEDED FAILURE: one receipt of usr_fx0 was altered before the backup')
  }
  const kek = FileKekProvider.generate(join(keys, 'qed.kek'), { forbiddenFolders: [join(root, 'host-a', 'data'), backups] })
  const ring = Keyring.create(join(keys, 'keyring.json'), kek.load())
  const service = openDb(live) // the running service's own connection stays open during the backup
  t0 = performance.now()
  const b: BackupResult = createBackup({ db: live, outDir: backups, keyring: ring, log: () => {} })
  const backupMs = ms(t0)
  const receiptsAtBackup = receiptsIn(live)
  check('a backup was taken beside the open service', existsSync(b.manifestPath), `${b.manifest.ciphertext.bytes} bytes sealed in ${backupMs} ms; snapshot at ${new Date(b.manifest.snapshotAtMs).toISOString()}`)
  // the service goes on: writes after the backup, spread over the gap, then the loss
  const lateRefs: number[] = []
  for (let i = 0; i < 3; i++) { lateWrite(service, 'usr_fx0', FIXTURE_T0 + 40 * 86_400_000 + i * 1000, `dr-late-${i}`); lateRefs.push(Date.now()); if (i < 2) await sleep((gapS * 1000) / 2) }
  await sleep(0)
  const lastWriteAt = Date.now()
  const secret = readFileSync(join(keys, 'qed.kek'), 'utf8')
  service.close()
  rmSync(join(root, 'host-a'), { recursive: true, force: true })
  const lostAt = performance.now()
  check('the scratch copy is destroyed (database, write-ahead log and keys)', !existsSync(live) && !existsSync(`${live}-wal`) && !existsSync(keys), `${live} no longer exists`)
  // ---- recovery on a new path, a separate process, the key from the environment only
  const restored = join(root, 'host-b', 'data', 'qed.db')
  const env = { PATH: process.env.PATH ?? '', HOME: root }
  t0 = performance.now()
  const rs = spawnSync(process.execPath, [BACKUP_CLI, 'restore', '--manifest', b.manifestPath, '--target', restored, '--live', live, '--keyring', join(backups, 'keyring.json'), '--key-env', 'QED_KEK', '--json'], { encoding: 'utf8', env: { ...env, QED_KEK: secret } })
  const restoreMs = ms(t0)
  check('the backup restores into a new path', rs.status === 0 && existsSync(restored), rs.status === 0 ? `restored in ${restoreMs} ms wall` : `exit ${rs.status}: ${rs.stderr.split('\n')[0]}`)
  t0 = performance.now()
  const ver = spawnSync(process.execPath, [MAIN, 'verify'], { encoding: 'utf8', env: { ...env, QED_DB: restored } })
  const verifyMs = ms(t0)
  const vlines = ver.stdout.trim().split('\n').filter(Boolean)
  // verify prints one line per household, then the movement register's and the house books' lines (R17 ledger): only the household lines are counted; the others can fail the exit status, never be miscounted as households
  const hhLines = vlines.filter((l) => /: ledger .*; receipts /.test(l))
  const good = hhLines.filter((l) => l.includes('ledger consistent') && l.includes('intact')).length
  const rtoMs = Math.round(performance.now() - lostAt)
  check('verify passes: every ledger consistent and every receipt chain intact', ver.status === 0 && good === households && hhLines.length === households, `exit ${ver.status}; ${good} of ${hhLines.length} households consistent and intact; ${verifyMs} ms`)
  const gotReceipts = existsSync(restored) ? receiptsIn(restored) : -1
  const lost = existsSync(restored) ? countRef(restored, 'dr-late-%') : -1
  check('the restore holds what the backup held, and none of what came after', gotReceipts === receiptsAtBackup && lost === 0, `${gotReceipts} receipts restored (${receiptsAtBackup} at the backup); ${3 - Math.max(lost, 0)} of 3 later writes lost, as a backup's recovery point allows`)
  const lossWindowS = Math.round((lastWriteAt - b.manifest.snapshotAtMs) / 100) / 10
  const ok = checks.every((c) => c.ok)
  const report = {
    drill: 'disaster-recovery', engine: 'sqlite', at: new Date().toISOString(), seededFailure: Boolean(v['seed-fail']),
    environment: { node: process.version, sqlite: process.versions.sqlite, platform: process.platform, arch: process.arch },
    fixture: { households, entriesEach: entries, receipts: receiptsAtBackup, databaseBytes: statSync(restored).size },
    recoveryPoint: { snapshotAt: new Date(b.manifest.snapshotAtMs).toISOString(), measuredLossWindowSeconds: lossWindowS, writesLost: 3 - Math.max(lost, 0), boundInService: `backup interval (${everyMin} min at QED_BACKUP_EVERY_MIN=${everyMin}) plus the time to take a backup (${backupMs} ms here)` },
    // m10: a time is claimed as a RECOVERY time only when the restore verified; otherwise it is the time to the end of a failed attempt
    assumedBackupIntervalMinutes: everyMin, verified: ok,
    recoveryTime: ok ? { backupMs, restoreProcessMs: restoreMs, verifyMs, lossToVerifiedMs: rtoMs } : { backupMs, restoreProcessMs: restoreMs, verifyMs, lossToVerifiedMs: null, failedAttemptMs: rtoMs },
    checks, ok,
  }
  if (v.out) writeFileSync(v.out, `${JSON.stringify(report, null, 1)}\n`)
  console.log(ok
    ? `DRILL PASSED: ${checks.length} of ${checks.length} checks. Assumed backup interval: ${everyMin} min (QED_BACKUP_EVERY_MIN, from --backup-every-min). Recovery point: the backup's snapshot (${lossWindowS} s before the last write; in service at most ${everyMin} min plus a backup). Recovery time measured: ${rtoMs} ms from the loss to a verified database (restore ${restoreMs} ms, verify ${verifyMs} ms) for ${report.fixture.databaseBytes} bytes.${v.out ? ` Report ${v.out}` : ''}`
    : `DRILL FAILED: ${checks.filter((c) => c.ok).length} of ${checks.length} checks passed. NOT verified: no recovery point and no recovery time is claimed (the failed attempt took ${rtoMs} ms). Failed: ${checks.filter((c) => !c.ok).map((c) => c.name).join('; ')}.${v.out ? ` Report ${v.out}` : ''}`)
  process.exitCode = ok ? 0 : 1
} finally {
  if (!v.keep) rmSync(root, { recursive: true, force: true })
  else console.log(`kept: ${root}`)
}
