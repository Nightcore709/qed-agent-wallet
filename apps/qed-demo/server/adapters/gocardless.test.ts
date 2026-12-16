/**
 * The GoCardless adapter behind the Mandate port (UK and EU direct debit): conformance against its simulator (loopback only; no account, no real token). A mandate is set up on
 * GoCardless's own hosted page (a billing request and its flow), and QED sends the payer's details to nobody: the page collects them. GoCardless honours an idempotency key for
 * at least 30 days and answers a repeat with a 409 that names the first payment, so a possible debit is settled by repeating the SAME key. It sends the payer's advance
 * notice itself (Bacs 3 working days, SEPA 2) and has no merchant pause.
 */
import { createHmac } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { idempotencyKey } from '../ports/common.ts'
import type { MandatePort } from '../ports/mandate.ts'
import { MACHINES } from '../ports/states.ts'
import { toRequestJson } from '../outbox.ts'
import type { SimHost } from '../../sim/host.ts'
import type { GoCardlessSim } from '../../sim/gocardless/index.ts'
import { fiatAmount } from './banking-support.ts'
import { adapter, proveCredential } from './gocardless/index.ts'
import { hook } from './gocardless/hook.ts'
import { outboundLog } from './outbound.ts'
import { FlavourRefused, selectFlavour } from './select.ts'
import { against, simHostWithAll } from './test-support.ts'
import { PAYER, PAYER_REF, party } from './test-party.ts'

let host: SimHost
let sim: GoCardlessSim
beforeAll(async () => { host = await simHostWithAll(); sim = host.provider<GoCardlessSim>('gocardless')})
afterAll(async () => { await host.close() })
let clock = Date.UTC(2026, 11, 21, 10, 0, 0)
beforeEach(() => { host.reset(); outboundLog.length = 0; clock = Date.UTC(2026, 11, 21, 10, 0, 0); sim.now = () => clock })

const key = (n: string) => idempotencyKey(`dd:${n}-00000001`)
const inst = () => against(host, 'gocardless', { now: () => clock })
const mandate = (): MandatePort => inst().ports.mandate as MandatePort
const GBP = (minor: number) => fiatAmount('GBP', minor)
const mreq = (n: string, o: object = {}) => ({ payerRef: PAYER, category: 'standard' as const, maxPerDebit: GBP(50_000), frequency: 'monthly' as const, startsOn: '2026-12-20', endsOn: '2027-12-20', returnUrl: 'https://example.invalid/back', idempotencyKey: key(n), ...o })
const TERMS = { maxPerDebit: GBP(50_000), startsOn: '2026-12-20', endsOn: '2027-12-20', frequency: 'monthly' as const }
const debit = (id: string, minor: number, n: string, o: object = {}) => mandate().debit({ mandateId: id, amount: GBP(minor), noticeId: null, payerRef: PAYER, category: 'standard', terms: TERMS, idempotencyKey: key(n), ...o })
const active = async (n = 'a', o: object = {}): Promise<string> => { const m = await mandate().create(mreq(n, o)); sim.authorise(m.mandateId); const g = await mandate().get(m.mandateId); sim.setMandateStatus(g.mandateId, 'active'); return g.mandateId }

