/**
 * R17 hygiene, M1: retention for the wallet-service archives and the migration copies (server/space-retention.ts), separate from
 * backups: the newest three of each are kept, and every one younger than 14 days; older ones go only when retention is on.
 * And the room check before the wallet archive and the migration at start (server/start-room.ts): prune first, then stop with the disk named.
 */
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { archiveVerifier } from './archive-verify.ts'
import { openKeyring } from './key-config.ts'
import { testKeys } from './key-fixture.ts'
import { archivePlaintext } from './plaintext-archive.ts'
import { pruneLocal } from './offsite.ts'
import { pruneMigrationCopies, pruneWalletArchives, selectOldCopies } from './space-retention.ts'
import { type HelperResult, ROOM_SHORT_EXIT_CODE, roomDecision, roomForStart, runHelperProcess, START_MARGIN_BYTES, walletNeededBytes } from './start-room.ts'

const MB = 1024 * 1024, DAY = 86_400_000
const NOW = Date.parse('2026-12-10T12:00:00Z')
const stamp = (t: number): string => new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
const made: string[] = []
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }) })
const scratch = (): string => { const d = mkdtempSync(join(tmpdir(), 'qed-sr-')); made.push(d); return d }

describe('selectOldCopies: the rule', () => {
  const at = (days: number, n = 'a'): { id: string; atMs: number } => ({ id: `${n}${days}`, atMs: NOW - days * DAY })
  it('keeps the newest three and everything younger than 14 days; deletes only older ones', () => {
    const items = [1, 2, 5, 9, 13, 15, 20, 30, 60].map((d) => at(d))
    expect(selectOldCopies(items, NOW).sort()).toEqual(['a15', 'a20', 'a30', 'a60'].sort()) // 15+ days old and not among the newest three
  })
  it('the newest three stay however old', () => {
    const items = [40, 50, 60, 70, 80].map((d) => at(d))
    expect(selectOldCopies(items, NOW).sort()).toEqual(['a70', 'a80'])
  })
  it('exactly 14 days old is still kept; a few copies are all kept', () => {
    expect(selectOldCopies([at(14), at(14.0001), at(30), at(31)], NOW)).toEqual(['a31'])
    expect(selectOldCopies([at(100), at(200)], NOW)).toEqual([])
  })
})

const KEYS = (m: string, c: string, k: string): { path: string; sha256: string }[] => [
  { path: '/data/rail/master.key.sealed', sha256: m }, { path: '/data/rail/cosigner.key.sealed', sha256: c }, { path: '/data/rail/keyring.json', sha256: k }, { path: '/data/rail.db', sha256: `db-${m}${Math.random()}` }]
/** An archive folder ar-<age> whose manifest lists these entries (null: an unreadable manifest). */
function archive(dir: string, days: number, entries: { path: string; sha256: string }[] | null, tag = 'abcdef'): string {
  const id = `ar-${stamp(NOW - days * DAY)}-${tag}`
  mkdirSync(join(dir, id), { recursive: true }); writeFileSync(join(dir, id, '0001.qedseal'), 'x')
  writeFileSync(join(dir, id, 'archive.json'), entries === null ? '{not json' : JSON.stringify({ format: 'qed-archive/1', id, entries }))
  return id
}
const rmr = (p: string): void => rmSync(p, { recursive: true, force: true })

