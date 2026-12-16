/**
 * Round 4. Pins are written ONLY by a deliberate command (`PinWriter`, run by the supervisor into a folder the API's user cannot write); the runtime reads (`PinStore`) and
 * cannot write. The chain is unkeyed, so a rewrite with every hash recomputed is caught by the ANCHOR: the head and length signed with the supervisor's Ed25519 key, whose
 * public half the reader holds. One writer at a time (a lock), so two processes cannot fork the chain. In live the key ceremony's statement must verify against a trust root
 * compiled into the build, and until the post-quantum lane's ceremony provides one live refuses.
 */
import { createHash, generateKeyPairSync, sign as edSign, type KeyObject } from 'node:crypto'
import { chmodSync, existsSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { idempotencyKey } from '../ports/common.ts'
import { signStatement, KEY_CEREMONY_TRUST_ROOT, PIN_ANCHOR_PUBLIC_KEY } from './key-statement.ts'
import { PinStore } from './pin-store.ts'
import { loadSigningKey, PinWriter } from './pin-writer.ts'
import { forPurpose } from './pins.ts'
import { CustodyRouter } from './router.ts'
import { SealedFileCustodian } from './sealed-file.ts'
import { removeScratch, scratchDir, walletKeyring } from './test-support.ts'

afterAll(removeScratch)
const HEX = (c: string): string => c.repeat(64)
const raw = (k: KeyObject): string => k.export({ format: 'raw-public' }).toString('hex')
function env() {
  const root = scratchDir('pins')
  const file = join(root, 'pins.jsonl')
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const audit: { action: string; detail: Record<string, unknown> }[] = [], incidents: { keyRef: string; kind: string }[] = []
  const ev = { audit: (action: string, detail: Record<string, unknown>) => audit.push({ action, detail }), incident: (i: { keyRef: string; kind: string }) => incidents.push(i) }
  return {
    root, file, audit, incidents, privateKey, anchorKey: raw(publicKey),
    writer: (o: Record<string, unknown> = {}) => PinWriter.open(file, { signingKey: privateKey, audit: ev.audit as never, ...o }),
    reader: (o: Record<string, unknown> = {}) => PinStore.open(file, { anchorPublicKey: raw(publicKey), ...ev, ...o } as never),
  }
}
const withWriter = <T>(e: ReturnType<typeof env>, f: (w: PinWriter) => T, o: Record<string, unknown> = {}): T => { const w = e.writer(o); try { return f(w) } finally { w.close() } }

describe('pins are written by the command and read by the runtime', () => {
  it('a recorded pin is audited and persisted; a new process reading the file sees it; the reader has no way to write', () => {
    const e = env()
    withWriter(e, (w) => w.record('signer/a', HEX('a'), 'key ceremony 2026-12-10'))
    expect(e.audit.map((a) => a.action)).toEqual(['custody.pin.recorded'])
    const r = e.reader()
    expect(r.snapshot()).toEqual({ 'signer/a': HEX('a') })
    expect((r as unknown as { record?: unknown }).record).toBeUndefined()
    expect((r as unknown as { change?: unknown }).change).toBeUndefined()
  })
  it('a different key for a pinned reference is refused with an incident; unpinned is refused; recording does not overwrite; change is deliberate and audited; the old line stays', () => {
    const e = env()
    withWriter(e, (w) => { w.record('signer/a', HEX('a'), 'ceremony'); expect(() => w.record('signer/a', HEX('b'), 'again')).toThrow(expect.objectContaining({ detail: { code: 'key_changed' } })) })
    const r = e.reader()
    r.check('signer/a', HEX('a'), { required: true })
    expect(() => r.check('signer/a', HEX('b'), { required: true })).toThrow(expect.objectContaining({ detail: { code: 'key_changed' } }))
    expect(e.incidents.at(-1)).toEqual({ keyRef: 'signer/a', kind: 'key_changed' })
    expect(() => r.check('signer/none', HEX('a'), { required: true })).toThrow(expect.objectContaining({ detail: { code: 'unpinned' } }))
    withWriter(e, (w) => { w.change('signer/a', HEX('b'), { operator: 'op-1', reason: 'rotation 2027-01' }); expect(() => w.change('signer/a', HEX('c'), { operator: '', reason: 'x' })).toThrow() })
    expect(e.audit.at(-1)).toMatchObject({ action: 'custody.pin.changed', detail: { keyRef: 'signer/a', from: HEX('a'), to: HEX('b'), operator: 'op-1' } })
    expect(e.reader().snapshot()).toEqual({ 'signer/a': HEX('b') })
    expect(readFileSync(e.file, 'utf8').trim().split('\n')).toHaveLength(2)
  })
})

describe('tamper evidence', () => {
  it('an edited or removed line breaks the hash chain', () => {
    const e = env()
    withWriter(e, (w) => { w.record('signer/a', HEX('a'), 'c'); w.record('signer/b', HEX('b'), 'c') })
    const lines = readFileSync(e.file, 'utf8').trim().split('\n')
    writeFileSync(e.file, `${lines[0]!.replace(HEX('a'), HEX('f'))}\n${lines[1]}\n`)
    expect(() => e.reader()).toThrow(/chain/)
    writeFileSync(e.file, `${lines[1]}\n`)
    expect(() => e.reader()).toThrow(/chain/)
  })
  it('a rewrite with EVERY hash recomputed (the chain is unkeyed) is caught by the signed anchor, even if the anchor file is rewritten too without the signing key', () => {
    const e = env()
    withWriter(e, (w) => { w.record('signer/a', HEX('a'), 'c'); w.record('signer/b', HEX('b'), 'c') })
    const lines = readFileSync(e.file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
    // the attacker swaps signer/a's pin and rebuilds the whole chain
    let prev = '0'.repeat(64)
    const out = lines.map((l, i) => { const { hash: _h, ...rest } = l; const r = { ...rest, publicKeyHex: i === 0 ? HEX('e') : l.publicKeyHex, prev }; const hash = createHash('sha256').update(JSON.stringify(r)).digest('hex'); prev = hash; return JSON.stringify({ ...r, hash }) })
    writeFileSync(e.file, `${out.join('\n')}\n`)
    expect(() => e.reader()).toThrow(/anchor/)
    // and with an anchor re-signed by the attacker's own key
    const mine = generateKeyPairSync('ed25519').privateKey
    const head = prev, body = JSON.stringify({ seq: 2, head })
    writeFileSync(`${e.file}.anchor`, JSON.stringify({ seq: 2, head, signature: edSign(null, Buffer.from(body), mine).toString('hex') }))
    expect(() => e.reader()).toThrow(/anchor/)
  })
  it('a missing anchor, or a file cut back to an older head, is refused when the reader holds the anchor key', () => {
    const e = env()
    withWriter(e, (w) => { w.record('signer/a', HEX('a'), 'c'); w.record('signer/b', HEX('b'), 'c') })
    const lines = readFileSync(e.file, 'utf8').trim().split('\n')
    writeFileSync(e.file, `${lines[0]}\n`) // the last line cut off: the chain alone cannot see it
    expect(() => e.reader()).toThrow(/anchor/)
  })
})

describe('one writer, with a lease', () => {
  it('a second writer cannot open while one holds the lock, and a writer that follows continues the SAME chain (no fork)', () => {
    const e = env()
    const a = e.writer()
    expect(() => e.writer()).toThrow(/writer/)
    a.record('signer/a', HEX('a'), 'c'); a.close()
    const b = e.writer(); b.record('signer/b', HEX('b'), 'c'); b.close()
    expect(e.reader().snapshot()).toEqual({ 'signer/a': HEX('a'), 'signer/b': HEX('b') })
    expect(readFileSync(e.file, 'utf8').trim().split('\n').map((l) => (JSON.parse(l) as { seq: number }).seq)).toEqual([0, 1])
    expect(existsSync(`${e.file}.lock`)).toBe(false)
  })
  it('the lock is a LEASE, never a process-id guess: a fresh lock held by a process that is gone still blocks (a reused pid cannot fool it); one past its lease is taken over by a rename that only one process wins', () => {
    const e = env()
    writeFileSync(`${e.file}.lock`, 'some-other-writer')
    expect(() => e.writer()).toThrow(/writer/) // fresh: waits out its lease whatever became of its process
    const old = new Date(Date.now() - 120_000)
    utimesSync(`${e.file}.lock`, old, old)
    withWriter(e, (w) => w.record('signer/a', HEX('a'), 'c'))
    expect(readdirSync(e.root).filter((f) => f.includes('stale'))).toEqual([]) // the stale file is gone
    expect(existsSync(`${e.file}.lock`)).toBe(false)
  })
  it('a holder whose lease was taken over does not delete the NEW holder\'s lock when it closes', () => {
    const e = env()
    const first = e.writer()
    const old = new Date(Date.now() - 120_000); utimesSync(`${e.file}.lock`, old, old)
    const second = e.writer() // takes over the expired lease
    first.close()
    expect(existsSync(`${e.file}.lock`)).toBe(true)
    second.close()
    expect(existsSync(`${e.file}.lock`)).toBe(false)
  })
})

describe('round 5: the anchor key is a build constant; the statement has a sequence number; the signing key file is private', () => {
  it('the build carries no anchor public key today (null), and no non-test file takes one from anywhere but pin-store.ts: a caller cannot swap it', () => {
    expect(PIN_ANCHOR_PUBLIC_KEY).toBeNull()
    const APP = join(import.meta.dirname, '..', '..')
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((x) => (x.name === 'node_modules' || x.name === 'data' ? [] : x.isDirectory() ? walk(join(d, x.name)) : /\.tsx?$/.test(x.name) ? [join(d, x.name)] : []))
    const offenders = [...walk(join(APP, 'server')), ...walk(join(APP, 'scripts'))].filter((f) => !/\.test\.tsx?$/.test(f) && !f.endsWith('custody/pin-store.ts') && /\b(anchorPublicKey|trustRoot)\s*:/.test(readFileSync(f, 'utf8')))
    expect(offenders.map((f) => f.slice(APP.length + 1))).toEqual(['server/custody/pin-writer.ts'].filter(() => false))
  })
  it('a statement\'s sequence number cannot go back: an old signed statement replayed against a chain written under a newer one is refused, by the reader and by the writer', () => {
    const e = env()
    const ceremony = generateKeyPairSync('ed25519')
    const root = raw(ceremony.publicKey)
    const v1 = signStatement({ 'signer/a': HEX('a') }, ceremony.privateKey, 1)
    const v2 = signStatement({ 'signer/a': HEX('a'), 'signer/b': HEX('b') }, ceremony.privateKey, 2)
    withWriter(e, (w) => w.record('signer/a', HEX('a'), 'c'), { live: true, statement: v1, trustRoot: root })
    withWriter(e, (w) => w.record('signer/b', HEX('b'), 'c'), { live: true, statement: v2, trustRoot: root })
    expect(() => e.reader({ live: true, statement: v1, trustRoot: root })).toThrow(/replay/)
    expect(() => e.writer({ live: true, statement: v1, trustRoot: root })).toThrow(/replay/)
    e.reader({ live: true, statement: v2, trustRoot: root }) // the current one opens
    expect(() => signStatement({}, ceremony.privateKey, 0)).toThrow()
  })
  it('the signing key file must be 0400: a looser mode is refused before anything is signed, and a file the group or others can read is never used', () => {
    const e = env()
    const p = join(e.root, 'signing.pem')
    writeFileSync(p, e.privateKey.export({ format: 'pem', type: 'pkcs8' }))
    for (const mode of [0o644, 0o640, 0o600, 0o440, 0o404]) { chmodSync(p, mode); expect(() => loadSigningKey(p), mode.toString(8)).toThrow(/0400/) }
    chmodSync(p, 0o400)
    expect(statSync(p).mode & 0o777).toBe(0o400)
    expect(loadSigningKey(p).asymmetricKeyType).toBe('ed25519')
  })
})

describe('live: the key ceremony\'s signed statement against a trust root in the build', () => {
  const keys = { 'signer/a': HEX('a') }
  it('the build carries no trust root until the post-quantum lane\'s key ceremony provides one, so live refuses', () => {
    expect(KEY_CEREMONY_TRUST_ROOT).toBeNull()
    const e = env()
    withWriter(e, (w) => w.record('signer/a', HEX('a'), 'c'))
    expect(() => e.reader({ live: true, statement: signStatement(keys, e.privateKey) })).toThrow(/trust root/)
  })
  it('with a trust root: a statement signed by it opens live; a tampered one, one signed by another key, and a missing one do not; a pin outside the statement fails at check', () => {
    const e = env()
    const ceremony = generateKeyPairSync('ed25519')
    withWriter(e, (w) => { w.record('signer/a', HEX('a'), 'c') })
    const good = signStatement(keys, ceremony.privateKey)
    const r = e.reader({ live: true, statement: good, trustRoot: raw(ceremony.publicKey) })
    r.check('signer/a', HEX('a'), { required: true })
    expect(() => e.reader({ live: true, statement: { ...good, keys: { 'signer/a': HEX('b') } }, trustRoot: raw(ceremony.publicKey) })).toThrow(/statement/)
    expect(() => e.reader({ live: true, statement: signStatement(keys, generateKeyPairSync('ed25519').privateKey), trustRoot: raw(ceremony.publicKey) })).toThrow(/statement/)
    expect(() => e.reader({ live: true, trustRoot: raw(ceremony.publicKey) })).toThrow(/statement/)
    withWriter(e, (w) => w.record('signer/z', HEX('9'), 'c'))
    expect(() => e.reader({ live: true, statement: good, trustRoot: raw(ceremony.publicKey) }).check('signer/z', HEX('9'), { required: true })).toThrow(expect.objectContaining({ detail: { code: 'unpinned' } }))
  })
  it('the writer refuses, in live, a pin that is not in the verified statement', () => {
    const e = env()
    const ceremony = generateKeyPairSync('ed25519')
    const o = { live: true, statement: signStatement(keys, ceremony.privateKey), trustRoot: raw(ceremony.publicKey) }
    withWriter(e, (w) => { w.record('signer/a', HEX('a'), 'c'); expect(() => w.record('signer/b', HEX('b'), 'c')).toThrow(expect.objectContaining({ detail: { code: 'unpinned' } })) }, o)
  })
})

describe('a changed key is caught at a restart', () => {
  it('the supervisor pinned the key it provisioned; a restart whose custodian now holds ANOTHER key under the same reference is refused by the router and an incident is raised', async () => {
    const e = env()
    const root1 = scratchDir('pins-c1'), root2 = scratchDir('pins-c2')
    const first = new SealedFileCustodian({ dir: `${root1}/custody`, sealer: walletKeyring(root1), pins: PinStore.memory() })
    const k1 = await first.generate('signer/a', 'ed25519')
    withWriter(e, (w) => w.record('signer/a', k1.publicKeyHex, 'ceremony'))
    const second = new SealedFileCustodian({ dir: `${root2}/custody`, sealer: walletKeyring(root2), pins: PinStore.memory() })
    const k2 = await second.generate('signer/a', 'ed25519')
    expect(k2.publicKeyHex).not.toBe(k1.publicKeyHex)
    const store = e.reader()
    const router = new CustodyRouter([{ keyRef: 'signer/a', algorithm: 'ed25519', publicKeyHex: store.snapshot()['signer/a']!, custodian: second }], { pinStore: store })
    await expect(router.sign({ keyRef: 'signer/a', messageHex: forPurpose('signer/a', Buffer.from('m')).toString('hex'), idempotencyKey: idempotencyKey('sign:restart-0001') })).rejects.toMatchObject({ detail: { code: 'key_changed' } })
    expect(e.incidents).toEqual([{ keyRef: 'signer/a', kind: 'key_changed' }])
  })
})