describe('GoCardless: setting up a mandate', () => {
  it('creates a billing request and its flow: the payer is sent to GoCardless\'s own page, and no personal detail of theirs is sent (nothing is prefilled)', async () => {
    const m = await mandate().create(mreq('a'))
    expect(m).toMatchObject({ state: 'pending-approval' }); expect(m.mandateId).toMatch(/^BRQ/); expect(m.redirectUrl).toMatch(/^https:\/\/pay\.gocardless\.example\//)
    expect(sim.billingRequests[0]).toMatchObject({ mandate_request: { currency: 'GBP' }, metadata: { qed_ref: key('a') } })
    expect(JSON.stringify(sim.received)).not.toMatch(/Asha|asha@|7700/); expect(sim.flows[0]!.prefilled_customer).toBeUndefined()
    expect(sim.flows[0]).toMatchObject({ redirect_uri: 'https://example.invalid/back', links: { billing_request: m.mandateId } })
  })
  it('the same key twice is one billing request (GoCardless answers the repeat with the first); pounds and euros only; a free-string payer is refused; nothing personal is in the request', async () => {
    const a = await mandate().create(mreq('b')); const b = await mandate().create(mreq('b'))
    expect(b.mandateId).toBe(a.mandateId); expect(sim.billingRequests).toHaveLength(1)
    const before = host.seen.gocardless ?? 0
    await expect(mandate().create(mreq('c', { maxPerDebit: fiatAmount('USD', 100) }))).rejects.toMatchObject({ kind: 'refused' })
    await expect(mandate().create(mreq('d', { payerRef: party('') }))).rejects.toMatchObject({ kind: 'refused' })
    expect(host.seen.gocardless ?? 0).toBe(before)
    expect(JSON.stringify(toRequestJson(mreq('e', { payerRef: PAYER_REF })))).not.toMatch(/Asha|asha@|7700/)
    await mandate().create(mreq('f', { maxPerDebit: fiatAmount('EUR', 100) })); expect(sim.billingRequests.at(-1)!.mandate_request).toMatchObject({ currency: 'EUR' })
  })
  it('reads the billing request until the payer has authorised, then the mandate itself: pending approval, then active; a cancelled request is revoked', async () => {
    const m = await mandate().create(mreq('g'))
    expect((await mandate().get(m.mandateId)).state).toBe('pending-approval')
    sim.authorise(m.mandateId)
    const g = await mandate().get(m.mandateId); expect(g.mandateId).toMatch(/^MD/); expect(g.state).toBe('pending-approval')
    sim.setMandateStatus(g.mandateId, 'active'); expect(await mandate().get(g.mandateId)).toMatchObject({ mandateId: g.mandateId, state: 'active' })
    const m2 = await mandate().create(mreq('h')); expect(await mandate().revoke({ mandateId: m2.mandateId, idempotencyKey: key('r0') })).toMatchObject({ state: 'revoked' }); expect((await mandate().get(m2.mandateId)).state).toBe('revoked')
    sim.setMandateStatus(g.mandateId, 'something_new'); expect((await mandate().get(g.mandateId)).state).toBe('unknown')
  })
})

describe('GoCardless: debits and revocation', () => {
  it('a debit is a payment on an ACTIVE mandate, in the mandate\'s currency, with QED\'s key as the Idempotency-Key and in the metadata; it starts pending submission (created)', async () => {
    const id = await active('a1')
    const d = await debit(id, 2_500, 'p1')
    expect(d).toMatchObject({ mandateId: id, state: 'created' }); expect(d.amount).toEqual(GBP(2_500)); expect(d.debitId).toMatch(/^PM/)
    expect(sim.payments[0]).toMatchObject({ amount: 2_500, currency: 'GBP', metadata: { qed_ref: key('p1') }, links: { mandate: id } }); expect(sim.payments[0]!.idempotency_key).toBe(key('p1'))
  })
  it('the SAME key again returns the first payment (GoCardless\'s 409 names it): one payment; a debit on a mandate that is not active, in another currency, or with no notice policy to claim is refused', async () => {
    const id = await active('a2')
    const a = await debit(id, 1_000, 'p2'); const b = await debit(id, 1_000, 'p2')
    expect(b.debitId).toBe(a.debitId); expect(sim.payments).toHaveLength(1)
    const pending = await mandate().create(mreq('a3')); sim.authorise(pending.mandateId); const md = (await mandate().get(pending.mandateId)).mandateId
    await expect(debit(md, 1_000, 'p3')).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/not active/) })
    await expect(mandate().debit({ mandateId: id, amount: fiatAmount('EUR', 1_000), noticeId: null, payerRef: PAYER, category: 'standard', terms: TERMS, idempotencyKey: key('p4') })).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/pounds/) })
    expect(sim.payments).toHaveLength(1)
  })
  it('a cut after GoCardless acted is in doubt, and the same key returns what it made; a 429 and a 5xx are in doubt; a bad token is final', async () => {
    const id = await active('a4')
    host.fault('gocardless', { kind: 'delay', ms: 1 }); host.fault('gocardless', { kind: 'delay', ms: 1 })   // the first two requests (the mandate, the payments of its period) are let through: the cut meets the payment itself
    host.fault('gocardless', { kind: 'drop-after' }); await expect(debit(id, 700, 'p5')).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(sim.payments).toHaveLength(1)
    const again = await debit(id, 700, 'p5'); expect(again.debitId).toBe(String(sim.payments[0]!.id)); expect(sim.payments).toHaveLength(1)
    host.fault('gocardless', { kind: 'status', status: 429 }); await expect(debit(id, 700, 'p6')).rejects.toMatchObject({ kind: 'in-doubt' })
    host.fault('gocardless', { kind: 'status', status: 504 }); await expect(debit(id, 700, 'p6')).rejects.toMatchObject({ kind: 'in-doubt' })
    const bad = against(host, 'gocardless', { secret: 'wrong_token_0000000000000001' }).ports.mandate as MandatePort
    await expect(bad.get('MD000001')).rejects.toMatchObject({ kind: 'refused', detail: { status: 401 } })
  })
  it('revoking cancels the mandate; a debit on it is then refused by GoCardless (final); a pause is refused (no merchant pause); a notice is GoCardless\'s own, so notify is refused', async () => {
    const id = await active('a5')
    expect(await mandate().revoke({ mandateId: id, idempotencyKey: key('r1') })).toEqual({ mandateId: id, state: 'revoked', redirectUrl: null })
    await expect(debit(id, 500, 'p7')).rejects.toMatchObject({ kind: 'refused' })
    await expect(mandate().pause({ mandateId: id, idempotencyKey: key('s1') })).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/no pause/) })
    await expect(mandate().notify({ mandateId: id, amount: GBP(1), debitOn: '2026-12-30', category: 'standard', idempotencyKey: key('n1') })).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/sends the notice/) })
  })
  it('the payer\'s details are in no request, result, error or log; the payer arrives resolved from a `party:` reference', async () => {
    const id = await active('a6'); const seen: string[] = [JSON.stringify(outboundLog), JSON.stringify(sim.received)]
    seen.push(JSON.stringify(toRequestJson(await debit(id, 900, 'p8'))))
    for (const f of [() => debit(id, 900, 'p9', { payerRef: party('') }), () => debit('MD404', 900, 'p10')]) { try { await f() } catch (e) { seen.push((e as Error).message, JSON.stringify((e as { detail?: unknown }).detail ?? {})) } }
    for (const t of seen) expect(t).not.toMatch(/Asha|asha@|7700/)
  })
})

