/**
 * The Setu Account Aggregator adapter behind the Bank link and Statement ports: conformance against its simulator (loopback only; no account, no real key).
 * A consent is created and read, never a bank balance guessed: balances and statements come from a data session that may not be ready (a failed read), and
 * amounts arrive as exact text.
 */
import { createHmac } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { makeKit } from '../testkit.ts'
import { toRequestJson } from '../outbox.ts'
import { dbFetchMeter } from '../fetch-meter.ts'
import { idempotencyKey } from '../ports/common.ts'
import type { BankLinkPort } from '../ports/bank-link.ts'
import type { StatementPort } from '../ports/statement.ts'
import type { SimHost } from '../../sim/host.ts'
import { INSTANCE, SCHEME, SECRET, type SetuSim, type SimAcct, type SimTx } from '../../sim/setu-aa/index.ts'
import { adapter, decimalMinor, proveCredential, resetSetuSessions, SESSION_WAIT, SETU_FETCHES_PER_DAY, signJwt } from './setu-aa/index.ts'
import { fiatAmount, setFetchMeter } from './banking-support.ts'
import { outboundLog } from './outbound.ts'
import { FlavourRefused, selectFlavour } from './select.ts'
import { against, simHostWithAll } from './test-support.ts'
import { PAYER, PAYER_REF, party } from './test-party.ts'

let host: SimHost
let sim: SetuSim
let clock = Date.UTC(2026, 11, 10, 6, 0, 0)
beforeAll(async () => { host = await simHostWithAll(); sim = host.provider<SetuSim>('setu-aa'); sim.now = () => clock })
afterAll(async () => { await host.close() })
let kit = makeKit({ user: false })
beforeEach(() => { kit = makeKit({ user: false }); setFetchMeter(dbFetchMeter(kit.db)); resetSetuSessions(); host.reset(); outboundLog.length = 0; clock = Date.UTC(2026, 11, 10, 6, 0, 0) })

const PHONE = '9123456780'
const inst = () => against(host, 'setu-aa', { now: () => clock, settings: { pollMs: '1' } })
const link = (): BankLinkPort => inst().ports['bank-link'] as BankLinkPort
const stmt = (): StatementPort => inst().ports.statement as StatementPort
const req = (o: object = {}) => ({ personRef: PAYER, scopes: ['accounts', 'balances', 'transactions'] as const, dataFrom: '2026-11-10', fetchesPerMonth: 6, dataLifeMonths: 1, validUntil: clock + 90 * 86_400_000, returnUrl: 'https://example.invalid/back', idempotencyKey: idempotencyKey('lnk:abcdefgh-0000001'), ...o })
const tx = (n: number, at: string, type: 'CREDIT' | 'DEBIT', amount: string, bal: string): SimTx => ({ amount, currentBalance: bal, type, txnId: `TX${n}`, reference: `R${n}`, narration: `UPI/${type}/${n}`, transactionTimestamp: at, valueDate: at })
const acct = (o: Partial<SimAcct> = {}): SimAcct => ({ linkRefNumber: 'b2329f47-0a6f-4131-adb5-9ef7b4c1ca6a', maskedAccNumber: 'XXXXXX4373', fipId: 'setu-fip', currency: 'INR', transactions: [
  tx(1, '2026-12-08T10:00:00+00:00', 'CREDIT', '50000.00', '50000.00'), tx(2, '2026-12-09T10:00:00+00:00', 'DEBIT', '1234.56', '48765.44'),
  tx(3, '2026-12-09T20:00:00+00:00', 'DEBIT', '100.00', '48665.44'), tx(4, '2026-12-10T01:00:00+00:00', 'CREDIT', '0.05', '48665.49')], ...o })
const linked = async (): Promise<{ id: string; ref: string }> => {
  sim.accounts.push(acct())
  const c = await link().createConsent(req()); sim.approve(c.consentId)
  return { id: c.consentId, ref: (await link().listAccounts(c.consentId))[0]!.accountRef }
}

