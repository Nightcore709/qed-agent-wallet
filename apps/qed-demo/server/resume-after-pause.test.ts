/**
 * Resuming QED after a pause, over HTTP against the real API server (R17 G-RESUME; the owner's report of 14 Dec 2026). The
 * decision is the one requireSettled always made (server/api.ts): a fresh confirmation by a passkey that can approve and is
 * past its cool-off. What changed is what a refusal says and offers: that QED is still paused, why, until when in the
 * household's own zone, and the way that works now (resume-words.ts). Each case is paused, refused, then resumed by the way
 * the refusal offered; and each refusal is checked not to have loosened anything.
 *
 * Production delays here (no QED_*_SEC in this process): 24 hours of cool-off, 72 hours of protection delay. The waits are
 * crossed by moving a row's time, each named where it is done.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startApi } from './api.ts'
import { loadConfig } from './core.ts'
import { applyDueChanges } from './passkeys.ts'
import { cutoverRecorded } from './cutover.ts'
import { ensureAccount, post } from './ledger.ts'
import { whenIn } from '../shared/zone.ts'
import { authenticatorFor, signIn, signUp, stepUp } from '../scripts/lib/passkey-client.ts'
import { exampleSetup } from './household.ts' // every set-up field is required since G-SETUP

type J = Record<string, any>
// G-RESUME's own port (its block is 16640 and 19940): no other lane's run reaches this server
const PORT = 19940
const PW = 'a long enough pass phrase'

describe('resuming QED after a pause', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-resume-routes-'))
  let api: ReturnType<typeof startApi>
  beforeAll(() => { api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT) })) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })
  const db = () => api.ctx.db
  function client() {
    let cookie = '', csrf = ''
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`http://127.0.0.1:${PORT}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': csrf } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
      const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]!
      const json = (await res.json().catch(() => ({}))) as J
      if (typeof json.csrf === 'string') csrf = json.csrf
      return { status: res.status, json }
    }
    return { call, ok: async (m: string, p: string, b?: unknown) => { const r = await call(m, p, b); if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status} ${JSON.stringify(r.json)}`); return r.json } }
  }
  const stopAt = (id: string): number | null => db().get<{ s: number | null }>('SELECT stop_at s FROM users WHERE id = ?', id)!.s
  const refusal = async (c: ReturnType<typeof client>) => { const r = await c.call('POST', '/api/stop/clear'); return { status: r.status, code: r.json.error?.code as string, message: r.json.error?.message as string, fields: (r.json.error?.fields ?? {}) as Record<string, string> } }

  it('the household\'s own passkey: a confirmation more than five minutes old is asked again, and the passkey then resumes QED at once', async () => {
    const a = client(), key = authenticatorFor(PORT)
    const { userId } = await signUp(a.ok, key, 'resume-first', 'First Passkey')
    await a.ok('POST', '/api/stop', {})
    expect(stopAt(userId)).not.toBeNull()
    // the confirmation the sign-up gave is ten minutes old (STEPUP_MS is five): the owner came back later
    db().run('UPDATE sessions SET stepup_at = stepup_at - 600000 WHERE user_id = ?', userId)
    const r = await refusal(a)
    expect([r.status, r.code]).toEqual([401, 'stepup_required'])
    expect(r.message).toBe('Confirm with your passkey to resume QED. QED stays paused until you do.')
    expect(r.fields).toEqual({ resumeWay: 'confirm' })
    expect(stopAt(userId)).not.toBeNull()
    await stepUp(a.ok, key)
    await a.ok('POST', '/api/stop/clear')
    expect(stopAt(userId)).toBeNull()
  })

  it('a passkey added after the first is held for its 24 hours: the refusal says why and until when in the household\'s zone, and the older passkey resumes QED at once', async () => {
    const laptop = client(), older = authenticatorFor(PORT), newer = authenticatorFor(PORT)
    const { userId } = await signUp(laptop.ok, older, 'resume-second', 'Second Passkey')
    const b = await laptop.ok('POST', '/api/security/passkeys/begin')
    await laptop.ok('POST', '/api/security/passkeys/finish', { challengeId: b.challengeId, response: newer.create(b.options), passkeyName: 'Phone' })
    const phoneKey = db().get<{ id: string; created_at: number; cool_off_until: number }>('SELECT id, created_at, cool_off_until FROM webauthn_credentials WHERE person_id = ? AND cool_off_until IS NOT NULL', userId)!
    // a household that lives in London: what it is told is in its own zone
    db().run('UPDATE users SET profile_json = ? WHERE id = ?', JSON.stringify({ timeZone: 'Europe/London' }), userId)
    const phone = client()
    await signIn(phone.ok, newer)
    await phone.ok('POST', '/api/stop', {})
    const r = await refusal(phone)
    expect([r.status, r.code]).toEqual([409, 'passkey_cooling_off'])
    expect(r.message).toContain('QED is still paused.')
    expect(r.message).toContain(`Phone was added to your account on ${whenIn(phoneKey.created_at, 'Europe/London')}, after your first passkey, so it cannot resume QED until ${whenIn(phoneKey.cool_off_until, 'Europe/London')}`)
    expect(r.message).toContain('Resume now with your older passkey')
    expect(r.message).not.toMatch(/ IST\b/)
    expect(r.fields).toEqual({ resumeWay: 'older-passkey', older: '1' })
    // nothing loosened: the phone confirming again is held again
    await stepUp(phone.ok, newer)
    expect((await refusal(phone)).code).toBe('passkey_cooling_off')
    expect(stopAt(userId)).not.toBeNull()
    // the way it offered: a confirmation offered only to the passkeys past their cool-off, answered by the older one
    const settled = await phone.ok('POST', '/api/auth/passkey/stepup/begin', { settled: true })
    expect(settled.options.allowCredentials.map((c: { id: string }) => c.id)).toEqual([older.id])
    await phone.ok('POST', '/api/auth/passkey/stepup/finish', { challengeId: settled.challengeId, response: older.get(settled.options) })
    await phone.ok('POST', '/api/stop/clear')
    expect(stopAt(userId)).toBeNull()
  })

  it('a session after a recovery cannot resume QED until its passkey can approve: the refusal says so and until when, asking starts the wait, and the passkey then resumes QED', async () => {
    const owner = client(), first = authenticatorFor(PORT), recovered = authenticatorFor(PORT)
    const { userId } = await owner.ok('POST', '/api/auth/signup', { handle: 'resume-recovered', password: PW, displayName: 'Recovered Person' })
    const add = await owner.ok('POST', '/api/security/passkeys/begin')
    const { recoveryCodes } = await owner.ok('POST', '/api/security/passkeys/finish', { challengeId: add.challengeId, response: first.create(add.options) })
    await signIn(owner.ok, first)
    await owner.ok('POST', '/api/stop', {})
    // the device is lost: a recovery with a saved code and the password, its 72-hour wait crossed by moving its time
    const started = await client().ok('POST', '/api/auth/recovery/start', { handle: 'resume-recovered', code: recoveryCodes[0], password: PW })
    db().run('UPDATE recovery_requests SET available_at = ? WHERE person_id = ?', Date.now() - 1000, userId)
    const device = client()
    const rb = await device.ok('POST', '/api/auth/recovery/passkey/begin', { reference: started.reference })
    await device.ok('POST', '/api/auth/recovery/passkey/finish', { challengeId: rb.challengeId, response: recovered.create(rb.options) })
    const r = await refusal(device)
    expect([r.status, r.code]).toEqual([409, 'authority_restricted'])
    expect(r.message).toContain('QED is still paused.')
    expect(r.message).toContain('You signed in with a passkey that a recovery added on')
    expect(r.message).toContain('cannot resume QED until it can approve')
    expect(r.message).toContain('Ask for approval authority under Security and recovery: it is given 72 hours after you ask')
    expect(r.fields).toEqual({ resumeWay: 'ask-authority', older: '1' })
    expect(stopAt(userId)).not.toBeNull()
    // asked: from when it can, in the household's zone (India's by default)
    const ab = await device.ok('POST', '/api/security/authority/begin')
    const asked = await device.ok('POST', '/api/security/authority/finish', { challengeId: ab.challengeId, response: recovered.get(ab.options) })
    const waiting = await refusal(device)
    expect(waiting.code).toBe('authority_restricted')
    expect(waiting.message).toContain(`It can approve from ${whenIn(asked.effectiveAt, 'Asia/Kolkata')}, unless the request is stopped`)
    expect(waiting.fields).toEqual({ resumeWay: 'authority-asked', older: '1' })
    expect(stopAt(userId)).not.toBeNull()
    // the wait ends (moved): the engine's pass gives the passkey authority, and it resumes QED after a fresh check
    db().run(`UPDATE scheduled_changes SET effective_at = ? WHERE person_id = ? AND kind = 'restore-authority'`, Date.now() - 1, userId)
    applyDueChanges(db(), Date.now())
    await stepUp(device.ok, recovered)
    await device.ok('POST', '/api/stop/clear')
    expect(stopAt(userId)).toBeNull()
  })

  it('an account with no passkey yet is told that resuming needs one, and that its first passkey resumes QED at once', async () => {
    const a = client()
    const { userId } = await a.ok('POST', '/api/auth/signup', { handle: 'resume-nopasskey', password: PW, displayName: 'No Passkey' })
    await a.ok('POST', '/api/stop', {})
    const r = await refusal(a)
    expect([r.status, r.code]).toEqual([401, 'stepup_required'])
    expect(r.message).toBe('QED is still paused. Resuming needs a passkey, and this account has none yet. Add one under Security and recovery: your first passkey resumes QED at once.')
    expect(r.fields).toEqual({ resumeWay: 'add-passkey' })
    // its first passkey has no cool-off, and resumes QED at once
    const key = authenticatorFor(PORT)
    const add = await a.ok('POST', '/api/security/passkeys/begin')
    await a.ok('POST', '/api/security/passkeys/finish', { challengeId: add.challengeId, response: key.create(add.options) })
    await stepUp(a.ok, key)
    await a.ok('POST', '/api/stop/clear')
    expect(stopAt(userId)).toBeNull()
  })

  // last in this file: it gives the shared store books from before the register (no test above writes a register step)
  it('a store whose register cut-over was never recorded (O-26, the review build of 14 Dec) still pauses and resumes: neither writes a register step', async () => {
    const older = 'usr_older_books', t = Date.now()
    db().run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', older, 'older-books', 'Older Books', 'x', t)
    for (const [code, kind] of [['bank', 'asset'], ['eq:opening', 'equity']] as const) ensureAccount(db(), older, code, kind, 'INR', code)
    post(db(), { userId: older, ts: t, kind: 'opening', ref: 'opening', memo: 'Opening', lines: [{ account: 'bank', amount: 500_000n }, { account: 'eq:opening', amount: -500_000n }] })
    expect(cutoverRecorded(db())).toBe(false)
    const a = client(), key = authenticatorFor(PORT)
    const { userId } = await signUp(a.ok, key, 'resume-cutover', 'Cut-over Store')
    // a register write is refused on this store (what the owner saw on household setup)
    expect((await a.call('POST', '/api/household', exampleSetup('INR'))).json.error?.code).toBe('register_refused')
    await a.ok('POST', '/api/stop', {})
    expect(stopAt(userId)).not.toBeNull()
    await a.ok('POST', '/api/stop/clear')
    expect(stopAt(userId)).toBeNull()
    expect(cutoverRecorded(db())).toBe(false)
  })
})
