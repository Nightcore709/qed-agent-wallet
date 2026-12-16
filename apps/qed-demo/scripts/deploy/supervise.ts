/**
 * The container's process supervisor (docs/DEPLOY.md, "Processes"); the local rehearsals run it too.
 *
 *   node scripts/deploy/supervise.ts
 *
 * One container holds QED's three processes, each in its own process, sharing one volume:
 *   wallet   node chain/serve.ts          loopback only (QED_RAIL_PORT, default 5176), its Anvil chain on loopback (8546)
 *   engine   node server/main.ts engine   no port; the one runner of scheduled work (the lock qed.db.engine-lock)
 *   api      node server/main.ts api      the one public port (PORT, else QED_API_PORT), behind the platform's TLS
 * SQLite is shared by the engine and the API through the volume, so they must run on one machine; the wallet service
 * answers on loopback only (server/rail.ts refuses any other address). Nothing else listens.
 *
 * Before anything starts: the configuration is checked (server/core.ts refuses a wrong origin or relying-party id); the
 * key-encryption key must be there (QED_KEK is written to a private file and this process re-executes without it, so
 * that not even its own initial environment keeps it: R13 review fix F3, server/kek-handoff.ts); the
 * backup and migration-copy keyrings are made if missing (first start) or checked; a restore asked for with
 * QED_RESTORE_MANIFEST is applied once; the stopped wallet service's files are archived under the backup key (when
 * changed since the last archive) and its secrets prepared for sealing. Then the wallet service, the engine (which
 * migrates an older database once, after a sealed copy) and, once the engine runs, the API.
 *
 * A child that exits on its own is restarted after 1, 2, 4 ... 30 s; six exits within ten minutes stop everything and
 * the supervisor exits 1, so that the platform restarts the container. SIGTERM or SIGINT stops the API, then the engine,
 * then the wallet service, each gracefully (QED_STOP_GRACE_MS, default 15000, then SIGKILL), and exits 0; a second
 * signal kills them at once. While the maintenance file exists (QED_MAINTENANCE_FILE, default <data>/MAINTENANCE) the
 * services are stopped and the public port answers 503; removing the file starts them again. QED_BACKUP_EVERY_MIN
 * (default 0, off) takes a sealed backup of the database at that interval beside the running services.
 *
 * Settings (all optional; docs/DEPLOY.md and .env.example list every one the services read):
 *   QED_DATA_DIR   the volume: defaults QED_DB=<data>/app/qed.db, QED_RAIL_DATA=<data>/app, QED_KEY_DIR=<data>/keys,
 *                  QED_BACKUP_DIR=<data>/backups (each used only when not set itself)
 *   QED_WALLET     "on" (default) or "off": start the wallet service
 *   QED_SECRETS_DIR  a private folder outside the volume for the key-encryption key's file (default /run/qed)
 * Output is one line per event, JSON when QED_LOG_FORMAT=json, every child's line passed through server/log.ts's redact.
 *
 * R15 (docs/research/qed-systems-architect/20261128-r15-key-isolation.md): in the container the API and the engine run as
 * a user of their own (QED_API_UID, QED_API_GID, set by the entrypoint), which can read no key. So this supervisor, as the
 * keys' user, migrates the database (with its sealed copy) before the engine starts (`server/main.ts migrate`), makes the
 * wallet service's token and copies it where that user may read it (QED_API_TOKEN_DIR), refuses a wallet file in the
 * shared data folder that is not its own, and probes as that user before the engine and the API start, and again once the
 * wallet service runs (scripts/deploy/isolation-check.ts apiAttempts): a key it can open stops the start. Started in the
 * image as one user (no QED_API_UID), it refuses to start unless QED_ALLOW_SHARED_USER=1.
 */
