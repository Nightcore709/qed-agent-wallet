/**
 * The CUSTODY lane's router (not merged into this branch: its files are taken from the history with `git show` into a
 * scratch folder and run as they are), with this lane's keys, at two fixed rounds:
 *   round 2 (735acecc): the Ed25519 half of each composite routed through it under the `signer` purpose's prefix (RFC
 *     10073's fixed M' prefix) and pinned to the public key the statement in force names, the ML-DSA half kept in this
 *     lane's sealed custodian: the composite signs and verifies. The router REFUSES a right RFC 10073 ML-DSA half (it
 *     verifies ML-DSA with an empty context), a message without the prefix, and a key that is not the pinned one.
 *   round 3 (e269c4ee): the port carries a FIPS 204 context in sign and verify (ADR-6 A10's condition): both halves
 *     through the router sign a composite that verifies, and a custodian that signs the ML-DSA half with an empty
 *     context is refused by the router itself.
 * Skipped, saying so, where a round is not in this repository.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { currentStatement, ensureSigningKeys, makeInstallation, pinnedHalves, readStatements, SealedHalfCustodian } from './signing-keys.ts'

const APP = join(import.meta.dirname, '..')
const REPO = join(APP, '..', '..')
const has = (rev: string): boolean => { try { execFileSync('git', ['-C', REPO, 'cat-file', '-e', `${rev}:apps/qed-demo/server/custody/pins.ts`], { stdio: 'ignore' }); return true } catch { return false } }
const root = mkdtempSync(join(tmpdir(), 'qed-custody-wiring-'))
afterAll(() => { rmSync(root, { recursive: true, force: true }) })

function extract(rev: string, rel: string, to: string, seen = new Set<string>()): void {
  if (seen.has(rel)) return
  seen.add(rel)
  let text: string
  try { text = execFileSync('git', ['-C', REPO, 'show', `${rev}:apps/qed-demo/${rel}`], { encoding: 'utf8' }) } catch { return } // a type-only import that is not there is erased anyway
  mkdirSync(dirname(join(to, rel)), { recursive: true })
  writeFileSync(join(to, rel), text)
  for (const m of text.matchAll(/from\s+['"](\.{1,2}\/[^'"]+\.ts)['"]/g)) extract(rev, join(dirname(rel), m[1]!).split('\\').join('/'), to, seen)
}
/** This lane's keys in a fresh folder, and the given round's router run in a child process with them; its findings. */
async function probe(rev: string): Promise<Record<string, unknown>> {
  const dir = join(root, `keys-${rev}`), kek = randomBytes(32)
  await ensureSigningKeys(dir, new SealedHalfCustodian(dir, kek), makeInstallation(dir, 'paper'))
  const theirs = join(root, `custody-${rev}`)
  extract(rev, 'server/custody/router.ts', theirs)
  const file = join(theirs, 'probe.mjs')
  writeFileSync(file, `
const { CustodyRouter } = await import(${JSON.stringify(join(theirs, 'server', 'custody', 'router.ts'))})
const sk = await import(${JSON.stringify(join(APP, 'server', 'signing-keys.ts'))})
const pq = await import(${JSON.stringify(join(APP, 'server', 'pq.ts'))})
const dir = ${JSON.stringify(dir)}
const sealed = new sk.SealedHalfCustodian(dir, Buffer.from(process.env.TEST_KEK, 'hex'))
const pins = sk.pinnedHalves(dir)
const route = (p, custodian) => ({ keyRef: p.keyRef, algorithm: p.algorithm, publicKeyHex: p.publicKeyHex, custodian })
const purposes = { signer: sk.SIGNER_PREFIX }
const code = async (f) => { try { await f(); return 'accepted' } catch (e) { return e.details?.code ?? e.code ?? e.message } }
const msg = Buffer.from('a stamp body')
const out = {}
const edOnly = new CustodyRouter(pins.filter((p) => p.algorithm === 'ed25519').map((p) => route(p, sealed)), { purposes })
const s1 = await sk.purposeSigner(dir, 'qed/stamp/v1', sealed, sk.installationCustody(sealed, { ed25519: edOnly }))
out.edThroughRouter = pq.compositeVerify(s1.composite.publicKey, msg, (await s1.sign(msg)).composite, 'qed/stamp/v1')
const both = new CustodyRouter(pins.map((p) => route(p, sealed)), { purposes })
out.mldsaThroughRouter = await code(async () => { const s = await sk.purposeSigner(dir, 'qed/stamp/v1', sealed, both); const sig = (await s.sign(msg)).composite; if (!pq.compositeVerify(s.composite.publicKey, msg, sig, 'qed/stamp/v1')) throw new Error('does not verify') })
// a custodian that drops the context and signs the ML-DSA half bare
const bare = { publicKey: (r) => sealed.publicKey(r), sign: (req) => sealed.sign({ ...req, contextHex: undefined }) }
const lax = new CustodyRouter(pins.map((p) => route(p, p.algorithm === 'ml-dsa-65' ? bare : sealed)), { purposes })
out.emptyContextCustodian = await code(async () => (await sk.purposeSigner(dir, 'qed/stamp/v1', sealed, lax)).sign(msg))
out.unprefixed = await code(() => edOnly.sign({ keyRef: 'signer/stamp/ed25519', messageHex: Buffer.from('not an M prime').toString('hex'), idempotencyKey: 'probe-0001' }))
const wrongPin = new CustodyRouter([{ ...route(pins[1], sealed), publicKeyHex: pins[3].publicKeyHex }], { purposes })
out.unpinned = await code(() => wrongPin.publicKey('signer/stamp/ed25519'))
console.log(JSON.stringify(out))
`)
  const r = spawnSync(process.execPath, [file], { encoding: 'utf8', cwd: theirs, env: { PATH: process.env.PATH ?? '', HOME: root, TEST_KEK: kek.toString('hex') } })
  expect(r.status, r.stderr).toBe(0)
  return JSON.parse(r.stdout.trim().split('\n').pop()!) as Record<string, unknown>
}

