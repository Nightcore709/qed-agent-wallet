/**
 * ADR-6 amendment A4: the commands of the full procedure for an installation whose key-encryption key crossed a classical
 * channel, EACH WITH ITS WAY BACK, in the order the record writes down. Run on the host as the keys' user. Whether to run
 * the procedure on an installation is the owner's decision (the gate list, row 4); these commands only make it possible.
 *
 *   0. On the owner's computer: a new key with `npm run keys:init` (escrowed beside the old one), sealed to this host's
 *      receiving key with `node scripts/handoff.ts seal`. Way back: nothing changed on the host; discard the line.
 *   1. node scripts/kek-switch.ts rewrap --handoff <file with the sealed line> [--exposed]
 *      The new key is opened here (the installation id first, A2). Every keyring (with its known copies) AND every
 *      signing-key file is opened under the key in use, and then re-wrapped under the new one IN ONE STEP OR NONE: the
 *      files that will change are first copied into a private staging folder; if any write fails, every file is put back
 *      and the command says so (A4). --exposed: the old key may be known to someone else, so the signing keys are not
 *      sealed again: they are retired, new ones are made under the new key, and their statements name what they replace.
 *      Way back: `undo`, until `finish`.
 *   2. The switch, in this order: set QED_KEK_HANDOFF to the same sealed line; remove QED_KEK (and any old key file);
 *      restart; `verify`. Way back: `undo`, then QED_KEK back and QED_KEK_HANDOFF removed, then restart.
 *   3. node scripts/kek-switch.ts verify     the key in use opens every keyring and every signing-key file, and is the
 *                                           new one. Way back: as in 2.
 *   4. node scripts/kek-switch.ts finish     after `verify` passed under the new key: the staging folder (the copies under
 *                                           the old key) is removed. Way back from here: the new key's own rewrap back to
 *                                           the old key, which is escrowed (step 1 run with the old key sealed again).
 *   5. node scripts/kek-switch.ts revoke --purpose <p> --version <n> --escrow-file <the new key's escrow copy>
 *      A4: nothing is revoked until all three hold, each checked here: every sealed set and archive is under the active
 *      data key (`npm run backup -- reencrypt --all` done); a restore drill of the newest backup passed under the new keys;
 *      the new key's escrow copy opens every keyring. Then the existing revocation runs. Way back: none; that is why it is
 *      gated. (The wallet's master secret and the co-signer's keys, step 5 of the record's table, are not built: the
 *      wallet service refuses a different master secret today, and the old one is kept sealed until every workspace has
 *      confirmed its move on chain.)
 *
 * Exit codes: 0 done; 1 refused (the message says why, and what was put back); 2 usage.
 */
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { type Manifest, listManifests, readManifest } from '../server/backup.ts'
import { ensureReceivingKey, forbiddenFor, handoffDir, openKekHandOff } from '../server/handoff.ts'
import { kekProvider, keyPaths } from '../server/key-config.ts'
import { FileKekProvider, KEY_PURPOSES, KeyError, Keyring, parseKekRecord, replacePrivateFile, type Kek, type KeyPurpose } from '../server/keys.ts'
import { pqSelfTest, selfTestRefusal } from '../server/pq-selftest.ts'
import {
  ensureSigningKeys, INSTALLATION_KEYS, readInstallation, readStatements, SealedHalfCustodian, sealedKeyFiles, signingDir, statementFingerprint,
} from '../server/signing-keys.ts'

const APP = join(import.meta.dirname, '..')
const { positionals, values: v } = parseArgs({ allowPositionals: true, options: { handoff: { type: 'string' }, exposed: { type: 'boolean' }, purpose: { type: 'string' }, version: { type: 'string' }, 'escrow-file': { type: 'string' } } })
const cmd = positionals[0]
const usage = (why: string): never => { console.error(`kek-switch: ${why}\nusage: rewrap --handoff <file> [--exposed] | undo | verify | finish | revoke --purpose <p> --version <n> --escrow-file <file>`); process.exit(2) }
const refuse = (why: string): never => { console.error(`kek-switch: ${why}`); process.exit(1) }
{ const r = selfTestRefusal(pqSelfTest(), `kek-switch ${cmd ?? ''}`); if (r) refuse(r) }

const env = process.env
const paths = keyPaths(env)
const sdir = signingDir(env)
const staging = join(paths.dir, '.kek-switch')
const JOURNAL = join(staging, 'journal.json')
/**
 * The journal of a staged switch: written by atomic replacement (a crash leaves the old one or the new one, never half of
 * either). 'staging': the copies are being made and nothing else has changed; 'applying': files are being re-wrapped;
 * 'applied': all are; 'failed': a re-wrap failed and some file could not be put back.
 */