import { type ChildProcess } from 'node:child_process'
// R17 (ADR-6 A3): every child is started through this spawn: in live it hands the held key to a process of this user on a pipe
import { spawnWithKek as spawn } from '../../server/kek-pipe.ts'
import { takeKekHandOff } from '../../server/handoff.ts'
import { checkBeforeRestore, markAfterRestore } from '../../server/restore-checkpoints.ts'
import { modeRules } from '../../server/mode.ts'
import { childSpecs } from './children.ts'
import { createHash, randomBytes } from 'node:crypto'
import { realpathSync, chmodSync, chownSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { loadConfig } from '../../server/core.ts'
import { livePreflightRefusal } from '../../server/live-preflight.ts'
import { type MoneyMode, processMode } from '../../server/mode.ts'
import { agreeWithStore } from '../../server/store-mode-file.ts'
import { initKeys } from '../../server/key-config.ts'
import { HELPER_TIMEOUT_MS, roomDecision, runHelperProcess } from '../../server/start-room.ts'
import { asApiUser, withoutCaps } from '../../chain/rail/caps.ts'
import { reexecWithoutKek } from '../../server/kek-handoff.ts'
import { pqSelfTest, selfTestRefusal } from '../../server/pq-selftest.ts'
import { type Level, log, redact, relayLine } from '../../server/log.ts'
import { apiAttempts, judgeAttempts, PROBE_SCRIPT, readProcs, runProbe } from './isolation-check.ts'
import { dbNames, plantedLinks } from './db-names.ts'
import { assertNoAdapterEnv, outboxEntryProblem, planUsers, serviceCommand, type Role } from './service-users.ts'
import { writeBackupStatus } from '../../server/backup-status.ts'

// R13 review fix F3 (i): before anything else, QED_KEK goes to a private file and this process re-executes without it.
try { reexecWithoutKek(process.env.QED_SECRETS_DIR ?? '/run/qed') } catch (e) { log('supervisor', 'error', 'key-encryption key refused', { reason: e instanceof Error ? e.message : String(e) }, process.env); process.exit(2) }

const APP = resolve(import.meta.dirname, '..', '..')
const env: NodeJS.ProcessEnv = { ...process.env }
// R17 platform, round 4 (layer 1): the entrypoint moved every credential into /run/qed-outbox files; one still in the environment stops the start (names only). Checked BEFORE the strip below, which would hide it.
try { assertNoAdapterEnv(process.env, 'the supervisor') } catch (e) { log('supervisor', 'error', 'not starting: an adapter credential is in the environment', { reason: e instanceof Error ? e.message : String(e) }, process.env); process.exit(2) }
// R17 ADAPTERS (ADR-3 A1, review M7; layer 2): no child inherits a provider credential, the worker included. The entrypoint puts them in files under /run/qed-outbox (mode 0400, the worker's user); server/outbox-provider-keys.ts reads them there.
for (const k of Object.keys(env)) if (k.startsWith('QED_ADAPTER_')) { delete env[k]; delete process.env[k] }
// The revision this image was built from (the Dockerfile writes REVISION; a checkout has git instead): passed to the
// children, so that the readiness page names it (server/readiness.ts) and every start logs it.
if (!env.QED_REVISION && existsSync(join(APP, 'REVISION'))) { const r = readFileSync(join(APP, 'REVISION'), 'utf8').trim(); if (/^[0-9a-f]{7,40}$/.test(r)) env.QED_REVISION = r }
const say = (level: Level, event: string, fields: Record<string, unknown> = {}): void => log('supervisor', level, event, fields, env)
const fatal = (event: string, fields: Record<string, unknown> = {}): never => { say('error', event, fields); process.exit(2) }
// R17 (ADR-6, decision 13 and amendment A8): before the supervisor prepares a key or starts a child, in every money mode,
// the post-quantum self-test; a missing or wrong primitive stops the start by name.
{ const r = pqSelfTest(), refusal = selfTestRefusal(r, 'the supervisor'); if (refusal) fatal('post-quantum self-test failed', { missing: r.missing, reason: refusal }); say('info', 'post-quantum self-test passed', { checks: r.checks.length, ms: Math.round(r.totalMs * 10) / 10 }) }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ------------------------------------------------------------------------------------------------------------ settings
const data = env.QED_DATA_DIR ? resolve(env.QED_DATA_DIR) : null
if (data) {
  env.QED_DB ??= join(data, 'app', 'qed.db')
  env.QED_RAIL_DATA ??= join(data, 'app')
  env.QED_KEY_DIR ??= join(data, 'keys')
  env.QED_BACKUP_DIR ??= join(data, 'backups')
}
if (env.PORT && !env.QED_API_PORT) env.QED_API_PORT = env.PORT
const dbPath = resolve(env.QED_DB ?? join(APP, 'data', 'qed.db'))
env.QED_DB = dbPath
const railData = resolve(env.QED_RAIL_DATA ?? dirname(dbPath))
env.QED_RAIL_DATA = railData
const wanted = (env.QED_WALLET ?? 'on').toLowerCase()
if (wanted !== 'on' && wanted !== 'off') fatal('QED_WALLET must be "on" or "off"', { was: wanted })
let walletOn = wanted === 'on'
const whole = (name: string, fallback: number, max: number): number => {
  const v = env[name]
  if (v === undefined || v === '') return fallback
  if (!/^\d{1,7}$/.test(v) || Number(v) > max) fatal(`${name} must be a whole number from 0 to ${max}`, { was: v.slice(0, 20) })
  return Number(v)
}
const GRACE_MS = whole('QED_STOP_GRACE_MS', 15_000, 120_000)
env.QED_STOP_GRACE_MS = String(GRACE_MS)
const BACKUP_EVERY_MIN = whole('QED_BACKUP_EVERY_MIN', 0, 10_080)
// Restore drill schedule (hours; 0 = off, the default; 168 = weekly is recommended). Off-host copies (QED_OFFSITE) and
// retention (QED_BACKUP_RETENTION) are off unless set; scripts/backup-offsite.ts reads their settings. The store's access
// key is held back from every long-running child (API, engine, wallet service) and given only to that script.
const DRILL_EVERY_HOURS = whole('QED_DRILL_EVERY_HOURS', 0, 8_760)
const offsiteSecrets: NodeJS.ProcessEnv = {}
for (const k of ['QED_OFFSITE_ACCESS_KEY_ID', 'QED_OFFSITE_SECRET_ACCESS_KEY']) { if (env[k] !== undefined) offsiteSecrets[k] = env[k]; delete env[k]; delete process.env[k] }
const maintenanceFile = resolve(env.QED_MAINTENANCE_FILE ?? join(data ?? dirname(dbPath), 'MAINTENANCE'))

// R15: the API's and the engine's own user (the entrypoint sets both ids when it starts as root, as Railway starts it).
// In the image without them (a host that starts the container as one user) the API could read the wallet's keys: refused
// unless the owner accepts that with QED_ALLOW_SHARED_USER=1. Outside the image (a checkout) everything is one user anyway.
const apiUser = env.QED_API_UID || env.QED_API_GID ? asApiUser(process.execPath, [], env) && { uid: Number(env.QED_API_UID), gid: Number(env.QED_API_GID) } : null
if (!apiUser && env.QED_IN_IMAGE === '1') {
  if (env.QED_ALLOW_SHARED_USER !== '1') fatal('not starting: this container was started as one user, so the API and the engine would run as the wallet service\'s user and could read its keys', { user: process.getuid?.(), fix: 'start the container as root (the image\'s default; the entrypoint drops to unprivileged users itself), or set QED_ALLOW_SHARED_USER=1 to accept running without that isolation (docs/LEAST-PRIVILEGE.md, R15)' })
  say('error', 'isolation: the container was started as one user; the API and the engine can read the wallet service\'s keys (QED_ALLOW_SHARED_USER=1)')
}
const apiTokenDir = apiUser ? resolve(env.QED_API_TOKEN_DIR ?? '/run/qed-api') : null
const tokenCopy = apiTokenDir ? join(apiTokenDir, 'rail.token') : null
// R17 platform (ADR-3 A1), ONE block: the API, the engine and the outbox worker each run as a user of their own (scripts/deploy/service-users.ts),
// sharing the database through one group. The outbox worker's entry is the framework's server/outbox-worker-main.ts unless QED_OUTBOX_ENTRY names another (a path inside the app's own folders).
const outboxEntryRel = env.QED_OUTBOX_ENTRY || 'server/outbox-worker-main.ts' // the framework's worker unless another is named
const outboxProblem = outboxEntryProblem(outboxEntryRel, APP, [dirname(dbPath), data ?? dirname(dbPath)], realpathSync)
if (outboxProblem) fatal('not starting: QED_OUTBOX_ENTRY is refused', { reason: outboxProblem })
const outboxEntry = resolve(APP, outboxEntryRel)
const wantedRoles: Role[] = ['api', 'engine', 'outbox']
const userPlan = planUsers(env, wantedRoles)
if (apiUser && userPlan.problems.length) {
  if (env.QED_ALLOW_SHARED_USER !== '1') fatal('not starting: the services do not each have a user of their own', { problems: userPlan.problems, fix: 'start the container as root (the image\'s default; the entrypoint sets one user per service), or set QED_ALLOW_SHARED_USER=1 to accept running without that isolation' })
  say('error', 'isolation: the services do not each have a user of their own (QED_ALLOW_SHARED_USER=1)', { problems: userPlan.problems })
}

// The configuration the API and the engine will read: refused here, with its reason, before anything starts.
let cfg: ReturnType<typeof loadConfig>
try { cfg = loadConfig(env) } catch (e) { fatal('configuration refused', { reason: e instanceof Error ? e.message : String(e) }) }
// R17 stage 2 item 4: the mode through the one function, this process's own test switch (QED_ALLOW_SHARED_USER) refused as the API's are, and the mode passed on to every child
let supervisorMode: MoneyMode
try { supervisorMode = processMode('supervisor', env) } catch (e) { fatal('configuration refused', { reason: e instanceof Error ? e.message : String(e) }) }
Object.assign(env, { QED_MONEY_MODE: supervisorMode! }) // every child reads the mode the supervisor computed
// R17 stage 2 item 6 (A5): a live installation with missing requirements runs the API in PREFLIGHT-ONLY mode and nothing else: no engine, no wallet service, no money route
const preflightOnly = livePreflightRefusal(supervisorMode!, env) !== null
if (preflightOnly) { walletOn = false; say('warn', 'live preflight is not complete: starting the API in preflight-only mode, with no engine and no wallet service') }
if (!existsSync(join(cfg!.webDist, 'index.html'))) fatal('the interface is not built', { webDist: cfg!.webDist, fix: 'npm run build' })

// ------------------------------------------------------------------------------------------------------------- keys
/** The key-encryption key is required: without it a migration cannot seal its copy, so an upgrade would stop. */
function prepareKeys(): void {
  // R17 (ADR-6 decision 5, A2, A3): the receiving key made or named, and a key-encryption key sealed to it (QED_KEK_HANDOFF)
  // opened: in paper and sandbox into today's file; in live held in memory and handed to this user's processes on pipes
  let via = 'none'
  try { via = takeKekHandOff(env, { moneyMode: cfg!.moneyMode, secretsDir: env.QED_SECRETS_DIR ?? '/run/qed', app: APP, log: (l, e, f) => say(l, e, f) }).via } catch (e) { fatal('the key-encryption key hand-off was refused', { reason: e instanceof Error ? e.message : String(e) }) }
  if (via === 'pipe') {
    try { const r = initKeys({ env, purposes: ['backup', 'migration-copy'] }); for (const k of r.keyrings) say('info', k.created ? 'keyring made (first start)' : 'keyring checked', { purpose: k.purpose, version: k.version, check: k.check ?? 'none', wrappedBy: r.kek.id }) } catch (e) { fatal('the keys could not be opened', { reason: e instanceof Error ? `${e.name}: ${e.message}` : String(e) }) }
    return
  }
  if (env.QED_KEK) {
    if (env.QED_KEY_FILE) fatal('both QED_KEK and QED_KEY_FILE are set; set one')
    if (!/^qedkek1:[^\s:]+:[^\s:]+:[^\s:]+$/.test(env.QED_KEK.trim())) fatal('QED_KEK is not a key-encryption key record (qedkek1:<id>:<key>:<check>, made by npm run keys:init)')
    const dir = resolve(env.QED_SECRETS_DIR ?? '/run/qed')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
    const file = join(dir, 'qed.kek')
    writeFileSync(file, `${env.QED_KEK.trim()}\n`, { mode: 0o600 })
    chmodSync(file, 0o600)
    env.QED_KEY_FILE = file
  }
  delete env.QED_KEK
  delete process.env.QED_KEK
  const kekFile = resolve(env.QED_KEY_FILE ?? join(resolve(env.QED_KEY_DIR ?? join(env.HOME ?? homedir(), '.qed', 'keys')), 'qed.kek'))
  if (!existsSync(kekFile)) fatal('no key-encryption key', { expected: kekFile, fix: 'set QED_KEK to the record made by npm run keys:init (docs/DEPLOY.md, Secrets), or QED_KEY_FILE to its file' })
  try {
    const r = initKeys({ env, purposes: ['backup', 'migration-copy'] })
    for (const k of r.keyrings) say('info', k.created ? 'keyring made (first start)' : 'keyring checked', { purpose: k.purpose, version: k.version, check: k.check ?? 'none', wrappedBy: r.kek.id })
  } catch (e) { fatal('the keys could not be opened', { reason: e instanceof Error ? `${e.name}: ${e.message}` : String(e) }) }
}

// ---------------------------------------------------------------------------------------------------------- helpers
interface Run { code: number | null; out: string }
/** A one-off command of this app (backup, restore, verify, sealing), its output kept and relayed. */
/** receivesKey (R17, ADR-6 A3, review C): only a command that reads the key-encryption key is given its pipe in live; false by default. */
function runOnce(svc: string, args: string[], extra: NodeJS.ProcessEnv = {}, receivesKey = false): Promise<Run> {
  return new Promise((resolveRun) => {
    const cmd = withoutCaps(process.execPath, args, env) // R13 review fix F3: a one-off command holds no capability
    const c = spawn(cmd.file, cmd.args, { cwd: APP, env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] }, receivesKey)
    let out = ''
    const take = (level: Level) => (d: Buffer): void => { const s = d.toString(); out += s; for (const l of s.split('\n')) if (l.trim()) relay(svc, level, l) }
    c.stdout!.on('data', take('info'))
    c.stderr!.on('data', take('warn'))
    c.on('exit', (code) => resolveRun({ code, out }))
    c.on('error', (e) => resolveRun({ code: -1, out: e.message }))
  })
}
/** A child's line, written by the one function the log uses (server/log.ts relayLine): JSON lines of ours are written again, everything is escaped. */
function relay(svc: string, level: Level, line: string): void {
  process.stdout.write(`${relayLine(svc, level, line, env)}\n`)
}
function findAnvil(): string | null {
  if (env.QED_RAIL_ANVIL) return existsSync(env.QED_RAIL_ANVIL) ? env.QED_RAIL_ANVIL : null
  for (const d of [...(env.PATH ?? '').split(delimiter), join(env.HOME ?? homedir(), '.foundry', 'bin')]) if (d && existsSync(join(d, 'anvil'))) return join(d, 'anvil')
  return null
}

