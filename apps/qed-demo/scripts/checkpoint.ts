/**
 * ADR-6 decision 9 with amendments A5 and A6: the checkpoints' command, run by the supervisor as the keys' user.
 *
 *   node scripts/checkpoint.ts sign            sign a checkpoint of every chain (the supervisor: before each scheduled
 *                                              backup, and at least hourly); exit 1 when refused (named, recorded beside
 *                                              the backups, an incident opened). Never stops a backup (A6).
 *   node scripts/checkpoint.ts status          the mark: the last sequence and time, and whether it is late
 *   node scripts/checkpoint.ts verify          every checkpoint beside the backups, under this host's statements and log
 *   node scripts/checkpoint.ts restore-check (--manifest <backup's manifest> | --db <database>) --backup <id>
 *                                            [--from <folder>] [--strict]
 *                                              A5: the off-site checkpoint set, fetched by this command (or read from a
 *                                              folder), checked against the backup's chains BEFORE anything is restored
 *                                              (--manifest: the backup is opened in a private scratch folder, removed
 *                                              after; the live database is not read or written). Where the start checks the
 *                                              preflight (live), or with --strict, a missing set or any problem refuses
 *                                              (exit 1); elsewhere the problems are recorded beside the backups (exit 0).
 *                                              The owner's kept fingerprints, for a new host: QED_RESTORE_FINGERPRINTS.
 *   node scripts/checkpoint.ts mark-restored --db <restored database> --backup <id>
 *                                              after the restore: the mark follows the restored chains, and the next
 *                                              checkpoint lists every chain and names the restore.
 *
 * Every run starts with the post-quantum self-test (decision 13): it signs or verifies. The key-encryption key comes from
 * the same place as every other command's (server/key-config.ts); it opens the signing keys and does nothing else here.
 * Lines are JSON, one per event; no key, signature or person's id is printed.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { purposeOf, readManifest, restoreBackup } from '../server/backup.ts'
import { Keyring, replacePrivateFile } from '../server/keys.ts'
import { makeScratch, sweepScratch } from '../server/scratch.ts'
import { parseArgs } from 'node:util'
import { loadConfig, Db } from '../server/core.ts'
import { openIncident, resolveIncident } from '../server/incidents.ts'
import { kekProvider, keyPaths, migrationCopyDir } from '../server/key-config.ts'
import { checkStoreMode, modeRules } from '../server/mode.ts'
import { offsiteConfig, S3Store } from '../server/offsite.ts'
import { pqSelfTest, selfTestRefusal } from '../server/pq-selftest.ts'
import {
  backupIdTime, checkpointIntervalMs, checkpointStatements, commitCheckpoint, lateness, markRestored, planCheckpoint, readCheckpointFiles, readLog,
  readMark, readReceiptChains, restoreCheck, signCheckpoint, verifyCheckpointSet, CHECKPOINT_FILE, type CheckpointFile,
} from '../server/checkpoints.ts'
import {
  adoptInstallation, ensureSigningKeys, installationCustody, makeInstallation, purposeSigner, readInstallation, readStatements, SealedHalfCustodian, signingDir,
  statementFingerprint, vouched, type KeyStatement,
} from '../server/signing-keys.ts'

const out = (level: 'info' | 'warn' | 'error', event: string, o: Record<string, unknown> = {}): void => console.log(JSON.stringify({ ts: new Date().toISOString(), level, svc: 'checkpoint', event, ...o }))
const fail = (event: string, o: Record<string, unknown> = {}): never => { out('error', event, o); process.exit(1) }

const { positionals, values: v } = parseArgs({ allowPositionals: true, options: { db: { type: 'string' }, manifest: { type: 'string' }, backup: { type: 'string' }, from: { type: 'string' }, strict: { type: 'boolean' } } })
const cmd = positionals[0] ?? 'status'
const env = process.env
{ const r = selfTestRefusal(pqSelfTest(), `checkpoint ${cmd}`); if (r) fail('post-quantum self-test failed', { reason: r }) }
const cfg = (() => { try { return loadConfig(env) } catch (e) { return fail('configuration refused', { reason: (e as Error).message }) } })()
const paths = keyPaths(env)
const dir = signingDir(env)
const backupEveryMin = Number(env.QED_BACKUP_EVERY_MIN ?? 0) || 0
const PENDING = 'restore-pending.json'
const intervalMs = checkpointIntervalMs(backupEveryMin)

/** Opens an incident in the database (A6: a refused or late checkpoint raises one); never fails the command. */
function incident(op: 'open' | 'resolve', key: string, title: string, detail: string): void {
  if (!existsSync(cfg.dbPath)) return
  let db: Db | null = null
  try {
    db = new Db(cfg.dbPath)
    if (op === 'open') openIncident(db, Date.now(), { key, source: 'backup', title, detail }); else resolveIncident(db, Date.now(), key, detail)
  } catch { /* an incident log must not become a second fault */ } finally { try { db?.close() } catch { /* closed */ } }
}
/** A record beside the backups (A6): what was refused, or what a restore warned of. */
function recordBeside(name: string, o: Record<string, unknown>): void {
  const d = join(paths.backupDir, 'checkpoints')
  mkdirSync(d, { recursive: true, mode: 0o700 })
  appendFileSync(join(d, name), `${JSON.stringify({ at: new Date().toISOString(), ...o })}\n`, { mode: 0o600 })
}
/** The sealed copies on this host: the backups and the copies taken before a migration. */
function copies(): string[] {
  const ids = (d: string, re: RegExp): string[] => (existsSync(d) ? readdirSync(d).map((n) => re.exec(n)?.[1]).filter((x): x is string => !!x) : [])
  return [...ids(paths.backupDir, /^(bk-\d{8}T\d{6}Z-[0-9a-f]{6})\.manifest\.json$/), ...ids(migrationCopyDir(cfg.dbPath, env), /^(mc-[^.]+)\.manifest\.json$/)].sort()
}

