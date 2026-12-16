/**
 * R17 G-SETUP (the owner, 14 Dec 2026), at the API.
 *  1. Set-up takes no default: POST /api/household refuses a request that leaves any field the form asks for empty (absent, null or
 *     blank), naming each one in the form's own words (shared/setup-fields.ts), and opens nothing. Zero, typed, is an answer.
 *  2. The household's home time zone is the device's, sent at set-up. After set-up the household may change it (Safeguards), but a
 *     zone moves the days and months the limits it signed are counted on, so a change needs a fresh passkey confirmation and waits
 *     out the protection delay like any loosening (server/loosening.ts), taking effect at a midnight of the zone in force, so that
 *     the day in force is never cut short. A name that is not an IANA zone is refused.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startApi } from './api.ts'
import { loadConfig } from './core.ts'
import { emptySetup, exampleSetup, getProfile, zoneOf } from './household.ts'
import { applyDueChanges, PROTECTION_DELAY_MS } from './passkeys.ts'
import { authenticatorFor, signIn, stepUp } from '../scripts/lib/passkey-client.ts'
import { SETUP_MISSING, setupFields, setupMissingErrors, setupMissingMessage } from '../shared/setup-fields.ts'
import { zonedParts } from '../shared/zone.ts'

type J = Record<string, any>
const PW = 'a long enough pass phrase for this test'

function harness(mode?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'qed-setup-required-'))
  const PORT = 20000 + Math.floor(Math.random() * 20000)
  let api!: ReturnType<typeof startApi>
  beforeAll(() => { api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT), ...(mode ? { QED_MONEY_MODE: mode } : {}) })) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })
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
  /** An account opened with a password that then added a passkey; `pk` is signed in with the passkey, `pw` with the password. */
  async function account(handle: string) {
    const first = client(), key = authenticatorFor(PORT)
    const made = await first.ok('POST', '/api/auth/signup', { handle, password: PW, displayName: handle })
    const b = await first.ok('POST', '/api/security/passkeys/begin')
    await first.ok('POST', '/api/security/passkeys/finish', { challengeId: b.challengeId, response: key.create(b.options) })
    const pk = client(); await signIn(pk.ok, key)
    const pw = client(); await pw.ok('POST', '/api/auth/login', { handle, password: PW })
    return { userId: String(made.userId), key, pk, pw }
  }
  return { get api() { return api }, account }
}

