/**
 * R15 AUTHFIX, review F-5: the review build fails closed on the wallet service's secrets. With a key-encryption key, a
 * failure to archive the stopped service's data or to prepare sealing stops the start, with the reason and the command
 * to run, and nothing is started; with no key at all it starts unsealed, as documented, and says so on its first line.
 *
 * The script's own functions are sourced (QED_REVIEW_BUILD_LIB=1) and everything that would touch a port, a process, the
 * archive or the key folder is replaced by a stub that only records that it was called: no port is used (5174 to 5176
 * are the owner's review build), nothing is built, archived, sealed or started.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const APP = join(import.meta.dirname, '..')
const SCRIPT = join(APP, 'scripts', 'review-build.sh')

/** Runs `start` with stubs: kek is kek_present's status, archive backup_rail's, prepare prepare_seal's; railBusy: 5176 in use. */
function start(o: { kek: number; archive: number; prepare: number; railBusy?: boolean }): { rc: number; out: string[]; err: string; calls: string[] } {
  const dir = mkdtempSync(join(tmpdir(), 'qed-review-seal-'))
  const calls = join(dir, 'calls')
  try {
    const stubs = [
      `pid_on() { [ "$1" = 5176 ] && [ "${o.railBusy ? 1 : 0}" = 1 ] && echo 4242; return 0; }`,
      `kek_present() { return ${o.kek}; }`,
      `backup_rail() { echo archive >> "${calls}"; return ${o.archive}; }`,
      `prepare_seal() { echo prepare >> "${calls}"; return ${o.prepare}; }`,
      // R17 G-START: migrate is run after the sealed copy (server/migrate-first.test.ts holds its order); never the real one here
      `migrate_db() { echo migrate >> "${calls}"; return 0; }`,
      `build_interface() { echo build >> "${calls}"; }`,
      `launch_wallet() { echo "wallet seal=$1" >> "${calls}"; }`,
      `launch_engine_api() { echo "engine and api" >> "${calls}"; }`,
      `launch_dev() { echo dev >> "${calls}"; }`,
      'logs_private() { :; }', 'status() { :; }',
    ].join('\n')
    const r = spawnSync('bash', ['-c', `QED_REVIEW_BUILD_LIB=1 source "${SCRIPT}"\n${stubs}\nif start; then echo "rc=0"; else echo "rc=$?"; fi`], { encoding: 'utf8', env: { ...process.env, QED_LOG_DIR: dir } })
    const out = r.stdout.trim().split('\n')
    const rc = Number(/^rc=(\d+)$/.exec(out.at(-1) ?? '')?.[1] ?? -1)
    let made: string[] = []
    try { made = readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean) } catch { /* nothing was called */ }
    return { rc, out: out.slice(0, -1), err: r.stderr, calls: made }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

describe('the review build never starts the wallet service with plaintext secrets beside a key that could seal them (F-5)', () => {
  it('with a key, an archive and a prepare that succeed: sealed at rest, then the rest starts', () => {
    const r = start({ kek: 0, archive: 0, prepare: 0 })
    expect(r.rc).toBe(0)
    expect(r.calls).toEqual(['build', 'archive', 'prepare', 'migrate', 'wallet seal=1', 'engine and api', 'dev'])
    expect(r.out).toContain('starting the wallet service, its secrets sealed at rest')
  })

  it('with a key and a failed archive: nothing is started, prepare is not run, and it says why and what to run', () => {
    const r = start({ kek: 0, archive: 1, prepare: 0 })
    expect(r.rc).toBe(1)
    expect(r.calls).toEqual(['build', 'archive'])
    expect(r.err).toMatch(/a key-encryption key exists, but the stopped wallet service's data could not be archived/)
    expect(r.err).toMatch(/Nothing was started/)
    expect(r.err).toMatch(/run: scripts\/review-build\.sh start/)
  })

  it('with a key and a failed prepare (any exit, 3 included): nothing is started', () => {
    for (const code of [1, 3, 4]) {
      const r = start({ kek: 0, archive: 0, prepare: code })
      expect(r.rc, `prepare exit ${code}`).toBe(1)
      expect(r.calls).toEqual(['build', 'archive', 'prepare'])
      expect(r.err).toMatch(new RegExp(`could not be prepared \\(exit ${code};`))
      expect(r.err).toMatch(/node scripts\/wallet-sealing\.ts prepare/)
    }
  })

  it('with no key at all: the first line says so, and it starts unsealed, as documented (prepare is not asked)', () => {
    const r = start({ kek: 3, archive: 0, prepare: 0 })
    expect(r.rc).toBe(0)
    expect(r.out[0]).toMatch(/^no key-encryption key: the wallet service starts with its secrets in plaintext/)
    expect(r.calls).toEqual(['build', 'archive', 'migrate', 'wallet seal=0', 'engine and api', 'dev'])
    // with no key, an archive that fails is said and does not stop it: the secrets are plaintext either way
    const f = start({ kek: 3, archive: 1, prepare: 0 })
    expect([f.rc, f.out[0]?.startsWith('no key-encryption key'), f.calls.includes('wallet seal=0')]).toEqual([0, true, true])
    expect(f.err).toMatch(/could not be archived \(no key-encryption key/)
  })

  it('a key that is configured but cannot be read, or a wallet service already running: nothing at all is started', () => {
    const k = start({ kek: 1, archive: 0, prepare: 0 })
    expect([k.rc, k.calls]).toEqual([1, []])
    expect(k.err).toMatch(/could not be read.*Nothing was started/)
    const b = start({ kek: 0, archive: 0, prepare: 0, railBusy: true })
    expect([b.rc, b.calls]).toEqual([1, ['build']])
    expect(b.err).toMatch(/already running on 5176/)
  })

  it('the real functions ask the real commands (the stubs above stand for these), and `kek` with an empty key folder answers 3', () => {
    const text = readFileSync(SCRIPT, 'utf8')
    expect(text).toMatch(/kek_present\(\) \{ node scripts\/wallet-sealing\.ts kek > \/dev\/null 2>&1; \}/)
    expect(text).toMatch(/prepare_seal\(\) \{ node scripts\/wallet-sealing\.ts prepare; \}/)
    expect(text).toMatch(/node scripts\/plaintext-copies\.ts archive/)
    // F-1's check runs in the engine against the origins the API accepts: both are started with the same interface port
    expect(text).toMatch(/QED_WEB_PORT=5174 nohup npm run -s engine/)
    expect(text).toMatch(/QED_WEB_PORT=5174 nohup npm run -s api/)
    const keys = mkdtempSync(join(tmpdir(), 'qed-review-kek-'))
    try {
      const env: NodeJS.ProcessEnv = { ...process.env, QED_KEY_DIR: keys }
      delete env.QED_KEK; delete env.QED_KEK_FILE
      const r = spawnSync(process.execPath, [join(APP, 'scripts', 'wallet-sealing.ts'), 'kek'], { encoding: 'utf8', env, cwd: APP })
      expect(r.status, r.stderr).toBe(3)
    } finally { rmSync(keys, { recursive: true, force: true }) }
  })
})
