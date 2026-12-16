/**
 * Setu behind the Identity port (India: DigiLocker and PAN): conformance against its simulator, loopback only, no real key. Setu documents no idempotency, no
 * lookup by QED's reference and no webhook, so the tests hold what that means: nothing is repeated blindly, every read is by asking, and the person's data
 * is minimised (no Aadhaar number, no photograph, a revoked consent).
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { idempotencyKey } from '../ports/common.ts'
import type { IdentityPort } from '../ports/identity.ts'
import type { SimHost } from '../../sim/host.ts'
import type { SetuSim } from '../../sim/setu/index.ts'
import { writeAtomic, withFileLock } from '../durable-file.ts'
import { abilities, adapter, proveCredential, revokeSignals, SETU_LIVE_HOST, SETU_SANDBOX_HOST, STATE_TABLE } from './setu/index.ts'
import { outboundLog } from './outbound.ts'
import { against, simHostWithAll } from './test-support.ts'

let host: SimHost
let sim: SetuSim
beforeAll(async () => { host = await simHostWithAll(); sim = host.provider<SetuSim>('setu') })
afterAll(async () => { await host.close() })
beforeEach(() => { host.reset(); outboundLog.length = 0; sim.now = Date.now })

const cred = (id = sim.credentials.clientId, secret = sim.credentials.clientSecret, inst = sim.credentials.instanceId) => `sandbox:${id}:${secret}:${inst}`
const start = (n: string, o: { tier?: 'basic' | 'document' | 'document-and-liveness'; returnUrl?: string } = {}) => ({ personRef: 'person_opaque_1', tier: o.tier ?? 'document', returnUrl: o.returnUrl ?? 'https://qed.example/verify/done', idempotencyKey: idempotencyKey(`idv:${n}-00000001`) })
const port = (secret = cred()): IdentityPort => against(host, 'setu', { secret }).ports.identity as IdentityPort
/** the request as the adapter receives it: the holder is the resolved party record whose accountRef is the tax number */
const pan = (n: string, taxId = 'ABCDE1234A', o: Partial<{ consent: boolean; reason: string }> = {}) => ({ personRef: 'person_opaque_1', holder: { name: 'Holder', accountRef: taxId, institution: null, country: 'IN', email: null, phone: null, dateOfBirth: null }, consent: o.consent ?? true, reason: (o.reason ?? 'account-opening') as 'account-opening', idempotencyKey: idempotencyKey(`pan:${n}-00000001`) })