describe('GoCardless: G3 the terms are QED\'s own record, carried by the debit', () => {
  it('a debit carries what the owner signed (its approval binds it): the provider\'s copy is a reference only. Rewriting the mandate\'s metadata at GoCardless loosens nothing, and `get` writes nothing to the mandate', async () => {
    const m = await mandate().create(mreq('t1'))
    expect(sim.billingRequests[0]!.metadata).toMatchObject({ qed_terms: expect.stringContaining('"m":50000') })   // a copy, for a person to read
    sim.authorise(m.mandateId); const g = await mandate().get(m.mandateId); sim.setMandateStatus(g.mandateId, 'active')
    expect(sim.mandates.find((x) => x.id === g.mandateId)!.metadata).toEqual({})   // the read copied nothing onto the mandate
    expect(sim.writes).toEqual([])   // and made no write of any kind
    sim.mandates.find((x) => x.id === g.mandateId)!.metadata = { qed_terms: JSON.stringify({ m: 99_999_999, c: 'GBP', s: '2000-01-01', e: null, f: 'as-presented' }) }   // someone with the API key rewrites it
    await expect(debit(g.mandateId, 50_001, 'ga')).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/maximum/) })
    expect((await debit(g.mandateId, 50_000, 'gb')).state).toBe('created')
  })
  it('a debit with no terms of QED\'s is refused; so is one whose terms are in another currency than the mandate\'s', async () => {
    const id = await active('t2'); const before = sim.payments.length
    await expect(debit(id, 100, 'gc', { terms: null })).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/terms/) })
    await expect(debit(id, 100, 'gd', { terms: { ...TERMS, maxPerDebit: fiatAmount('EUR', 50_000) } })).rejects.toMatchObject({ kind: 'refused' })
    expect(sim.payments).toHaveLength(before)
  })
})