interface Journal { state: 'staging' | 'applying' | 'applied' | 'failed'; from: string; to: string; exposed: boolean; files: { path: string; staged: string; existed: boolean }[]; at: string }
type Staged = { kind: 'none' } | { kind: 'ok'; j: Journal } | { kind: 'unreadable' }
/** Never throws: a journal that cannot be read is reported as such, and its staged copies are kept. */
function readJournal(): Staged {
  if (!existsSync(JOURNAL)) return existsSync(staging) ? { kind: 'unreadable' } : { kind: 'none' }
  try {
    const j = JSON.parse(readFileSync(JOURNAL, 'utf8')) as Journal
    if (!j || typeof j !== 'object' || !Array.isArray(j.files) || typeof j.from !== 'string' || typeof j.to !== 'string' || !['staging', 'applying', 'applied', 'failed'].includes(j.state)) return { kind: 'unreadable' }
    return { kind: 'ok', j }
  } catch { return { kind: 'unreadable' } }
}
const UNREADABLE = (): string => `a key switch is staged, but its journal (${JOURNAL}) cannot be read; nothing was changed now, and the copies under the old key are kept in ${staging}. Put each file back by hand from there (its name is its order and its file name), or ask for help; do not remove the folder before that.`
const writeJournal = (j: Journal): void => replacePrivateFile(JOURNAL, Buffer.from(`${JSON.stringify(j, null, 1)}\n`, 'utf8'))

/** The keyrings that exist, each with its purpose. */
const keyrings = (): { purpose: KeyPurpose; path: string }[] => KEY_PURPOSES.map((p) => ({ purpose: p, path: paths.keyring[p] })).filter((k) => existsSync(k.path))
/** Every copy of a keyring this host knows: keyring.json in the backup folder, in its archives, and in the folders the keyring recorded. */
function keyringCopies(r: Keyring): string[] {
  const out: string[] = []
  const mine = new Set(r.list().map((k) => k.kid))
  const consider = (c: string): void => {
    if (!existsSync(c) || out.includes(c)) return
    try { const f = JSON.parse(readFileSync(c, 'utf8')) as { purpose?: string; keys?: { kid?: string }[] }; if ((f.purpose ?? 'backup') === r.purpose && (f.keys ?? []).some((k) => mine.has(k.kid ?? ''))) out.push(resolve(c)) } catch { /* not a copy */ }
  }
  const folders = [paths.backupDir, ...r.places()]
  for (const d of folders) {
    consider(join(d, 'keyring.json'))
    for (const sub of ['archives', 'wallet-service']) { const a = join(d, sub); if (existsSync(a)) for (const n of readdirSync(a)) consider(join(a, n, 'keyring.json')) }
  }
  return out.filter((c) => resolve(c) !== resolve(r.path))
}
const sideFiles = (keyring: string): string[] => [`${keyring.replace(/\.json$/i, '')}.generation`, `${keyring.replace(/\.json$/i, '')}.places`].filter((f) => existsSync(f))

/**
 * Every staged file back as it was, each by atomic replacement (a kill during a put-back leaves the file old or new, never
 * torn, and a second undo completes it); a file already as it was is left alone; the leftovers of a replacement that was
 * killed half-way (`.<name>.<12 hex>.tmp`) are removed beside each. Returns what could not be put back.
 */
function putBack(j: Journal): string[] {
  const failed: string[] = []
  for (const f of j.files) {
    try {
      if (!f.existed) rmSync(f.path, { force: true })
      else if (!(existsSync(f.path) && readFileSync(f.path).equals(readFileSync(f.staged)))) replacePrivateFile(f.path, readFileSync(f.staged))
    } catch (e) { failed.push(`${f.path} (${(e as NodeJS.ErrnoException).code ?? (e as Error).message})`); continue }
    clearLeftovers(f.path)
  }
  return failed
}
function clearLeftovers(path: string): void {
  const d = dirname(path), prefix = `.${basename(path)}.`
  try { for (const n of readdirSync(d)) if (n.startsWith(prefix) && /^\.[0-9a-f]{12}\.tmp$/.test(n.slice(prefix.length - 1))) rmSync(join(d, n), { force: true }) } catch { /* a folder that cannot be read keeps what it holds */ }
}