// --------------------------------------------------------------------------------------------- restore (asked for)
/** QED_RESTORE_MANIFEST with QED_RESTORE_CONFIRM set to its backup id: restored once, before anything starts. */
async function restoreIfAsked(): Promise<void> {
  const m = env.QED_RESTORE_MANIFEST
  if (!m) return
  let id = ''
  try { id = String((JSON.parse(readFileSync(m, 'utf8')) as { id?: unknown }).id ?? '') } catch (e) { fatal('QED_RESTORE_MANIFEST cannot be read', { manifest: m, reason: e instanceof Error ? e.message : String(e) }) }
  const marker = join(dirname(dbPath), `restored-${id}.json`)
  if (existsSync(marker)) { say('warn', 'restore already applied; remove QED_RESTORE_MANIFEST and QED_RESTORE_CONFIRM', { backup: id, record: marker }); return }
  if (env.QED_RESTORE_CONFIRM !== id) fatal('a restore replaces the live database; set QED_RESTORE_CONFIRM to the backup id to confirm', { backup: id })
  // R17 (ADR-6 A5, review B): the checkpoint check runs on the backup BEFORE the live database is touched. In live its
  // refusal stops here with nothing changed; elsewhere any failure is recorded and the restore goes on.
  const room = await roomCheck('the restore\'s checkpoint check (a scratch copy of the backup)', ['restore-check', '--manifest', m]) // round 3: the scratch copy's room first
  const before = await checkBeforeRestore({ strict: modeRules(cfg!.moneyMode).preflight, room: async () => room, run: () => runOnce('checkpoint', [join(APP, 'scripts', 'checkpoint.ts'), 'restore-check', '--manifest', m, '--backup', id], offsiteSecrets, true), say })
  if (before.stop) fatal('the restore was refused by its checkpoint check before the live database was touched; nothing was changed or started', { backup: id })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  // The live database is sealed into a backup before it is replaced. A database left open by a killed container has its
  // log beside it, which a restore refuses (live_in_use): with no service running here it is closed properly first, so
  // that copy holds everything. A damaged one (the usual reason for a restore) cannot be copied that way: it is moved
  // aside whole, with its log files, into a private folder beside it, and kept (deleting it is the owner's decision).
  if (existsSync(dbPath)) {
    let damaged = false
    try {
      const d = new DatabaseSync(dbPath)
      try { damaged = (d.prepare('PRAGMA quick_check').get() as { quick_check?: string } | undefined)?.quick_check !== 'ok'; if (!damaged) d.exec('PRAGMA wal_checkpoint(TRUNCATE)') } finally { d.close() }
    } catch { damaged = true }
    if (damaged) {
      const q = join(dirname(dbPath), `damaged-${stamp}`)
      mkdirSync(q, { recursive: true, mode: 0o700 })
      for (const ext of ['', '-wal', '-shm']) if (existsSync(dbPath + ext)) renameSync(dbPath + ext, join(q, basename(dbPath) + ext))
      say('warn', 'the live database is damaged: moved aside, kept, not copied', { to: q })
    }
  }
  const keep = join(resolve(env.QED_BACKUP_DIR ?? join(env.HOME ?? homedir(), '.qed', 'backups')), `before-restore-${stamp}`)
  say('info', 'restoring', { backup: id, liveCopyTo: keep })
  const r = await runOnce('restore', [join(APP, 'scripts', 'backup.ts'), 'restore', '--manifest', m, '--target', dbPath, '--overwrite-live', '--backup-live-to', keep], {}, true)
  if (r.code !== 0) fatal('the restore was refused; nothing was started', { backup: id, exit: r.code })
  const v = await runOnce('verify', [join(APP, 'server', 'main.ts'), 'verify'], {}, false)
  if (v.code !== 0) fatal('the restored database does not verify; nothing was started', { backup: id, exit: v.code })
  // R17 (ADR-6 A5, review B): the mark follows the restored chains; a failure is recorded, never fatal after the overwrite
  const after = await markAfterRestore({ run: () => runOnce('checkpoint', [join(APP, 'scripts', 'checkpoint.ts'), 'mark-restored', '--db', dbPath, '--backup', id], {}, true), say })
  writeFileSync(marker, `${JSON.stringify({ backup: id, manifest: m, restoredAt: new Date().toISOString(), liveCopiedTo: keep, checkpoints: before.record, mark: after.record })}\n`, { mode: 0o600 })
  say('info', 'restored and verified', { backup: id })
}