describe('GoCardless: G1\u2032 the CHARGE DATE is set, and it is the date that is checked', () => {
  it('a debit sets `charge_date` to the mandate\'s own next possible charge date (GoCardless\'s lead time: three working days for Bacs), and the simulator refuses an earlier one', async () => {
    const id = await active('c1')   // sent on Monday 21 Dec 2026
    expect((await debit(id, 100, 'c2')).state).toBe('created')
    expect(sim.payments[0]!.charge_date).toBe('2026-12-24')   // Thursday: three working days on
    const raw = await fetch(`${host.urlOf('gocardless')}/payments`, { method: 'POST', headers: { authorization: 'Bearer sim_token_gocardless_0000000001', 'gocardless-version': '2015-07-06', 'content-type': 'application/json' }, body: JSON.stringify({ payments: { amount: 1, currency: 'GBP', charge_date: '2026-12-22', links: { mandate: id } } }) })
    expect(raw.status).toBe(422)
  })
  it('a debit SENT on the mandate\'s end date is collected after it, so it is refused; sent early enough to be collected by the end, it is taken', async () => {
    const id = await active('c3')
    clock = Date.UTC(2027, 11, 20, 10); await expect(debit(id, 100, 'c4')).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/ended|end/) })   // Monday the 20th: collected on the 23rd
    clock = Date.UTC(2027, 11, 16, 10); await expect(debit(id, 100, 'c5')).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/ended|end/) })   // Thursday the 16th: collected on the 21st
    clock = Date.UTC(2027, 11, 14, 10); expect((await debit(id, 100, 'c6')).state).toBe('created'); expect(sim.payments.at(-1)!.charge_date).toBe('2027-12-17')
  })
  it('a debit collected before the start date is refused (the charge date, not the day it was sent)', async () => {
    const id = await active('c7'); const terms = { ...TERMS, startsOn: '2026-12-28' }
    await expect(debit(id, 100, 'c8', { terms })).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/not begun|start/) })   // sent the 21st: collected the 24th, before the 28th
    clock = Date.UTC(2026, 11, 24, 10); expect((await debit(id, 100, 'c9', { terms })).state).toBe('created')   // sent the 24th: collected the 29th
  })
  it('the frequency is checked on the charge date: a monthly debit sent in December and collected in January uses January, not December, so the next one collected in January is refused and one collected in December is not', async () => {
    const id = await active('c10')
    clock = Date.UTC(2026, 11, 28, 10); await debit(id, 100, 'm1'); expect(sim.payments.at(-1)!.charge_date).toBe('2026-12-31')
    clock = Date.UTC(2026, 11, 30, 10); await debit(id, 100, 'm2'); expect(sim.payments.at(-1)!.charge_date).toBe('2027-01-04')   // sent in December, collected in January: a new month
    clock = Date.UTC(2027, 0, 4, 10); await expect(debit(id, 100, 'm3')).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/monthly/) })   // collected the 7th: January again
    expect(sim.payments).toHaveLength(2)
  })
})

