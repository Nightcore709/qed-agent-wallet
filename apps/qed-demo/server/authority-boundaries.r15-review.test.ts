/**
 * R15 FIN-B independent review (28 Nov 2026), item 1: the seven operations stay distinct. Written by a same-model-family
 * reviewer, not the author of the code under test; every assertion is a property the owner's rules or SECURITY.md state.
 * A test here that fails is a finding and is left failing.
 *
 * Over HTTP against the real API server (startApi), on a loopback port the system chooses, on a scratch database of its own. The harness's
 * own database writes are labelled where they are made.
 *
 *   npx vitest run server/authority-boundaries.r15-review.test.ts --maxWorkers=1
 *
 * QED_R15_SEED=1 marks one approval confirmed by the password session (a seeded fault) to show A1 can fail.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { freePort, RUN } from './r15-review-ports.ts'
import { startApi } from './api.ts'
import { loadConfig } from './core.ts'
import { approve, authenticatorFor, signIn } from '../scripts/lib/passkey-client.ts'
import { exampleSetup } from './household.ts' // R17 G-SETUP: set-up takes every field

type J = Record<string, any>
// a port the system gives, and handles unique to this run: two runs at once (a gate and a lane) never share a server (lead, checkpoint 7)
const PORT = await freePort()
const SEED = process.env.QED_R15_SEED === '1'
const PW = 'a long enough pass phrase for the reviewer'
const COST_BUDGET_ENV = { QED_TEST_STACK: '1', QED_COST_MS_PER_MINUTE: String(10 * 60_000) }
function withEnv<T>(vars: Record<string, string>, fn: () => T): T {
  const was = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]))
  Object.assign(process.env, vars)
  try { return fn() } finally { for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v }
}

describe('R15 review, item 1: login, enrolment, approval, execution and recovery keep their own authority', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-r15-auth-'))
  let api: ReturnType<typeof startApi>
  beforeAll(() => { api = withEnv(COST_BUDGET_ENV, () => startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT) }))) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })
  beforeEach(() => { api.ctx.db.run(`DELETE FROM rate_limits`) })

  function client() {
    let cookie = '', csrf = ''
    const call = async (method: string, path: string, body?: unknown, over: { cookie?: string; csrf?: string } = {}) => {
      const c = over.cookie ?? cookie, x = over.csrf ?? csrf
      const res = await fetch(`http://127.0.0.1:${PORT}${path}`, { method, headers: { ...(c ? { cookie: c } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': x } : {}) }, ...(method !== 'GET' ? { body: JSON.stringify(body ?? {}) } : {}) })
      const set = res.headers.get('set-cookie'); if (set && !over.cookie) cookie = set.split(';')[0]!
      const json = (await res.json().catch(() => ({}))) as J
      if (typeof json.csrf === 'string' && !over.cookie) csrf = json.csrf
      return { status: res.status, json }
    }
    return { call, ok: async (m: string, p: string, b?: unknown) => { const r = await call(m, p, b); if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status} ${JSON.stringify(r.json)}`); return r.json }, cookie: () => cookie, csrf: () => csrf }
  }
  const code = (r: { status: number; json: J }) => `${r.status} ${r.json.error?.code ?? ''}`.trim()

  /** A password account that added its first passkey (and so its saved codes), a passkey session and a password session. */
  async function account(handle: string) {
    const first = client(), key = authenticatorFor(PORT)
    const made = await first.ok('POST', '/api/auth/signup', { handle, password: PW, displayName: `Person ${handle}` })
    const b = await first.ok('POST', '/api/security/passkeys/begin')
    const codes = (await first.ok('POST', '/api/security/passkeys/finish', { challengeId: b.challengeId, response: key.create(b.options) })).recoveryCodes as string[]
    const pk = client(); await signIn(pk.ok, key)
    const pw = client(); await pw.ok('POST', '/api/auth/login', { handle, password: PW })
    await pk.ok('POST', '/api/household', exampleSetup('INR', { opening: { bank: 90_000_000 }, profile: { income: 18_000_000 } }))
    // a payee on the list for a month, so that a payment to it does not wait as one to a new payee (harness write, labelled)
    const payee = await pk.ok('POST', '/api/payees', { name: 'Corner Shop', handle: `shop.${handle}@upi`, category: 'other', nameCheckAccepted: 'unknown' })
    api.ctx.db.run('UPDATE payees SET created_at = ? WHERE id = ?', Date.now() - 30 * 86_400_000, String(payee.id))
    return { userId: String(made.userId), key, codes, pk, pw, payeeId: String(payee.id), first }
  }
  const pay = (c: ReturnType<typeof client>, payeeId: string, amount: number) => c.ok('POST', '/api/actions/preview', { kind: 'payment', purpose: 'spend', payeeId, amount })

  it('A1: a password session approves nothing, with or without the password typed again', async () => {
    const a = await account(`r15-a1-${RUN}`)
    const pv = await pay(a.pw, a.payeeId, 50_000)
    expect(code(await a.pw.call('POST', `/api/approvals/${pv.approvalId}/confirm`, { docHash: pv.docHash }))).toBe('401 passkey_required')
    expect(code(await a.pw.call('POST', '/api/auth/stepup', { password: PW }))).toBe('200')
    expect(code(await a.pw.call('POST', `/api/approvals/${pv.approvalId}/confirm`, { docHash: pv.docHash }))).toBe('401 passkey_required')
    // and nothing it does starts the payment
    if (SEED) api.ctx.db.run(`UPDATE approvals SET confirmed_at = ?, method = 'session' WHERE id = ?`, Date.now(), String(pv.approvalId))
    expect(code(await a.pw.call('POST', '/api/actions', { approvalId: pv.approvalId }))).toMatch(/^409/)
    expect(api.ctx.db.get<{ n: number }>('SELECT COUNT(*) n FROM actions WHERE user_id = ?', a.userId)!.n).toBe(0)
  })

  it('A2: a password session enrols no further device and weakens no protection, even with the password typed again', async () => {
    const a = await account(`r15-a2-${RUN}`)
    await a.pw.ok('POST', '/api/auth/stepup', { password: PW })
    expect(code(await a.pw.call('POST', '/api/security/passkeys/begin'))).toBe('401 stepup_required')
    const lower = await a.pw.call('PATCH', '/api/profile', { line: 0 })
    expect(lower.status).toBe(401)
    expect(api.ctx.db.get<{ n: number }>(`SELECT COUNT(*) n FROM scheduled_changes WHERE person_id = ? AND kind = 'loosen-profile'`, a.userId)!.n).toBe(0)
  })

  it('A3: a signature over one approval\'s challenge confirms no other approval, and a step-up assertion confirms none', async () => {
    const a = await account(`r15-a3-${RUN}`)
    const x = await pay(a.pk, a.payeeId, 50_000)
    const y = await pay(a.pk, a.payeeId, 60_000)
    // the passkey answers X's challenge; the answer is sent to Y with Y's hash
    const bx = await a.pk.ok('POST', `/api/approvals/${x.approvalId}/passkey`)
    const r1 = await a.pk.call('POST', `/api/approvals/${y.approvalId}/confirm`, { challengeId: bx.challengeId, response: a.key.get(bx.options), docHash: y.docHash })
    expect(r1.status).toBeGreaterThanOrEqual(400)
    // a step-up challenge's answer, sent as an approval
    const bs = await a.pk.ok('POST', '/api/auth/passkey/stepup/begin')
    const r2 = await a.pk.call('POST', `/api/approvals/${y.approvalId}/confirm`, { challengeId: bs.challengeId, response: a.key.get(bs.options), docHash: y.docHash })
    expect(r2.status).toBeGreaterThanOrEqual(400)
    // Y's own challenge with X's hash
    const by = await a.pk.ok('POST', `/api/approvals/${y.approvalId}/passkey`)
    const r3 = await a.pk.call('POST', `/api/approvals/${y.approvalId}/confirm`, { challengeId: by.challengeId, response: a.key.get(by.options), docHash: x.docHash })
    expect(code(r3)).toBe('409 approval_mismatch')
    expect(api.ctx.db.get<{ n: number }>('SELECT COUNT(*) n FROM approvals WHERE id IN (?, ?) AND confirmed_at IS NOT NULL', String(x.approvalId), String(y.approvalId))!.n).toBe(0)
  })

  it('A4: an approval is used once: a replayed confirmation, a second confirmation and a second submission move money once', async () => {
    const a = await account(`r15-a4-${RUN}`)
    const pv = await pay(a.pk, a.payeeId, 70_000)
    const b = await a.pk.ok('POST', `/api/approvals/${pv.approvalId}/passkey`)
    const body = { challengeId: b.challengeId, response: a.key.get(b.options), docHash: pv.docHash }
    expect(code(await a.pk.call('POST', `/api/approvals/${pv.approvalId}/confirm`, body))).toBe('200')
    expect(code(await a.pk.call('POST', `/api/approvals/${pv.approvalId}/confirm`, body))).toMatch(/^401 passkey_failed/)
    const again = await a.pk.ok('POST', `/api/approvals/${pv.approvalId}/passkey`).catch(() => null)
    if (again) expect(code(await a.pk.call('POST', `/api/approvals/${pv.approvalId}/confirm`, { challengeId: again.challengeId, response: a.key.get(again.options), docHash: pv.docHash }))).toBe('409 approval_used')
    // submitted twice, and twice at the same moment
    const s = await Promise.all([a.pk.call('POST', '/api/actions', { approvalId: pv.approvalId }), a.pk.call('POST', '/api/actions', { approvalId: pv.approvalId }), a.pk.call('POST', '/api/actions', { approvalId: pv.approvalId })])
    const ids = new Set(s.filter((r) => r.status === 200).map((r) => r.json.id))
    expect(ids.size).toBe(1)
    expect(api.ctx.db.get<{ n: number }>('SELECT COUNT(*) n FROM actions WHERE user_id = ? AND approval_id = ?', a.userId, String(pv.approvalId))!.n).toBe(1)
  })

  it('A5: what is executed is the signed document: figures sent beside an approval are ignored', async () => {
    const a = await account(`r15-a5-${RUN}`)
    const pv = await pay(a.pk, a.payeeId, 40_000)
    await approve(a.pk.ok, a.key, String(pv.approvalId), String(pv.docHash))
    const act = await a.pk.ok('POST', '/api/actions', { approvalId: pv.approvalId, amount: 9_000_000, payeeHandle: 'thief@upi', params: { amount: '9000000', payeeHandle: 'thief@upi' } })
    const row = api.ctx.db.get<{ params_json: string }>('SELECT params_json FROM actions WHERE id = ?', String(act.id))!
    const p = JSON.parse(row.params_json) as { amount: string; payeeHandle: string }
    expect([p.amount, p.payeeHandle]).toEqual(['40000', `shop.r15-a5-${RUN}@upi`])
  })

  it('A6: a device in its first 24 hours approves nothing above ₹10,000 and adds no signer; an older device does', async () => {
    const a = await account(`r15-a6-${RUN}`)
    await (async () => { // the older passkey confirms, then a second device is enrolled
      const b = await a.pk.ok('POST', '/api/auth/passkey/stepup/begin')
      await a.pk.ok('POST', '/api/auth/passkey/stepup/finish', { challengeId: b.challengeId, response: a.key.get(b.options) })
    })()
    const phone = authenticatorFor(PORT)
    const add = await a.pk.ok('POST', '/api/security/passkeys/begin')
    const added = await a.pk.ok('POST', '/api/security/passkeys/finish', { challengeId: add.challengeId, response: phone.create(add.options), passkeyName: 'Phone' })
    expect(added.recoveryCodes).toBeUndefined() // a second device makes no codes (D-182)
    const ph = client(); await signIn(ph.ok, phone)
    const big = await pay(ph, a.payeeId, 1_000_001)
    const bb = await ph.ok('POST', `/api/approvals/${big.approvalId}/passkey`)
    // the phone's own passkey answers (the options list both; the soft authenticator answers with its own)
    const r = await ph.call('POST', `/api/approvals/${big.approvalId}/confirm`, { challengeId: bb.challengeId, response: phone.get(bb.options), docHash: big.docHash })
    expect(code(r)).toBe('409 passkey_cooling_off')
    // the vault's signers: a cooling-off passkey is not one (settledCredentials, server/passkeys.ts)
    const { settledCredentials } = await import('./passkeys.ts')
    expect(settledCredentials(api.ctx.db, a.userId, Date.now()).map((c) => c.id)).toEqual([a.key.id])
    // the older device signs the same size at once
    const ok = await approve(a.pk.ok, a.key, String(big.approvalId), String(big.docHash)).catch((e: Error) => e)
    expect(ok instanceof Error ? ok.message : 'signed').toBe('signed')
  })

  it('A7: a session is dead after sign-out, after a password change ends it, and after the passkey that opened it is suspended; a CSRF token works only with its own session', async () => {
    const a = await account(`r15-a7-${RUN}`)
    // sign-out
    const extra = client(); await signIn(extra.ok, a.key)
    const kept = { cookie: extra.cookie(), csrf: extra.csrf() }
    await extra.ok('POST', '/api/auth/logout')
    expect((await extra.call('GET', '/api/security', undefined, { cookie: kept.cookie })).status).toBe(401)
    expect((await extra.call('POST', '/api/payees/check', { name: 'X Y', handle: 'x.y@upi' }, kept)).status).toBe(401)
    // a CSRF token of one live session with the cookie of another
    const other = client(); await signIn(other.ok, a.key)
    expect(code(await a.pk.call('POST', '/api/payees/check', { name: 'X Y', handle: 'x.y@upi' }, { cookie: a.pk.cookie(), csrf: other.csrf() }))).toBe('403 csrf')
    // a password change from a passkey session ends every other session, the password one included
    const pwCookie = { cookie: a.pw.cookie(), csrf: a.pw.csrf() }
    const b = await a.pk.ok('POST', '/api/auth/passkey/stepup/begin')
    await a.pk.ok('POST', '/api/auth/passkey/stepup/finish', { challengeId: b.challengeId, response: a.key.get(b.options) })
    await a.pk.ok('POST', '/api/security/password', { password: 'another long pass phrase for the reviewer' })
    expect((await a.pw.call('GET', '/api/security', undefined, pwCookie)).status).toBe(401)
    expect((await other.call('GET', '/api/security')).status).toBe(401)
    // a second device's sessions end when an older device suspends it (spending a saved code, H2)
    const phone = authenticatorFor(PORT)
    const add = await a.pk.ok('POST', '/api/security/passkeys/begin')
    await a.pk.ok('POST', '/api/security/passkeys/finish', { challengeId: add.challengeId, response: phone.create(add.options), passkeyName: 'Phone' })
    const ph = client(); await signIn(ph.ok, phone)
    const phKept = { cookie: ph.cookie(), csrf: ph.csrf() }
    expect((await ph.call('GET', '/api/security')).status).toBe(200)
    const s = await a.pk.call('POST', `/api/security/passkeys/${encodeURIComponent(phone.id)}/suspend`, { code: a.codes[0] })
    expect(code(s)).toBe('200')
    expect((await ph.call('GET', '/api/security', undefined, phKept)).status).toBe(401)
    expect((await ph.call('POST', '/api/payees/check', { name: 'X Y', handle: 'x.y@upi' }, phKept)).status).toBe(401)
  })

  it('A8: a sign-in-only passkey (as a recovery registers one) approves nothing and confirms no change', async () => {
    const a = await account(`r15-a8-${RUN}`)
    // a passkey a recovery registered signs in only (server/passkeys.ts completeRecovery); here its authority is written so
    // directly (harness write, labelled), because the recovery's 72-hour wait is not what this check is about
    const rec = authenticatorFor(PORT)
    await (async () => {
      const b = await a.pk.ok('POST', '/api/auth/passkey/stepup/begin')
      await a.pk.ok('POST', '/api/auth/passkey/stepup/finish', { challengeId: b.challengeId, response: a.key.get(b.options) })
      const add = await a.pk.ok('POST', '/api/security/passkeys/begin')
      await a.pk.ok('POST', '/api/security/passkeys/finish', { challengeId: add.challengeId, response: rec.create(add.options), passkeyName: 'Recovered' })
    })()
    api.ctx.db.run(`UPDATE webauthn_credentials SET authority = 'signin', authority_reason = 'recovery', cool_off_until = NULL WHERE id = ?`, rec.id)
    const rs = client(); await signIn(rs.ok, rec)
    const pv = await pay(rs, a.payeeId, 30_000)
    const begin = await rs.call('POST', `/api/approvals/${pv.approvalId}/passkey`)
    // the options never offer the sign-in-only passkey; an answer made with it anyway is refused
    if (begin.status === 200) {
      const forced = rec.get({ ...begin.json.options, allowCredentials: [{ id: rec.id, type: 'public-key' }] })
      expect(code(await rs.call('POST', `/api/approvals/${pv.approvalId}/confirm`, { challengeId: begin.json.challengeId, response: forced, docHash: pv.docHash }))).toBe('409 authority_restricted')
    } else expect(code(begin)).toBe('409 authority_restricted')
    expect(code(await rs.call('PATCH', '/api/profile', { line: 0 }))).toMatch(/^(401|409)/)
    expect(code(await rs.call('POST', '/api/security/passkeys/begin'))).toMatch(/^(401|409)/)
  })
})