describe('Setu DigiLocker behind the Identity port', () => {
  it('opens a DigiLocker request and returns the address to send the person to', async () => {
    const c = await port().startCheck(start('a'))
    expect(c.checkId).toMatch(/^[0-9a-f-]{36}$/)
    expect(c.redirectUrl).toBe(`https://digilocker.example/consent/${c.checkId}`)
    expect(sim.requests[0]).toMatchObject({ redirectUrl: 'https://qed.example/verify/done', status: 'unauthenticated' })
    expect(outboundLog.map((l) => [l.adapter, l.method])).toEqual([['setu', 'POST']])
  })
  it('only the document tier is offered, and Setu\'s refusals are final', async () => {
    for (const tier of ['basic', 'document-and-liveness'] as const) await expect(port().startCheck(start('b', { tier }))).rejects.toMatchObject({ kind: 'refused' })
    await expect(port().startCheck(start('c', { returnUrl: 'http://qed.example/x' }))).rejects.toMatchObject({ kind: 'refused' })
    await expect(port(cred('wrong-client-id')).startCheck(start('d'))).rejects.toMatchObject({ kind: 'refused' })
    expect(sim.requests).toHaveLength(0)
  })
  it('reads the state from the status alone: waiting or consenting is in progress; a request past its validity is expired (Setu\'s 404 "invalid/expired" is a definite answer)', async () => {
    const c = await port().startCheck(start('e'))
    expect((await port().getCheck(c.checkId)).state).toBe('in-progress')
    sim.consent(c.checkId)
    expect(await port().getCheck(c.checkId)).toEqual({ checkId: c.checkId, state: 'in-progress', tier: 'document' })
    sim.now = () => Date.now() + 11 * 60_000
    expect((await port().getCheck(c.checkId)).state).toBe('expired')
    expect(STATE_TABLE).toEqual({ unauthenticated: 'in-progress', authenticated: 'in-progress', revoked: 'expired' })
  })
  it('keeps the name, the birth date (as ISO) and the address of a signed read, never the Aadhaar number, the photograph or the file; then revokes the consent', async () => {
    const c = await port().startCheck(start('g'))
    expect(await port().attributes(c.checkId)).toEqual([])
    sim.consent(c.checkId)
    const a = await port().attributes(c.checkId)
    expect(a.map((x) => [x.name, x.value])).toEqual([['legal-name', 'Jack Doe'], ['date-of-birth', '1990-01-01'], ['address', '12 Sample Apartments, Sample Road, Kothrud, Pune, Pune, Maharashtra, 411038, India']])
    expect(JSON.stringify(a)).not.toMatch(/xxxx|BASE64PHOTO|aadhaar\.xml/)
    expect(sim.requests[0]!.status).toBe('revoked')
    expect(await port().attributes(c.checkId)).toEqual([]) // nothing more is read once revoked
    expect(sim.aadhaarReads).toBe(1)
  })
  it('a start whose answer was lost is in doubt and CANNOT be looked up (Setu documents no lookup): it is never repeated blindly', async () => {
    expect(abilities.lookupByReference).toBe(false)
    expect(against(host, 'setu', { secret: cred() }).lookup).toBeUndefined()
    host.fault('setu', { kind: 'drop-after' })
    await expect(port().startCheck(start('h'))).rejects.toMatchObject({ kind: 'in-doubt' })
    host.fault('setu', { kind: 'status', status: 429, text: '{}' })
    await expect(port().startCheck(start('i'))).rejects.toMatchObject({ kind: 'in-doubt' })
    host.fault('setu', { kind: 'status', status: 500, text: '{"error":{"code":"internal_server_error"}}' })
    await expect(port().startCheck(start('j'))).rejects.toMatchObject({ kind: 'in-doubt' })
  })
})

describe('the consent never outlives a read, and a status never reads the payload (major 4)', () => {
  it('revokes after ANY Aadhaar read: an unsigned one, one with no linked Aadhaar, and one that is kept', async () => {
    for (const how of ['unsigned', 'not-linked', 'signed'] as const) {
      host.reset()
      const c = await port().startCheck(start(`r-${how}`))
      sim.consent(c.checkId, { aadhaarLinked: how !== 'not-linked' }); sim.signatureValid = how !== 'unsigned'
      const a = await port().attributes(c.checkId)
      expect(a.length > 0, how).toBe(how === 'signed')
      expect(sim.aadhaarReads, how).toBe(1)
      expect(sim.requests[0]!.status, how).toBe('revoked')
    }
  })
  it('getCheck reads the status only, never the Aadhaar payload; the verified answer is the flow\'s record once attributes() has returned', async () => {
    const c = await port().startCheck(start('s'))
    sim.consent(c.checkId)
    expect((await port().getCheck(c.checkId)).state).toBe('in-progress')
    expect(sim.aadhaarReads).toBe(0)
    expect((await port().attributes(c.checkId)).length).toBe(3)
    expect((await port().getCheck(c.checkId)).state).toBe('expired') // revoked: the flow keeps the verified answer, as the design note says
    expect(sim.aadhaarReads).toBe(1)
  })
})