// ------------------------------------------------------------------------------------------ the wallet service's data
const WALLET_FILES = ['rail.db', 'rail.db-wal', 'rail.db-shm', 'rail/master.key', 'rail/master.key.sealed', 'rail/cosigner.key', 'rail/cosigner.key.sealed', 'rail/keyring.json', 'rail/cosigner-state.json', 'rail/anvil-state.hex']
/**
 * R17: before a step that must not be skipped (the wallet archive, the migration's sealed copy), room on the disk (scripts/start-room.ts).
 * Short after retention's prune: the start stops with the disk, its free space and what is needed named. Never skips the step.
 */
/** R17 (review round 3): the room check's decision, for a step that decides by itself what a shortage means (a restore's checkpoint check). */
async function roomCheck(what: string, args: string[]): Promise<ReturnType<typeof roomDecision> & { code: number | null }> {
  const cmd = withoutCaps(process.execPath, [join(APP, 'scripts', 'start-room.ts'), ...args], env)
  const r = await runHelperProcess(cmd.file, cmd.args, { cwd: APP, env, timeoutMs: HELPER_TIMEOUT_MS, onData: (stream, text) => { for (const l of text.split('\n')) if (l.trim()) relay('room', stream === 'out' ? 'info' : 'warn', l) } })
  const d = roomDecision(r)
  if (d.warn) say('warn', `${d.warn}; going on to ${what}, which refuses by itself if the disk lacks room`)
  return { ...d, code: r.code }
}
async function makeRoom(what: string, args: string[]): Promise<void> {
  const d = await roomCheck(what, args)
  if (d.stop) fatal(`not starting: no room on the disk for ${what}`, { exit: d.code, reason: d.reason })
}
/** The stopped wallet service's files, sealed into an archive under the backup key, unless unchanged since the last one. */
async function archiveWallet(): Promise<boolean> {
  const files = WALLET_FILES.map((f) => join(railData, f)).filter((f) => existsSync(f))
  if (!files.length) return true
  const stamp = createHash('sha256').update(files.map((f) => { const s = statSync(f); return `${f}:${s.size}:${s.mtimeMs}` }).join('\n')).digest('hex')
  const out = join(resolve(env.QED_BACKUP_DIR ?? join(env.HOME ?? homedir(), '.qed', 'backups')), 'wallet-service')
  const last = join(out, '.last-archived')
  if (existsSync(last) && readFileSync(last, 'utf8').trim() === stamp) { say('info', 'wallet service data unchanged since its last archive'); return true }
  await makeRoom('the wallet-service archive', ['wallet-archive', '--wallet-data', railData])
  const r = await runOnce('archive', [join(APP, 'scripts', 'plaintext-copies.ts'), 'archive', ...files.flatMap((f) => ['--file', f]), '--assume-closed', join(railData, 'rail.db'), '--out', out], {}, true)
  if (r.code !== 0) { say('error', 'the wallet service data could not be archived', { exit: r.code }); return false }
  mkdirSync(out, { recursive: true, mode: 0o700 })
  writeFileSync(last, `${stamp}\n`, { mode: 0o600 })
  return true
}

