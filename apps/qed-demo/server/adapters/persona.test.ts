/**
 * Persona behind the Identity port: conformance against its simulator (loopback only; no real call, no real key). It holds what a provider with an idempotency
 * key of a stated window and a lookup by reference needs: a possible start is asked about, never repeated; and its webhook is Persona's documented signed scheme.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { CallFailure, idempotencyKey } from '../ports/common.ts'
import type { IdentityPort } from '../ports/identity.ts'
import type { SimHost } from '../../sim/host.ts'
import type { PersonaSim } from '../../sim/persona/index.ts'
import { abilities, adapter, proveCredential, STATE_TABLE } from './persona/index.ts'
import { hook, PERSONA_TOLERANCE_MS } from './persona/hook.ts'
import { outboundLog } from './outbound.ts'
import { against, simHostWithAll } from './test-support.ts'

let host: SimHost
let sim: PersonaSim
beforeAll(async () => { host = await simHostWithAll(); sim = host.provider<PersonaSim>('persona') })
afterAll(async () => { await host.close() })
beforeEach(() => { host.reset(); outboundLog.length = 0; sim.now = Date.now })

const settings = { templateBasic: 'itmpl_basicbasic01', templateDocument: 'itmpl_documentdoc01', templateDocumentAndLiveness: 'itmpl_livenessliv01' }
const start = (n: string, o: { tier?: 'basic' | 'document' | 'document-and-liveness'; returnUrl?: string } = {}) => ({ personRef: 'person_opaque_1', tier: o.tier ?? 'document-and-liveness', returnUrl: o.returnUrl ?? 'https://qed.example/verify/done', idempotencyKey: idempotencyKey(`idv:${n}-00000001`) })
const instance = (secret: string | null = sim.apiKey, s: Record<string, string> = settings) => against(host, 'persona', { secret, settings: s })
const port = (secret?: string | null): IdentityPort => instance(secret).ports.identity as IdentityPort

describe('Persona behind the Identity port', () => {
  it('starts a check with the tier\'s template, the return address, QED\'s key as the idempotency key and as the reference, and hands back the hosted link', async () => {
    const c = await port().startCheck(start('a'))
    expect(c.checkId).toMatch(/^inq_/)
    expect(c.redirectUrl).toMatch(/^https:\/\/inquiry\.withpersona\.com\/verify\?code=/)
    expect(sim.inquiries).toHaveLength(1)
    expect(sim.inquiries[0]).toMatchObject({ templateId: 'itmpl_livenessliv01', referenceId: 'idv:a-00000001', redirectUri: 'https://qed.example/verify/done', status: 'created' })
    expect(outboundLog.map((l) => [l.adapter, l.method])).toEqual([['persona', 'POST']])
  })
  it('the same key twice is one inquiry (Persona keeps the first answer), and another body under the key is refused', async () => {
    const a = await port().startCheck(start('b')), b = await port().startCheck(start('b'))
    expect(b.checkId).toBe(a.checkId)
    expect(sim.inquiries).toHaveLength(1)
    await expect(port().startCheck(start('b', { tier: 'basic' }))).rejects.toMatchObject({ kind: 'in-doubt' }) // a 409 is in doubt, never "refused"
    expect(sim.inquiries).toHaveLength(1)
  })
  it('a key older than the documented 24 hours is pruned: the same key then makes a second inquiry, which is why the lookup runs first', async () => {
    await port().startCheck(start('c'))
    sim.now = () => Date.now() + 25 * 3_600_000
    await port().startCheck(start('c'))
    expect(sim.inquiries).toHaveLength(2)
    expect(abilities.idempotency).toEqual({ supported: true, windowMs: 24 * 3_600_000 })
  })
  it('reads the state in QED\'s words; an unknown Persona status is unknown, never guessed', async () => {
    const c = await port().startCheck(start('d'))
    const want: [string, string][] = [['created', 'created'], ['pending', 'in-progress'], ['completed', 'in-progress'], ['needs_review', 'needs-review'], ['approved', 'verified'], ['declined', 'rejected'], ['failed', 'rejected'], ['expired', 'expired'], ['a_status_added_next_year', 'unknown']]
    for (const [theirs, ours] of want) { sim.decide(c.checkId, theirs); expect((await port().getCheck(c.checkId)).state, theirs).toBe(ours) }
    expect(Object.keys(STATE_TABLE).sort()).toEqual(['approved', 'completed', 'created', 'declined', 'expired', 'failed', 'needs_review', 'pending'])
    expect((await port().getCheck(c.checkId)).tier).toBe('document-and-liveness')
  })
  it('the tier is read back from the template that ran; a template it does not know is the lowest tier', async () => {
    const c = await port().startCheck(start('e', { tier: 'document' }))
    expect((await port().getCheck(c.checkId)).tier).toBe('document')
    expect((await (instance(sim.apiKey, {}).ports.identity as IdentityPort).getCheck(c.checkId)).tier).toBe('basic')
  })
  it('keeps verified attributes only from an approved check, and only name, birth date and address (no number, no picture)', async () => {
    const c = await port().startCheck(start('f'))
    sim.decide(c.checkId, 'pending', { 'name-first': 'Alexander', 'name-last': 'Sample', birthdate: '1977-07-17', 'document-number': 'XYZ123456' })
    expect(await port().attributes(c.checkId)).toEqual([])
    sim.decide(c.checkId, 'approved', { 'address-street-1': '600 Market St', 'address-city': 'San Francisco', 'address-subdivision': 'CA', 'address-postal-code': '94105', 'address-country-code': 'US' })
    const a = await port().attributes(c.checkId)
    expect(a.map((x) => [x.name, x.value])).toEqual([['legal-name', 'Alexander Sample'], ['date-of-birth', '1977-07-17'], ['address', '600 Market St, San Francisco, CA, 94105, US']])
    expect(JSON.stringify(a)).not.toMatch(/XYZ123456/)
  })
  it('a start that may have happened is asked about by QED\'s reference: found after a cut connection, and a definite not-found when it never arrived', async () => {
    host.fault('persona', { kind: 'drop-after' })
    await expect(port().startCheck(start('g'))).rejects.toMatchObject({ name: 'CallFailure', kind: 'in-doubt' })
    expect(sim.inquiries).toHaveLength(1)
    const found = await instance().lookup!('identity', 'startCheck', 'idv:g-00000001', {})
    expect(found).toMatchObject({ providerRef: sim.inquiries[0]!.id })
    expect(sim.inquiries).toHaveLength(1)
    host.fault('persona', { kind: 'refuse-before' })
    await expect(port().startCheck(start('h'))).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(await instance().lookup!('identity', 'startCheck', 'idv:h-00000001', {})).toBeNull()
    expect(await instance().lookup!('identity', 'verifyTaxId', 'idv:h-00000001', {})).toBeNull()
  })
  it('classifies what Persona answers: a wrong key is refused, a rate limit is in doubt (only the transport says not-sent), a server error leaves it in doubt', async () => {
    await expect(port('persona_sandbox_wrongwrongwrong').startCheck(start('i'))).rejects.toMatchObject({ kind: 'refused' })
    host.fault('persona', { kind: 'status', status: 429, text: '{"errors":[{"title":"rate limited"}]}' })
    await expect(port().startCheck(start('j'))).rejects.toMatchObject({ kind: 'in-doubt' })
    host.fault('persona', { kind: 'status', status: 500, text: '{"errors":[]}' })
    await expect(port().startCheck(start('k'))).rejects.toMatchObject({ kind: 'in-doubt' })
    host.fault('persona', { kind: 'status', status: 200, text: '<html>not json</html>' })
    await expect(port().getCheck('inq_abcd1234')).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(sim.inquiries).toHaveLength(0)
  })
  it('sends nothing for a tier with no template, a bad return address, a tax number, or an id that is not an inquiry\'s', async () => {
    const p = instance(sim.apiKey, { templateBasic: 'itmpl_basicbasic01' }).ports.identity as IdentityPort
    await expect(p.startCheck(start('l'))).rejects.toMatchObject({ kind: 'refused' })
    await expect(port().startCheck(start('m', { returnUrl: 'http://evil.example/x' }))).rejects.toMatchObject({ kind: 'refused' })
    await expect(port().startCheck(start('n', { returnUrl: 'not an address' }))).rejects.toMatchObject({ kind: 'refused' })
    await expect(port().verifyTaxId({ personRef: 'p', holder: { name: 'H', accountRef: 'ABCDE1234A', institution: null, country: 'IN', email: null, phone: null, dateOfBirth: null }, consent: true, reason: 'account-opening', idempotencyKey: idempotencyKey('tax:a-00000001') })).rejects.toBeInstanceOf(CallFailure)
    await expect(port().getCheck('../../etc/passwd')).rejects.toMatchObject({ kind: 'refused' })
    expect(host.seen.persona ?? 0).toBe(0)
  })
  it('proves a credential by its documented prefix only, and refuses to be built without one', () => {
    expect(proveCredential('persona_sandbox_8f3a1c2d-aaaa-bbbb')).toBe('test')
    expect(proveCredential('persona_production_8f3a1c2d-aaaa')).toBe('live')
    for (const bad of ['', 'persona_sandbox_', 'sandbox_8f3a1c2d11', 'persona_staging_8f3a1c2d']) expect(proveCredential(bad), bad).toBe('unknown')
    expect(() => adapter.create({ baseUrl: 'https://api.withpersona.com', secret: null, transport: fetch, now: Date.now, settings })).toThrow(/needs its API key/)
    expect(() => against(host, 'persona', { secret: null, settings })).not.toThrow() // the simulator gets its own key
    expect(adapter.flavours['test-environment']!.baseUrl).toBe('https://api.withpersona.com')
  })
})

describe('Persona webhooks (its documented scheme: an HMAC over "<t>.<body>", one set per active secret)', () => {
  const SECRET = 'wbhsec_this_mode_secret_0001', OTHER = 'wbhsec_another_mode_secret_02'
  const ev = { name: 'inquiry.approved', inquiryId: 'inq_2CVZ4HyVg7qaboXz2PUHknAn', status: 'approved' }
  const req = (secrets: string[], over: { body?: string; now?: number; at?: number } = {}) => {
    const w = sim.webhookRequest(ev, secrets, over.at)
    return { rawBody: Buffer.from(over.body ?? w.body), headers: w.headers as Record<string, string | undefined>, secret: SECRET, now: over.now ?? Date.now() }
  }
  it('accepts a good signature and keeps only the event name and the status', () => {
    const r = hook.verify(req([SECRET]))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.event).toMatchObject({ objectRef: ev.inquiryId, kind: 'inquiry.approved', hint: { name: 'inquiry.approved', status: 'approved' } })
    expect(r.event.eventId).toMatch(/^persona:evt_/)
  })
  it('accepts the request when ANY set matches (a rotation), and refuses when none does', () => {
    expect(hook.verify(req([OTHER, SECRET])).ok).toBe(true)
    expect(hook.verify(req([OTHER]))).toEqual({ ok: false, reason: 'bad-signature' })
  })
  it('refuses a body changed by one byte, a missing or odd header, and a date outside the window', () => {
    const good = req([SECRET])
    expect(hook.verify({ ...good, rawBody: Buffer.from(good.rawBody.toString('utf8').replace('approved', 'declined')) })).toEqual({ ok: false, reason: 'bad-signature' })
    expect(hook.verify({ ...good, headers: {} })).toEqual({ ok: false, reason: 'unsigned' })
    expect(hook.verify({ ...good, headers: { 'persona-signature': 'garbage' } })).toEqual({ ok: false, reason: 'malformed' })
    expect(hook.verify({ ...good, headers: { 'persona-signature': 't=1,v1=abc' } })).toEqual({ ok: false, reason: 'malformed' })
    const old = Math.floor(Date.now() / 1000) - 40 * 3600
    expect(hook.verify(req([SECRET], { at: old }))).toEqual({ ok: false, reason: 'stale' })
    expect(PERSONA_TOLERANCE_MS).toBe(33 * 3_600_000)
  })
  it('signs over the raw bytes, not a decoded string: a signed body that is not UTF-8 passes the signature and fails as malformed', () => {
    const raw = Buffer.from([0x7b, 0xff, 0xfe, 0x7d]), at = Math.floor(Date.now() / 1000)
    const sig = `t=${at},v1=${createHmac('sha256', SECRET).update(`${at}.`).update(raw).digest('hex')}`
    expect(hook.verify({ rawBody: raw, headers: { 'persona-signature': sig }, secret: SECRET, now: Date.now() })).toEqual({ ok: false, reason: 'malformed' })
  })
  it('refuses an oversized body', () => {
    const good = req([SECRET])
    expect(hook.verify({ ...good, rawBody: Buffer.alloc(1_000_001) })).toEqual({ ok: false, reason: 'malformed' })
  })
  it('refuses a signed body that is not an event', () => {
    const w = sim.webhookRequest(ev, [SECRET])
    const bad = JSON.stringify({ data: { id: 'x' } })
    const at = Math.floor(Date.now() / 1000)
    const sig = require_hmac(SECRET, at, bad)
    expect(hook.verify({ rawBody: Buffer.from(bad), headers: { 'persona-signature': sig }, secret: SECRET, now: Date.now() })).toEqual({ ok: false, reason: 'malformed' })
    expect(w.body.length).toBeGreaterThan(0)
  })
})

import { createHmac } from 'node:crypto'
function require_hmac(secret: string, t: number, body: string): string { return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}` }