describe('the label and the host (major 6; the lead\'s decision O-21)', () => {
  const mk = (baseUrl: string, secret: string) => () => adapter.create({ baseUrl, secret, transport: fetch, now: Date.now, settings: { revokeLedger: join(tmpdir(), 'qed-setu-label.jsonl') } })
  it('a label that disagrees with its flavour\'s constant host is refused, either way round; the host is the proof, the label a cross-check', () => {
    expect(mk(SETU_LIVE_HOST, cred())).toThrow(/does not match/)
    expect(mk(SETU_SANDBOX_HOST, cred().replace('sandbox:', 'live:'))).toThrow(/does not match/)
    expect(mk(SETU_SANDBOX_HOST, cred())).not.toThrow()
    expect(mk(SETU_LIVE_HOST, cred().replace('sandbox:', 'live:'))).not.toThrow()
    expect(adapter.abilities.source.map((x) => x.url).join()).toMatch(/digilocker/)
  })
  it('sends nothing to an http return address', async () => {
    await expect(port().startCheck(start('t', { returnUrl: 'http://qed.example/x' }))).rejects.toMatchObject({ kind: 'refused' })
    expect(host.seen.setu ?? 0).toBe(0)
  })
})

describe('Setu PAN check behind the Identity port', () => {
  it('verifies the documented sandbox PAN, and reports the invalid and the unknown ones as not verified', async () => {
    expect(await port().verifyTaxId(pan('a'))).toMatchObject({ verified: true, legalName: 'John Hartwell Walter Doe', category: 'Individual' })
    expect(await port().verifyTaxId(pan('b', 'ABCDE1234B'))).toMatchObject({ verified: false, legalName: null })
    expect(await port().verifyTaxId(pan('c', 'AAAAA0000A'))).toMatchObject({ verified: false, legalName: null })
    expect(sim.panChecks).toBe(3)
  })
  it('sends nothing without consent, a reason from the closed list, or a PAN of the documented shape; the PAN is in no message', async () => {
    await expect(port().verifyTaxId(pan('d', 'ABCDE1234A', { consent: false as unknown as boolean }))).rejects.toMatchObject({ kind: 'refused' })
    await expect(port().verifyTaxId(pan('e', 'ABCDE1234A', { reason: 'because I felt like it' }))).rejects.toMatchObject({ kind: 'refused' })
    const bad = await port().verifyTaxId(pan('f', 'abcde1234a')).catch((e: Error) => e)
    expect(bad).toMatchObject({ kind: 'refused' })
    expect(String((bad as Error).message)).not.toMatch(/abcde1234a/i)
    expect(host.seen.setu ?? 0).toBe(0)
  })
  it('a 404 that does not say "verification: failed" is not "PAN not verified": it is in doubt', async () => {
    host.fault('setu', { kind: 'status', status: 404, text: '{"error":{"code":"route_missing"}}' })
    await expect(port().verifyTaxId(pan('i'))).rejects.toMatchObject({ kind: 'in-doubt' })
  })
  it('a cut connection is in doubt and a wrong credential is refused', async () => {
    host.fault('setu', { kind: 'drop-after' })
    await expect(port().verifyTaxId(pan('g'))).rejects.toMatchObject({ kind: 'in-doubt' })
    await expect(port(cred('x-wrong-id')).verifyTaxId(pan('h'))).rejects.toMatchObject({ kind: 'refused' })
  })
})

describe('Setu\'s credential and flavours', () => {
  it('QED\'s own label chooses the environment; anything else proves nothing and the adapter will not be built', () => {
    expect(proveCredential('sandbox:cid-1234:secret-1234:inst-1234')).toBe('test')
    expect(proveCredential('live:cid-1234:secret-1234:inst-1234')).toBe('live')
    for (const bad of ['', 'cid-1234:secret-1234:inst-1234', 'prod:cid-1234:secret-1234:inst-1234', 'sandbox:a:b:c', 'sandbox:cid 1234:secret-1234:inst-1234']) expect(proveCredential(bad), bad).toBe('unknown')
    expect(() => against(host, 'setu', { secret: 'nonsense' })).toThrow(/needs its credential/)
    expect(adapter.flavours['test-environment']!.baseUrl).toBe('https://dg-sandbox.setu.co')
    expect(adapter.flavours.live!.baseUrl).toBe('https://dg.setu.co')
  })
})