describe('Setu: consent', () => {
  it('creates a consent addressed by mobile number, which is pending until the person approves on Setu\'s screens, then active', async () => {
    const c = await link().createConsent(req())
    expect(c.consentId).toMatch(/^[0-9a-f-]{36}$/); expect(c.redirectUrl).toMatch(/^https:\/\/fiu-sandbox\.setu\.co\/v2\/consents\/webview\//)
    expect(sim.consents[0]!.detail).toMatchObject({ vua: PHONE })
    expect(await link().getConsent(c.consentId)).toEqual({ consentId: c.consentId, state: 'pending' })
    sim.approve(c.consentId); expect((await link().getConsent(c.consentId)).state).toBe('active')
    const c2 = await link().createConsent(req({ idempotencyKey: idempotencyKey('lnk:abcdefgh-0000002') })); sim.reject(c2.consentId)
    expect((await link().getConsent(c2.consentId)).state).toBe('rejected')
  })
  it('a status the table does not name (PAUSED, or the loose "APPROVED") is unknown, never a guess; a bad id is refused with nothing sent', async () => {
    const c = await link().createConsent(req()); sim.consents[0]!.status = 'PAUSED'
    expect((await link().getConsent(c.consentId)).state).toBe('unknown'); sim.consents[0]!.status = 'APPROVED'; expect((await link().getConsent(c.consentId)).state).toBe('unknown')
    const before = host.seen['setu-aa']; await expect(link().getConsent('not-an-id')).rejects.toMatchObject({ kind: 'refused' }); expect(host.seen['setu-aa']).toBe(before)
  })
  it('refuses a consent with no mobile number, and a bad one, before any byte leaves', async () => {
    await expect(link().createConsent(req({ personRef: party('') }))).rejects.toMatchObject({ kind: 'refused' })
    await expect(link().createConsent(req({ personRef: party('A', '', { phone: '12345' }) }))).rejects.toMatchObject({ kind: 'refused' })
    expect(host.seen['setu-aa'] ?? 0).toBe(0)
  })
  it('revokes an active consent; a consent not yet approved or already revoked is a documented refusal (final)', async () => {
    const c = await link().createConsent(req())
    await expect(link().revokeConsent({ consentId: c.consentId, idempotencyKey: idempotencyKey('rev:abcdefgh-0000001') })).rejects.toMatchObject({ kind: 'refused', detail: { status: 400 } })
    sim.approve(c.consentId)
    expect(await link().revokeConsent({ consentId: c.consentId, idempotencyKey: idempotencyKey('rev:abcdefgh-0000002') })).toEqual({ consentId: c.consentId, state: 'revoked' })
    await expect(link().revokeConsent({ consentId: c.consentId, idempotencyKey: idempotencyKey('rev:abcdefgh-0000003') })).rejects.toMatchObject({ kind: 'refused' })
  })
  it('lists the linked accounts masked, in rupees, under the consent, and reads a balance from a data session', async () => {
    const { id, ref } = await linked()
    expect(await link().listAccounts(id)).toEqual([{ accountRef: `${id}/b2329f47-0a6f-4131-adb5-9ef7b4c1ca6a`, institution: 'setu-fip', maskedNumber: 'XXXXXX4373', currency: 'INR' }])
    const b = await link().balance(id, ref)
    expect(b.available).toEqual(fiatAmount('INR', 4_866_549)); expect(b.asOf).toBe(Date.parse('2026-12-10T01:00:00+00:00'))
    await expect(link().balance(id, 'other/xyz')).rejects.toMatchObject({ kind: 'refused' })
  })
  it('a data session that is not ready is a failed read (in doubt, asked again later), never a balance of zero', async () => {
    const { id, ref } = await linked(); sim.readyAfter = 1000
    await expect(link().balance(id, ref)).rejects.toMatchObject({ kind: 'in-doubt', message: SESSION_WAIT })
  })
  it('a cut connection, a 5xx and a wrong credential: in doubt, in doubt, final', async () => {
    host.fault('setu-aa', { kind: 'drop-after' }); await expect(link().createConsent(req())).rejects.toMatchObject({ kind: 'in-doubt' })
    host.fault('setu-aa', { kind: 'status', status: 500 }); await expect(link().createConsent(req())).rejects.toMatchObject({ kind: 'in-doubt' })
    host.fault('setu-aa', { kind: 'status', status: 429 }); await expect(link().createConsent(req())).rejects.toMatchObject({ kind: 'in-doubt' })
    const bad = against(host, 'setu-aa', { secret: `${SCHEME}:wrong-secret-000000001:${INSTANCE}`, now: () => clock })
    await expect((bad.ports['bank-link'] as BankLinkPort).createConsent(req())).rejects.toMatchObject({ kind: 'refused', detail: { status: 401 } })
  })
})

describe('Setu: S1 the consent asks for no more than was asked', () => {
  it('honours the scopes: the consent types Setu\'s product would request must all be within what was asked for, else the consent is refused and no address is returned', async () => {
    const c = await link().createConsent(req()); expect(c.redirectUrl).toBeTruthy()
    sim.consentTypes = ['TRANSACTIONS', 'PROFILE', 'SUMMARY']
    await expect(link().createConsent(req({ scopes: ['balances'] }))).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/more than was asked/) })
    sim.consentTypes = ['SUMMARY']; expect((await link().createConsent(req({ scopes: ['balances'] }))).redirectUrl).toBeTruthy()
  })
  it('asks only for the history needed: the range starts at the date given (not a blanket twelve months) and ends when the consent does; a start in the future, after the end, or over two years back is refused', async () => {
    await link().createConsent(req({ dataFrom: '2026-11-10' }))
    const dr = (sim.consents.at(-1)!.detail as { dataRange: { from: string; to: string } }).dataRange
    expect(dr.from).toBe('2026-11-10T00:00:00.000Z'); expect(dr.to).toBe(new Date(clock + 90 * 86_400_000).toISOString())
    const before = host.seen['setu-aa'] ?? 0
    for (const o of [{ dataFrom: '2026-12-11' }, { dataFrom: '2024-12-09' }, { dataFrom: 'last year' }]) await expect(link().createConsent(req(o))).rejects.toMatchObject({ kind: 'refused' })
    expect(host.seen['setu-aa'] ?? 0).toBe(before)
  })
  it('S1\u2032 a real consent can succeed: the length is rounded DOWN to whole 30-day months, never up (45 days asks for 1 month, 89 for 2), so the consent never outlasts validUntil; under one month, or over sixty, is refused; an expired or past validUntil is refused', async () => {
    const day = 86_400_000
    for (const [d, months] of [[45, 1], [60, 2], [89, 2], [90, 3], [30, 1]] as const) {
      await link().createConsent(req({ validUntil: clock + d * day }))
      const c = sim.consents.at(-1)!.detail as { consentExpiry: string }
      expect(Date.parse(c.consentExpiry)).toBe(clock + months * 30 * day); expect(Date.parse(c.consentExpiry)).toBeLessThanOrEqual(clock + d * day)
    }
    const before = host.seen['setu-aa'] ?? 0
    for (const d of [1, 29]) await expect(link().createConsent(req({ validUntil: clock + d * day }))).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/whole/) })
    await expect(link().createConsent(req({ validUntil: clock + 1900 * day }))).rejects.toMatchObject({ kind: 'refused' })
    for (const t of [clock, clock - 1, clock - 90 * day]) await expect(link().createConsent(req({ validUntil: t }))).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/past|expired/) })
    expect(host.seen['setu-aa'] ?? 0).toBe(before)
  })
  it('S1 residual: the data life and the fetch frequency of the consent are compared with what was asked (fetchesPerMonth, dataLifeMonths), not only its types; a wider or a missing one is refused and no address is returned', async () => {
    expect((await link().createConsent(req())).redirectUrl).toBeTruthy()   // the simulator\'s default: 3 a month, a life of 1 month
    sim.frequency = { value: 1, unit: 'DAY' }; await expect(link().createConsent(req())).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/frequency/) })
    sim.frequency = { value: 7, unit: 'MONTH' }; await expect(link().createConsent(req())).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/frequency/) })
    sim.frequency = { value: 6, unit: 'MONTH' }; expect((await link().createConsent(req())).redirectUrl).toBeTruthy()
    sim.frequency = { value: 3, unit: 'MONTH' }
    sim.dataLife = { value: 1, unit: 'YEAR' }; await expect(link().createConsent(req())).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/data life/) })
    sim.dataLife = { value: 0, unit: 'INF' }; await expect(link().createConsent(req())).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/data life/) })
    sim.dataLife = null; await expect(link().createConsent(req())).rejects.toMatchObject({ kind: 'refused' })
    sim.dataLife = { value: 1, unit: 'MONTH' }; sim.frequency = null; await expect(link().createConsent(req())).rejects.toMatchObject({ kind: 'refused' })
    sim.frequency = { value: 3, unit: 'MONTH' }
    await expect(link().createConsent(req({ fetchesPerMonth: 0 }))).rejects.toMatchObject({ kind: 'refused' })
  })
  it('completeConsent (the port\'s new method) reads the consent after the person has acted on Setu\'s screens: pending until then, active after, rejected if declined', async () => {
    const c = await link().createConsent(req())
    const k = (n: string) => idempotencyKey(`cmp:abcdefgh-00000${n}`)
    expect(await link().completeConsent({ consentId: c.consentId, validUntil: clock + 90 * 86_400_000, idempotencyKey: k('01') }, {})).toEqual({ consentId: c.consentId, state: 'pending' })
    sim.approve(c.consentId); expect((await link().completeConsent({ consentId: c.consentId, validUntil: clock + 90 * 86_400_000, idempotencyKey: k('02') }, {})).state).toBe('active')
    await expect(link().completeConsent({ consentId: 'bad', validUntil: clock + 90 * 86_400_000, idempotencyKey: k('03') }, {})).rejects.toMatchObject({ kind: 'refused' })
  })
  it('the person arrives RESOLVED from a `party:` reference (the request holds none of their details): a party with no usable mobile number is refused', async () => {
    for (const p of [party('Asha', '', { phone: null }), party('Asha', '', { phone: '9123' }), party('Asha', '', { phone: 'not a number' })]) await expect(link().createConsent(req({ personRef: p }))).rejects.toMatchObject({ kind: 'refused' })
    expect(JSON.stringify(toRequestJson({ ...req(), personRef: PAYER_REF }))).not.toContain(PHONE)
  })
})