async function main(): Promise<void> {
  if (cmd === 'rewrap') {
    if (!v.handoff) usage('rewrap needs --handoff <file holding the sealed line>')
    const pending = readJournal()
    if (pending.kind === 'unreadable') refuse(UNREADABLE())
    if (pending.kind === 'ok') refuse(`a switch is already staged (${pending.j.state}, from ${pending.j.from} to ${pending.j.to}): run verify and finish, or undo, first`)
    const inst = readInstallation(sdir)
    if (!inst) refuse('this host has no installation record; nothing was sealed for it')
    const { key: receiving } = ensureReceivingKey(handoffDir(env), forbiddenFor(env, APP))
    const next: Kek = parseKekRecord(openKekHandOff(readFileSync(v.handoff!, 'utf8'), receiving, inst!.id), 'the hand-off')
    const old = kekProvider(env).load()
    if (next.id === old.id) refuse(`the sealed key is the key in use (${old.id}); nothing to do`)
    // Everything opens under the key in use first: if one thing does not, nothing is changed.
    const rings = keyrings().map((k) => Keyring.load(k.path, old, k.purpose))
    const sealedOld = new SealedHalfCustodian(sdir, old.key)
    const halves = INSTALLATION_KEYS.filter((k) => existsSync(join(sdir, `${k.keyRef.replaceAll('/', '.')}.qedkey`)))
    for (const h of halves) await sealedOld.publicKey(h.keyRef)
    // Stage every file that will change.
    // every half's file, present or not, so that one made by a failed step is removed again
    const files = [...rings.flatMap((r) => [r.path, ...sideFiles(r.path), ...keyringCopies(r)]), ...new Set([...sealedKeyFiles(sdir), ...INSTALLATION_KEYS.map((k) => join(sdir, `${k.keyRef.replaceAll('/', '.')}.qedkey`))]), join(sdir, 'statements.json')]
    mkdirSync(staging, { recursive: true, mode: 0o700 })
    const j: Journal = { state: 'staging', from: old.id, to: next.id, exposed: v.exposed === true, files: files.map((p, i) => ({ path: p, staged: join(staging, `${String(i).padStart(4, '0')}-${basename(p)}`), existed: existsSync(p) })), at: new Date().toISOString() }
    writeJournal(j) // before the first copy: a crash while copying leaves a journal saying that nothing else changed
    for (const f of j.files) if (f.existed) cpSync(f.path, f.staged, { preserveTimestamps: true })
    j.state = 'applying'; writeJournal(j)
    try {
      for (const r of rings) { r.rewrap(next); for (const c of keyringCopies(r)) r.copyTo(c) }
      if (v.exposed) {
        // retired, not sealed again: new keys under the new key, their statements naming what they replace
        const before = readStatements(sdir)
        for (const f of sealedKeyFiles(sdir)) rmSync(f)
        const made = await ensureSigningKeys(sdir, new SealedHalfCustodian(sdir, next.key), inst!, { reason: 'retired with a key-encryption key that may be known to someone else' })
        console.log(`The signing keys were retired, not sealed again: ${made.length} new statements replace ${before.length ? 'the old ones' : 'none'} (fingerprints for the owner to keep):\n${made.map((s) => `  ${s.purpose} ${s.algorithm} ${statementFingerprint(s)}${s.replaces ? ` replaces ${s.replaces}` : ''}`).join('\n')}`)
      } else {
        for (const h of halves) sealedOld.resealUnder(h.keyRef, next.key)
      }
      j.state = 'applied'; writeJournal(j)
    } catch (e) {
      const why = `${e instanceof KeyError ? e.code : (e as Error).name}: ${(e as Error).message}`
      const failed = putBack(j)
      if (failed.length) {
        j.state = 'failed'
        try { writeJournal(j) } catch { /* the journal of 'applying' stays, which undo reads the same way */ }
        refuse(`the re-wrap failed (${why}); these could NOT be put back: ${failed.join(', ')}. The copies under the old key are kept in ${staging}: fix the cause, then run node scripts/kek-switch.ts undo (A4: one step or none).`)
      }
      rmSync(staging, { recursive: true, force: true })
      refuse(`the re-wrap failed (${why}); every file was put back under the old key (A4: one step or none)`)
    }
    console.log(`Every keyring (${rings.map((r) => r.purpose).join(', ')}) and every signing-key file is now under ${next.id}; ${old.id} no longer opens them. Copies under ${old.id} are kept in ${staging} until finish.\nThe switch, in this order: set QED_KEK_HANDOFF to the same sealed line; remove QED_KEK and any old key file; restart; then node scripts/kek-switch.ts verify, then finish.\nWay back until finish: node scripts/kek-switch.ts undo, then QED_KEK back, QED_KEK_HANDOFF removed, restart.`)
  } else if (cmd === 'undo') {
    const s = readJournal()
    if (s.kind === 'unreadable') refuse(UNREADABLE())
    if (s.kind === 'none') refuse('nothing is staged')
    const j = (s as { j: Journal }).j
    // 'staging': a crash while the copies were made; no file was changed, so the copies are only removed
    const failed = j.state === 'staging' ? [] : putBack(j)
    if (failed.length) refuse(`these could NOT be put back: ${failed.join(', ')}; the copies under the old key are kept in ${staging}`)
    rmSync(staging, { recursive: true, force: true })
    console.log(`Every file is back under ${j.from}. If the host was restarted under ${j.to}, set QED_KEK back to the old key, remove QED_KEK_HANDOFF and restart.`)
  } else if (cmd === 'verify') {
    const kek = kekProvider(env).load()
    const s = readJournal()
    for (const k of keyrings()) Keyring.load(k.path, kek, k.purpose)
    const sealed = new SealedHalfCustodian(sdir, kek.key)
    for (const h of INSTALLATION_KEYS) if (existsSync(join(sdir, `${h.keyRef.replaceAll('/', '.')}.qedkey`))) await sealed.publicKey(h.keyRef)
    if (s.kind === 'ok' && kek.id !== s.j.to) refuse(`the key in use is ${kek.id}, and the staged switch is to ${s.j.to}: the switch of step 2 is not done`)
    console.log(`The key in use, ${kek.id}, opens every keyring and every signing-key file.${s.kind === 'ok' ? ' Next: finish.' : s.kind === 'unreadable' ? ` But ${UNREADABLE()}` : ''}`)
  } else if (cmd === 'finish') {
    const s = readJournal()
    if (s.kind === 'unreadable') refuse(UNREADABLE())
    if (s.kind === 'none') refuse('nothing is staged')
    const j = (s as { j: Journal }).j
    if (j.state !== 'applied') refuse(`the staged switch is ${j.state}, not applied: undo it`)
    const kek = kekProvider(env).load()
    if (kek.id !== j.to) refuse(`the key in use is ${kek.id}, not ${j.to}: switch (step 2) and verify first`)
    for (const k of keyrings()) Keyring.load(k.path, kek, k.purpose)
    rmSync(staging, { recursive: true, force: true })
    console.log(`Finished: the copies under ${j.from} are removed from this host. ${j.from} stays escrowed; the procedure goes on with re-encryption, a drill and, only then, revocation (kek-switch revoke).`)
  } else if (cmd === 'revoke') {
    const purpose = v.purpose as KeyPurpose
    if (!KEY_PURPOSES.includes(purpose) || !v.version || !v['escrow-file']) usage('revoke needs --purpose <p> --version <n> --escrow-file <file>')
    if (readJournal().kind !== 'none') refuse('a key switch is still staged: finish it (or undo it) first')
    const kek = kekProvider(env).load()
    const ring = Keyring.load(paths.keyring[purpose], kek, purpose)
    const problems: string[] = []
    // (a) every sealed set and archive under the active data key (reencrypt --all done)
    const all: Manifest[] = listManifests(paths.backupDir).flatMap((p) => { try { return [readManifest(p).m] } catch { return [] } })
    const stale = all.filter((m) => (m.key as { version?: number }).version !== ring.activeVersion && !all.some((x) => x.reencryptedFrom === m.id))
    if (purpose === 'backup' && stale.length) problems.push(`${stale.length} sealed set(s) are not under the active data key version ${ring.activeVersion}: run npm run backup -- reencrypt --all`)
    // (b) a restore drill of the newest backup under the keys in use
    const d = spawnSync(process.execPath, [join(APP, 'scripts', 'backup.ts'), 'drill'], { encoding: 'utf8', env, timeout: 600_000 })
    if (d.status !== 0) problems.push(`the restore drill under the new keys did not pass (exit ${d.status})`)
    // (c) the new key's escrow copy opens every keyring
    try {
      const escrow = new FileKekProvider(v['escrow-file']!).load()
      if (escrow.id !== kek.id) problems.push(`the escrow copy is ${escrow.id}, not the key in use ${kek.id}`)
      else for (const k of keyrings()) Keyring.load(k.path, escrow, k.purpose)
    } catch (e) { problems.push(`the escrow copy does not open the keyrings (${(e as Error).message})`) }
    if (problems.length) refuse(`nothing was revoked (A4): ${problems.join('; ')}`)
    const r = spawnSync(process.execPath, [join(APP, 'scripts', 'backup.ts'), 'revoke', '--purpose', purpose, '--version', v.version!, '--confirm'], { encoding: 'utf8', env, stdio: 'inherit' })
    process.exit(r.status ?? 1)
  } else usage(cmd ? `unknown command "${cmd}"` : 'no command')
}

try { await main() } catch (e) { refuse(e instanceof KeyError ? `${e.code}: ${e.message}` : `${(e as Error).name}: ${(e as Error).message}`) }
