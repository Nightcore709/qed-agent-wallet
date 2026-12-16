/**
 * R17 G-DEPLOY: the public site moves to its .tech name, and the passkeys made at the old address keep working
 * (docs/research/qed-systems-architect/adr/0017-public-origin-switch-and-passkey-continuity.md; docs/handoff/r17/tech-switch.md).
 *
 * The rule, tested here: QED_PREVIOUS_RP_IDS names the relying-party ids passkeys were made under before the switch. Each one
 * must also be in QED_REDIRECT_HOSTS, so its host is QED's own, sends every visitor to the public origin, and answers one path
 * itself: /.well-known/webauthn, naming the public origin (W3C WebAuthn Level 3, Related Origin Requests), so a browser at the
 * public origin may use a passkey made for the old id. An assertion for an earlier id is accepted from the public origin (and
 * from the old origin, for approvals signed there before the switch); a passkey is still made only for the current id, at the
 * public origin. Sign-in asks for the old id when the person says their passkey was made there; a confirmation asks for the id
 * the person's passkeys were made under. Nothing else is loosened: the challenge, user verification, the credential's own key,
 * its authority and the account it belongs to are checked as before. Ports are the ones the system gives.
 */
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Api, startApi } from './api.ts'
import { assertionProblem, engineAgrees, expectRelyingParty, recordEngineRelyingParty } from './approval-proof.ts'
import { loadConfig, openDb } from './core.ts'
import { Engine } from './engine.ts'
import { assertionOrigins, assertionRpIds, recordServedRelyingParty, rpIdOf, WELL_KNOWN_WEBAUTHN } from './origin-switch.ts'
import { beginLogin, beginReauth, beginSignup, finishLogin, finishReauth, finishSignup, relyingParty, type RelyingParty, storeCredential } from './passkeys.ts'
import { freePort } from './r15-review-ports.ts'
import { SoftAuthenticator } from './softauthn.ts'

const TECH = 'https://qed.example.tech'
const OLD = 'qed-old.up.railway.app'
const OLD_ORIGIN = `https://${OLD}`
const base = { QED_AI_PROVIDER: 'none', QED_DELIVERY: 'none' }
const switched = { ...base, QED_PUBLIC_ORIGIN: TECH, QED_REDIRECT_HOSTS: OLD, QED_PREVIOUS_RP_IDS: OLD }
const refused = (env: Record<string, string>): string => { try { loadConfig({ ...base, ...env }); return 'accepted' } catch (e) { return (e as Error).message } }
const META = { ip: '127.0.0.1', ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) test' }
const T0 = Date.UTC(2026, 11, 1, 10, 0)
const SWITCH = Date.UTC(2026, 11, 14, 14, 30)
const sha = (s: string): Buffer => createHash('sha256').update(s).digest()

describe('QED_PREVIOUS_RP_IDS: the start checks it', () => {
  it('names the earlier relying-party ids, lower-cased; unset means none', () => {
    expect(loadConfig({ ...base }).previousRpIds).toEqual([])
    expect(loadConfig({ ...base, QED_PUBLIC_ORIGIN: TECH }).previousRpIds).toEqual([])
    expect(loadConfig({ ...switched, QED_PREVIOUS_RP_IDS: ` ${OLD.toUpperCase()} ,${OLD}` }).previousRpIds).toEqual([OLD])
  })
  it('refuses, with the reason: no public origin; a host that is not redirected; a port, a scheme or an address; the current id', () => {
    expect(refused({ QED_PREVIOUS_RP_IDS: OLD })).toMatch(/QED_PREVIOUS_RP_IDS needs QED_PUBLIC_ORIGIN/)
    expect(refused({ QED_PUBLIC_ORIGIN: TECH, QED_PREVIOUS_RP_IDS: OLD })).toMatch(/QED_PREVIOUS_RP_IDS lists qed-old\.up\.railway\.app, which is not in QED_REDIRECT_HOSTS/)
    for (const bad of [`${OLD}:443`, `https://${OLD}`, '127.0.0.1', 'a..b']) expect(refused({ QED_PUBLIC_ORIGIN: TECH, QED_REDIRECT_HOSTS: OLD, QED_PREVIOUS_RP_IDS: bad }), bad).toMatch(/QED_PREVIOUS_RP_IDS must list host names/)
    expect(refused({ QED_PUBLIC_ORIGIN: TECH, QED_RP_ID: 'example.tech', QED_REDIRECT_HOSTS: 'example.tech', QED_PREVIOUS_RP_IDS: 'example.tech' })).toMatch(/is the relying-party id passkeys are made under now/)
  })
})