describe('Setu: S2 data sessions are paid for: reused, waited for within a bound, and counted', () => {
  it('a balance and a statement within the range of a fresh session reuse it: one session, not one per read', async () => {
    const { ref } = await linked()
    await link().balance(ref.split('/')[0]!, ref); await link().balance(ref.split('/')[0]!, ref)
    expect(sim.sessions).toHaveLength(1)
  })
  it('a pending session is waited for (polled within a bound) and then read; past the bound it is a failed read, and the NEXT read goes back to the SAME session rather than creating another', async () => {
    const { id, ref } = await linked(); sim.readyAfter = 2
    expect((await link().balance(id, ref)).available).toEqual(fiatAmount('INR', 4_866_549)); expect(sim.sessions).toHaveLength(1)
    sim.sessions.length = 0; sim.readyAfter = 1000; clock += 11 * 60_000   // past the first session's reuse time
    await expect(link().balance(id, ref)).rejects.toMatchObject({ kind: 'in-doubt', message: SESSION_WAIT }); expect(sim.sessions).toHaveLength(1)
    sim.readyAfter = 0
    await link().balance(id, ref); expect(sim.sessions).toHaveLength(1)
  })
  it('a session is reused only within its validity (ten minutes) and only for a range it covers; a wider range needs a new one', async () => {
    const { id, ref } = await linked()
    await link().balance(id, ref); clock += 9 * 60_000; await link().balance(id, ref); expect(sim.sessions).toHaveLength(1)
    clock += 2 * 60_000; await link().balance(id, ref); expect(sim.sessions).toHaveLength(2)
    await stmt().fetchStatement({ account: ref, from: '2026-12-01', to: '2026-12-10' }); expect(sim.sessions).toHaveLength(3)
    await stmt().fetchStatement({ account: ref, from: '2026-12-05', to: '2026-12-09' }); expect(sim.sessions).toHaveLength(3)
  })
  it('S2 fetches are counted in the DATABASE, per consent per India day, BEFORE the call (an in-doubt create counts): a restart (the module forgetting its sessions) does not reset the count; past the limit nothing is sent; the count restarts on the next India day', async () => {
    const { id, ref } = await linked()
    for (let i = 0; i < SETU_FETCHES_PER_DAY - 1; i++) { clock += 11 * 60_000; await link().balance(id, ref) }
    clock += 11 * 60_000; host.fault('setu-aa', { kind: 'status', status: 500 })
    await expect(link().balance(id, ref)).rejects.toMatchObject({ kind: 'in-doubt' })   // the call failed: it is counted all the same
    resetSetuSessions()   // a restart
    const seen = host.seen['setu-aa'] ?? 0; clock += 11 * 60_000
    await expect(link().balance(id, ref)).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/limit/) })
    expect(host.seen['setu-aa'] ?? 0).toBe(seen)   // nothing left for Setu
    expect(kit.db.get<{ n: number }>('SELECT n FROM provider_fetches WHERE key = ?', `setu-aa:${id}`)?.n).toBe(SETU_FETCHES_PER_DAY)
    clock += 86_400_000; await link().balance(id, ref)
    expect(kit.db.all<{ n: number }>('SELECT n FROM provider_fetches WHERE key = ? ORDER BY day', `setu-aa:${id}`).map((r) => r.n)).toEqual([SETU_FETCHES_PER_DAY, 1])
  })
  it('no meter set: a paid fetch is refused (never made uncounted)', async () => {
    const { id, ref } = await linked(); setFetchMeter({ take: () => false })
    await expect(link().balance(id, ref)).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/limit/) }); expect(sim.sessions).toHaveLength(0)
  })
})