// -------------------------------------------------------------------------------------------------------- children
/** keepCaps: the wallet service only, which starts the co-signer as its own user (R13 review fix F3, chain/rail/caps.ts). */
/** receivesKey (R17, ADR-6 A3, review C): only a child marked so gets the key-encryption key's pipe in live; false by default (scripts/deploy/children.ts). */
interface Spec { name: string; args: string[]; cwd: string; extra?: NodeJS.ProcessEnv; keepCaps?: boolean; role?: Role; receivesKey?: boolean; beforeStart?: () => string | null; /** R17 ADAPTERS: a child whose repeated failure is reported and not restarted, and does not stop the others (the outbox worker: its rows wait, in doubt where they must) */ standalone?: boolean }
class Child {
  proc: ChildProcess | null = null
  private exits: number[] = []
  private wanted = false
  private restartTimer: NodeJS.Timeout | null = null
  readonly spec: Spec
  constructor(spec: Spec) { this.spec = spec }
  start(): void {
    this.wanted = true
    const refused = this.spec.beforeStart?.() ?? null
    if (refused) { say('error', 'not starting the child', { child: this.spec.name, reason: refused }); void shutdown(2); return }
    // keepCaps (the wallet service): CAP_SETUID and CAP_SETGID kept, CAP_KILL (the supervisor's, to stop the API's user) dropped
    const cmd = this.spec.keepCaps ? (env.QED_API_UID ? { file: env.QED_SETPRIV || '/usr/bin/setpriv', args: ['--inh-caps=-kill', '--ambient-caps=-kill', '--', process.execPath, ...this.spec.args] } : { file: process.execPath, args: this.spec.args }) : this.spec.role ? serviceCommand(this.spec.role, process.execPath, this.spec.args, env, (f, a) => asApiUser(f, a, env)) : withoutCaps(process.execPath, this.spec.args, env)
    try { assertNoAdapterEnv({ ...env, ...this.spec.extra }, `the ${this.spec.name} child`) } catch (e) { say('error', 'not starting the child', { child: this.spec.name, reason: e instanceof Error ? e.message : String(e) }); void shutdown(2); return }
    const c = spawn(cmd.file, cmd.args, { cwd: this.spec.cwd, env: { ...env, ...this.spec.extra }, stdio: ['ignore', 'pipe', 'pipe'] }, this.spec.receivesKey === true)
    this.proc = c
    let partial = { out: '', err: '' }
    const take = (k: 'out' | 'err') => (d: Buffer): void => {
      const s = partial[k] + d.toString()
      const lines = s.split('\n')
      partial = { ...partial, [k]: lines.pop() ?? '' }
      for (const l of lines) if (l.trim()) { relay(this.spec.name, k === 'err' ? 'warn' : 'info', l); this.onLine?.(l) }
    }
    c.stdout!.on('data', take('out'))
    c.stderr!.on('data', take('err'))
    c.on('error', (e) => say('error', 'could not start', { child: this.spec.name, reason: e.message }))
    c.on('exit', (code, signal) => {
      if (this.proc === c) this.proc = null
      if (!this.wanted) return
      const now = Date.now()
      this.exits = [...this.exits.filter((t) => now - t < 10 * 60_000), now]
      if (this.exits.length >= 6 && this.spec.standalone) { this.wanted = false; say('error', 'exited six times in ten minutes; not restarted (the others keep running)', { child: this.spec.name, code, signal }); return }
      if (this.exits.length >= 6) { say('error', 'exited six times in ten minutes; stopping everything', { child: this.spec.name, code, signal }); void shutdown(1); return }
      const wait = Math.min(30_000, 1000 * 2 ** (this.exits.length - 1))
      say('error', 'exited unexpectedly; restarting', { child: this.spec.name, code, signal, inMs: wait })
      this.restartTimer = setTimeout(() => { this.restartTimer = null; if (this.wanted && !stopping) this.start() }, wait)
    })
    say('info', 'started', { child: this.spec.name, pid: c.pid })
  }
  onLine?: (line: string) => void
  /** SIGTERM, then SIGKILL after the grace and a margin. Resolves when the process has gone. */
  async stop(): Promise<void> {
    this.wanted = false
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = null }
    const c = this.proc
    if (!c || c.exitCode !== null || c.signalCode !== null) return
    const gone = new Promise<void>((r) => c.once('exit', () => r()))
    c.kill('SIGTERM')
    const t0 = Date.now()
    const killed = await Promise.race([gone.then(() => false), sleep(GRACE_MS + 5_000).then(() => true)])
    if (killed) { say('warn', 'did not stop within the grace; killed', { child: this.spec.name }); c.kill('SIGKILL'); await gone }
    else say('info', 'stopped', { child: this.spec.name, ms: Date.now() - t0 })
  }
  kill(): void { this.wanted = false; this.proc?.kill('SIGKILL') }
}

const CHILDREN = childSpecs(APP) // R17 (review C): the three children, with which of them receives the key, in one place
const wallet = new Child({ name: 'wallet', ...CHILDREN.wallet, extra: { QED_RAIL_SEAL: '1' }, keepCaps: true })
// R15: as their own user (asApi), reading the token's copy; with no user of their own, as before
// R17 platform: the API may not open the backup folder (mode 700); the supervisor writes the newest snapshot's time where the API may read it (/run/qed-api)
const backupStatusFile = apiTokenDir ? join(apiTokenDir, 'backup-status.json') : null
const publishBackupStatus = (): void => { if (!backupStatusFile || !env.QED_BACKUP_DIR) return; try { writeBackupStatus(backupStatusFile, resolve(env.QED_BACKUP_DIR)) } catch (e) { say('warn', 'could not publish the backup status', { reason: e instanceof Error ? e.message : String(e) }) } }
const apiExtra: NodeJS.ProcessEnv = { ...(tokenCopy ? { QED_RAIL_TOKEN_FILE: tokenCopy } : {}), ...(backupStatusFile ? { QED_BACKUP_STATUS_FILE: backupStatusFile } : {}) }
// R15 (FIN-B re-review K-2): every start of the wallet service, a restart after a crash included, first refuses a file in the
// shared data folder that the wallet service did not make (fs.protected_regular below 2 would let the API's user plant one)
wallet.spec.beforeStart = (): string | null => { const f = foreignFiles(); if (f.length) return `files in the shared data folder were not made by QED: ${f.join('; ')}`; clearStaleWalletLock(); return null }
const engine = new Child({ name: 'engine', ...CHILDREN.engine, extra: apiExtra, role: 'engine' })
const api = new Child({ name: 'api', ...CHILDREN.api, extra: apiExtra, role: 'api' })
// R17 ADAPTERS (ADR-3 A1): the outbox worker, a process of its own with its own lock (`<db>.outbox-lock`), started beside the engine and the API and never stopped by an
// engine that is fenced. R17 platform: it runs as its OWN user (role 'outbox', service-users.ts), has no wallet token, and alone reads the live provider credentials (/run/qed-outbox).
const worker = new Child({ name: 'worker', args: [outboxEntry], cwd: APP, role: 'outbox', standalone: true })

// ------------------------------------------------------------------------------------- R15: the API's user and the keys
const WALLET_NAMES = ['rail.db', 'rail.db-wal', 'rail.db-shm', 'rail.db-journal', 'rail.token', 'rail']
const DB_NAMES = dbNames(dbPath) // scripts/deploy/db-names.ts: basename(dbPath) plus each suffix, the outbox worker's lock last
/** The data folder is shared with the API's user (it may make new names there): a wallet file or folder that is not this
 *  user's, or any link among the wallet's and the database's names, stops the start before anything reads it. */