describe('the relying party after the switch', () => {
  const rp = relyingParty(loadConfig(switched))
  it('makes passkeys only for the .tech name, at the public origin', () => {
    expect([rp.id, rp.origins]).toEqual(['qed.example.tech', [TECH]])
  })
  it('accepts an assertion for the earlier id too, from the public origin and from the old origin', () => {
    expect(assertionRpIds(rp)).toEqual(['qed.example.tech', OLD])
    expect(assertionOrigins(rp)).toEqual([TECH, OLD_ORIGIN])
  })
  it('without the setting, nothing earlier is accepted', () => {
    const plain = relyingParty(loadConfig({ ...base, QED_PUBLIC_ORIGIN: TECH }))
    expect([assertionRpIds(plain), assertionOrigins(plain)]).toEqual([['qed.example.tech'], [TECH]])
  })
  it('the engine and the API must be given the same earlier ids (approvals would otherwise be checked differently)', () => {
    const db = openDb(':memory:')
    expectRelyingParty(db, relyingParty(loadConfig({ ...base, QED_PUBLIC_ORIGIN: TECH })))
    recordEngineRelyingParty(db)
    expect(engineAgrees(db, rp).agrees).toBe(false)
    expectRelyingParty(db, rp); recordEngineRelyingParty(db)
    expect(engineAgrees(db, rp).agrees).toBe(true)
  })
})