describe('Setu: the self-signed bearer (HS256, aud, iat, jti)', () => {
  const raw = (jwt: string) => fetch(`${host.urlOf('setu-aa')}/v2/consents/00000000-0000-4000-8000-000000000009`, { headers: { authorization: `Bearer ${jwt}`, 'x-product-instance-id': INSTANCE } })
  it('a request older than 120 seconds is stale, a replayed jti is refused, a wrong audience or secret is refused, a good one reaches the resource (404)', async () => {
    expect((await raw(signJwt(SCHEME, SECRET, clock))).status).toBe(404)
    expect((await raw(signJwt(SCHEME, SECRET, clock - 121_000))).status).toBe(401)
    const j = signJwt(SCHEME, SECRET, clock); expect((await raw(j)).status).toBe(404); expect((await raw(j)).status).toBe(401)
    expect((await raw(signJwt('00000000-0000-4000-8000-0000000000ff', SECRET, clock))).status).toBe(401)
    expect((await raw(signJwt(SCHEME, 'another-secret-0000000001', clock))).status).toBe(401)
    const forge = (alg: string): string => { const h = Buffer.from(JSON.stringify({ alg, typ: 'JWT' })).toString('base64url'), p = Buffer.from(JSON.stringify({ aud: SCHEME, iat: Math.floor(clock / 1000), jti: `forged-${alg}` })).toString('base64url'); return `${h}.${p}.${createHmac('sha256', SECRET).update(`${h}.${p}`).digest('base64url')}` }
    expect((await raw(forge('none'))).status).toBe(401)   // a signature that is right under a header that is not HS256 is refused
    expect((await raw(forge('HS256'))).status).toBe(404)
  })
  it('every adapter call carries a new jti (the same bearer is never sent twice)', async () => {
    await link().createConsent(req()); await link().createConsent(req({ idempotencyKey: idempotencyKey('lnk:abcdefgh-0000009') }))
    expect(sim.consents).toHaveLength(2)
  })
})

