/**
 * R17 review M3 (c): a guardian whose own household is in Hong Kong dollars answers another household's wallet recovery over HTTP,
 * end to end against the recording stand-in of the vault service (server/rail-fake.ts): co-sign (the recovery is relayed), withdraw
 * (the co-signature is cancelled) and decline (nothing is sent). Before the fix each answer was refused 409 rupees_only.
 */
import { generateKeyPairSync, sign as ecSign } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startApi } from './api.ts'
import { sessionFor } from './auth.ts'
import { loadConfig, type Db } from './core.ts'
import { beginAddPasskey, beginSignup, finishAddPasskey, finishSignup, type RelyingParty } from './passkeys.ts'
import { type Asker, railSetup, railWorkspaceId, rememberSigners } from './rail.ts'
import { beginVaultRecovery, finishVaultRecovery } from './rail-signers.ts'
import { FakeRail, fakeSignerId } from './rail-fake.ts'
import { SoftAuthenticator } from './softauthn.ts'
import { authenticatorFor, signUp, stepUp } from '../scripts/lib/passkey-client.ts'
import { exampleSetup } from './household.ts' // R17 G-SETUP: set-up takes every field

type J = Record<string, any>
const PORT = 20000 + Math.floor(Math.random() * 20000)
const RP: RelyingParty = { id: 'localhost', name: 'QED', origins: ['http://localhost:5175', `http://localhost:${PORT}`] }
const META = { ip: '127.0.0.1', ua: 'Mozilla/5.0 test' }
const fake = new FakeRail()
const CFG = { dbPath: '/nowhere/qed.db' }
const keyOf = (a: SoftAuthenticator) => ({ x: `0x${a.x.toString('hex')}`, y: `0x${a.y.toString('hex')}` })
function recoveryKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string }
  const hex32 = (b: Buffer) => `0x${b.toString('hex').padStart(64, '0')}`
  const pub = { x: hex32(Buffer.from(jwk.x, 'base64url')), y: hex32(Buffer.from(jwk.y, 'base64url')) }
  const sign = (digest: string) => { const sig = ecSign('sha256', Buffer.from(digest.slice(2), 'hex'), { key: privateKey, dsaEncoding: 'ieee-p1363' }); return { r: hex32(sig.subarray(0, 32)), s: hex32(sig.subarray(32)) } }
  return { pub, sign }
}

