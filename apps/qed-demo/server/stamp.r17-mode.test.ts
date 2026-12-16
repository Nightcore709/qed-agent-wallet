/**
 * R17 MODE lane, stage 2 item 7 (ADR-1 decision 6, amendment A4): the STAMP of a store, behind ONE signing interface. Only the signature suite remains to plug in: no algorithm is chosen
 * here (the post-quantum decision, ADR-6, is the lead's). The tests use a TEST DOUBLE suite defined in this file, which is not a cryptographic suite and is never in production code.
 */
import { describe, expect, it } from 'vitest'
import { openDb, type Db } from './core.ts'
import { bindStoreMode } from './mode.ts'
import { checkStoreStamp, makeStamp, readStamp, STAMP_KEY, writeStamp, installedSuites, registerSigningSuite, type SigningSuite, type StampBody, verifyStamp } from './stamp.ts'

/** A double: signs by concatenating a secret into a digest. Only the shape of the interface matters here. */
const double = (id: string, secret: string): SigningSuite => ({
  id,
  sign: (m) => new TextEncoder().encode(`${secret}:${Buffer.from(m).toString('base64')}`),
  verify: (m, s) => Buffer.from(s).toString() === `${secret}:${Buffer.from(m).toString('base64')}`,
})
const SUITE = double('test-double-1', 'supervisor-secret'), OTHER = double('test-double-1', 'another-secret')
const body = (over: Partial<StampBody> = {}): StampBody => ({ v: 1, installationId: 'inst-A', store: 'main', mode: 'sandbox', createdAt: 1_700_000_000_000, ...over })

describe('there is one signing interface and no suite in this build', () => {
  it('no suite is installed, so a stamp cannot be made until the lead\'s decision plugs one in', () => {
    expect(installedSuites()).toEqual([])
    expect(() => makeStamp(body(), undefined as never)).toThrow(/no signature suite/)
  })
  it('a suite is anything with an id, sign and verify; it is registered once by id', () => {
    registerSigningSuite(SUITE)
    expect(installedSuites()).toEqual(['test-double-1'])
    expect(() => registerSigningSuite(SUITE)).toThrow(/already/)
  })
})

describe('a stamp is signed by the supervisor and verified by the processes that only hold the public side', () => {
  const stamp = makeStamp(body(), SUITE)
  it('verifies with the suite, and says the mode, the store and the installation it is for', () => {
    expect(verifyStamp(stamp, SUITE, { installationId: 'inst-A', store: 'main', mode: 'sandbox' })).toEqual({ ok: true })
  })
  it('a stamp edited by hand fails: the mode, the installation, the store, the time, or the signature', () => {
    for (const edit of [{ mode: 'paper' }, { installationId: 'inst-B' }, { store: 'rail' }, { createdAt: 1 }] as Partial<StampBody>[]) {
      const bad = { ...stamp, body: { ...stamp.body, ...edit } }
      expect(verifyStamp(bad, SUITE, { installationId: 'inst-A', store: 'main', mode: 'sandbox' }).ok, JSON.stringify(edit)).toBe(false)
    }
    expect(verifyStamp({ ...stamp, signature: stamp.signature.slice(1) + 'A' }, SUITE, { installationId: 'inst-A', store: 'main', mode: 'sandbox' }).ok).toBe(false)
  })
  it('a stamp copied from another installation, made under another key, or for another mode or store is refused, each with its reason', () => {
    const a = { installationId: 'inst-A', store: 'main', mode: 'sandbox' } as const
    expect(verifyStamp(stamp, SUITE, { ...a, installationId: 'inst-B' })).toMatchObject({ ok: false, reason: expect.stringMatching(/another installation/) })
    expect(verifyStamp(stamp, OTHER, a)).toMatchObject({ ok: false, reason: expect.stringMatching(/signature/) })
    expect(verifyStamp(stamp, SUITE, { ...a, mode: 'live' })).toMatchObject({ ok: false, reason: expect.stringMatching(/sandbox.*live|live.*sandbox/) })
    expect(verifyStamp(stamp, SUITE, { ...a, store: 'rail' })).toMatchObject({ ok: false, reason: expect.stringMatching(/another store/) })
    expect(verifyStamp({ ...stamp, suite: 'unknown-suite' }, SUITE, a)).toMatchObject({ ok: false, reason: expect.stringMatching(/suite/) })
  })
})

