/**
 * Room to start (R17 hygiene, M1; server/start-room.ts): `node scripts/start-room.ts <wallet-archive | migration | restore-check> [--wallet-data <dir>] [--db <path>] [--manifest <path>]`.
 * The supervisor runs it before the wallet-service archive and before the migration. Exit 0: there is room (after retention's prune
 * if it was needed and retention is on). Exit 75 (ROOM_SHORT_EXIT_CODE, which no crash produces; exit 1 is an uncaught error) with its `no room` line: there is not room, and the line names the disk, its free space and what is needed.
 * Retention here is the same switch as for backups (server/backup-retention.ts retentionOn): it prunes the `bk-*` backups, and the old
 * wallet-service archives and migration copies by their own rule (server/space-retention.ts).
 */
import { rmSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { policyFromEnv, retentionOn } from '../server/backup-retention.ts'
import { loadConfig } from '../server/core.ts'
import { keyPaths, migrationCopyDir } from '../server/key-config.ts'
import { pruneLocal } from '../server/offsite.ts'
import { archiveVerifier } from '../server/archive-verify.ts'
import { pruneMigrationCopies, pruneWalletArchives } from '../server/space-retention.ts'
import { ROOM_SHORT_EXIT_CODE, migrationBytes, migrationPending, restoreCheckBytes, roomForStart, walletBytes, walletNeededBytes } from '../server/start-room.ts'
import { readManifest } from '../server/backup.ts'

const out = (o: Record<string, unknown>): void => console.log(JSON.stringify({ ts: new Date().toISOString(), svc: 'room', ...o }))
const { positionals, values: v } = parseArgs({ allowPositionals: true, options: { 'wallet-data': { type: 'string' }, db: { type: 'string' }, manifest: { type: 'string' } } })
const what = positionals[0]
try {
  const retention = retentionOn(process.env), policy = policyFromEnv(process.env)
  const paths = keyPaths()
  const dbPath = resolve(v.db ?? loadConfig().dbPath)
  const prune = (): { deleted: number } => {
    const now = Date.now()
    const a = pruneLocal(paths.backupDir, policy, (p) => unlinkSync(p))
    const b = pruneMigrationCopies(migrationCopyDir(dbPath), now, (p) => unlinkSync(p))
    const c = pruneWalletArchives(join(paths.backupDir, 'wallet-service'), now, (p) => rmSync(p, { recursive: true, force: true }), archiveVerifier(join(paths.backupDir, 'wallet-service')))
    for (const x of [a, b, c]) if (x.refused) out({ level: 'warn', event: 'retention refused', reason: x.refused })
    return { deleted: a.deleted.length + b.deleted.length + c.deleted.length }
  }
  const log = (line: string): void => out({ level: 'warn', event: 'retention before start', msg: line })
  let r: { ok: boolean; reason?: string }
  if (what === 'wallet-archive') {
    const dir = v['wallet-data']
    if (!dir) throw new Error('--wallet-data is required')
    const bytes = walletBytes(resolve(dir))
    r = bytes === 0 ? { ok: true } : roomForStart({ what: 'the wallet-service archive', folders: [join(paths.backupDir, 'wallet-service')], neededBytes: walletNeededBytes(bytes), retention, prune, log })
  } else if (what === 'migration') {
    r = !migrationPending(dbPath) ? { ok: true } : roomForStart({ what: 'the migration and its sealed copy', folders: [...new Set([dirname(dbPath), migrationCopyDir(dbPath)])], neededBytes: migrationBytes(dbPath), retention, prune, log })
  } else if (what === 'restore-check') {
    // R17 (ADR-6 A5, review round 3): the restore's checkpoint check opens the backup in a scratch folder under the temporary folder
    if (!v.manifest) throw new Error('--manifest is required')
    const { m } = readManifest(v.manifest)
    r = roomForStart({ what: 'the restore\'s checkpoint check (a scratch copy of the backup)', folders: [tmpdir()], neededBytes: restoreCheckBytes(m.plaintext.bytes), retention, prune, log })
  } else throw new Error('usage: start-room.ts <wallet-archive | migration | restore-check> [--wallet-data <dir>] [--db <path>] [--manifest <path>]')
  if (r.ok) out({ level: 'info', event: 'room to start', what })
  else { out({ level: 'error', event: 'no room', what, reason: r.reason }); process.exitCode = ROOM_SHORT_EXIT_CODE } // not process.exit(): a pending write to the pipe must be flushed, the line is the signal
} catch (e) { out({ level: 'error', event: 'no room check', reason: e instanceof Error ? e.message : String(e) }); process.exitCode = 2 }