describe('R17 G-SETUP: set-up takes every field, typed (paper money)', () => {
  const h = harness()

  it('refuses a set-up that gives no field, naming each one in the form\'s words, and opens nothing', async () => {
    const { pk, userId } = await h.account('setup-none')
    const r = await pk.call('POST', '/api/household', {})
    const all = setupFields(false)
    expect([r.status, r.json.error?.message]).toEqual([400, setupMissingMessage(all)])
    expect(r.json.error?.fields).toEqual(setupMissingErrors(all))
    expect(getProfile(h.api.ctx.db, userId).setup).toBe(false)
    expect(h.api.ctx.db.get<{ n: number }>('SELECT COUNT(*) n FROM entries WHERE user_id = ?', userId)!.n).toBe(0)
  })

  it('an empty or null field is a missing one, said beside it and in the message; zero, typed, is an answer', async () => {
    const { pk, userId } = await h.account('setup-zero')
    const body = exampleSetup('INR')
    const blank = await pk.call('POST', '/api/household', { opening: { ...body.opening, fd: '' }, profile: { ...body.profile, homeLoanEmi: null, homeCurrency: ' ' } })
    expect([blank.status, blank.json.error?.fields]).toEqual([400, { homeCurrency: SETUP_MISSING.homeCurrency, fd: SETUP_MISSING.fd, homeLoanEmi: SETUP_MISSING.homeLoanEmi }])
    expect(blank.json.error?.message).toBe('Fill in 3 more fields to open the household: home currency, fixed deposit, home loan instalment.')
    expect(getProfile(h.api.ctx.db, userId).setup).toBe(false)
    const zeros = { opening: { bank: 0, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, profile: { income: 0, spending: 0, line: 0, personalLoanEmi: 0, homeLoanEmi: 0, homeCurrency: 'INR' } }
    const opened = await pk.ok('POST', '/api/household', zeros)
    expect(opened.profile).toMatchObject({ setup: true, income: 0, spending: 0, line: 0, personalLoanEmi: 0, homeLoanEmi: 0 })
    expect(h.api.ctx.db.get<{ n: number }>('SELECT COUNT(*) n FROM entries WHERE user_id = ?', userId)!.n).toBe(0)
  })

  it('one field missing is named alone', async () => {
    const { pk } = await h.account('setup-one')
    const body = exampleSetup('INR')
    const { line: _line, ...rest } = body.profile
    const r = await pk.call('POST', '/api/household', { opening: body.opening, profile: rest })
    expect([r.status, r.json.error?.message, r.json.error?.fields]).toEqual([400, 'Fill in one more field to open the household: floor.', { line: SETUP_MISSING.line }])
  })

  it('the figures typed are the ones kept: none is taken from the example', async () => {
    const { pk } = await h.account('setup-own')
    const own = exampleSetup('INR', { opening: { bank: 12_345_600, card: 0 }, profile: { income: 9_000_000, line: 1_000_000 } })
    const opened = await pk.ok('POST', '/api/household', own)
    expect(opened.profile).toMatchObject({ income: 9_000_000, line: 1_000_000 })
    expect((await pk.ok('GET', '/api/session')).profile).toMatchObject({ income: 9_000_000, line: 1_000_000 })
  })

  it('the device\'s zone is recorded at set-up; a name that is not a zone is refused in plain words', async () => {
    const { pk, userId } = await h.account('setup-zone')
    const bad = await pk.call('POST', '/api/household', exampleSetup('INR', { profile: { timeZone: 'Mars/Olympus' } }))
    expect([bad.status, bad.json.error?.fields?.timeZone]).toEqual([400, 'Choose a time zone by its name, such as Asia/Kolkata or Europe/London.'])
    await pk.ok('POST', '/api/household', exampleSetup('INR', { profile: { timeZone: 'Europe/London' } }))
    expect(zoneOf(getProfile(h.api.ctx.db, userId))).toBe('Europe/London')
  })

  it('the home zone changes only with a fresh passkey confirmation, after the protection delay, at a midnight of the zone in force', async () => {
    const { key, pk, pw, userId } = await h.account('zone-change')
    await pk.ok('POST', '/api/household', exampleSetup('INR', { profile: { timeZone: 'Asia/Kolkata' } }))
    // a password session cannot change it, nor can a passkey session without a fresh confirmation
    const byPassword = await pw.call('PATCH', '/api/profile', { timeZone: 'Europe/London' })
    expect([byPassword.status, byPassword.json.error?.code]).toEqual([401, 'stepup_required'])
    expect(byPassword.json.error?.message).toBe('Changing your home time zone moves the days and months your limits are counted in. Confirm with your passkey to make the change.')
    // a name that is not a zone is refused, with the field named
    await stepUp(pk.ok, key)
    const bad = await pk.call('PATCH', '/api/profile', { timeZone: 'Nowhere/Atall' })
    expect([bad.status, bad.json.error?.fields?.timeZone]).toEqual([400, 'Choose a time zone by its name, such as Asia/Kolkata or Europe/London.'])
    // with the passkey: nothing changes at once; the change waits, and starts at India's midnight after the delay
    const asked = await pk.ok('PATCH', '/api/profile', { timeZone: 'Europe/London' })
    expect(zoneOf(getProfile(h.api.ctx.db, userId))).toBe('Asia/Kolkata')
    expect(asked).toMatchObject({ deferred: true, waiting: { after: { timeZone: 'Europe/London' }, before: { timeZone: 'Asia/Kolkata' } } })
    const w = asked.waiting as { requestedAt: number; effectiveAt: number }
    expect(w.effectiveAt - w.requestedAt).toBeGreaterThanOrEqual(PROTECTION_DELAY_MS)
    expect(w.effectiveAt - w.requestedAt).toBeLessThan(PROTECTION_DELAY_MS + 86_400_000)
    expect(zonedParts(w.effectiveAt, 'Asia/Kolkata').hm).toBe('00:00')
    // not before it is due; then it applies by itself
    applyDueChanges(h.api.ctx.db, w.effectiveAt - 1)
    expect(zoneOf(getProfile(h.api.ctx.db, userId))).toBe('Asia/Kolkata')
    applyDueChanges(h.api.ctx.db, w.effectiveAt)
    expect(zoneOf(getProfile(h.api.ctx.db, userId))).toBe('Europe/London')
  })

  it('a household made without a stored zone (India\'s, by default) may change it too; asking for the zone in force changes nothing', async () => {
    const { key, pk, userId } = await h.account('zone-old')
    await pk.ok('POST', '/api/household', exampleSetup('INR'))
    expect(getProfile(h.api.ctx.db, userId).timeZone).toBeUndefined()
    await stepUp(pk.ok, key)
    const same = await pk.ok('PATCH', '/api/profile', { timeZone: 'Asia/Kolkata' })
    expect(same).toMatchObject({ deferred: false, waiting: null })
    const asked = await pk.ok('PATCH', '/api/profile', { timeZone: 'America/New_York' })
    expect(asked).toMatchObject({ deferred: true, waiting: { after: { timeZone: 'America/New_York' } } })
  })
})

describe('R17 G-SETUP (walk fault W-22): a household figure sent empty after set-up is refused in set-up\'s words, never read as 0', () => {
  const h = harness()

  it('PATCH /api/profile with an empty or null figure changes nothing and names each one', async () => {
    const { pk, userId } = await h.account('figures-empty')
    await pk.ok('POST', '/api/household', exampleSetup('INR'))
    const before = getProfile(h.api.ctx.db, userId)
    const one = await pk.call('PATCH', '/api/profile', { income: null, spending: before.spending })
    expect([one.status, one.json.error?.message, one.json.error?.fields]).toEqual([400, 'Fill in the empty field to save these figures.', { income: SETUP_MISSING.income }])
    const two = await pk.call('PATCH', '/api/profile', { income: '', homeLoanEmi: ' ' })
    expect([two.status, two.json.error?.message, two.json.error?.fields]).toEqual([400, 'Fill in the 2 empty fields to save these figures.', { income: SETUP_MISSING.income, homeLoanEmi: SETUP_MISSING.homeLoanEmi }])
    expect(getProfile(h.api.ctx.db, userId)).toMatchObject({ income: before.income, homeLoanEmi: before.homeLoanEmi })
    // zero, typed, is still an answer (a lower salary lowers what must stay in the bank, so it waits: tested in loosening.test.ts)
    expect((await pk.call('PATCH', '/api/profile', { spending: 0 })).status).toBe(200)
  })
})

describe('R17 G-SETUP: where the household opens empty (test money), the currency, the spending and the floor are asked', () => {
  const h = harness('sandbox')

  it('refuses a set-up without them, in the same words, and opens with them', async () => {
    const { pk, userId } = await h.account('setup-empty-mode')
    const r = await pk.call('POST', '/api/household', {})
    expect([r.status, r.json.error?.message, r.json.error?.fields]).toEqual([400, setupMissingMessage(setupFields(true)), setupMissingErrors(setupFields(true))])
    expect(getProfile(h.api.ctx.db, userId).setup).toBe(false)
    const opened = await pk.ok('POST', '/api/household', emptySetup('INR', { spending: 0, line: 0 }))
    expect(opened.profile).toMatchObject({ setup: true, spending: 0, line: 0, income: 0 })
  })
})