describe('Setu: the statement', () => {
  it('lines carry direction, exact paise, Setu\'s transaction id, IST days; opening and closing balance them', async () => {
    const { ref } = await linked()
    const s = await stmt().fetchStatement({ account: ref, from: '2026-12-09', to: '2026-12-10' })
    expect(s.lines.map((l) => [l.reference, l.direction, l.amount.minor, l.postedOn])).toEqual([['TX2', 'out', 123_456n, '2026-12-09'], ['TX3', 'out', 10_000n, '2026-12-10'], ['TX4', 'in', 5n, '2026-12-10']])
    expect(s.opening).toEqual(fiatAmount('INR', 5_000_000)); expect(s.closing).toEqual(fiatAmount('INR', 4_866_549))
    expect(s.lines.reduce((n, l) => n + (l.direction === 'in' ? l.amount.minor : -l.amount.minor), s.opening.minor)).toBe(s.closing.minor)
    expect(s.lines.every((l) => l.qedReference === null && l.fee === null && l.batchId === null)).toBe(true); expect(s.account).toBe(ref)
  })
  it('a day with no lines opens and closes at the last balance before it; an account with nothing before the range cannot state a balance (in doubt)', async () => {
    const { ref } = await linked()
    const s = await stmt().fetchStatement({ account: ref, from: '2026-12-10', to: '2026-12-10' })
    expect(s.lines.map((l) => l.reference)).toEqual(['TX3', 'TX4'])   // TX3 at 20:00 UTC on the 9th is 01:30 IST on the 10th
    const quiet = await stmt().fetchStatement({ account: ref, from: '2026-12-11', to: '2026-12-11' })
    expect(quiet.lines).toHaveLength(0); expect(quiet.opening).toEqual(quiet.closing); expect(quiet.closing).toEqual(fiatAmount('INR', 4_866_549))
    await expect(stmt().fetchStatement({ account: ref, from: '2026-12-01', to: '2026-12-01' })).rejects.toMatchObject({ kind: 'in-doubt' })
  })
  it('refuses another account, a bad range and an account in another currency; a not-ready session and a cut read throw', async () => {
    const { id, ref } = await linked()
    await expect(stmt().fetchStatement({ account: `${id}/unknown-link`, from: '2026-12-09', to: '2026-12-09' })).rejects.toMatchObject({ kind: 'refused' })
    await expect(stmt().fetchStatement({ account: 'nonsense', from: '2026-12-09', to: '2026-12-09' })).rejects.toMatchObject({ kind: 'refused' })
    await expect(stmt().fetchStatement({ account: ref, from: '2026-12-10', to: '2026-12-09' })).rejects.toMatchObject({ kind: 'refused' })
    clock += 11 * 60_000; sim.readyAfter = 1000; await expect(stmt().fetchStatement({ account: ref, from: '2026-12-09', to: '2026-12-09' })).rejects.toMatchObject({ kind: 'in-doubt' }); sim.readyAfter = 0; clock += 11 * 60_000
    host.fault('setu-aa', { kind: 'status', status: 500 }); await expect(stmt().fetchStatement({ account: ref, from: '2026-12-09', to: '2026-12-09' })).rejects.toMatchObject({ kind: 'in-doubt' })
    clock += 11 * 60_000; sim.accounts[0]!.currency = 'USD'; await expect(stmt().fetchStatement({ account: ref, from: '2026-12-09', to: '2026-12-09' })).rejects.toMatchObject({ kind: 'refused' })
  })
  it('amounts are exact text: more places than paise, a sign, or a non-number is refused (never rounded)', () => {
    expect(decimalMinor('101666.33')).toBe(10_166_633n); expect(decimalMinor('0.5')).toBe(50n); expect(decimalMinor('12.340')).toBe(1_234n); expect(decimalMinor('-5.00')).toBe(-500n)
    for (const x of ['12.345', '1e3', '', '12,34', 12.5, null, 'NaN']) expect(() => decimalMinor(x as string)).toThrow()
  })
})