function foreignFiles(): string[] {
  if (!apiUser) return []
  const me = process.getuid?.()
  const found: string[] = []
  for (const n of WALLET_NAMES) {
    const p = join(railData, n)
    let st: ReturnType<typeof lstatSync>
    try { st = lstatSync(p) } catch { continue }
    if (st.isSymbolicLink() || st.uid !== me) found.push(`${p} (${st.isSymbolicLink() ? 'a symbolic link' : `owned by uid ${st.uid}, not the wallet service's`})`)
  }
  found.push(...plantedLinks(dbPath))
  return found
}
/**
 * The wallet folder's lock (chain/rail/sealed-at-rest.ts lockFolder) records a process id. After the container was stopped
 * with the wallet service killed, the next container reuses process ids, so that id may belong to another live process
 * (the API's, which a kill(pid, 0) answers EPERM: "alive"), and the wallet service would refuse to start for ever (found
 * by the image gate, 28 Nov; release 12 had the same exposure after a killed container). Before every start of the wallet
 * service: a lock whose process is not a wallet service or its sealing command is moved aside (kept, never deleted).
 */
function clearStaleWalletLock(): void {
  if (!apiUser) return
  const p = join(railData, 'rail', 'sealing.lock')
  let pid = 0
  try { pid = Number(readFileSync(p, 'utf8').trim()) } catch { return }
  let cmd = ''
  try { cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8') } catch { cmd = '' }
  let uid = -1
  try { uid = Number((/^Uid:\s*(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8')) ?? [])[1] ?? -1) } catch { uid = -1 }
  // held by a live wallet process of this user: lockFolder decides. Another user's process with such a command line (the
  // API's user can name anything) does not hold it (reviewer's read of round 2: a pid-reuse denial of service)
  if (/chain\/serve\.ts|wallet-sealing\.ts/.test(cmd) && uid === process.getuid?.()) return
  const aside = `${p}.stale-${new Date().toISOString().replace(/[:.]/g, '-')}`
  try { renameSync(p, aside); say('warn', 'a stale lock of the wallet folder moved aside', { pid, holder: cmd ? cmd.split('\0').slice(0, 2).join(' ').slice(0, 80) : 'no such process', kept: aside }) } catch { /* released meanwhile */ }
}
function refuseForeign(): void {
  const found = foreignFiles()
  if (found.length) fatal('not starting: files in the shared data folder were not made by QED; the wallet service and the database were not opened', { found, fix: 'stop the container, read and move these files aside (as root), start again' })
}
/** The database's files this user wrote (a restore decrypts into a private scratch folder, so its file does not take the
 *  data folder's group), given the API's group and mode 660, so that the API and the engine can open them (R15). */
function shareDbFiles(): void {
  if (!apiUser) return
  const me = process.getuid?.() ?? -1
  for (const n of DB_NAMES) {
    const p = join(dirname(dbPath), n)
    let st: ReturnType<typeof lstatSync>
    try { st = lstatSync(p) } catch { continue }
    if (st.isSymbolicLink() || !st.isFile() || st.uid !== me) continue
    const dbGid = userPlan.ids.api?.groups[0] ?? apiUser.gid // R17: the shared database group when the services have their own users, else the API's group as before
    if (st.gid !== dbGid) chownSync(p, me, dbGid)
    chmodSync(p, 0o660)
  }
}
/**
 * One idle connection to the database, held by this process (the keys' user) from the migration until it exits, so that the
 * database's -wal and -shm files are always made by this user, the data folder's owner, and are never deleted and made
 * again by the API's user while it runs. In the sticky data folder Linux's fs.protected_regular (2 on the container host
 * of 28 Nov) refuses an O_CREAT open of a file owned by neither the opener nor the folder's owner: a journal file the
 * API's user made would make every read-write open by this user fail ("attempt to write a readonly database": ops.sh
 * verify, a scheduled backup's snapshot, the next migration), found by the image gate. It holds no transaction, so it
 * keeps no snapshot from a checkpoint. Closed last at shutdown, so this user removes the files.
 */
let dbKeeper: DatabaseSync | null = null
function keepDbFiles(): void {
  if (!apiUser || dbKeeper) return
  dbKeeper = new DatabaseSync(dbPath, { timeout: 8000 })
  dbKeeper.prepare("SELECT COUNT(*) AS n FROM meta").get() // a first read opens the -wal and the -shm
  shareDbFiles()
}
/** The wallet service's bearer token, made here when missing (the form chain/rail/main.ts makes and checks), and its copy
 *  for the API's user: in a folder of this user and that user's group (2750, made anew by the entrypoint), mode 640. */
function shareToken(): void {
  const own = env.QED_RAIL_TOKEN_FILE ?? join(railData, 'rail.token')
  if (!existsSync(own)) writeFileSync(own, `${randomBytes(32).toString('base64url')}\n`, { mode: 0o600, flag: 'wx' })
  if (!tokenCopy) return
  const tmp = `${tokenCopy}.${process.pid}.partial`
  rmSync(tmp, { force: true })
  writeFileSync(tmp, readFileSync(own), { mode: 0o640, flag: 'wx' })
  chmodSync(tmp, 0o640)
  renameSync(tmp, tokenCopy)
}
/** The probe as each service's user (isolation-check.ts check 6): any key it opens, or the database (or, for the API and the engine,
 *  the token) it cannot, fails. R17: the engine and the outbox worker are probed as their own users; the wallet token's copy must open
 *  for the API and the engine and stay shut for the outbox worker, and the outbox worker's credentials folder (QED_OUTBOX_CRED_DIR) shut for the other two. */
function probeApiUser(when: string, pids?: { supervisor?: number; wallet?: number; cosigner?: number }, chainSocket?: string | null): string[] {
  if (!apiUser) return []
  const kd = resolve(env.QED_KEY_DIR ?? join(env.HOME ?? homedir(), '.qed', 'keys'))
  const failed: string[] = []
  for (const role of wantedRoles) {
    const tokenOpens = role !== 'outbox'
    const attempts = apiAttempts({ keyFile: resolve(env.QED_KEY_FILE ?? join(kd, 'qed.kek')), keyDir: kd, railData, backupDir: resolve(env.QED_BACKUP_DIR ?? join(env.HOME ?? homedir(), '.qed', 'backups')), dbPath, tokenCopy: tokenOpens && tokenCopy && existsSync(tokenCopy) ? tokenCopy : null, pids, chainSocket })
    if (!tokenOpens && tokenCopy && existsSync(tokenCopy)) attempts.push({ path: tokenCopy, kind: 'file', expect: 'refused', why: 'the wallet token\'s copy (not the outbox worker\'s)' })
    const credDir = resolve(env.QED_OUTBOX_CRED_DIR ?? '/run/qed-outbox')
    if (role !== 'outbox') attempts.push({ path: credDir, kind: 'dir', expect: 'refused', why: 'the outbox worker\'s credentials folder', optional: true })
    const cmd = serviceCommand(role, process.execPath, ['-e', PROBE_SCRIPT, JSON.stringify(attempts.map(({ path, kind }) => ({ path, kind })))], env, (f, a) => asApiUser(f, a, env))
    const results = judgeAttempts(`the ${role}'s user`, attempts, runProbe(attempts, cmd, { PATH: env.PATH ?? '/usr/bin:/bin' }))
    failed.push(...results.filter((r) => !r.ok).map((r) => `${role}: ${r.name}: ${r.detail}`))
  }
  say(failed.length ? 'error' : 'info', failed.length ? 'isolation probe FAILED' : 'isolation probe passed', { when, roles: wantedRoles, failed })
  return failed
}

let stopping = false
let running = false
let maintenance: Server | null = null
let backupTimer: NodeJS.Timeout | null = null
let drillTimer: NodeJS.Timeout | null = null
let houseLagTimer: NodeJS.Timeout | null = null // R17 LEDGER (ADR-2 A5): the supervisor, not the engine, raises the alarm when QED's own books fall behind

async function startServices(): Promise<void> {
  refuseForeign() // R15: before anything here opens a wallet or database file the API's user could have placed
  if (walletOn) {
    const anvil = findAnvil()
    if (!anvil) fatal('anvil (Foundry v1.7.1) was not found; install it or set QED_WALLET=off', { looked: 'QED_RAIL_ANVIL, PATH, ~/.foundry/bin' })
    wallet.spec.extra = { QED_RAIL_SEAL: '1', QED_RAIL_ANVIL: anvil! }
    // Archived exactly as the stopped service left them, then prepared for sealing (scripts/review-build.sh's order). On a
    // new volume the folders do not exist yet: made private first (sealing writes its keyring's copy into rail/).
    mkdirSync(join(railData, 'rail'), { recursive: true, mode: 0o700 })
    clearStaleWalletLock()
    if (!(await archiveWallet())) fatal('not starting: the wallet service data could not be archived first')
    const p = await runOnce('wallet-sealing', [join(APP, 'scripts', 'wallet-sealing.ts'), 'prepare', '--rail-dir', join(railData, 'rail')], {}, true)
    if (p.code !== 0) fatal('the wallet service secrets cannot be sealed; not starting it with them in plaintext', { exit: p.code })
    shareToken()
    wallet.start()
  }
  // R15: the migration (with its sealed copy) as the keys' user, before the engine: the engine and the API hold no key
  shareDbFiles()
  await makeRoom('the database migration and its sealed copy', ['migration', '--db', dbPath])
  const m = await runOnce('migrate', [join(APP, 'server', 'main.ts'), 'migrate'], {}, true)
  if (m.code !== 0) fatal('the database could not be opened or migrated; the engine and the API were not started', { exit: m.code })
  try { agreeWithStore(dbPath, supervisorMode!) } catch (e) { fatal('the database records another money mode; nothing was started', { reason: e instanceof Error ? e.message : String(e) }) }
  shareDbFiles()
  keepDbFiles()
  publishBackupStatus()
  if (probeApiUser('before the engine and the API').length) fatal('not starting: the API\'s user can open a key (or cannot open the database or its token)')
  // The engine first: it opens (and if needed migrates, after a sealed copy) the database before the API does.
  if (!preflightOnly) {
    const engineUp = new Promise<boolean>((resolveUp) => {
      const t = setTimeout(() => resolveUp(false), 120_000)
      engine.onLine = (l) => { if (/"event":"running"|\[engine\] running/.test(l)) { clearTimeout(t); engine.onLine = undefined; resolveUp(true) } }
    })
    engine.start()
    if (!(await engineUp)) say('warn', 'the engine has not said it is running after 120 s; starting the API anyway (it reports not ready)')
  }
  api.start()
  worker.start()
  running = true
  void scheduledCheckpoint('at start') // R17 (ADR-6 decision 9): this start's first checkpoint, waited on by nothing
  if (BACKUP_EVERY_MIN > 0 && !backupTimer) backupTimer = setInterval(() => void scheduledBackup(), BACKUP_EVERY_MIN * 60_000)
  if (DRILL_EVERY_HOURS > 0 && !drillTimer) drillTimer = setInterval(() => void scheduledDrill(), DRILL_EVERY_HOURS * 3_600_000)
  houseLagTimer ??= setInterval(() => { if (running) void runOnce('house-books', [join(APP, 'scripts', 'house-books-lag.ts')], {}, false).then((r) => { if (r.code !== 0) say('error', 'QED\'s own books are behind the record of movements, or could not be checked (the line above says which)', { exit: r.code }) }) }, 60_000)
  if (walletOn) void (async () => {
    const port = Number(env.QED_RAIL_PORT ?? 5176)
    for (let i = 0; i < 360 && running; i++) {
      try {
        if ((await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) })).status === 200) {
          say('info', 'wallet service ready', { afterS: Math.round(i / 2) })
          // R15: now that the wallet service, its co-signer and the chain run, the probe again, with their /proc entries
          // and the chain's socket; a failure stops everything (the platform restarts the container, which stops again)
          if (apiUser && wallet.proc?.pid) {
            let co: ReturnType<typeof readProcs>[number] | undefined
            for (let k = 0; k < 40 && !co && running; k++) { co = readProcs().find((x) => x.ppid === wallet.proc?.pid && x.cmd.includes('cosigner-main.ts')); if (!co) await sleep(500) }
            let chainSocket: string | null = null
            try { chainSocket = (JSON.parse(readFileSync(join(railData, 'rail', 'anvil.endpoint.json'), 'utf8')) as { socket?: string }).socket ?? null } catch { chainSocket = null }
            const failed = probeApiUser('with the wallet service running', { supervisor: process.pid, wallet: wallet.proc.pid, ...(co ? { cosigner: co.pid } : {}) }, chainSocket)
            if (!co || !chainSocket) failed.push(!co ? 'the co-signer was not found to probe' : 'the chain\'s socket is not named in rail/anvil.endpoint.json')
            if (failed.length) { say('error', 'not running: isolation does not hold', { failed }); void shutdown(2) }
          }
          return
        }
      } catch { /* not yet */ }
      await sleep(500)
    }
    if (running) say('error', 'the wallet service did not become ready within 180 s; the blockchain wallet is unavailable (its log says why)')
  })()
}

async function stopServices(): Promise<void> {
  running = false
  if (backupTimer) { clearInterval(backupTimer); backupTimer = null }
  if (drillTimer) { clearInterval(drillTimer); drillTimer = null }
  await worker.stop() // the outbox worker first: it must finish or abandon a call before the engine and the API go
  await api.stop()
  await engine.stop()
  await wallet.stop()
}

async function scheduledBackup(): Promise<void> {
  if (!running) return
  await Promise.race([scheduledCheckpoint('before the backup'), sleep(120_000)]) // R17 (ADR-6 A6): never waits longer, never stops it
  const r = await runOnce('backup', [join(APP, 'scripts', 'backup.ts'), 'create'], {}, true)
  // exit 1 with "Not enough free space" is a refusal (backup.ts create, server/backup-guard.ts): its line and incident are the backup's own; the services go on
  say(r.code === 0 ? 'info' : 'error', r.code === 0 ? 'scheduled backup sealed' : 'scheduled backup failed or refused (the backup\'s own lines above say why)', { exit: r.code })
  publishBackupStatus()
  if (r.code !== 0 || !running) return
  // Off-host copy first, then retention (which prunes the store only after the newest backup was pushed). Each is a no-op
  // when its setting is off; a failure is an error line and never stops the services.
  for (const step of ['push', 'prune']) {
    // R17 (ADR-6 A3, round 3): prune reads the key (archiveVerifier proves a newer wallet archive opens before an older one goes); push and check read none
    const o = await runOnce('offsite', [join(APP, 'scripts', 'backup-offsite.ts'), step], offsiteSecrets, step === 'prune')
    if (o.code !== 0) say('error', `scheduled off-host ${step} failed`, { exit: o.code })
    if (o.code !== 0 && step === 'push') return // never prune after a push that did not finish
  }
}

// R17 (ADR-6 decision 9, A6): a signed checkpoint of every chain before each scheduled backup and at least hourly (the
// clock below runs when backups are off or rarer than hourly). A refused or failed one is an error line here, a record
// beside the backups and an incident (scripts/checkpoint.ts); it never stops a backup or a service.
let checkpointing: Promise<void> | null = null
function scheduledCheckpoint(why: string): Promise<void> {
  checkpointing ??= runOnce('checkpoint', [join(APP, 'scripts', 'checkpoint.ts'), 'sign'], {}, true)
    .then((c) => { if (c.code !== 0) say('error', 'checkpoint refused or failed (its own lines above say why); the backups go on', { why, exit: c.code }) })
    .finally(() => { checkpointing = null })
  return checkpointing
}
if (BACKUP_EVERY_MIN === 0 || BACKUP_EVERY_MIN > 60) setInterval(() => { if (running) void scheduledCheckpoint('hourly') }, 3_600_000).unref()

/** A restore drill of the newest backup (and of the newest off-host copy when that is on), into scratch folders. */
async function scheduledDrill(): Promise<void> {
  if (!running) return
  const d = await runOnce('drill', [join(APP, 'scripts', 'backup.ts'), 'drill'], {}, true)
  say(d.code === 0 ? 'info' : 'error', d.code === 0 ? 'scheduled restore drill passed' : 'scheduled restore drill FAILED', { exit: d.code })
  if (!running) return
  const o = await runOnce('offsite', [join(APP, 'scripts', 'backup-offsite.ts'), 'drill'], offsiteSecrets, true)
  if (o.code !== 0) say('error', 'scheduled off-host restore drill FAILED', { exit: o.code })
}

/** While the maintenance file exists: services stopped, the public port answering 503. */
function maintenanceResponder(): Promise<Server> {
  return new Promise((resolveServer) => {
    const s = createServer((_req, res) => {
      res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '120', ...(cfg.hsts ? { 'Strict-Transport-Security': cfg.hsts } : {}) })
      res.end(JSON.stringify({ maintenance: true, message: 'QED is stopped for maintenance. Nothing is running or being executed; try again later.' }))
    })
    s.listen(cfg.apiPort, cfg.host, () => resolveServer(s))
  })
}
async function watchMaintenance(): Promise<void> {
  for (;;) {
    await sleep(2_000)
    if (stopping) return
    const on = existsSync(maintenanceFile)
    if (on && running) {
      say('warn', 'maintenance file found: stopping the services', { file: maintenanceFile })
      await stopServices()
      if (!stopping) maintenance = await maintenanceResponder()
    } else if (!on && !running && maintenance && !stopping) {
      await new Promise<void>((r) => maintenance!.close(() => r()))
      maintenance = null
      say('info', 'maintenance file removed: starting the services')
      await startServices()
    }
  }
}

async function shutdown(code: number): Promise<void> {
  if (stopping) return
  stopping = true
  say('info', 'stopping', { graceMs: GRACE_MS })
  await stopServices()
  if (maintenance) await new Promise<void>((r) => maintenance!.close(() => r()))
  try { dbKeeper?.close() } catch { /* already closed */ } // the last connection: this user removes the journal files
  say('info', 'stopped', { exit: code })
  process.exit(code)
}
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
  process.on(sig, () => {
    if (stopping) { say('warn', `${sig} again: killing the services now`); worker.kill(); api.kill(); engine.kill(); wallet.kill(); process.exit(1) }
    say('info', 'signal', { signal: sig })
    void shutdown(0)
  })
}