describe('a passkey made at the old address, after the switch', () => {
  const before: RelyingParty = { id: OLD, name: 'QED', origins: [OLD_ORIGIN] }
  const after = relyingParty(loadConfig(switched))
  async function madeBefore() {
    const db = openDb(':memory:')
    recordServedRelyingParty(db, before, T0 - 1)
    const auth = new SoftAuthenticator({ origin: OLD_ORIGIN, rpId: OLD })
    const b = await beginSignup(db, before, { handle: 'asha', displayName: 'Asha' }, META.ip, T0)
    const r = await finishSignup(db, before, { challengeId: b.challengeId, response: auth.create(b.options as never) }, META, T0)
    recordServedRelyingParty(db, after, SWITCH)
    return { db, auth, personId: r.personId }
  }

  it('signs in at the public origin when the person asks for the earlier address (the browser uses the old id there)', async () => {
    const { db, auth, personId } = await madeBefore()
    const b = await beginLogin(db, after, SWITCH + 60_000, 'previous')
    expect((b.options as { rpId: string }).rpId).toBe(OLD)
    const s = await finishLogin(db, after, { challengeId: b.challengeId, response: auth.get(b.options as never, { origin: TECH }) }, META, SWITCH + 60_000)
    expect(s.userId).toBe(personId)
  })
  it('an ordinary sign-in asks for the .tech id', async () => {
    const { db } = await madeBefore()
    expect(((await beginLogin(db, after, SWITCH + 1)).options as { rpId: string }).rpId).toBe('qed.example.tech')
  })
  it('refuses an assertion for an id QED never used, or from an origin it does not serve, as before', async () => {
    const { db, auth } = await madeBefore()
    const b1 = await beginLogin(db, after, SWITCH + 2, 'previous')
    await expect(finishLogin(db, after, { challengeId: b1.challengeId, response: auth.get({ ...(b1.options as { challenge: string }), rpId: 'other.example' } as never, { origin: TECH }) }, META, SWITCH + 2)).rejects.toMatchObject({ status: 401, code: 'passkey_failed' })
    const b2 = await beginLogin(db, after, SWITCH + 3, 'previous')
    await expect(finishLogin(db, after, { challengeId: b2.challengeId, response: auth.get(b2.options as never, { origin: 'https://evil.example' }) }, META, SWITCH + 3)).rejects.toMatchObject({ status: 401, code: 'passkey_failed' })
  })
  it('a confirmation asks for the id the person\'s passkey was made under, and verifies at the public origin', async () => {
    const { db, auth, personId } = await madeBefore()
    expect(rpIdOf(db, after, T0)).toBe(OLD)
    expect(rpIdOf(db, after, SWITCH + 5)).toBe('qed.example.tech')
    const b = await beginReauth(db, after, personId, 'stepup', null, {}, SWITCH + 10)
    expect((b.options as { rpId: string }).rpId).toBe(OLD)
    const session = { userId: personId, sessionHash: 'h'.repeat(64) } as never
    await expect(finishReauth(db, after, session, 'stepup', { challengeId: b.challengeId, response: auth.get(b.options as never, { origin: TECH }) }, SWITCH + 10)).resolves.toMatchObject({ credential: { id: auth.id } })
  })
  it('once the person has a settled passkey made for the .tech name, a confirmation asks for that one', async () => {
    const { db, personId } = await madeBefore()
    const now = SWITCH + 3 * 86_400_000
    const fresh = new SoftAuthenticator({ origin: TECH, rpId: 'qed.example.tech' })
    storeCredential(db, personId, { id: fresh.id, publicKey: fresh.publicKeyCose(), counter: 0 }, { deviceType: 'singleDevice', backedUp: false, aaguid: '00000000-0000-0000-0000-000000000000', name: 'Passkey on a Mac' }, SWITCH + 60_000)
    db.run('UPDATE webauthn_credentials SET cool_off_until = ? WHERE id = ?', SWITCH + 86_400_000, fresh.id)
    expect(((await beginReauth(db, after, personId, 'stepup', null, {}, now)).options as { rpId: string }).rpId).toBe('qed.example.tech')
    // while the new one is in its first day, the settled one made at the old address is asked for, so nothing is held back
    expect(((await beginReauth(db, after, personId, 'stepup', null, {}, SWITCH + 120_000)).options as { rpId: string }).rpId).toBe(OLD)
  })
})

describe('approvals: the engine\'s own check accepts an approval signed with a passkey made for the earlier id', () => {
  const after = relyingParty(loadConfig(switched))
  const challenge = new Uint8Array(sha('qed/approval/v1\napr_1\nhash'))
  const parts = (auth: SoftAuthenticator, rpId: string, origin: string) => {
    const r = auth.get({ challenge: Buffer.from(challenge).toString('base64url'), rpId }, { origin }) as { response: Record<string, string> }
    return { authenticatorData: Buffer.from(r.response.authenticatorData!, 'base64url'), clientDataJSON: Buffer.from(r.response.clientDataJSON!, 'base64url'), signature: Buffer.from(r.response.signature!, 'base64url') }
  }
  it('at the public origin (after the switch) and at the old origin (signed before it); never for another id', () => {
    const auth = new SoftAuthenticator({ origin: TECH, rpId: OLD })
    const want = { challenge, origins: assertionOrigins(after), rpIdHash: sha(after.id), previousRpIdHashes: (after.previous ?? []).map(sha) }
    expect(assertionProblem(auth.publicKeyCose(), parts(auth, OLD, TECH), want)).toBeNull()
    expect(assertionProblem(auth.publicKeyCose(), parts(auth, OLD, OLD_ORIGIN), want)).toBeNull()
    expect(assertionProblem(auth.publicKeyCose(), parts(auth, 'qed.example.tech', TECH), want)).toBeNull()
    expect(assertionProblem(auth.publicKeyCose(), parts(auth, 'other.example', TECH), want)).toBe('it was made for another relying party')
    expect(assertionProblem(auth.publicKeyCose(), parts(auth, OLD, 'https://evil.example'), want)).toMatch(/not an origin QED accepts/)
  })
})