describe('a store and its stamp', () => {
  const expectFor = { installationId: 'inst-A', store: 'main', mode: 'sandbox' } as const
  const fresh = (): Db => { const db = openDb(':memory:'); bindStoreMode(db, 'sandbox'); return db }
  it('is written once beside the mode row, and read back', () => {
    const db = fresh(); const s = makeStamp(body(), SUITE)
    writeStamp(db, s); expect(readStamp(db)).toEqual(s)
    expect(() => writeStamp(db, makeStamp(body({ createdAt: 2 }), SUITE))).toThrow(/already/)
    expect(db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', STAMP_KEY)).toBeTruthy()
  })
  it('a store with no stamp is accepted, as paper, ONLY if its schema is older than the stamping version; at or above it a missing stamp stops the start', () => {
    const db = fresh()
    const older = checkStoreStamp(db, { ...expectFor, mode: 'paper', suite: SUITE, schemaVersion: 20, stampingVersion: 21 })
    expect(older).toEqual({ ok: true, why: 'an older store with no stamp is a paper store' })
    expect(checkStoreStamp(db, { ...expectFor, mode: 'sandbox', suite: SUITE, schemaVersion: 20, stampingVersion: 21 }).ok).toBe(false) // an unstamped store can only become paper
    for (const mode of ['paper', 'sandbox', 'live'] as const) expect(checkStoreStamp(db, { ...expectFor, mode, suite: SUITE, schemaVersion: 21, stampingVersion: 21 }), mode).toMatchObject({ ok: false, why: expect.stringMatching(/no stamp/) })
    expect(checkStoreStamp(db, { ...expectFor, suite: SUITE, schemaVersion: 25, stampingVersion: 21 }).ok).toBe(false)
  })
  it('a live store with its stamp stripped cannot come back as paper', () => {
    const db = openDb(':memory:'); bindStoreMode(db, 'live'); writeStamp(db, makeStamp(body({ mode: 'live' }), SUITE))
    db.run('DELETE FROM meta WHERE key = ?', STAMP_KEY)
    expect(checkStoreStamp(db, { installationId: 'inst-A', store: 'main', mode: 'paper', suite: SUITE, schemaVersion: 30, stampingVersion: 21 }).ok).toBe(false)
  })
  it('a restore or a copy carries the stamp and refuses a mismatch', () => {
    const db = fresh(); writeStamp(db, makeStamp(body(), SUITE))
    expect(checkStoreStamp(db, { ...expectFor, suite: SUITE, schemaVersion: 21, stampingVersion: 21 })).toEqual({ ok: true, why: 'the stamp verifies' })
    expect(checkStoreStamp(db, { ...expectFor, installationId: 'inst-NEW', suite: SUITE, schemaVersion: 21, stampingVersion: 21 }).ok).toBe(false)
    expect(checkStoreStamp(db, { ...expectFor, mode: 'live', suite: SUITE, schemaVersion: 21, stampingVersion: 21 }).ok).toBe(false)
  })
  it('the stamp key is one of the keys a fresh store may hold', async () => {
    const { FRESH_META_KEYS } = await import('./mode.ts')
    expect(Object.keys(FRESH_META_KEYS)).toContain(STAMP_KEY)
  })
})

describe('what remains for the lead', () => {
  it('names the one interface to plug a suite into, and nothing else decides the algorithm', async () => {
    const text = (await import('node:fs')).readFileSync(new URL('./stamp.ts', import.meta.url), 'utf8')
    expect(text).toMatch(/ONE signing interface/)
    expect(text).not.toMatch(/createSign|createHmac|createHash|crypto\.subtle|ml-dsa|dilithium|ed25519|ecdsa|rsa/i)
  })
})