describe('pruneMigrationCopies', () => {
  const mc = (dir: string, days: number, from: string, tag = 'abcdef'): string => {
    const id = `mc-${stamp(NOW - days * DAY)}-${tag}`
    writeFileSync(join(dir, `${id}.qedbak`), 'x'); writeFileSync(join(dir, `${id}.manifest.json`), JSON.stringify({ id, migration: { from, to: String(Number(from) + 1) } }))
    return id
  }
  it('B: the newest copy made from each schema version is kept for ever; older copies of the same version go after 14 days; the newest three and the young stay', () => {
    const dir = scratch()
    const v10 = [mc(dir, 100, '10', 'aaaaa1'), mc(dir, 90, '10', 'aaaaa2'), mc(dir, 80, '10', 'aaaaa3')] // the 80-day-old is the newest of version 10
    const v11 = [mc(dir, 70, '11', 'bbbbb1'), mc(dir, 60, '11', 'bbbbb2')] // 60 is the newest of 11
    const v12 = [mc(dir, 5, '12', 'ccccc1'), mc(dir, 2, '12', 'ccccc2')]
    writeFileSync(join(dir, 'bk-20200101T000000Z-abcdef.qedbak'), 'x'); writeFileSync(join(dir, 'notes.txt'), 'x')
    const r = pruneMigrationCopies(dir, NOW, (p) => rmSync(p))
    const left = readdirSync(dir)
    const has = (id: string): boolean => left.includes(`${id}.qedbak`)
    expect(has(v10[2]!) && has(v11[1]!) && has(v12[1]!)).toBe(true) // the newest of each version, however old
    expect(has(v10[0]!) || has(v10[1]!)).toBe(false) // older copies of version 10, past 14 days and beyond the newest three
    expect(has(v11[0]!)).toBe(false) // 70 days old, not the newest of version 11, not among the newest three overall (2, 5 and 60 days)
    expect(has(v12[0]!)).toBe(true)
    expect(left).toContain('notes.txt'); expect(left).toContain('bk-20200101T000000Z-abcdef.qedbak')
    expect(r.refused).toBeUndefined()
  })
  it('a copy whose manifest cannot be read is kept for ever', () => {
    const dir = scratch()
    const id = `mc-${stamp(NOW - 90 * DAY)}-abcdef`
    writeFileSync(join(dir, `${id}.qedbak`), 'x'); writeFileSync(join(dir, `${id}.manifest.json`), '{no')
    for (const d of [80, 70, 60, 50]) mc(dir, d, '10', `ddddd${d / 10}`)
    pruneMigrationCopies(dir, NOW, (p) => rmSync(p))
    expect(readdirSync(dir)).toContain(`${id}.qedbak`)
  })
})

describe('pruneWalletArchives: never the only archive of a key', () => {
  it('A: an archive whose keys exist in no other archive survives any number of newer archives and any age', () => {
    const dir = scratch()
    const only = archive(dir, 400, KEYS('m-orig', 'c-orig', 'k-orig'), 'aaaaa1')
    for (let d = 1; d <= 6; d++) archive(dir, d * 20, KEYS('m-new', 'c-new', 'k-new'), `bbbbb${d}`) // six newer archives of the re-created keys
    const r = pruneWalletArchives(dir, NOW, rmr, () => true)
    expect(readdirSync(dir)).toContain(only)
    expect(r.deleted.length).toBeGreaterThan(0) // the redundant ones of the new keys may go
    expect(readdirSync(dir).filter((n) => n.startsWith('ar-')).length).toBeLessThan(7)
  })
  it('A: an archive whose key entries are byte-identical to a kept newer one may go; one differing in a single key entry may not', () => {
    const dir = scratch()
    const same = archive(dir, 100, KEYS('m1', 'c1', 'k1'), 'aaaaa1')
    const oneDiffers = archive(dir, 90, KEYS('m1', 'c1', 'k-OTHER'), 'aaaaa2')
    const newestKept = [archive(dir, 3, KEYS('m1', 'c1', 'k1'), 'bbbbb1'), archive(dir, 2, KEYS('m1', 'c1', 'k1'), 'bbbbb2'), archive(dir, 1, KEYS('m1', 'c1', 'k1'), 'bbbbb3')]
    pruneWalletArchives(dir, NOW, rmr, () => true)
    const left = readdirSync(dir)
    expect(left).not.toContain(same)
    expect(left).toContain(oneDiffers)
    for (const k of newestKept) expect(left).toContain(k)
  })
  it('A: an archive with an unreadable manifest, or one holding a key a newer archive lacks, is kept for ever', () => {
    const dir = scratch()
    const bad = archive(dir, 200, null, 'aaaaa1')
    const lacks = archive(dir, 150, KEYS('m1', 'c1', 'k1'), 'aaaaa2')
    for (const [d, t] of [[3, 'b1'], [2, 'b2'], [1, 'b3']] as const) archive(dir, d, [{ path: '/data/rail/master.key.sealed', sha256: 'm1' }], `${t}bbbb`.slice(0, 6)) // newer archives with no co-signer key entry
    pruneWalletArchives(dir, NOW, rmr, () => true)
    expect(readdirSync(dir)).toContain(bad); expect(readdirSync(dir)).toContain(lacks)
  })
  it('A: a newer archive that is itself going does not count as the copy that keeps an older one', () => {
    const dir = scratch()
    const a = archive(dir, 100, KEYS('m1', 'c1', 'k1'), 'aaaaa1') // identical to b, and to the kept ones: may go
    const b = archive(dir, 60, KEYS('m1', 'c1', 'k1'), 'aaaaa2') // may go
    for (const d of [3, 2, 1]) archive(dir, d, KEYS('m1', 'c1', 'k1'), `bbbbb${d}`)
    pruneWalletArchives(dir, NOW, rmr, () => true)
    expect(readdirSync(dir)).not.toContain(a); expect(readdirSync(dir)).not.toContain(b)
    expect(readdirSync(dir).filter((n) => n.startsWith('ar-')).length).toBe(3)
  })
  it('keeps .last-archived and anything that is not an archive; a missing folder is nothing', () => {
    const dir = scratch()
    for (const d of [100, 90]) archive(dir, d, KEYS('m1', 'c1', 'k1'), `aaaaa${d / 10}`)
    for (const d of [3, 2, 1]) archive(dir, d, KEYS('m1', 'c1', 'k1'), `bbbbb${d}`)
    writeFileSync(join(dir, '.last-archived'), 'abc'); mkdirSync(join(dir, 'damaged-1'))
    pruneWalletArchives(dir, NOW, rmr, () => true)
    expect(readdirSync(dir)).toEqual(expect.arrayContaining(['.last-archived', 'damaged-1']))
    expect(pruneWalletArchives('/nonexistent-qed-x', NOW, () => {}).deleted).toEqual([])
  })
})