describe('GoCardless: G2 what became of a debit is read, never assumed', () => {
  it('getDebit reads the payment: pending stays created, confirmed and paid out are settled, failed and cancelled are failed, charged back is returned; a status not named is unknown', async () => {
    const id = await active('u1'); const d = await debit(id, 100, 'u2')
    const read = async (st: string) => { sim.payments[0]!.status = st; return (await mandate().getDebit(d.debitId)).state }
    expect(await read('pending_submission')).toBe('created'); expect(await read('submitted')).toBe('submitted'); expect(await read('confirmed')).toBe('settled'); expect(await read('paid_out')).toBe('settled')
    expect(await read('failed')).toBe('failed'); expect(await read('cancelled')).toBe('failed'); expect(await read('charged_back')).toBe('returned'); expect(await read('brand_new')).toBe('unknown')
    await expect(mandate().getDebit('bad')).rejects.toMatchObject({ kind: 'refused' })
  })
  it('lookup by QED\'s key reads the payments created inside the 30-day window (pages by cursor): found, definitely not found, or a failed read that throws; a scan with pages unread throws, never "not found"', async () => {
    const id = await active('u3'); const d = await debit(id, 100, 'u4')
    const lk = (k: string) => inst().lookup!('mandate', 'debit', k, {})
    expect(await lk(key('u4'))).toMatchObject({ providerRef: d.debitId }); expect(await lk(key('never'))).toBeNull()
    sim.pageSize = 1; for (let i = 0; i < 3; i++) sim.payments.push({ id: `PMFILL${i}`, amount: 1, currency: 'GBP', status: 'confirmed', metadata: { qed_ref: `fill:${i}-0000000001` }, links: { mandate: id }, created_at: new Date(clock).toISOString() })
    expect(await lk(key('u4'))).toMatchObject({ providerRef: d.debitId }); expect(await lk('fill:2-0000000001')).toMatchObject({ providerRef: 'PMFILL2' })
    host.fault('gocardless', { kind: 'status', status: 500 }); await expect(lk(key('u4'))).rejects.toMatchObject({ kind: 'in-doubt' })
    sim.pageSize = 1; for (let i = 0; i < 40; i++) sim.payments.push({ id: `PMX${i}`, amount: 1, currency: 'GBP', status: 'confirmed', metadata: {}, links: { mandate: id }, created_at: new Date(clock).toISOString() })
    await expect(lk(key('never'))).rejects.toMatchObject({ kind: 'in-doubt' })
    await expect(lk(key('u4'))).rejects.toMatchObject({ kind: 'in-doubt' })   // older than the pages one lookup reads: it cannot say where it is
    await expect(inst().lookup!('payments', 'payout', key('u4'), {})).rejects.toMatchObject({ kind: 'refused' })
  })
  it('the mandate machine has no road from revoking back to active (a revocation never undoes itself)', () => { expect(MACHINES.mandate.next.revoking).toEqual(['revoked']) })
  it('a delivery that names several objects keeps them all: the hint carries their ids (names only), so each can be fetched; one object keeps its objectRef', () => {
    const SECRET = 'whsec-gocardless-0000000000001'
    const d = sim.webhookRequest([{ id: 'E1', resource_type: 'payments', action: 'failed', links: { payment: 'PM1', mandate: 'MD9' }, details: { cause: 'insufficient_funds' } }, { id: 'E2', resource_type: 'payments', action: 'charged_back', links: { payment: 'PM2' }, details: { cause: 'x' } }, { id: 'E3', resource_type: 'mandates', action: 'cancelled', links: { mandate: 'MD9' }, details: { cause: 'bank_account_closed' } }], SECRET)
    const r = hook.verify({ rawBody: Buffer.from(d.body), headers: d.headers, secret: SECRET, now: 0 })
    expect(r).toMatchObject({ ok: true, event: { kind: 'batch', objectRef: 'MD9,PM1,PM2', hint: { events: 3, objects: 'MD9,PM1,PM2' } } })
    // G2 residual: each object is mapped to its household where QED knows it; what it does not know is left to polling, and a delivery whose objects belong to two households names none
    const households: Record<string, string> = { PM1: 'usr_a', MD9: 'usr_a' }
    const db = { get: <T,>(_sql: string, ...p: (string | number | null)[]) => (households[String(p[0])] ? ({ user_id: households[String(p[0])] } as T) : undefined) }
    expect(hook.owner!(db, 'MD9,PM1,PM2')).toBe('usr_a')   // PM2 is unknown to QED: left to polling
    households.PM2 = 'usr_b'; expect(hook.owner!(db, 'MD9,PM1,PM2')).toBeNull()   // two households: none is named
    expect(hook.owner!(db, "MD9,x' OR 1=1")).toBeNull(); expect(hook.owner!(db, '')).toBeNull(); expect(hook.owner!(db, 'PM1')).toBe('usr_a')
  })
})