async function main(): Promise<void> {
  if (cmd === 'sign') {
    const t0 = Date.now()
    const kek = kekProvider(env).load()
    const inst = makeInstallation(dir, cfg.moneyMode)
    const sealed = new SealedHalfCustodian(dir, kek.key), custody = installationCustody(sealed)
    for (const st of await ensureSigningKeys(dir, sealed, inst, { custody })) out('info', 'signing key made: give its fingerprint to the owner to keep with the escrowed key', { purpose: st.purpose, algorithm: st.algorithm, keyId: st.keyId, fingerprint: statementFingerprint(st) })
    if (!existsSync(cfg.dbPath)) { out('info', 'no database yet: nothing to sign', { database: cfg.dbPath }); return }
    const reading = readReceiptChains(cfg.dbPath)
    try {
      const mark = readMark(dir, inst.id)
      const plan = planCheckpoint(mark, reading, { installation: inst, now: new Date(), copies: copies(), intervalMs })
      if (!plan.ok) {
        recordBeside('refused.jsonl', { installation: inst.id, refusals: plan.refusals })
        incident('open', 'checkpoint-refused', 'A checkpoint was refused: a chain does not extend what was signed', plan.refusals.join('; '))
        return fail('checkpoint refused: nothing was signed', { refusals: plan.refusals })
      }
      const body = plan.body
      const signer = await purposeSigner(dir, body.kind === 'daily' ? 'qed/checkpoint-daily/v1' : 'qed/checkpoint/v1', sealed, custody)
      const name = commitCheckpoint(dir, paths.backupDir, await signCheckpoint(body, signer), reading, body.copies, readStatements(dir))
      if (body.late) incident('open', 'checkpoint-late', 'The checkpoints were late', `no checkpoint from ${body.late.since} for ${Math.round(body.late.ms / 60_000)} minutes; checkpoint ${body.sequence} carries the gap`)
      incident('resolve', 'checkpoint-refused', '', `checkpoint ${body.sequence} was signed`)
      out('info', 'checkpoint signed', { sequence: body.sequence, kind: body.kind, file: name, chains: body.count, changed: body.chains.length, copies: body.copies.length, late: body.late !== null, ms: Date.now() - t0 })
    } finally { reading.close() }
  } else if (cmd === 'status') {
    const inst = readInstallation(dir)
    if (!inst) { out('info', 'no installation record yet', { signing: dir }); return }
    const mark = readMark(dir, inst.id), l = lateness(mark, new Date(), intervalMs)
    out(l.late ? 'warn' : 'info', 'checkpoint status', { installation: inst.id, mode: inst.mode, sequence: mark.sequence, lastAt: mark.lastAt, late: l.late, intervalMin: intervalMs / 60_000 })
  } else if (cmd === 'verify') {
    const inst = readInstallation(dir)
    if (!inst) fail('no installation record: nothing to verify against', { signing: dir })
    const files = readCheckpointFiles(join(paths.backupDir, 'checkpoints'))
    const r = verifyCheckpointSet(files, checkpointStatements(readStatements(dir)), { installation: inst!.id })
    const log = new Map(readLog(dir).map((e) => [e.sequence, e.hash]))
    if (log.size !== files.length) r.problems.push(`the log names ${log.size} checkpoints and ${files.length} are beside the backups`)
    if (r.problems.length) fail('the checkpoints do not verify', { problems: r.problems.slice(0, 20), count: r.problems.length })
    out('info', 'the checkpoints verify', { count: files.length, newest: r.newest?.sequence ?? null })
  } else if (cmd === 'restore-check') {
    if ((!v.db && !v.manifest) || !v.backup) fail('usage: restore-check (--manifest <path> | --db <path>) --backup <id> [--from <folder>] [--strict]')
    const backupAt = backupIdTime(v.backup!)
    if (!backupAt) fail('the backup id is not a backup id (bk-YYYYMMDDTHHMMSSZ-xxxxxx)', { backup: v.backup })
    const strict = v.strict === true || modeRules(cfg.moneyMode).preflight
    const fetched = await fetchSet(v.from)
    const own = readInstallation(dir)
    const local = own ? checkpointStatements(readStatements(dir)) : []
    // A statement found beside the data vouches for nothing (decision 8): this host's own statements, or the fetched ones
    // whose fingerprints the owner kept.
    const kept = (env.QED_RESTORE_FINGERPRINTS ?? '').split(',').map((s) => s.trim()).filter(Boolean)
    const statements: KeyStatement[] = local.length ? local : (fetched?.statements ?? []).filter((s) => vouched(s, { ownerFingerprints: kept }).ok)
    const unvouched = !local.length && (fetched?.statements.length ?? 0) > statements.length
    // --manifest: the backup is opened in a private scratch folder, never over the live database, and removed after
    let scratch: string | null = null, dbToRead = v.db ?? '', refusal: { problems: string[] } | null = null
    let verification: { ok: boolean; firstFailure: string | null; integrity: string } | null = null, storeMode: string | null = null
    if (v.manifest) {
      const { m } = readManifest(v.manifest)
      const ring = Keyring.load(paths.keyring[purposeOf(m)], kekProvider(env).load(), purposeOf(m))
      // a copy a killed check left behind (its owner gone) is removed first: it holds the backup's plaintext
      try { sweepScratch(tmpdir(), 'qed-restore-check-', (line) => out('info', 'scratch', { line })) } catch { /* a sweep that cannot read the folder leaves it as it was */ }
      scratch = makeScratch(tmpdir(), 'qed-restore-check-', 'the checkpoint check of a restore')
      dbToRead = join(scratch, 'restored.db')
      verification = restoreBackup({ manifest: v.manifest, keyring: ring, target: dbToRead, live: cfg.dbPath }).verification // review round 3: verified BEFORE the overwrite
    }
    // review round 4 (ADR-1 A4): the store's money mode is checked on the copy too, before the overwrite: a paper store is not a live one
    if (dbToRead && existsSync(dbToRead)) {
      try { const d = new Db(dbToRead); try { checkStoreMode(d, cfg.moneyMode) } finally { d.close() } } catch (e) { storeMode = (e as Error).message }
    }
    try {
      const reading = readReceiptChains(dbToRead)
      try {
        const r = restoreCheck({ set: fetched?.files ?? null, statements, log: own ? readLog(dir) : [], restored: reading, backupAt: backupAt!, ...(own ? { installation: own.id } : {}), strict })
        if (unvouched) (strict ? r.problems : r.warnings).push('the fetched key statements are not vouched for: no fingerprint the owner kept matches them (QED_RESTORE_FINGERPRINTS)')
        if (verification && !verification.ok) (strict ? r.problems : r.warnings).unshift(`the backup's restored copy does not verify (${verification.firstFailure ?? verification.integrity})`)
        if (storeMode) (strict ? r.problems : r.warnings).unshift(`the backup is not a ${cfg.moneyMode} store: ${storeMode}`)
        const refused = strict && (r.refused || unvouched || r.problems.length > 0)
        recordBeside('restores.jsonl', { backup: v.backup, against: r.against, lostRows: r.lostRows, problems: r.problems, warnings: r.warnings, refused })
        if (refused) { refusal = { problems: r.problems.slice(0, 20) }; return } // refused after the scratch copy is removed, below
        for (const w of r.warnings) out('warn', 'restore warning, recorded beside the backups', { backup: v.backup, warning: w })
        // for mark-restored, after the restore: what this check found, and which installation the set is of
        const newest = fetched?.files.at(-1)?.body
        mkdirSync(dir, { recursive: true, mode: 0o700 })
        replacePrivateFile(join(dir, PENDING), Buffer.from(`${JSON.stringify({ backup: v.backup, lostRows: r.lostRows, installation: newest?.installation ?? null, mode: newest?.mode ?? null })}\n`, 'utf8'))
        out('info', 'restore checked against the checkpoints', { backup: v.backup, against: r.against, lostRows: r.lostRows, warnings: r.warnings.length })
      } finally { reading.close() }
    } finally {
      if (scratch) rmSync(scratch, { recursive: true, force: true })
      if (refusal) fail('restore refused by its checkpoint check, before anything was restored (A5)', { backup: v.backup, problems: refusal.problems })
    }
  } else if (cmd === 'mark-restored') {
    if (!v.db || !v.backup) fail('usage: mark-restored --db <restored database> --backup <id>')
    const p = join(dir, PENDING)
    const pending = existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as { backup?: string; lostRows?: number; installation?: string | null; mode?: string | null } : {}
    const same = pending.backup === v.backup
    const own = readInstallation(dir)
    const inst = own ?? (same && pending.installation && pending.mode ? adoptInstallation(dir, pending.installation, pending.mode) : makeInstallation(dir, cfg.moneyMode))
    const reading = readReceiptChains(v.db!)
    try { markRestored(dir, inst.id, reading, v.backup!, new Date(), same ? pending.lostRows ?? 0 : 0) } finally { reading.close() }
    rmSync(p, { force: true })
    out('info', 'the mark follows the restored chains; the next checkpoint lists every chain and names the restore', { backup: v.backup })
  } else fail(`unknown command "${cmd}"`, { usage: 'sign | status | verify | restore-check (--manifest <path> | --db <path>) --backup <id> [--from <folder>] [--strict] | mark-restored --db <path> --backup <id>' })
}