describe('A2: the covering archive is verified, and an archive without key entries is kept', () => {
  it('the covering archive fails verification (or no verifier is given): the older archive is kept; passing verification prunes it', () => {
    const mk = () => { const d = scratch(); const old = archive(d, 100, KEYS('m1', 'c1', 'k1'), 'aaaaa1'); const news = [3, 2, 1].map((n) => archive(d, n, KEYS('m1', 'c1', 'k1'), `bbbbb${n}`)); return { d, old, news } }
    const a = mk(); pruneWalletArchives(a.d, NOW, rmr, () => false); expect(readdirSync(a.d)).toContain(a.old)
    const b = mk(); pruneWalletArchives(b.d, NOW, rmr); expect(readdirSync(b.d)).toContain(b.old) // no verifier: cannot run
    const c = mk(); pruneWalletArchives(c.d, NOW, rmr, () => { throw new Error('boom') }); expect(readdirSync(c.d)).toContain(c.old)
    const ok = mk(); pruneWalletArchives(ok.d, NOW, rmr, () => true); expect(readdirSync(ok.d)).not.toContain(ok.old)
  })
  it('an archive with no key entries survives, however old and however many newer ones', () => {
    const d = scratch()
    const none = archive(d, 300, [{ path: '/data/rail.db', sha256: 'db1' }], 'aaaaa1')
    for (const n of [3, 2, 1, 5, 6]) archive(d, n, KEYS('m1', 'c1', 'k1'), `bbbbb${n}`)
    pruneWalletArchives(d, NOW, rmr, () => true)
    expect(readdirSync(d)).toContain(none)
  })
  it('with real archives: one damaged sealed byte in the covering archives keeps the older archive; sound ones let it go', () => {
    const root = mkdtempSync(join(tmpdir(), 'qed-realar-')); chmodSync(root, 0o700); made.push(root)
    const rail = join(root, 'rail'); mkdirSync(rail, { mode: 0o700 })
    for (const [n, c] of [['master.key.sealed', 'MASTER'], ['cosigner.key.sealed', 'COSIGNER'], ['keyring.json', '{"k":1}']] as const) writeFileSync(join(rail, n), c, { mode: 0o600 })
    const keys = testKeys(root), ring = openKeyring('backup', { env: keys.env })
    const out = join(root, 'wallet-service')
    const make = (days: number) => archivePlaintext({ inputs: ['master.key.sealed', 'cosigner.key.sealed', 'keyring.json'].map((n) => join(rail, n)), outDir: out, keyring: ring, live: [], now: () => NOW - days * DAY }).manifest.id
    const damage = (ids: string[]): void => { for (const id of ids) { const f = readdirSync(join(out, id)).find((n) => n.endsWith('.qedseal'))!; const p = join(out, id, f); const b = readFileSync(p); b[b.length - 1] = b[b.length - 1]! ^ 0xff; writeFileSync(p, b) } }
    const build = () => { rmSync(out, { recursive: true, force: true }); const old = make(100); const news = [make(3), make(2), make(1)]; return { old, news } }
    const verifier = archiveVerifier(out, ring)
    let w = build(); damage(w.news)
    pruneWalletArchives(out, NOW, rmr, verifier)
    expect(readdirSync(out)).toContain(w.old) // every covering archive has a damaged sealed byte
    w = build()
    pruneWalletArchives(out, NOW, rmr, verifier)
    expect(readdirSync(out)).not.toContain(w.old) // sound: the older one goes
    expect(readdirSync(out).sort()).toEqual([...w.news].sort())
  })
})

