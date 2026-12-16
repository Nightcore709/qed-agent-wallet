/**
 * R17 MODE lane, ADR-1 decision 2 and amendment A6: money that enters from nowhere. In paper the two routes behave as before, except that money
 * in by hand takes an optional Idempotency-Key (the same key twice books once). In sandbox (and live) money is never typed: money in answers 409
 * and a household is set up with zero balances. GET /api/session carries the mode and its words.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startApi } from './api.ts'
import { loadConfig, openDb } from './core.ts'
import { modeWords } from './mode.ts'
import { authenticatorFor, signIn } from '../scripts/lib/passkey-client.ts'
import { emptySetup, exampleSetup } from './household.ts' // R17 G-SETUP: set-up takes every field

type J = Record<string, any>
const PW = 'a long enough pass phrase for this test'
function clientFor(port: number) {
  let cookie = '', csrf = ''
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': csrf } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]!
    const json = (await res.json().catch(() => ({}))) as J
    if (typeof json.csrf === 'string') csrf = json.csrf
    return { status: res.status, json }
  }
  return { call, ok: async (m: string, p: string, b?: unknown) => { const r = await call(m, p, b); if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status} ${JSON.stringify(r.json)}`); return r.json } }
}
async function signedIn(port: number, handle: string) {
  const first = clientFor(port), key = authenticatorFor(port)
  await first.ok('POST', '/api/auth/signup', { handle, password: PW, displayName: handle })
  const b = await first.ok('POST', '/api/security/passkeys/begin')
  await first.ok('POST', '/api/security/passkeys/finish', { challengeId: b.challengeId, response: key.create(b.options) })
  const pk = clientFor(port); await signIn(pk.ok, key)
  return pk
}
const topups = (dbPath: string): number => { const db = openDb(dbPath); try { return db.get<{ n: number }>("SELECT COUNT(*) n FROM entries WHERE kind = 'paper-topup'")!.n } finally { db.close() } }
const bankOf = async (pk: ReturnType<typeof clientFor>): Promise<string> => (await pk.ok('GET', '/api/money')).balances[0].text

describe('paper: the two routes are as before, and money in takes an idempotency key', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-mode-paper-'))
  const PORT = 20000 + Math.floor(Math.random() * 20000), DB = join(dir, 'qed.db')
  let api: ReturnType<typeof startApi>
  beforeAll(() => { api = startApi(loadConfig({ QED_DB: DB, QED_API_PORT: String(PORT) })) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })

  it('says the mode and its words, signed out and signed in', async () => {
    const anon = clientFor(PORT)
    expect(await anon.ok('GET', '/api/session')).toMatchObject({ authenticated: false, moneyMode: 'paper', moneyModeWords: 'Paper money' })
    const pk = await signedIn(PORT, 'mode-session')
    expect(await pk.ok('GET', '/api/session')).toMatchObject({ authenticated: true, moneyMode: 'paper', moneyModeWords: 'Paper money' })
  })

  it('typed opening balances are booked as before; money in without a key books every time', async () => {
    const pk = await signedIn(PORT, 'mode-paper')
    await pk.ok('POST', '/api/household', exampleSetup('INR', { opening: { bank: 5_000_000 }, profile: {} }))
    const before = topups(DB)
    for (let i = 0; i < 2; i++) expect((await pk.call('POST', '/api/money-in', { amount: 100_000 })).status).toBe(200)
    expect(topups(DB)).toBe(before + 2)
  })

  it('the same Idempotency-Key twice books once and returns the first result; another key books again', async () => {
    const pk = await signedIn(PORT, 'mode-idem')
    await pk.ok('POST', '/api/household', exampleSetup())
    const before = topups(DB), bank0 = await bankOf(pk)
    const a = await pk.call('POST', '/api/money-in', { amount: 100_000 }, { 'idempotency-key': 'try-1' })
    const bank1 = await bankOf(pk)
    const again = await pk.call('POST', '/api/money-in', { amount: 100_000 }, { 'idempotency-key': 'try-1' })
    expect([a.status, again.status]).toEqual([200, 200])
    expect(again.json).toEqual(a.json)
    expect(topups(DB)).toBe(before + 1)
    // the same key with another amount, kind or memo is refused (422), books nothing, and is audited once each time
    const audits = () => { const db = openDb(DB); try { return db.get<{ n: number }>("SELECT COUNT(*) n FROM audit WHERE action = 'money-in.key-mismatch'")!.n } finally { db.close() } }
    const a0 = audits()
    for (const body of [{ amount: 777_000 }, { amount: 100_000, kind: 'earned' }, { amount: 100_000, memo: 'another memo' }]) {
      const different = await pk.call('POST', '/api/money-in', body, { 'idempotency-key': 'try-1' })
      expect(different.status, JSON.stringify(body)).toBe(422)
      expect(JSON.stringify(different.json)).toMatch(/already used for a different request/)
    }
    expect(audits()).toBe(a0 + 3)
    expect(topups(DB)).toBe(before + 1)
    expect(await bankOf(pk)).toBe(bank1); expect(bank1).not.toBe(bank0)
    const other = await pk.call('POST', '/api/money-in', { amount: 100_000 }, { 'idempotency-key': 'try-2' })
    expect(other.json.entryId).not.toBe(a.json.entryId)
    // two requests at once with one key book once
    const [r1, r2] = await Promise.all([pk.call('POST', '/api/money-in', { amount: 5_000 }, { 'idempotency-key': 'race' }), pk.call('POST', '/api/money-in', { amount: 5_000 }, { 'idempotency-key': 'race' })])
    expect([r1.status, r2.status]).toEqual([200, 200]); expect(r1.json.entryId).toBe(r2.json.entryId)
    expect(topups(DB)).toBe(before + 3)
  })

  it('the audit trail records the first money in only, and a key is per household', async () => {
    const one = await signedIn(PORT, 'mode-key-a'), two = await signedIn(PORT, 'mode-key-b')
    await one.ok('POST', '/api/household', exampleSetup()); await two.ok('POST', '/api/household', exampleSetup())
    const before = topups(DB)
    const x = await one.call('POST', '/api/money-in', { amount: 100_000 }, { 'idempotency-key': 'shared' })
    const y = await two.call('POST', '/api/money-in', { amount: 100_000 }, { 'idempotency-key': 'shared' })
    await one.call('POST', '/api/money-in', { amount: 100_000 }, { 'idempotency-key': 'shared' })
    expect(x.json.entryId).not.toBe(y.json.entryId)
    expect(topups(DB)).toBe(before + 2)
    const db = openDb(DB)
    try { expect(db.get<{ n: number }>("SELECT COUNT(*) n FROM audit WHERE action = 'money-in.topup' AND subject = ?", x.json.entryId)!.n).toBe(1) } finally { db.close() }
  })

  it('a key that is not a plain token is refused before anything is booked', async () => {
    const pk = await signedIn(PORT, 'mode-badkey')
    await pk.ok('POST', '/api/household', exampleSetup())
    const before = topups(DB)
    for (const k of ['x'.repeat(129), 'has space', 'semi;colon', '']) {
      const r = await pk.call('POST', '/api/money-in', { amount: 100_000 }, { 'idempotency-key': k })
      if (k === '') expect(r.status).toBe(200) // an empty header is no key
      else expect(r.status, k).toBe(400)
    }
    expect(topups(DB)).toBe(before + 1)
  })
})

describe('sandbox: money is never typed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-mode-sandbox-'))
  const PORT = 20000 + Math.floor(Math.random() * 20000), DB = join(dir, 'qed.db')
  let api: ReturnType<typeof startApi>
  beforeAll(() => { api = startApi(loadConfig({ QED_DB: DB, QED_API_PORT: String(PORT), QED_MONEY_MODE: 'sandbox' })) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })

  it('declares the sandbox mode it was given, not the environment\'s', () => {
    const db = openDb(DB)
    try { expect(JSON.parse(db.get<{ value: string }>("SELECT value FROM meta WHERE key = 'deployment.api'")!.value)).toMatchObject({ moneyMode: 'sandbox' }) } finally { db.close() }
  })
  it('says the mode and its words', async () => {
    expect(await clientFor(PORT).ok('GET', '/api/session')).toMatchObject({ moneyMode: 'sandbox', moneyModeWords: 'Test money' })
  })
  it('refuses a body that carries opening balances, books nothing, and leaves the household unset-up', async () => {
    const pk = await signedIn(PORT, 'sandbox-typed')
    for (const opening of [{ bank: 5_000_000 }, { card: 1 }, { bank: 0, fd: 100 }]) {
      const r = await pk.call('POST', '/api/household', { opening, profile: {} })
      expect(r.status, JSON.stringify(opening)).toBe(400)
      expect(JSON.stringify(r.json)).toMatch(/not typed|linked account or a pay-in/)
    }
    expect((await pk.ok('GET', '/api/session')).setup).toBe(false)
  })
  it('sets a household up with zero balances and no income; takes the profile\'s other figures; refuses an income', async () => {
    const pk = await signedIn(PORT, 'sandbox-zero')
    const refusedIncome = await pk.call('POST', '/api/household', emptySetup('INR', { income: 18_000_000 }))
    expect(refusedIncome.status).toBe(400)
    const r = await pk.ok('POST', '/api/household', emptySetup('INR', { spending: 5_000_000 }))
    expect(r.profile).toMatchObject({ setup: true, income: 0, personalLoanEmi: 0, homeLoanEmi: 0, spending: 5_000_000 })
    const db = openDb(DB)
    try {
      expect(db.get<{ n: number }>("SELECT COUNT(*) n FROM entries WHERE kind = 'opening'")!.n).toBe(0)
      expect(db.all<{ t: string }>("SELECT b.amount_text t FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.code = 'bank'").every((x) => x.t === '0')).toBe(true)
    } finally { db.close() }
    expect(await pk.ok('POST', '/api/household', { opening: {}, profile: {} }).catch((e: Error) => e.message)).toMatch(/already set up/)
  })
  it('money in by hand answers 409 with a plain sentence, with or without a key, and books nothing', async () => {
    const pk = await signedIn(PORT, 'sandbox-in')
    await pk.ok('POST', '/api/household', emptySetup())
    for (const h of [{}, { 'idempotency-key': 'k1' }] as Record<string, string>[]) {
      const r = await pk.call('POST', '/api/money-in', { amount: 100_000 }, h)
      expect(r.status).toBe(409)
      expect(r.json.error?.message ?? r.json.message ?? JSON.stringify(r.json)).toContain('In this mode money arrives only from a linked account or a pay-in')
    }
    expect(topups(DB)).toBe(0)
  })
})

describe('the example household defaults', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-mode-defaults-'))
  const P1 = 20000 + Math.floor(Math.random() * 20000), P2 = P1 + 1
  let a: ReturnType<typeof startApi>, b: ReturnType<typeof startApi>
  beforeAll(() => {
    a = startApi(loadConfig({ QED_DB: join(dir, 'a.db'), QED_API_PORT: String(P1) }))
    b = startApi({ ...loadConfig({ QED_DB: join(dir, 'b.db'), QED_API_PORT: String(P2) }), moneyMode: 'sandbox' })
  })
  afterAll(() => { a.close(); b.close(); rmSync(dir, { recursive: true, force: true }) })
  it('paper offers the example figures as before; sandbox offers zeros, here and in the session', async () => {
    const paper = await signedIn(P1, 'defaults-paper'), sand = await signedIn(P2, 'defaults-sand')
    expect((await paper.ok('GET', '/api/household/defaults')).opening.bank).toBeGreaterThan(0)
    const d = await sand.ok('GET', '/api/household/defaults')
    expect(d.opening).toEqual({ bank: 0, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 })
    expect((await sand.ok('GET', '/api/session')).defaults.opening).toEqual(d.opening)
    expect((await paper.ok('GET', '/api/session')).defaults.opening.bank).toBeGreaterThan(0)
  })
})

describe('live: no words, and no API in this build', () => {
  it('the mode has no words in live, and an API started in live is refused by the preflight', () => {
    expect(modeWords('live')).toBeNull()
    expect(() => startApi({ ...loadConfig({ QED_DB: ':memory:', QED_API_PORT: '1' }), moneyMode: 'live' })).toThrow(/requirements are not met/)
  })
})

describe('the idempotency fingerprint names the acting member (M4)', () => {
  it('the same key from another member of the workspace is refused and audited; the same member repeating is not', async () => {
    const { makeKit } = await import('./testkit.ts')
    const { recordMoneyIn } = await import('./owner.ts')
    const k = makeKit()
    const first = recordMoneyIn(k.ctx, k.userId, { amount: 1000 }, 'm1', 'paper', 'person_a')
    expect(recordMoneyIn(k.ctx, k.userId, { amount: 1000 }, 'm1', 'paper', 'person_a')).toEqual(first)
    expect(() => recordMoneyIn(k.ctx, k.userId, { amount: 1000 }, 'm1', 'paper', 'person_b')).toThrow(/different request/)
    expect(k.db.get<{ n: number }>("SELECT COUNT(*) n FROM audit WHERE action = 'money-in.key-mismatch'")!.n).toBe(1)
    expect(k.db.get<{ n: number }>("SELECT COUNT(*) n FROM entries WHERE kind = 'paper-topup'")!.n).toBe(1)
  })
})
