/**
 * The Plaid adapter behind the Bank link and Statement ports (US): conformance against its simulator (loopback only; no account, no real key). A person links a bank
 * in Plaid's own screen; QED exchanges the public token for an access token, which goes straight into the connection store (the CUSTODY lane's sealed store) and
 * NEVER into a request, a result, a log or an error. Plaid's amounts are doubles with money OUT positive: they are converted exactly or refused.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { idempotencyKey } from '../ports/common.ts'
import type { BankLinkPort } from '../ports/bank-link.ts'
import type { StatementPort } from '../ports/statement.ts'
import type { SimHost } from '../../sim/host.ts'
import type { PlaidSim } from '../../sim/plaid/index.ts'
import { exactMinor } from './plaid/index.ts'
import { adapter, proveCredential } from './plaid/index.ts'
import { fiatAmount, setConnectionStore, type ConnectionStore } from './banking-support.ts'
import { outboundLog } from './outbound.ts'
import { FlavourRefused, selectFlavour } from './select.ts'
import { toRequestJson } from '../outbox.ts'
import { against, simHostWithAll } from './test-support.ts'
import { PAYER, PAYER_REF, party } from './test-party.ts'

let host: SimHost
let sim: PlaidSim
let clock = Date.UTC(2026, 11, 10, 6, 0, 0)
const vault = new Map<string, string>()
const store: ConnectionStore = { canKeep: () => true, list: (pre) => [...vault.keys()].filter((k) => k.startsWith(pre) && !k.includes('#')), get: (h) => vault.get(h) ?? null, put: (h, s) => { vault.set(h, s) }, delete: (h) => { vault.delete(h) } }
beforeAll(async () => { host = await simHostWithAll(); sim = host.provider<PlaidSim>('plaid'); sim.now = () => clock; setConnectionStore(store) })
afterAll(async () => { await host.close() })
beforeEach(() => { host.reset(); outboundLog.length = 0; vault.clear(); clock = Date.UTC(2026, 11, 10, 6, 0, 0) })

const inst = () => against(host, 'plaid', { now: () => clock })
const link = (): BankLinkPort => inst().ports['bank-link'] as BankLinkPort
const stmt = (): StatementPort => inst().ports.statement as StatementPort
const req = (o: object = {}) => ({ personRef: PAYER, scopes: ['accounts', 'balances', 'transactions'] as const, dataFrom: '2026-09-10', fetchesPerMonth: 6, dataLifeMonths: 1, validUntil: clock + 90 * 86_400_000, returnUrl: 'https://example.invalid/back', idempotencyKey: idempotencyKey('lnk:abcdefgh-0000001'), ...o })
const day = (d: string, h = 12): string => new Date(Date.parse(`${d}T00:00:00Z`) + h * 3_600_000).toISOString().slice(0, 10)
void day
const connected = async (): Promise<{ id: string; account: string }> => {
  sim.bank.accounts.push({ account_id: 'acc_checking_1', mask: '0000', name: 'Plaid Checking', currency: 'USD', available: 100.5, current: 110.25, transactions: [
    { transaction_id: 'tx1', amount: -500, date: '2026-12-08', name: 'Payroll', pending: false },
    { transaction_id: 'tx2', amount: 12.34, date: '2026-12-09', name: 'Coffee', pending: false },
    { transaction_id: 'tx3', amount: 3.1, date: '2026-12-10', name: 'Pending thing', pending: true },
    { transaction_id: 'tx4', amount: 377.41, date: '2026-12-10', name: 'Rent', pending: false }] })
  const c = await link().createConsent(req())
  const pt = sim.completeLink(c.consentId)
  const done = await link().completeConsent({ consentId: c.consentId, validUntil: clock + 90 * 86_400_000, idempotencyKey: idempotencyKey('cmp:abcdefgh-0000001') }, { public_token: pt })
  return { id: done.consentId, account: (await link().listAccounts(done.consentId))[0]!.accountRef }
}

describe('Plaid: consent', () => {
  it('createConsent opens Plaid\'s hosted Link (no personal data goes: the user is a digest of QED\'s reference) and returns the link token and the hosted address', async () => {
    const c = await link().createConsent(req())
    expect(c.consentId).toMatch(/^link-sandbox-/); expect(c.redirectUrl).toMatch(/^https:\/\/secure\.plaid\.example\//)
    expect(sim.linkTokens[0]!.user).toEqual({ client_user_id: expect.stringMatching(/^[0-9a-f]{32}$/) }); expect(JSON.stringify(sim.linkTokens)).not.toContain('person-1')
  })
  it('completeConsent exchanges the public token and puts the access token in the store only; the returned id is the item id, a handle that is not a secret', async () => {
    const { id } = await connected()
    expect(id).toMatch(/^item-/); expect(vault.get(id)).toMatch(/^access-sandbox-/)
    expect(await link().getConsent(id)).toEqual({ consentId: id, state: 'active' })
  })
  it('the access token is never in a request, a result, an error or the log', async () => {
    const { id, account } = await connected(); const tok = vault.get(id)!
    const seen: string[] = [JSON.stringify(toRequestJson(req())), JSON.stringify(await link().getConsent(id)), JSON.stringify(await link().listAccounts(id)), JSON.stringify(toRequestJson(await link().balance(id, account))), JSON.stringify(outboundLog)]
    host.fault('plaid', { kind: 'status', status: 500 }); try { await link().getConsent(id) } catch (e) { seen.push((e as Error).message) }
    try { await link().balance(id, 'acc_nope') } catch (e) { seen.push((e as Error).message, JSON.stringify((e as { detail?: unknown }).detail ?? {})) }
    for (const t of seen) expect(t).not.toContain(tok)
  })
  it('a login that needs repair is expired; a consent past its time is expired; an item with no stored token is unknown; revoking removes the item and the stored token', async () => {
    const { id } = await connected()
    sim.bank.error = { error_code: 'ITEM_LOGIN_REQUIRED', error_type: 'ITEM_ERROR' }; expect((await link().getConsent(id)).state).toBe('expired'); sim.bank.error = null
    sim.bank.consentExpiration = new Date(clock - 1000).toISOString(); expect((await link().getConsent(id)).state).toBe('expired'); sim.bank.consentExpiration = null
    sim.bank.error = { error_code: 'SOMETHING_NEW', error_type: 'ITEM_ERROR' }; expect((await link().getConsent(id)).state).toBe('unknown'); sim.bank.error = null
    expect(await link().revokeConsent({ consentId: id, idempotencyKey: idempotencyKey('rev:abcdefgh-0000001') })).toEqual({ consentId: id, state: 'revoked' })
    expect(vault.has(id)).toBe(false); expect(sim.bank.removed).toBe(true)
    expect((await link().getConsent(id)).state).toBe('unknown')   // no token: nothing can be said
  })
  it('lists the accounts masked with the institution, and reads the cached balance (available, else current) exactly, dated by the item\'s last update', async () => {
    const { id, account } = await connected()
    expect(await link().listAccounts(id)).toEqual([{ accountRef: `${id}/acc_checking_1`, institution: 'First Platypus Bank', maskedNumber: '••••0000', currency: 'USD' }])
    const b = await link().balance(id, account); expect(b.available).toEqual(fiatAmount('USD', 10_050)); expect(b.asOf).toBe(Date.parse('2026-12-10T05:00:00Z'))
    sim.bank.accounts[0]!.available = null; expect((await link().balance(id, account)).available).toEqual(fiatAmount('USD', 11_025))
    await expect(link().balance(id, 'acc_nope')).rejects.toMatchObject({ kind: 'refused' })
  })
  it('faults: a cut after Plaid acted and a 5xx and a 429 are in doubt; a rejected credential (HTTP 400 INVALID_API_KEYS) is final', async () => {
    host.fault('plaid', { kind: 'drop-after' }); await expect(link().createConsent(req())).rejects.toMatchObject({ kind: 'in-doubt' })
    host.fault('plaid', { kind: 'status', status: 429 }); await expect(link().createConsent(req())).rejects.toMatchObject({ kind: 'in-doubt' })
    const bad = against(host, 'plaid', { secret: 'wrongclient000000000001:wrongsecret0000000000000001', now: () => clock })
    await expect((bad.ports['bank-link'] as BankLinkPort).createConsent(req())).rejects.toMatchObject({ kind: 'refused' })
  })
})

describe('Plaid: P1 the scopes and the end date are honoured', () => {
  it('scopes: Link asks for the transactions product only when transactions were asked for; accounts or balances alone would need a wider product, so they are refused (nothing is asked)', async () => {
    await link().createConsent(req({ scopes: ['transactions'] })); expect(sim.linkTokens.at(-1)!.products).toEqual(['transactions'])
    await link().createConsent(req()); expect(sim.linkTokens.at(-1)!.products).toEqual(['transactions'])
    const before = host.seen.plaid ?? 0
    for (const sc of [['accounts'], ['balances'], ['accounts', 'balances'], []]) await expect(link().createConsent(req({ scopes: sc }))).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/wider/) })
    expect(host.seen.plaid ?? 0).toBe(before)
  })
  it('validUntil: a past one is refused at creation and at completion (before the public token is spent); after it the connection is EXPIRED, Plaid\'s item is removed and the token is deleted on first touch, and nothing is read through it', async () => {
    const before = host.seen.plaid ?? 0
    await expect(link().createConsent(req({ validUntil: clock - 1 }))).rejects.toMatchObject({ kind: 'refused' }); expect(host.seen.plaid ?? 0).toBe(before)
    const c = await link().createConsent(req()); const pt = sim.completeLink(c.consentId)
    const seen = host.seen.plaid ?? 0
    await expect(link().completeConsent({ consentId: c.consentId, validUntil: clock - 1, idempotencyKey: idempotencyKey('cmp:abcdefgh-0000009') }, { public_token: pt })).rejects.toMatchObject({ kind: 'refused' }); expect(host.seen.plaid ?? 0).toBe(seen)
    const { id, account } = await connected()
    expect(vault.get(`${id}#until`)).toBe(String(clock + 90 * 86_400_000))
    clock += 90 * 86_400_000 + 1
    expect(await link().getConsent(id)).toEqual({ consentId: id, state: 'expired' })
    expect(sim.bank.removed).toBe(true); expect(vault.has(id)).toBe(false); expect(vault.has(`${id}#until`)).toBe(false)
    await expect(link().balance(id, account)).rejects.toMatchObject({ kind: 'refused' })
    await expect(stmt().fetchStatement({ account, from: '2026-12-08', to: '2027-03-10' })).rejects.toMatchObject({ kind: 'refused' })
  })
  it('the store is checked BEFORE the public token is exchanged: with no store the exchange is not made (the token is not lost); a store that fails after the exchange has the item removed again, so no connection is left that nobody holds', async () => {
    const c = await link().createConsent(req()); const pt = sim.completeLink(c.consentId)
    setConnectionStore({ canKeep: () => false, list: () => [], get: () => null, put: () => { throw new Error('no store') }, delete: () => undefined })
    const seen = host.seen.plaid ?? 0
    await expect(link().completeConsent({ consentId: c.consentId, validUntil: clock + 90 * 86_400_000, idempotencyKey: idempotencyKey('cmp:abcdefgh-0000010') }, { public_token: pt })).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/store/) })
    expect(host.seen.plaid ?? 0).toBe(seen)
    setConnectionStore({ canKeep: () => true, list: () => [], get: () => null, put: () => { throw new Error('disk full') }, delete: () => undefined })
    await expect(link().completeConsent({ consentId: c.consentId, validUntil: clock + 90 * 86_400_000, idempotencyKey: idempotencyKey('cmp:abcdefgh-0000011') }, { public_token: pt })).rejects.toBeDefined()
    expect(sim.bank.removed).toBe(true)
    setConnectionStore(store)
  })
})

describe('Plaid: P1\u2032 a connection with no readable end is ended, and a sweep ends the expired ones', () => {
  it('a missing, empty or unreadable end date does NOT mean "never ends": the first touch ends the connection (the item removed, the token deleted)', async () => {
    for (const bad of [null, '', 'soon', 'NaN', '-5']) {
      host.reset(); vault.clear(); const { id } = await connected()
      if (bad === null) vault.delete(`${id}#until`); else vault.set(`${id}#until`, bad)
      expect(await link().getConsent(id)).toEqual({ consentId: id, state: 'expired' }); expect(sim.bank.removed, String(bad)).toBe(true); expect(vault.has(id)).toBe(false)
    }
  })
  it('the sweep ends the expired connections, at most `batch` a pass, and leaves live ones; one that cannot be removed keeps its token so the next pass tries again; it is safe to repeat', async () => {
    const mk = async (): Promise<string> => { sim.bank.removed = false; const c = await link().createConsent(req()); const done = await link().completeConsent({ consentId: c.consentId, validUntil: clock + 90 * 86_400_000, idempotencyKey: idempotencyKey(`cmp:abcdefgh-${String(vault.size).padStart(7, '0')}`) }, { public_token: sim.completeLink(c.consentId) }); return done.consentId }
    sim.bank.accounts.push({ account_id: 'acc_1', mask: '1', name: 'A', currency: 'USD', available: 1, current: 1, transactions: [] })
    const a = await mk(), b = await mk(), c = await mk()
    vault.set(`${c}#until`, String(clock + 10 * 86_400_000))   // c ends later
    clock += 91 * 86_400_000
    const k = (n: string) => idempotencyKey(`swp:abcdefgh-${n}`)
    expect(await link().sweep({ batch: 1, idempotencyKey: k('0000001') })).toEqual({ ended: 1 })   // all three are due: one is ended
    expect([vault.has(a), vault.has(b), vault.has(c)]).toEqual([false, true, true])
    host.fault('plaid', { kind: 'status', status: 500 }); expect(await link().sweep({ batch: 10, idempotencyKey: k('0000002') })).toEqual({ ended: 1 })   // b's removal failed: its token stays; c is ended
    expect([vault.has(b), vault.has(c)]).toEqual([true, false])
    expect(await link().sweep({ batch: 10, idempotencyKey: k('0000003') })).toEqual({ ended: 1 }); expect(vault.has(b)).toBe(false)
    expect(await link().sweep({ batch: 10, idempotencyKey: k('0000004') })).toEqual({ ended: 0 })
    await expect(link().sweep({ batch: 0, idempotencyKey: k('0000005') })).rejects.toMatchObject({ kind: 'refused' })
  })
  it('a live connection is left alone by the sweep', async () => {
    const { id } = await connected(); expect(await link().sweep({ batch: 10, idempotencyKey: idempotencyKey('swp:abcdefgh-0000009') })).toEqual({ ended: 0 }); expect(vault.has(id)).toBe(true)
  })
})

describe('Plaid: the statement (the transactions, and a balance only as of now)', () => {
  it('posted lines only (a pending one is not a line): money OUT positive becomes direction out, in negative becomes in; exact cents; opening and closing from the balance as of now', async () => {
    const { account } = await connected()
    const s = await stmt().fetchStatement({ account, from: '2026-12-08', to: '2026-12-10' })
    expect(s.lines.map((l) => [l.reference, l.direction, l.amount.minor, l.postedOn])).toEqual([['tx1', 'in', 50_000n, '2026-12-08'], ['tx2', 'out', 1_234n, '2026-12-09'], ['tx4', 'out', 37_741n, '2026-12-10']])
    expect(s.closing).toEqual(fiatAmount('USD', 11_025)); expect(s.opening).toEqual(fiatAmount('USD', 11_025 + 37_741 + 1_234 - 50_000))
    expect(s.lines.reduce((n, l) => n + (l.direction === 'in' ? l.amount.minor : -l.amount.minor), s.opening.minor)).toBe(s.closing.minor)
    expect(s.lines.every((l) => l.qedReference === null && l.fee === null && l.valueDate === l.postedOn)).toBe(true); expect(s.account).toBe(account)
  })
  it('a statement that does not run to today is refused: Plaid keeps no balance history, so none is invented; another account and a bad range are refused', async () => {
    const { account } = await connected()
    await expect(stmt().fetchStatement({ account, from: '2026-12-08', to: '2026-12-09' })).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/balance history/) })
    await expect(stmt().fetchStatement({ account: `${(await link().listAccounts(account.split('/')[0]!))[0]!.accountRef.split('/')[0]}/acc_nope`, from: '2026-12-08', to: '2026-12-10' })).rejects.toMatchObject({ kind: 'refused' })
    await expect(stmt().fetchStatement({ account, from: '2026-12-10', to: '2026-12-08' })).rejects.toMatchObject({ kind: 'refused' })
  })
  it('reads every page of /transactions/sync by its cursor, applies modified and removed, and a failed page throws (never a short statement)', async () => {
    const { account } = await connected(); sim.pageSize = 1
    sim.bank.accounts[0]!.removedIds = ['tx2']; sim.bank.accounts[0]!.modified = [{ transaction_id: 'tx1', amount: -600, date: '2026-12-08', name: 'Payroll', pending: false }]
    const s = await stmt().fetchStatement({ account, from: '2026-12-08', to: '2026-12-10' })
    expect(s.lines.map((l) => [l.reference, l.amount.minor])).toEqual([['tx1', 60_000n], ['tx4', 37_741n]])
    host.fault('plaid', { kind: 'drop-after' }); await expect(stmt().fetchStatement({ account, from: '2026-12-08', to: '2026-12-10' })).rejects.toMatchObject({ kind: 'in-doubt' })
  })
  it('exact cents: a double with more than two places, a non-finite number or another currency is refused, never rounded', () => {
    expect(exactMinor(12.34)).toBe(1_234n); expect(exactMinor(-0.1)).toBe(-10n); expect(exactMinor(1_000_000.07)).toBe(100_000_007n); expect(exactMinor(0.1 + 0.2 - 0.2)).toBe(10n)
    for (const x of [12.345, NaN, Infinity, '12.34', null, 1e21]) expect(() => exactMinor(x as number)).toThrow()
  })
})

describe('Plaid: environment', () => {
  it('Plaid documents no key format that separates sandbox from production, so nothing is proved: only the simulator runs; the hosts are the documented constants', () => {
    expect(proveCredential('anyclient0000000000000001:anysecret000000000000000001')).toBe('unknown')
    expect(() => selectFlavour(adapter, 'sandbox', { simulatorOrigin: 'http://127.0.0.1:1', secret: 'anyclient0000000000000001:anysecret000000000000000001' })).toThrow(FlavourRefused)
    expect(selectFlavour(adapter, 'paper', { simulatorOrigin: 'http://127.0.0.1:1' }).flavour).toBe('simulator')
    expect(adapter.flavours['test-environment']!.baseUrl).toBe('https://sandbox.plaid.com'); expect(adapter.flavours.live!.baseUrl).toBe('https://production.plaid.com')
    expect(adapter.abilities).toMatchObject({ webhooks: false, statements: true, lookupByReference: false })
  })
})