/** The checkpoint set and its statements: from a folder, or fetched from the off-site store; null when neither is there. */
async function fetchSet(from: string | undefined): Promise<{ files: CheckpointFile[]; statements: KeyStatement[] } | null> {
  const parseStatements = (b: Buffer | string): KeyStatement[] => { try { return (JSON.parse(b.toString()) as { statements: KeyStatement[] }).statements } catch { return [] } }
  if (from) {
    const files = readCheckpointFiles(from)
    const s = join(from, 'statements.json')
    return files.length ? { files, statements: existsSync(s) ? parseStatements(readFileSync(s)) : [] } : null
  }
  let c
  try { c = offsiteConfig(env) } catch (e) { out('warn', 'off-site settings refused: no checkpoint set can be fetched', { reason: (e as Error).message }); return null }
  if (!c) return null
  try {
    const store = new S3Store(c)
    const listed = await store.list(`${c.prefix}checkpoints/`)
    const files: CheckpointFile[] = []
    let statements: KeyStatement[] = []
    for (const o of listed) {
      const n = o.key.split('/').pop()!
      if (CHECKPOINT_FILE.test(n)) files.push(JSON.parse((await store.get(o.key)).toString('utf8')) as CheckpointFile)
      else if (n === 'statements.json') statements = parseStatements(await store.get(o.key))
    }
    out('info', 'checkpoint set fetched from the off-site store', { count: files.length })
    return files.length ? { files: files.sort((a, b) => a.body.sequence - b.body.sequence), statements } : null
  } catch (e) { out('warn', 'the off-site checkpoint set could not be fetched', { reason: (e as Error).message }); return null }
}

try { await main() } catch (e) { fail('checkpoint command failed', { reason: e instanceof Error ? `${e.name}: ${e.message}` : String(e) }) }