describe('C: a clock that disagrees with the stamps prunes nothing of that kind', () => {
  it('the newest stamp lies in the future relative to the clock: refused, with the reason, for archives, copies and backups', () => {
    const early = NOW - 400 * DAY // a clock far behind the files
    const a = scratch(), c = scratch(), b = scratch()
    for (const d of [100, 90, 3, 2, 1]) archive(a, d, KEYS('m1', 'c1', 'k1'), `aaaa${d}`.slice(0, 6).padEnd(6, '0'))
    for (const d of [100, 90, 80, 3, 2, 1]) { const id = `mc-${stamp(NOW - d * DAY)}-abcd${d % 10}0`; writeFileSync(join(c, `${id}.qedbak`), 'x'); writeFileSync(join(c, `${id}.manifest.json`), JSON.stringify({ migration: { from: '10' } })) }
    for (const d of [100, 90, 80, 70, 3, 2, 1]) { const id = `bk-${stamp(NOW - d * DAY)}-abcd${d % 10}0`; writeFileSync(join(b, `${id}.qedbak`), 'x'); writeFileSync(join(b, `${id}.manifest.json`), '{}') }
    const ra = pruneWalletArchives(a, early, rmr, () => true), rc = pruneMigrationCopies(c, early, (p) => rmSync(p)), rb = pruneLocal(b, { hourly: 0, daily: 1, weekly: 0, monthly: 0 }, (p) => rmSync(p), 3, early)
    for (const r of [ra, rc, rb]) { expect(r.deleted).toEqual([]); expect(r.refused).toMatch(/clock/i); expect(r.refused).toMatch(/stamped/) }
    expect(readdirSync(a).length).toBe(5); expect(readdirSync(c).length).toBe(12); expect(readdirSync(b).length).toBe(14)
    // and with the clock right, the same folders are pruned
    expect(pruneLocal(b, { hourly: 0, daily: 1, weekly: 0, monthly: 0 }, (p) => rmSync(p), 3, NOW).deleted.length).toBeGreaterThan(0)
  })
  it('a few minutes of drift is not a disagreement; ten minutes is', () => {
    const a = scratch()
    const newest = archive(a, 1, KEYS('m1', 'c1', 'k1'), 'aaaaaa')
    for (const d of [100, 90, 3, 2]) archive(a, d, KEYS('m1', 'c1', 'k1'), `bbbb${d}`.slice(0, 6).padEnd(6, '0'))
    const stampOf = NOW - DAY
    expect(pruneWalletArchives(a, stampOf - 2 * 60_000, rmr).refused).toBeUndefined()
    expect(pruneWalletArchives(a, stampOf - 10 * 60_000, rmr).refused).toMatch(/clock/i)
    expect(readdirSync(a)).toContain(newest)
  })
})