describe('Setu: environment, privacy', () => {
  it('no key format tells sandbox from production, so nothing is proved and a key is refused in sandbox and in live; only the simulator runs', () => {
    expect(proveCredential(`${SCHEME}:${SECRET}:${INSTANCE}`)).toBe('unknown')
    expect(() => selectFlavour(adapter, 'sandbox', { simulatorOrigin: 'http://127.0.0.1:1', secret: `${SCHEME}:${SECRET}:${INSTANCE}` })).toThrow(FlavourRefused)
    expect(() => selectFlavour(adapter, 'live', { simulatorOrigin: 'http://127.0.0.1:1', secret: `${SCHEME}:${SECRET}:${INSTANCE}` })).toThrow(FlavourRefused)
    expect(selectFlavour(adapter, 'paper', { simulatorOrigin: 'http://127.0.0.1:1' }).flavour).toBe('simulator')
    expect(adapter.abilities).toMatchObject({ webhooks: false, statements: true, lookupByReference: false })
  })
  it('the person\'s mobile number never reaches a log, an error, or a result', async () => {
    const seen: string[] = []
    const c = await link().createConsent(req()); seen.push(JSON.stringify(c))
    expect(JSON.stringify(toRequestJson({ ...req(), personRef: PAYER_REF }))).not.toContain(PHONE)
    try { await link().createConsent(req({ personRef: party('') })) } catch (e) { seen.push((e as Error).message) }
    host.fault('setu-aa', { kind: 'status', status: 500 }); try { await link().createConsent(req()) } catch (e) { seen.push((e as Error).message, JSON.stringify((e as { detail?: unknown }).detail ?? {})) }
    seen.push(JSON.stringify(outboundLog))
    for (const t of seen) expect(t).not.toContain(PHONE)
  })
})