// ------------------------------------------------------------------------------------------------ round 3 (items 5 and 6)

describe('the consent is revoked even when the read throws, and a failed revoke is kept and retried (round 3)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-setu-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const ledgerPath = (n: string) => join(dir, `${n}.jsonl`)
  const withLedger = (n: string): IdentityPort => against(host, 'setu', { secret: cred(), settings: { revokeLedger: ledgerPath(n) } }).ports.identity as IdentityPort
  const noop = { kind: 'delay', ms: 0 } as const

  it('revokes when the Aadhaar read dies on a transport failure (the provider acted, the answer was cut)', async () => {
    const c = await port().startCheck(start('z1')); sim.consent(c.checkId)
    host.fault('setu', noop) // the status read
    host.fault('setu', { kind: 'drop-after' }) // the Aadhaar read
    await expect(port().attributes(c.checkId)).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(sim.requests[0]!.status).toBe('revoked')
  })
  it('a failed revoke is a non-personal signal and a durable record, retried by the next call; the record is then cleared', async () => {
    const c = await withLedger('a').startCheck(start('z2')); sim.consent(c.checkId)
    const before = revokeSignals.failed
    host.fault('setu', noop); host.fault('setu', noop) // status, Aadhaar
    host.fault('setu', { kind: 'status', status: 500, text: '{}' }) // the revoke
    host.fault('setu', { kind: 'status', status: 500, text: '{}' }) // and its one immediate retry
    expect((await withLedger('a').attributes(c.checkId)).length).toBe(3)
    expect(sim.requests[0]!.status).toBe('authenticated') // still not revoked
    expect(revokeSignals.failed).toBeGreaterThan(before)
    expect(readFileSync(ledgerPath('a'), 'utf8')).toContain(c.checkId) // the id of a request, nothing about the person
    expect(readFileSync(ledgerPath('a'), 'utf8')).not.toMatch(/Jack|Doe|1990|411038/)
    await withLedger('a').getCheck(c.checkId) // the next call retries first
    expect(sim.requests[0]!.status).toBe('revoked')
    expect(pendingIn(ledgerPath('a'))).toEqual([])
  })
  it('a record left by a crash between the read and the revoke is revoked and cleared at the next start', async () => {
    const c = await port().startCheck(start('z3')); sim.consent(c.checkId)
    const old = `${JSON.stringify({ id: c.checkId, at: Date.now() })}\n`
    writeFileSync(ledgerPath('b'), old)
    expect(sim.requests[0]!.status).toBe('authenticated')
    await withLedger('b').getCheck(c.checkId)
    expect(sim.requests[0]!.status).toBe('revoked')
    expect(pendingIn(ledgerPath('b'))).toEqual([])
    expect(readFileSync(ledgerPath('b'), 'utf8').startsWith(old)).toBe(true) // the earlier line is still there, byte for byte: the ledger only grows
    expect(readFileSync(ledgerPath('b'), 'utf8')).toMatch(/\n\{"op":"revoked","id":"/)
  })
  it('a hosted flavour is refused without a ledger path, so a crash can never leave a consent unrecorded', () => {
    expect(() => adapter.create({ baseUrl: SETU_SANDBOX_HOST, secret: cred(), transport: fetch, now: Date.now, settings: {} })).toThrow(/revokeLedger/)
    expect(() => adapter.create({ baseUrl: SETU_SANDBOX_HOST, secret: cred(), transport: fetch, now: Date.now, settings: { revokeLedger: ledgerPath('c') } })).not.toThrow()
  })
})

/** the ids a ledger still lists as to be revoked: a pending line with no later revoked line */
const pendingIn = (f: string): string[] => { const open = new Set<string>(); for (const l of readFileSync(f, 'utf8').split('\n').filter(Boolean)) { const j = JSON.parse(l) as { id: string; op: string }; if (j.op === 'revoked') open.delete(j.id); else open.add(j.id) } return [...open] }

describe('the ledger is written by rename, mode 0600, by one writer; only a 404 counts as already revoked (round 4 item 4)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-setu-l4-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const noop = { kind: 'delay', ms: 0 } as const
  it('every write leaves a 0600 file and no temp file, and the old content survives a failed write', () => {
    const f = join(dir, 'w.txt')
    writeAtomic(f, 'one\n'); writeAtomic(f, 'two\n')
    expect(readFileSync(f, 'utf8')).toBe('two\n'); expect(statSync(f).mode & 0o777).toBe(0o600)
    expect(readdirSync(dir).filter((x) => x.startsWith('w.txt.'))).toEqual([])
    // a failure after the temp file exists is tested in durable-file.test.ts (the old assertion here threw before any file was made, so it could not fail)
  })
  it('one writer across processes: a live holder blocks, a dead holder\'s lock is taken over, and the lock is released after use', () => {
    const f = join(dir, 'l.json')
    writeFileSync(`${f}.lock`, JSON.stringify({ pid: process.pid, at: Date.now() }))
    expect(() => withFileLock(f, () => 1, { waitMs: 60 })).toThrow(/busy/)
    writeFileSync(`${f}.lock`, JSON.stringify({ pid: 2_000_000_000, at: Date.now() }))
    expect(withFileLock(f, () => 'ran', { waitMs: 60 })).toBe('ran')
    expect(existsSync(`${f}.lock`)).toBe(false)
    expect(() => withFileLock(f, () => { throw new Error('inside') }, { waitMs: 60 })).toThrow('inside')
    expect(existsSync(`${f}.lock`)).toBe(false)
  })
  it('the setu ledger file is 0600 after a write and a revoke', async () => {
    const lp = join(dir, 'ledger.jsonl')
    const p = against(host, 'setu', { secret: cred(), settings: { revokeLedger: lp } }).ports.identity as IdentityPort
    const c = await p.startCheck(start('l4a')); sim.consent(c.checkId)
    await p.attributes(c.checkId)
    expect(statSync(lp).mode & 0o777).toBe(0o600)
    expect(pendingIn(lp)).toEqual([]) // nothing left to revoke, and the history stays
    expect(readFileSync(lp, 'utf8')).toMatch(/"op":"pending"[^\n]*\n[^\n]*"op":"revoked"/)
  })
  it('a 401 from the revoke is NOT "already revoked": it is kept and signalled; a 404 is', async () => {
    const lp = join(dir, 'ledger401.jsonl')
    const p = () => against(host, 'setu', { secret: cred(), settings: { revokeLedger: lp } }).ports.identity as IdentityPort
    const c = await p().startCheck(start('l4b')); sim.consent(c.checkId)
    const before = revokeSignals.failed
    host.fault('setu', noop); host.fault('setu', noop)
    host.fault('setu', { kind: 'status', status: 401, text: '{"error":{"code":"user_not_authenticated"}}' }); host.fault('setu', { kind: 'status', status: 401, text: '{"error":{"code":"user_not_authenticated"}}' })
    await p().attributes(c.checkId)
    expect(revokeSignals.failed).toBeGreaterThan(before)
    expect(readFileSync(lp, 'utf8')).toContain(c.checkId)
    host.fault('setu', { kind: 'status', status: 404, text: '{"error":{"code":"request_not_found"}}' })
    await p().startCheck(start('l4c')) // the call begins by retrying the old record; Setu says it holds no such request
    expect(pendingIn(lp)).toEqual([])
    expect(sim.requests[0]!.status).toBe('authenticated') // it was cleared by the 404, not by a revoke
  })
})
