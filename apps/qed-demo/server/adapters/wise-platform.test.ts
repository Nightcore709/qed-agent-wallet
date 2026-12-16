/**
 * The cross-border adapter against its simulator (ADR-3 section 8), on every run: a quote with its fee, rate and expiry; a transfer made once however often the same
 * QED reference is sent (the provider's documented idempotency); the provider's statuses on QED's payment machine; a cancel only before funds arrive; every refusal and
 * cut classified. The REAL sandbox was not run (no key): NOT VERIFIED against it. The transfer is never FUNDED here (a partner agreement): it waits in `created`.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { money } from '../../shared/currency.ts'
import { idempotencyKey } from '../ports/common.ts'
import type { CrossBorderPort } from '../ports/cross-border.ts'
import { MACHINES, mapProviderState } from '../ports/states.ts'
import type { SimHost } from '../../sim/host.ts'
import { SIM_PROFILE, type WiseSim } from '../../sim/wise-platform/index.ts'
import { adapter, STATUS, uuidOf } from './wise-platform/index.ts'
import { outboundLog } from './outbound.ts'
import { unreachable } from './markets-test-support.ts'
import { against, simHostWithAll } from './test-support.ts'

let host: SimHost, sim: WiseSim, port: CrossBorderPort
beforeAll(async () => { host = await simHostWithAll(); sim = host.provider<WiseSim>('wise-platform'); port = against(host, 'wise-platform').ports['cross-border'] as CrossBorderPort })
afterAll(async () => { await host.close() })
beforeEach(() => { host.reset(); outboundLog.length = 0 })
let n = 0
const key = (): ReturnType<typeof idempotencyKey> => idempotencyKey(`xb:wise-${String(++n).padStart(8, '0')}`)
const P = SIM_PROFILE
const quote = (o: object = {}) => port.quote({ account: P, send: money('GBP', 100_000n), receiveCurrency: 'USD', route: 'BANK_TRANSFER', idempotencyKey: key(), ...o })
const beneficiary = { name: 'Asha Rao', accountRef: '8692237', country: 'US', institution: null, email: null, phone: null, dateOfBirth: null }

describe('quote, send, track, return', () => {
  it('a quote has the provider\'s rate as text, the total price from the enabled payment option as the fee, the amount received, and its expiry', async () => {
    const q = await quote()
    expect(q).toMatchObject({ send: money('GBP', 100_000n), receive: money('USD', 129_285n), fee: money('GBP', 100n * 5n + 50n), rate: '1.3', expiresAt: sim.now + 30 * 60_000 })
  })
  it('a transfer is made from the quote and starts `created` (waiting for funds); tracking follows the provider\'s statuses', async () => {
    const q = await quote()
    const p = await port.send({ account: P, amount: q.send, quoteId: q.quoteId, beneficiary, purposeCode: 'FAMILY', idempotencyKey: key() })
    expect(p).toMatchObject({ state: 'created', expectedValueDate: null })
    expect(sim.transfers[0]).toMatchObject({ targetAccount: 8692237, quoteUuid: q.quoteId, details: { transferPurpose: 'FAMILY' } })
    const id = Number(p.paymentId)
    for (const [status, state] of [['processing', 'submitted'], ['funds_converted', 'submitted'], ['outgoing_payment_sent', 'settled'], ['bounced_back', 'returned'], ['funds_refunded', 'returned']] as const) {
      sim.advance(id, status)
      expect((await port.track(p.paymentId)).state, status).toBe(state)
    }
    sim.advance(id, 'sent_to_the_moon')
    expect((await port.track(p.paymentId)).state).toBe('unknown')
  })
  it('every mapped status is a state of the payment machine and an unlisted one is unknown with an alert', () => {
    for (const [k, v] of Object.entries(STATUS)) expect(MACHINES.payment.states, k).toContain(v)
    expect(mapProviderState('payment', STATUS, 'unknown')).toEqual({ state: 'unknown', alert: true })
  })
  it('sending the same reference again is the SAME transfer (documented), and the provider-side id is a stable UUID made from the key', async () => {
    const q = await quote(); const k = key()
    const a = await port.send({ account: P, amount: q.send, quoteId: q.quoteId, beneficiary, purposeCode: 'FAMILY', idempotencyKey: k })
    const b = await port.send({ account: P, amount: q.send, quoteId: q.quoteId, beneficiary, purposeCode: 'FAMILY', idempotencyKey: k })
    expect(b.paymentId).toBe(a.paymentId)
    expect(sim.transfers).toHaveLength(1)
    expect(uuidOf(k)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(uuidOf(k)).toBe(uuidOf(k)); expect(uuidOf(key())).not.toBe(uuidOf(k))
  })
  it('a return is a cancel: allowed before funds arrive; after that the provider answers 409, which is in doubt by rule and QED keeps the payment as it is', async () => {
    const q = await quote()
    const p = await port.send({ account: P, amount: q.send, quoteId: q.quoteId, beneficiary, purposeCode: 'FAMILY', idempotencyKey: key() })
    expect(await port.returnPayment({ account: P, paymentId: p.paymentId, reason: 'changed my mind', idempotencyKey: key() })).toMatchObject({ state: 'failed' })
    const q2 = await quote()
    const p2 = await port.send({ account: P, amount: q2.send, quoteId: q2.quoteId, beneficiary, purposeCode: 'FAMILY', idempotencyKey: key() })
    sim.advance(Number(p2.paymentId), 'processing')
    await expect(port.returnPayment({ account: P, paymentId: p2.paymentId, reason: 'late', idempotencyKey: key() })).rejects.toMatchObject({ kind: 'in-doubt', detail: { status: 409, code: 'transfer.cancellation.not.allowed' } })
  })
})

describe('refusals and faults', () => {
  it('a bad route, a zero amount, a recipient that is not an id, a country that is not two letters and a missing profile are refused with nothing sent', async () => {
    await expect(quote({ route: 'CARRIER_PIGEON' })).rejects.toMatchObject({ kind: 'refused' })
    await expect(quote({ send: money('GBP', 0n) })).rejects.toMatchObject({ kind: 'refused' })
    for (const b of [{ ...beneficiary, accountRef: 'abc' }, { ...beneficiary, country: 'usa' }, { ...beneficiary, name: ' ' }]) {
      await expect(port.send({ account: P, amount: money('GBP', 100n), quoteId: 'x', beneficiary: b, purposeCode: 'FAMILY', idempotencyKey: key() })).rejects.toMatchObject({ kind: 'refused' })
    }
    await expect(port.send({ account: P, amount: money('GBP', 100n), quoteId: 'x', beneficiary, purposeCode: 'family please', idempotencyKey: key() })).rejects.toMatchObject({ kind: 'refused' })
    await expect(port.quote({ account: 'abc', send: money('GBP', 100n), receiveCurrency: 'USD', route: 'BANK_TRANSFER', idempotencyKey: key() })).rejects.toMatchObject({ kind: 'refused' })
        expect(host.seen['wise-platform'] ?? 0).toBe(0)
  })
  it('the provider\'s refusals are final: an unavailable route, an expired quote, a quote used twice, an unknown transfer', async () => {
    await expect(quote({ receiveCurrency: 'JPY' })).rejects.toMatchObject({ kind: 'refused', detail: { code: 'quote.route.unavailable' } })
    const q = await quote()
    await port.send({ account: P, amount: q.send, quoteId: q.quoteId, beneficiary, purposeCode: 'FAMILY', idempotencyKey: key() })
    await expect(port.send({ account: P, amount: q.send, quoteId: q.quoteId, beneficiary, purposeCode: 'FAMILY', idempotencyKey: key() })).rejects.toMatchObject({ kind: 'in-doubt', detail: { code: 'quote.already.used' } }) // a resend meets this after a transfer that worked: in doubt, never final
    const q2 = await quote(); sim.now += 31 * 60_000
    await expect(port.send({ account: P, amount: q2.send, quoteId: q2.quoteId, beneficiary, purposeCode: 'FAMILY', idempotencyKey: key() })).rejects.toMatchObject({ kind: 'in-doubt', detail: { code: 'quote.expired' } })
    await expect(port.track('404404')).rejects.toMatchObject({ kind: 'refused', detail: { status: 404 } })
  })
  it('a connection cut as it is made is in doubt (only an address nothing listens at is not sent); a rate limit is in doubt; a cut after the provider acted is in doubt, and sending the same reference again makes no second transfer', async () => {
    const q = await quote(); const k = key()
    host.fault('wise-platform', { kind: 'refuse-before' })
    await expect(port.send({ account: P, amount: q.send, quoteId: q.quoteId, beneficiary, purposeCode: 'FAMILY', idempotencyKey: k })).rejects.toMatchObject({ kind: 'in-doubt' })
    host.fault('wise-platform', { kind: 'status', status: 429 })
    await expect(port.send({ account: P, amount: q.send, quoteId: q.quoteId, beneficiary, purposeCode: 'FAMILY', idempotencyKey: k })).rejects.toMatchObject({ kind: 'in-doubt' })
    host.fault('wise-platform', { kind: 'drop-after' })
    await expect(port.send({ account: P, amount: q.send, quoteId: q.quoteId, beneficiary, purposeCode: 'FAMILY', idempotencyKey: k })).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(sim.transfers).toHaveLength(1)
    const again = await port.send({ account: P, amount: q.send, quoteId: q.quoteId, beneficiary, purposeCode: 'FAMILY', idempotencyKey: k })
    expect(again.paymentId).toBe(String(sim.transfers[0]!.id))
    expect(sim.transfers).toHaveLength(1)
  })
})

describe('the transport alone says not sent', () => {
  it('an address nothing listens at is `not-sent`: no byte was written, so trying again is safe', async () => {
    const dead = (await unreachable('wise-platform', { profileId: SIM_PROFILE })).ports['cross-border'] as any
    await expect(dead.quote({ account: P, send: money('GBP', 100n), receiveCurrency: 'USD', route: 'BANK_TRANSFER', idempotencyKey: key() })).rejects.toMatchObject({ name: 'CallFailure', kind: 'not-sent' })
  })
})

describe('one account per household, ids as text, one payment option (review M3, M7)', () => {
  it('the receive amount and the fee come from the SAME payment option, not from the quote\'s top level', async () => {
    sim.topLevelTargetOffset = 777 // the quote's own targetAmount differs from the chosen option's: the option is what is charged
    const q = await quote()
    expect(q.receive).toEqual(money('USD', 129_285n))
  })
  it('a recipient id beyond the safe integers goes to the provider exactly as the text it is', async () => {
    const q = await quote()
    await port.send({ account: P, amount: q.send, quoteId: q.quoteId, beneficiary: { ...beneficiary, accountRef: '9007199254740993' }, purposeCode: 'FAMILY', idempotencyKey: key() })
    expect(sim.rawTargetAccounts).toEqual(['9007199254740993'])
  })
  it('a profile other than the one the request names is never used; a profile the provider does not know is its refusal', async () => {
    await expect(quote({ account: '555' })).rejects.toMatchObject({ kind: 'refused', detail: { status: 404 } })
  })
  it('a payment whose reply sells another amount than the request is in doubt (the request\'s amount must equal the quote\'s)', async () => {
    const q = await quote()
    sim.skewSource = 1
    await expect(port.send({ account: P, amount: q.send, quoteId: q.quoteId, beneficiary, purposeCode: 'FAMILY', idempotencyKey: key() })).rejects.toMatchObject({ kind: 'in-doubt' })
  })
})

describe('a resend after a lost answer, and exactness (round 3)', () => {
  it('a resend that meets 401, 403, an expired quote or a used quote is in doubt, for a send and for a cancel', async () => {
    const q = await quote(); const k = key()
    for (const status of [401, 403]) {
      host.fault('wise-platform', { kind: 'status', status })
      await expect(port.send({ account: P, amount: q.send, quoteId: q.quoteId, beneficiary, purposeCode: 'FAMILY', idempotencyKey: k }), String(status)).rejects.toMatchObject({ kind: 'in-doubt' })
      host.fault('wise-platform', { kind: 'status', status })
      await expect(port.returnPayment({ account: P, paymentId: '1', reason: 'x', idempotencyKey: key() }), String(status)).rejects.toMatchObject({ kind: 'in-doubt' })
    }
    host.fault('wise-platform', { kind: 'drop-after' })
    await expect(port.send({ account: P, amount: q.send, quoteId: q.quoteId, beneficiary, purposeCode: 'FAMILY', idempotencyKey: k })).rejects.toMatchObject({ kind: 'in-doubt' })
    sim.now += 31 * 60_000 // the window of the quote has passed: the resend meets quote.expired, or replays the transfer
    const again = await port.send({ account: P, amount: q.send, quoteId: q.quoteId, beneficiary, purposeCode: 'FAMILY', idempotencyKey: k }).catch((e: { kind: string }) => e)
    expect((again as { kind?: string }).kind).not.toBe('refused')
    expect(sim.transfers).toHaveLength(1)
    await expect(port.returnPayment({ account: P, paymentId: String(sim.transfers[0]!.id), reason: 'x', idempotencyKey: key() })).resolves.toMatchObject({ state: 'failed' })
    await expect(port.returnPayment({ account: P, paymentId: String(sim.transfers[0]!.id), reason: 'x', idempotencyKey: key() })).rejects.toMatchObject({ kind: 'in-doubt' }) // a resent cancel
  })
  it('the received amount is in the currency asked; a transfer reply with no source value is in doubt; no payment option is chosen but the one asked for', async () => {
    sim.optionTargetCurrency = 'EUR'
    await expect(quote()).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/currency/) })
    sim.optionTargetCurrency = null
    sim.onlyDisabledOptions = true
    await expect(quote()).rejects.toMatchObject({ kind: 'in-doubt' }) // never falls back to "any enabled" option
    sim.onlyDisabledOptions = false
    const q = await quote()
    sim.omitSourceValue = true
    await expect(port.send({ account: P, amount: q.send, quoteId: q.quoteId, beneficiary, purposeCode: 'FAMILY', idempotencyKey: key() })).rejects.toMatchObject({ kind: 'in-doubt', message: expect.stringMatching(/source value/) })
  })
})

describe('the module', () => {
  it('declares what its documentation says: idempotency with no window stated, no lookup; the API version is in the constant addresses', () => {
    expect(adapter.abilities).toMatchObject({ lookupByReference: false, idempotency: { supported: true, windowMs: null } })
    expect(adapter.flavours['test-environment']).toMatchObject({ baseUrl: 'https://api.wise-sandbox.com/2026Q4', hosts: ['api.wise-sandbox.com'] })
    expect(adapter.flavours.live).toMatchObject({ baseUrl: 'https://api.wise.com/2026Q4', hosts: ['api.wise.com'] })
  })
  it('reaches only the simulator\'s own origin', async () => {
    await quote()
    expect(outboundLog.every((l) => l.adapter === 'wise-platform' && l.origin === host.origin)).toBe(true)
  })
})