describe('roomForStart: before the wallet archive and the migration', () => {
  const read = (free: number) => () => ({ freeBytes: free, totalBytes: 5000 * MB })
  const base = { what: 'the wallet-service archive', folders: ['/data/backups'], neededBytes: 100 * MB + START_MARGIN_BYTES, log: () => {} }
  it('room: nothing is pruned, the start goes on', () => {
    let pruned = 0
    expect(roomForStart({ ...base, read: read(500 * MB), retention: true, prune: () => { pruned++; return { deleted: 0 } } })).toEqual({ ok: true })
    expect(pruned).toBe(0)
  })
  it('short and retention on: prune, check again, then go on when it fits', () => {
    let free = 50 * MB
    const r = roomForStart({ ...base, read: () => ({ freeBytes: free, totalBytes: 5000 * MB }), retention: true, prune: () => { free = 900 * MB; return { deleted: 12 } } })
    expect(r).toEqual({ ok: true })
  })
  it('short, retention on, and still short: stops, naming the disk, its free space and what is needed; the archive is never skipped', () => {
    const r = roomForStart({ ...base, read: read(50 * MB), retention: true, prune: () => ({ deleted: 0 }) })
    expect(r.ok).toBe(false)
    expect(r.reason).toContain('/data/backups')
    expect(r.reason).toContain('50 MB free')
    expect(r.reason).toContain(`${Math.ceil((100 * MB + START_MARGIN_BYTES) / MB)} MB needed`)
    expect(r.reason).toContain('the wallet-service archive')
    expect(r.reason).toMatch(/not skipped|never skipped/)
  })
  it('short and retention off: stops at once, no prune, and says retention is off', () => {
    let pruned = 0
    const r = roomForStart({ ...base, read: read(50 * MB), retention: false, prune: () => { pruned++; return { deleted: 1 } } })
    expect(r.ok).toBe(false); expect(pruned).toBe(0); expect(r.reason).toMatch(/retention is off/i)
  })
  it('every folder is measured: the second one short stops the start and is the one named', () => {
    const r = roomForStart({ ...base, folders: ['/data/backups', '/data/app/migration-copies'], read: (p) => ({ freeBytes: p.includes('migration') ? 5 * MB : 4000 * MB, totalBytes: 5000 * MB }), retention: false, prune: () => ({ deleted: 0 }) })
    expect(r.ok).toBe(false); expect(r.reason).toContain('/data/app/migration-copies')
  })
})