// --------------------------------------------------------------------------------------------------------- the start
// R15: the kernel rule the shared data folder relies on (fs.protected_regular; 2 means no user may O_CREAT-open another
// user's file in a group-writable sticky folder); logged, a warning below 2 (docs/LEAST-PRIVILEGE.md, R15)
if (apiUser) { let pr = 'unreadable'; try { pr = readFileSync('/proc/sys/fs/protected_regular', 'utf8').trim() } catch { /* not Linux */ } say(pr === '2' ? 'info' : 'warn', 'fs.protected_regular', { value: pr, expected: '2' }) }
say('info', 'starting', { revision: env.QED_REVISION ?? 'unrecorded', node: process.version, database: dbPath, walletData: railData, wallet: walletOn ? 'on' : 'off', publicOrigin: cfg!.publicOrigin ?? 'none (local build)', port: cfg!.apiPort })
prepareKeys()
// R17: under a public origin retention is on unless QED_BACKUP_RETENTION=off, so its settings are checked there too
if (env.QED_OFFSITE !== undefined || env.QED_BACKUP_RETENTION !== undefined || (env.QED_PUBLIC_ORIGIN ?? '') !== '') {
  const c = await runOnce('offsite', [join(APP, 'scripts', 'backup-offsite.ts'), 'check'], offsiteSecrets, false)
  if (c.code !== 0) fatal('the off-host copy or retention settings were refused; nothing was started', { exit: c.code })
}
await restoreIfAsked()
if (existsSync(maintenanceFile)) { say('warn', 'maintenance file present at start: services not started', { file: maintenanceFile }); maintenance = await maintenanceResponder() }
else await startServices()
void watchMaintenance()