describe('GoCardless: environment and webhooks', () => {
  it('no key format is documented, so nothing is proved: only the simulator runs; the hosts are the documented constants; the flags are as documented', () => {
    expect(proveCredential('sandbox_anything0000000000001')).toBe('unknown')
    expect(() => selectFlavour(adapter, 'sandbox', { simulatorOrigin: 'http://127.0.0.1:1', secret: 'sandbox_anything0000000000001' })).toThrow(FlavourRefused)
    expect(adapter.flavours['test-environment']!.baseUrl).toBe('https://api-sandbox.gocardless.com'); expect(adapter.flavours.live!.baseUrl).toBe('https://api.gocardless.com')
    expect(adapter.abilities).toMatchObject({ webhooks: true, statements: false, lookupByReference: true, idempotency: { supported: true, windowMs: 30 * 86_400_000 } })
  })
  const SECRET = 'whsec-gocardless-0000000000001'
  const verify = (d: { headers: Record<string, string>; body: string }, secret = SECRET) => hook.verify({ rawBody: Buffer.from(d.body), headers: d.headers, secret, now: Date.now() })
  it('a delivery signed as documented (HMAC SHA256 hex of the raw body in Webhook-Signature) is accepted; the id is a digest of the signed body; the hint is names only', () => {
    const d = sim.webhookRequest([{ id: 'EV001', resource_type: 'payments', action: 'confirmed', links: { payment: 'PM123' }, details: { cause: 'payment_confirmed', description: 'Asha Rao paid' } }], SECRET)
    const r = verify(d)
    expect(r).toMatchObject({ ok: true, event: { kind: 'payments.confirmed', objectRef: 'PM123', hint: { resource: 'payments', action: 'confirmed', cause: 'payment_confirmed', events: 1, objects: 'PM123' } } })
    if (r.ok) { expect(r.event.eventId).toMatch(/^gocardless:[0-9a-f]{40}$/); expect(JSON.stringify(r.event)).not.toMatch(/Asha/) }
    const r2 = verify(sim.webhookRequest([{ id: 'EV001', resource_type: 'payments', action: 'confirmed', links: { payment: 'PM123' }, details: { cause: 'payment_confirmed', description: 'Asha Rao paid' } }], SECRET))
    expect(r.ok && r2.ok && r.event.eventId === r2.event.eventId).toBe(true)
  })
  it('a batch of events is one delivery: kind batch, its object only if all name the same one; unsigned, wrong, tampered, another secret, a wrong form of signature and an oversize body are refused (headers are read before the body)', () => {
    const d = sim.webhookRequest([{ id: 'EV1', resource_type: 'mandates', action: 'active', links: { mandate: 'MD1' }, details: { cause: 'mandate_activated' } }, { id: 'EV2', resource_type: 'payments', action: 'submitted', links: { payment: 'PM2' }, details: { cause: 'payment_submitted' } }], SECRET)
    expect(verify(d)).toMatchObject({ ok: true, event: { kind: 'batch', objectRef: 'MD1,PM2', hint: { events: 2, objects: 'MD1,PM2' } } })
    expect(hook.verify({ rawBody: Buffer.from(d.body), headers: {}, secret: SECRET, now: 0 })).toEqual({ ok: false, reason: 'unsigned' })
    expect(verify({ ...d, headers: { 'webhook-signature': '0'.repeat(64) } })).toEqual({ ok: false, reason: 'bad-signature' })
    expect(verify(d, 'another-secret-00000000001')).toEqual({ ok: false, reason: 'bad-signature' })
    expect(verify({ ...d, body: d.body.replace('active', 'cancelled') })).toEqual({ ok: false, reason: 'bad-signature' })
    expect(verify({ ...d, headers: { 'webhook-signature': Buffer.from(createHmac('sha256', SECRET).update(d.body).digest()).toString('base64') } })).toEqual({ ok: false, reason: 'bad-signature' })
    const big = { headers: { 'webhook-signature': '0'.repeat(64) }, body: ' '.repeat(hook.maxBytes + 1) }
    expect(verify(big)).toEqual({ ok: false, reason: 'malformed' })
    const sign = (body: string) => ({ headers: { 'webhook-signature': createHmac('sha256', SECRET).update(body).digest('hex') }, body })
    for (const b of ['[]', '{"events":"x"}', '{"events":[]}', 'not json']) expect(verify(sign(b))).toEqual({ ok: false, reason: 'malformed' })
  })
})
