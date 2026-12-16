/**
 * The Postmark adapter behind the Message port: conformance against its simulator, no real send in any test (loopback only; the documented test token is
 * the only credential used). It holds what a message provider with NO idempotency needs: the same request twice is two messages, so a send that may have
 * happened is looked up by QED's reference and never sent again; and its webhook is Postmark's documented Basic credential, with a derived event id.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { CallFailure, idempotencyKey } from '../ports/common.ts'
import type { MessagePort } from '../ports/message.ts'
import type { SimHost } from '../../sim/host.ts'
import type { PostmarkSim } from '../../sim/postmark/index.ts'
import { adapter, POSTMARK_TEST_TOKEN, proveCredential } from './postmark/index.ts'
import { hook } from './postmark/hook.ts'
import { outboundLog } from './outbound.ts'
import { against, simHostWithAll } from './test-support.ts'

let host: SimHost
let sim: PostmarkSim
beforeAll(async () => { host = await simHostWithAll(); sim = host.provider<PostmarkSim>('postmark') })
afterAll(async () => { await host.close() })
beforeEach(() => { host.reset(); outboundLog.length = 0 })

const mail = (n: string) => ({ channel: 'email' as const, to: 'someone@example.com', subject: `Subject ${n}`, body: 'Hello. Open the page to continue.', purpose: 'test', idempotencyKey: idempotencyKey(`msg:${n}-00000001`) })
const instance = (secret: string | null = sim.token) => against(host, 'postmark', { secret, settings: { from: 'QED <no-reply@mail.example.com>' } })
const port = (secret?: string | null): MessagePort => instance(secret).ports.message as MessagePort

describe('Postmark behind the Message port', () => {
  it('sends through the existing email path and the provider holds the message with QED\'s reference as metadata', async () => {
    const r = await port().send(mail('a'))
    expect(r.providerRef).toMatch(/^[0-9a-f]{8}-/)
    expect(sim.messages).toHaveLength(1)
    expect(sim.messages[0]!.metadata).toEqual({ qed_ref: 'msg:a-00000001' })
    expect(sim.messages[0]!.to).toBe('someone@example.com')
    expect(outboundLog.map((l) => [l.adapter, l.method])).toEqual([['postmark', 'POST']])
  })
  it('looks a send up by QED\'s own reference, and a reference never sent is a definite not found', async () => {
    const r = await port().send(mail('b'))
    expect(await port().lookup('msg:b-00000001')).toMatchObject({ providerRef: r.providerRef, status: 'sent' })
    expect(await port().lookup('msg:never-0000001')).toBeNull()
    expect(await instance().lookup!('message', 'send', 'msg:b-00000001', {})).toMatchObject({ providerRef: r.providerRef })
    expect(await instance().lookup!('message', 'send', 'msg:never-0000001', {})).toBeNull()
  })
  it('has no idempotency, as documented: the same key sent twice is TWO messages (so a possible send is looked up, never repeated)', async () => {
    await port().send(mail('c')); await port().send(mail('c'))
    expect(sim.messages).toHaveLength(2)
  })
  it('a connection cut after the provider acted is in doubt, and the lookup settles it without a second send', async () => {
    host.fault('postmark', { kind: 'drop-after' })
    await expect(port().send(mail('d'))).rejects.toMatchObject({ name: 'CallFailure', kind: 'in-doubt' })
    expect(sim.messages).toHaveLength(1)
    const found = await instance().lookup!('message', 'send', 'msg:d-00000001', {})
    expect(found).not.toBeNull()
    expect(sim.messages).toHaveLength(1)
  })
  it('a provider that did not act: the lookup is a definite not found, and only then may the caller decide', async () => {
    host.fault('postmark', { kind: 'refuse-before' })
    await expect(port().send(mail('e'))).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(sim.messages).toHaveLength(0)
    expect(await instance().lookup!('message', 'send', 'msg:e-00000001', {})).toBeNull()
  })
  it('refusals are final and carry a fixed reading, not Postmark\'s text', async () => {
    await expect(port('wrong-token-00001').send(mail('f'))).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/server token was not accepted/) })
    sim.inactive.add('someone@example.com')
    await expect(port().send(mail('g'))).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/inactive/) })
    await expect(port().send({ ...mail('h'), channel: 'sms' })).rejects.toMatchObject({ kind: 'refused' })
    await expect(port().send({ ...mail('i'), subject: '' })).rejects.toBeInstanceOf(CallFailure)
    expect(sim.messages).toHaveLength(0)
  })
  it('the documented test token validates and delivers nothing', async () => {
    const r = await port(POSTMARK_TEST_TOKEN).send(mail('j'))
    expect(r.providerRef).toBeTruthy()
    expect(sim.messages).toHaveLength(0)
  })
  it('a message older than the provider\'s retention cannot be looked up (the window is a flag, not a hope)', async () => {
    await port().send(mail('k'))
    sim.now = () => Date.now() + 46 * 86_400_000
    expect(await port().lookup('msg:k-00000001')).toBeNull()
    sim.now = Date.now
    expect(adapter.abilities.retentionMs).toBe(45 * 86_400_000)
  })
  it('proves a credential by its documented format only', () => {
    expect(proveCredential(POSTMARK_TEST_TOKEN)).toBe('test')
    expect(proveCredential('8c5a1f3e-1b2d-4e5f-9a0b-1c2d3e4f5a6b')).toBe('live')
    expect(proveCredential('postmark_api_test')).toBe('unknown')
    expect(proveCredential('')).toBe('unknown')
  })
})

describe('Postmark webhooks (its documented scheme: a Basic credential, no signature)', () => {
  const SECRET = 'hookuser:hookpass-for-this-mode'
  const body = { RecordType: 'Delivery', MessageStream: 'outbound', MessageID: '883953f4-6105-42a2-a16a-77a8eac79483', Recipient: 'margareth@nasa.com', Tag: 'welcome', DeliveredAt: '2026-11-05T16:33:54.9070259Z', Details: '250 OK', Metadata: { a: 'b' } }
  const req = (b: unknown, basic = SECRET) => { const w = sim.webhookRequest(b as Record<string, unknown>, basic); return { rawBody: Buffer.from(w.body), headers: w.headers as Record<string, string | undefined>, secret: SECRET, now: Date.now() } }
  it('accepts the credential and keeps only the allow-listed fields (no recipient, no metadata)', () => {
    const r = hook.verify(req(body))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.event.objectRef).toBe(body.MessageID)
    expect(r.event.eventId).toBe(`postmark:Delivery:${body.MessageID}:${body.DeliveredAt}`)
    expect(JSON.stringify(r.event)).not.toMatch(/nasa|Details|welcome|"a":"b"/)
    expect(r.event.eventTime).toBe(Date.parse(body.DeliveredAt))
  })
  it('refuses no credential, a wrong one, another scheme, a body that is not JSON or not an event', () => {
    expect(hook.verify({ ...req(body), headers: {} })).toEqual({ ok: false, reason: 'unsigned' })
    expect(hook.verify({ ...req(body), headers: { authorization: 'Bearer abc' } })).toEqual({ ok: false, reason: 'unsigned' })
    expect(hook.verify(req(body, 'hookuser:another-mode-secret'))).toEqual({ ok: false, reason: 'bad-signature' })
    expect(hook.verify({ ...req(body), rawBody: Buffer.from('not json') })).toEqual({ ok: false, reason: 'malformed' })
    expect(hook.verify(req({ RecordType: 'Nonsense', MessageID: body.MessageID }))).toEqual({ ok: false, reason: 'malformed' })
    expect(hook.verify(req({ RecordType: 'Delivery' }))).toEqual({ ok: false, reason: 'malformed' })
    expect(hook.verify(req([1, 2]))).toEqual({ ok: false, reason: 'malformed' })
  })
  it('documents that it has no timestamp to bound', () => { expect(hook.toleranceMs).toBeNull(); expect(hook.scheme).toMatch(/does not sign/) })
})