interface Answer { status: number; location: string | null; type: string | null; body: string }
function ask(port: number, host: string, path: string, method = 'GET'): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, method, path, headers: { host } }, (res) => {
      let t = ''
      res.on('data', (c: Buffer) => { t += c })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, location: (res.headers.location as string) ?? null, type: (res.headers['content-type'] as string) ?? null, body: t }))
    })
    r.on('error', reject); r.end(method === 'POST' ? '{}' : undefined)
  })
}

describe('the old address: /.well-known/webauthn names the public origin; every other path goes to the public origin', () => {
  const dirs: string[] = []
  const apis: Api[] = []
  const engines: Engine[] = []
  afterAll(async () => { for (const a of apis) a.close(); for (const e of engines) await e.stopGracefully(2_000); for (const d of dirs) rmSync(d, { recursive: true, force: true }) })
  function up(port: number, env: Record<string, string>): void {
    const dir = mkdtempSync(join(tmpdir(), 'qed-origin-switch-')); dirs.push(dir)
    const cfg = loadConfig({ ...base, QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(port), QED_WEB_DIST: dir, QED_PUBLIC_ORIGIN: TECH, ...env })
    apis.push(startApi(cfg))
    const e = new Engine(cfg, { live: false }); e.start(); engines.push(e)
  }
  const P = { kept: 0, plain: 0 }
  beforeAll(async () => {
    P.kept = await freePort(); up(P.kept, { QED_REDIRECT_HOSTS: OLD, QED_PREVIOUS_RP_IDS: OLD, QED_EXTRA_HOSTS: 'healthcheck.railway.app' })
    P.plain = await freePort(); up(P.plain, { QED_REDIRECT_HOSTS: OLD, QED_EXTRA_HOSTS: 'healthcheck.railway.app' })
  })

  it('answers the file itself on the old host, as JSON naming the public origin only, never by a redirect', async () => {
    const a = await ask(P.kept, OLD, WELL_KNOWN_WEBAUTHN)
    expect([a.status, a.location]).toEqual([200, null])
    expect(a.type).toMatch(/^application\/json/)
    expect(JSON.parse(a.body)).toEqual({ origins: [TECH] })
    expect((await ask(P.kept, OLD.toUpperCase(), WELL_KNOWN_WEBAUTHN)).status).toBe(200)
    expect((await ask(P.kept, OLD, `${WELL_KNOWN_WEBAUTHN}?x=1`)).status).toBe(200)
  })
  it('redirects every other path and method on the old host to the same path on the public origin, never the other way', async () => {
    for (const p of ['/', '/sign-in', '/api/session', '/.well-known/webauthn/x', '/.well-known/security.txt']) expect(await ask(P.kept, OLD, p), p).toMatchObject({ status: 308, location: `${TECH}${p}` })
    expect((await ask(P.kept, OLD, WELL_KNOWN_WEBAUTHN, 'POST')).status).toBe(308)
    const tech = await ask(P.kept, 'qed.example.tech', '/api/live')
    expect([tech.status, tech.location]).toEqual([200, null])
  })
  it('with no earlier id named, the old host redirects that path too (there are no passkeys to keep)', async () => {
    expect(await ask(P.plain, OLD, WELL_KNOWN_WEBAUTHN)).toMatchObject({ status: 308, location: `${TECH}${WELL_KNOWN_WEBAUTHN}` })
  })
})