describe('a Hong Kong dollar guardian answers a rupee household\'s wallet recovery over HTTP', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-guardian-api-'))
  let api: ReturnType<typeof startApi>
  beforeAll(async () => { await fake.start(); api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT) })) })
  afterAll(async () => { api.close(); await fake.stop(); rmSync(dir, { recursive: true, force: true }) })
  function client() {
    let cookie = '', csrf = ''
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`http://127.0.0.1:${PORT}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': csrf } : {}) }, ...(method !== 'GET' ? { body: JSON.stringify(body ?? {}) } : {}) })
      const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]!
      const json = (await res.json().catch(() => ({}))) as J
      if (typeof json.csrf === 'string') csrf = json.csrf
      return { status: res.status, json }
    }
    return { call, ok: async (m: string, p: string, b?: unknown) => { const r = await call(m, p, b); if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status} ${JSON.stringify(r.json)}`); return r.json } }
  }

  it('co-signs (the recovery is relayed), withdraws (the co-signature is cancelled) and declines (nothing is sent)', async () => {
    const db: Db = api.ctx.db
    const T = Date.now()
    // the household whose wallet is recovered: a rupee household, made directly, with a vault whose signers the stand-in holds
    const auth = new SoftAuthenticator({ origin: RP.origins[0]! })
    const sb = await beginSignup(db, RP, { handle: 'esha', displayName: 'esha' }, META.ip, T)
    const su = await finishSignup(db, RP, { challengeId: sb.challengeId, response: auth.create(sb.options as never), passkeyName: 'laptop' }, META, T)
    const who: Asker = { workspaceId: su.personId, personId: su.personId, role: 'owner', session: sessionFor(db, su.session.token, T)! }
    await railSetup(CFG, db, RP, who, `http://localhost:${PORT}`, T + 200) // the wallet takes signatures made where the guardian answers
    const w = fake.workspaces.get(railWorkspaceId(who.workspaceId))!
    rememberSigners(db, who.workspaceId, { signers: w.signers, threshold: w.threshold, adminThreshold: w.adminThreshold }, T + 300)
    const newPasskey = async (name: string) => {
      const a = new SoftAuthenticator({ origin: RP.origins[0]! })
      const b = await beginAddPasskey(db, RP, who.session, T + 400)
      const c = await finishAddPasskey(db, RP, who.session, { challengeId: b.challengeId, response: a.create(b.options as never), passkeyName: name }, META.ua, T + 400)
      db.run('UPDATE webauthn_credentials SET cool_off_until = NULL WHERE id = ?', c.id)
      return { auth: a, id: c.id }
    }
    // the guardian: over HTTP, a person whose own household is in Hong Kong dollars
    const g = client(), kg = authenticatorFor(PORT)
    const made = await signUp(g.ok, kg, 'faiz-hkd', 'Faiz')
    await stepUp(g.ok, kg)
    await g.ok('POST', '/api/household', exampleSetup('HKD'))
    db.run('INSERT INTO recovery_contacts (id, person_id, contact_id, requested_at, effective_at, accepted_at) VALUES (?, ?, ?, ?, ?, ?)', 'rc-g1', who.personId, made.userId, T - 10 * 86_400_000, T - 8 * 86_400_000, T - 9 * 86_400_000)
    const gk = keyOf(kg)
    const recover = async (rk: ReturnType<typeof recoveryKey>, name: string, at: number) => {
      w.signers.push({ signerId: fakeSignerId(rk.pub.x, rk.pub.y), x: rk.pub.x, y: rk.pub.y, role: 'recovery' })
      const fresh = await newPasskey(name)
      const b = await beginVaultRecovery(CFG, db, RP, who, { recoveryKey: rk.pub, credentialId: fresh.id }, at) as { requestId: string; digest: string; confirm: { challengeId: string; options: unknown } }
      await finishVaultRecovery(CFG, db, RP, who, { requestId: b.requestId, signature: rk.sign(b.digest), confirmation: { challengeId: b.confirm.challengeId, response: fresh.auth.get(b.confirm.options as never) } }, at + 10)
      return b.requestId
    }
    w.signers.push({ signerId: fakeSignerId(gk.x, gk.y), x: gk.x, y: gk.y, role: 'guardian' })
    const rid = await recover(recoveryKey(), 'New phone', Date.now())
    // the guardian sees it, co-signs it, and the recovery is relayed
    expect((await g.ok('GET', '/api/vault/guardian/requests')).requests.map((r: J) => r.requestId)).toEqual([rid])
    const cb = await g.ok('POST', `/api/vault/guardian/requests/${rid}/cosign/begin`)
    const done = await g.ok('POST', `/api/vault/guardian/requests/${rid}/cosign`, { challengeId: cb.challengeId, response: kg.get(cb.options) })
    expect(done.jobId).toBeTruthy()
    expect(fake.seen.some((x) => x.path.endsWith('/recoveries'))).toBe(true)
    // withdraws it
    const wb = await g.ok('POST', `/api/vault/guardian/requests/${rid}/withdraw/begin`)
    const wd = await g.ok('POST', `/api/vault/guardian/requests/${rid}/withdraw`, { challengeId: wb.challengeId, response: kg.get(wb.options) })
    expect(fake.jobs.get(wd.jobId)!.result).toMatchObject({ outcome: 'executed' })
    // and declines another: nothing more is sent
    const before = fake.seen.filter((x) => x.path.endsWith('/recoveries')).length
    const rid2 = await recover(recoveryKey(), 'Tablet', Date.now())
    expect(await g.ok('POST', `/api/vault/guardian/requests/${rid2}/decline`)).toEqual({ requestId: rid2, declined: true })
    expect(fake.seen.filter((x) => x.path.endsWith('/recoveries')).length).toBe(before)
    // the household's own wallet routes stay closed to this guardian: rupees only
    const closed = await g.call('POST', '/api/vault/setup', {})
    expect([closed.status, closed.json.error?.code]).toEqual([409, 'rupees_only'])
  }, 60_000)
})