describe('pins from the statements in force', () => {
  it('each half\'s public key, the ML-DSA half first, equal to what the custodian holds', async () => {
    const dir = join(root, 'pins'), sealed = new SealedHalfCustodian(dir, randomBytes(32))
    await ensureSigningKeys(dir, sealed, makeInstallation(dir, 'paper'))
    const pins = pinnedHalves(dir)
    expect(pins.map((p) => p.keyRef)).toEqual(['signer/stamp/ml-dsa-65', 'signer/stamp/ed25519', 'signer/checkpoint/ml-dsa-65', 'signer/checkpoint/ed25519', 'signer/checkpoint-daily/ml-dsa-65', 'signer/checkpoint-daily/ed25519'])
    const st = currentStatement(readStatements(dir), 'qed/stamp/v1', 'composite')!
    expect(Buffer.concat([Buffer.from(pins[0]!.publicKeyHex, 'hex'), Buffer.from(pins[1]!.publicKeyHex, 'hex')]).toString('base64')).toBe(st.publicKey)
    for (const p of pins) expect((await sealed.publicKey(p.keyRef)).publicKeyHex).toBe(p.publicKeyHex)
  }, 30_000)
})

describe('the custody router, round 2 (735acecc): no context in the port', () => {
  const present = has('735acecc')
  it.skipIf(!present)('Ed25519 halves through it sign a composite that verifies; it refuses the RFC 10073 ML-DSA half, an unprefixed message and an unpinned key', async () => {
    const o = await probe('735acecc')
    expect(o.edThroughRouter).toBe(true)
    expect(String(o.mldsaThroughRouter)).toMatch(/tampered|does not verify/)
    expect(String(o.unprefixed)).toMatch(/wrong_purpose|prefix/)
    expect(String(o.unpinned)).toMatch(/key_changed|not the key pinned/)
  }, 120_000)
  it.skipIf(present)('735acecc is not in this repository: the router could not be run here', () => { expect(present).toBe(false) })
})

describe('the custody router, round 3 (e269c4ee): the FIPS 204 context in sign and verify (A10\'s condition)', () => {
  const present = has('e269c4ee')
  it.skipIf(!present)('both halves through it sign a composite that verifies; a custodian that signs the ML-DSA half without the context is refused by the router', async () => {
    const o = await probe('e269c4ee')
    expect(o.edThroughRouter).toBe(true)
    expect(o.mldsaThroughRouter).toBe('accepted')
    expect(String(o.emptyContextCustodian)).toMatch(/tampered|does not verify/)
    expect(String(o.unprefixed)).toMatch(/wrong_purpose|prefix/)
    expect(String(o.unpinned)).toMatch(/key_changed|not the key pinned|unpinned/)
  }, 120_000)
  it.skipIf(present)('e269c4ee is not in this repository: the router could not be run here', () => { expect(present).toBe(false) })
})