describe('D: the helper cannot stop a healthy start', () => {
  const NO_ROOM = JSON.stringify({ ts: 'x', svc: 'room', level: 'error', event: 'no room', what: 'wallet-archive', reason: 'Not enough room on the disk: 5 MB free' })
  const run = (o: Partial<HelperResult>) => roomDecision({ code: 0, signal: null, timedOut: false, error: null, out: '', ...o })
  it('a shortage is recognised only by the dedicated exit code AND the helper\'s own no-room line', () => {
    expect(run({ code: 0 })).toEqual({ stop: false })
    expect(run({ code: ROOM_SHORT_EXIT_CODE, out: `noise\n${NO_ROOM}\n` })).toMatchObject({ stop: true, reason: expect.stringContaining('5 MB free') })
    for (const r of [{ code: 1, out: NO_ROOM }, { code: ROOM_SHORT_EXIT_CODE, out: 'Error: Cannot find module' }, { code: ROOM_SHORT_EXIT_CODE, out: '{"svc":"other","event":"no room","reason":"x"}' }, { code: ROOM_SHORT_EXIT_CODE, out: '' }]) {
      const d = run(r); expect(d.stop, JSON.stringify(r)).toBe(false); expect(d.warn).toBeTruthy()
    }
    expect(ROOM_SHORT_EXIT_CODE).not.toBe(1); expect(ROOM_SHORT_EXIT_CODE).not.toBe(2)
  })
  it('a crash (a signal), a spawn error, exit 2, any other exit and a timeout warn with the cause and go on', () => {
    const cases: [Partial<HelperResult>, RegExp][] = [
      [{ code: null, signal: 'SIGSEGV' }, /signal SIGSEGV/], [{ code: -1, error: 'spawn ENOENT' }, /spawn ENOENT/], [{ code: 2 }, /exit 2/],
      [{ code: 137 }, /exit 137/], [{ code: null, timedOut: true }, /did not answer in/],
    ]
    for (const [r, why] of cases) { const d = run(r); expect(d.stop, JSON.stringify(r)).toBe(false); expect(d.warn, JSON.stringify(r)).toMatch(why) }
  })
  describe('through real processes (stand-in helpers)', () => {
    const dir = scratch()
    const stand = (name: string, body: string): string => { const f = join(dir, name); writeFileSync(f, body); return f }
    const go = async (file: string, timeoutMs = 10_000) => { const r = await runHelperProcess(process.execPath, [file], { timeoutMs }); return { r, d: roomDecision(r) } }
    it('a helper that throws at import (exit 1) does not stop the start', async () => {
      const { r, d } = await go(stand('throws.mjs', "throw new Error('broken import')\n"))
      expect(r.code).toBe(1); expect(d.stop).toBe(false); expect(d.warn).toMatch(/exit 1/)
    })
    it('a helper that is missing does not stop the start', async () => {
      const { r, d } = await go(join(dir, 'missing.mjs'))
      expect(r.code).toBe(1); expect(r.out).toMatch(/Cannot find module/); expect(d.stop).toBe(false)
    })
    it('a helper that exits 1 for any other reason, or prints the line but exits 1, does not stop it', async () => {
      expect((await go(stand('one.mjs', 'process.exit(1)\n'))).d.stop).toBe(false)
      expect((await go(stand('line1.mjs', `console.log(${JSON.stringify(NO_ROOM)}); process.exit(1)\n`))).d.stop).toBe(false)
    })
    it('a helper that crashes by signal, or does not answer in time, does not stop it', async () => {
      expect((await go(stand('sig.mjs', "process.kill(process.pid, 'SIGKILL')\n"))).d.stop).toBe(false)
      const t = await go(stand('hang.mjs', 'setInterval(() => {}, 1000)\n'), 300)
      expect(t.r.timedOut).toBe(true); expect(t.d).toMatchObject({ stop: false, warn: expect.stringMatching(/did not answer/) })
    })
    it('(a) 200 KB of output and then the no-room line, exit 75 at once: the line is always collected (20 runs)', async () => {
      const f = stand('big.mjs', `process.stdout.write('x'.repeat(200000) + '\\n'); process.stdout.write(${JSON.stringify(NO_ROOM)} + '\\n'); process.exitCode = ${ROOM_SHORT_EXIT_CODE}\n`) // exitCode, not exit(): the writes flush, as the real helper does
      for (let i = 0; i < 20; i++) {
        const { r, d } = await go(f)
        expect(r.code, `run ${i}`).toBe(ROOM_SHORT_EXIT_CODE)
        expect(r.out, `run ${i}`).toContain('5 MB free')
        expect(d.stop, `run ${i}`).toBe(true)
      }
    })
    it('(b) a detached grandchild holding the output pipe for 10 s does not delay the finish: under 4 s, the line, code 75, shortage recognised', async () => {
      const f = stand('grand.mjs', `import { spawn } from 'node:child_process'\nconsole.log(${JSON.stringify(NO_ROOM)})\nspawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { detached: true, stdio: ['ignore', 1, 2] }).unref()\nprocess.exit(${ROOM_SHORT_EXIT_CODE})\n`)
      const t0 = Date.now()
      const { r, d } = await go(f)
      expect(Date.now() - t0).toBeLessThan(4000)
      expect(r.code).toBe(ROOM_SHORT_EXIT_CODE); expect(r.out).toContain('5 MB free'); expect(d.stop).toBe(true)
    })
    it('a true shortage (the code and the line) stops it, with the helper\'s reason', async () => {
      const { d } = await go(stand('short.mjs', `console.log(${JSON.stringify(NO_ROOM)}); process.exit(${ROOM_SHORT_EXIT_CODE})\n`))
      expect(d).toMatchObject({ stop: true, reason: expect.stringContaining('5 MB free') })
    })
  })
  it('the wallet archive needs what it writes plus the margin, not twice: a start that fits with little room to spare is not refused, retention off', () => {
    const bytes = 120 * MB
    expect(walletNeededBytes(bytes)).toBe(bytes + START_MARGIN_BYTES)
    const exact = roomForStart({ what: 'the wallet-service archive', folders: ['/b'], neededBytes: walletNeededBytes(bytes), retention: false, prune: () => ({ deleted: 0 }), read: () => ({ freeBytes: bytes + START_MARGIN_BYTES, totalBytes: 9000 * MB }), log: () => {} })
    expect(exact).toEqual({ ok: true })
    expect(roomForStart({ what: 'x', folders: ['/b'], neededBytes: walletNeededBytes(bytes), retention: false, prune: () => ({ deleted: 0 }), read: () => ({ freeBytes: bytes + START_MARGIN_BYTES - 1, totalBytes: 9000 * MB }), log: () => {} }).ok).toBe(false)
  })
})
