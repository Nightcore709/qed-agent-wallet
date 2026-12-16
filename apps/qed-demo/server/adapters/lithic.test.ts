/**
 * The Lithic adapter behind the Card port: its contract against its simulator, over real HTTP on loopback (ADR-3 section 8). No test reaches
 * Lithic: a hosted flavour is exercised only with a transport that fails the test if it is called. NOT VERIFIED against Lithic's real Sandbox
 * (no key is placed; no account exists). What it holds:
 *   - only the last four digits leave the adapter: never the card number, the security code, the expiry or a token's device number;
 *   - idempotency as Lithic documents it (30 days on POST /v1/cards; another body 422; a replay after a change 409, which is in doubt);
 *   - the lead's rule of 10 Dec: only the shared transport decides "not sent"; 408, 409, 425, 429 and 5xx are in doubt; an answer that lacks the
 *     reference QED needs is in doubt, never refused; a documented refusal (400, 401, 404, 422) is final;
 *   - every in-doubt change is settled by asking (a lookup by QED's reference alone), and nothing is sent twice;
 *   - 3-D Secure answered out of band by the program, with Lithic's documented test value (a merchant named CHALLENGE);
 *   - the webhook scheme (Standard Webhooks) over the exact bytes, headers checked before the body, and an allow-listed hint.
 */
import { createServer } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { CallFailure, idempotencyKey, NotFound } from '../ports/common.ts'
import { cardCallKey, type CardPort } from '../ports/card.ts'
import { money } from '../../shared/currency.ts'
import { contentHash } from '../../shared/sha256.ts'
import type { SimHost } from '../../sim/host.ts'
import { SIMULATOR_KEY as SIM_KEY, type LithicSim } from '../../sim/lithic/index.ts'
import { adapter, createLithicWith, CREDENTIAL_PROOF, externalIdOf, IDEMPOTENCY_BY_OPERATION, LITHIC_LIVE, LITHIC_SANDBOX, memoOf, proveCredential, proveByLookup, SIMULATOR_KEY } from './lithic/index.ts'
import { PORT as CARD_PORT_DEF } from '../ports/card.ts'
import { DOCUMENTED_DPANS, DOCUMENTED_PANS } from '../../sim/lithic/index.ts'
import { headerProblem, hook, LITHIC_MAX_BYTES } from './lithic/hook.ts'
import { outboundFor, outboundLog } from './outbound.ts'
import { FlavourRefused, selectFlavour } from './select.ts'
import { against, simHostWithAll } from './test-support.ts'
import type { AdapterInstance } from './types.ts'

let host: SimHost
let sim: LithicSim
beforeAll(async () => { host = await simHostWithAll(); sim = host.provider<LithicSim>('lithic') })
afterAll(async () => { await host.close() })
beforeEach(() => { host.reset(); sim.now = Date.now; outboundLog.length = 0 })

const inst = (): AdapterInstance => against(host, 'lithic')
const port = (): CardPort => inst().ports.card as CardPort
let seq = 0
const k = (op: string, target: string | null = null) => idempotencyKey(cardCallKey(op, target, `n${String(++seq).padStart(7, '0')}`))
const usd = (cents: number) => money('USD', cents)
const DETAILS = { givenName: 'Test', familyName: 'Holder', email: 'holder@example.com', phone: '+15555550100', address: { line1: '1 Main Street', line2: null, city: 'New York', region: 'NY', postalCode: '10001', country: 'USA' } }
/** An enrolment as the worker sends it: the details resolved from their reference, and the hash the approval signed (the lead, round 2). */
const PERSON = { personRef: 'person-0001', details: DETAILS, detailsHash: contentHash(DETAILS) }
/** A run of 15 to 19 digits that passes Luhn's check: the shape of a card or token number (a time in milliseconds is 13 digits). */
const cardLike = (text: string): string[] => (text.match(/\d{15,19}/g) ?? []).filter((d) => { let sum = 0; for (let i = 0; i < d.length; i++) { let x = Number(d[d.length - 1 - i]); if (i % 2) { x *= 2; if (x > 9) x -= 9 }; sum += x }; return sum % 10 === 0 })
const show = (v: unknown): string => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x))
/** Nothing that looks like a card number, and none of the numbers the simulator issued (card, security code with its expiry, token device number). */
const noCardData = (v: unknown): void => {
  const text = show(v)
  expect(cardLike(text)).toEqual([])
  for (const c of sim.cards) { expect(text).not.toContain(c.pan); expect(text).not.toMatch(new RegExp(`"cvv"|"pan"|"${c.exp_month}/`)) }
  for (const t of sim.tokenizations) expect(text).not.toContain(t.dpan)
}

async function aCard(o: { limit?: number } = {}) {
  const holder = await port().createCardholder({ ...PERSON, idempotencyKey: k('createCardholder') })
  const card = await port().issueCard({ cardholderId: holder.cardholderId, kind: 'virtual', spendLimit: o.limit ? usd(o.limit) : null, spendLimitPeriod: o.limit ? 'transaction' : null, idempotencyKey: k('issueCard') })
  return { holder, card }
}

describe('Lithic behind the Card port: cardholder and card', () => {
  it('enrols a cardholder (KYC exempt) and issues a virtual card; only the last four digits and the state leave the adapter', async () => {
    const { holder, card } = await aCard({ limit: 50_00 })
    expect(holder).toMatchObject({ state: 'accepted' })
    expect(card).toEqual({ cardId: sim.cards[0]!.token, last4: sim.cards[0]!.pan.slice(-4), state: 'active', kind: 'virtual', spendLimit: usd(50_00), spendLimitPeriod: 'transaction' })
    noCardData(card)
    expect(show(card)).not.toMatch(/pan|cvv|exp_/)
    expect(sim.holders[0]!.external_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(outboundLog.map((l) => [l.adapter, l.method])).toEqual([['lithic', 'POST'], ['lithic', 'GET'], ['lithic', 'POST']]) // the account is read from the cardholder, never carried in the row
  })
  it('honours Idempotency-Key as documented: the same request again is the same card; another body is refused (422)', async () => {
    const holder = await port().createCardholder({ ...PERSON, idempotencyKey: k('createCardholder') })
    const key = k('issueCard')
    const req = { cardholderId: holder.cardholderId, kind: 'virtual' as const, spendLimit: null, spendLimitPeriod: null, idempotencyKey: key }
    const a = await port().issueCard(req), b = await port().issueCard(req)
    expect(b.cardId).toBe(a.cardId)
    expect(sim.cards).toHaveLength(1)
    await expect(port().issueCard({ ...req, spendLimit: usd(10_00), spendLimitPeriod: 'month' })).rejects.toMatchObject({ name: 'CallFailure', kind: 'refused', detail: { status: 422 } })
    expect(sim.cards).toHaveLength(1)
  })
  it('a replay after the card was changed is 409, in doubt (not refused), and the lookup by QED\'s reference settles it without a second card', async () => {
    const holder = await port().createCardholder({ ...PERSON, idempotencyKey: k('createCardholder') })
    const key = k('issueCard')
    const req = { cardholderId: holder.cardholderId, kind: 'virtual' as const, spendLimit: null, spendLimitPeriod: null, idempotencyKey: key }
    const card = await port().issueCard(req)
    await port().freeze({ cardId: card.cardId, idempotencyKey: k('freeze', card.cardId) })
    await expect(port().issueCard(req)).rejects.toMatchObject({ kind: 'in-doubt', detail: { status: 409 } })
    expect(await inst().lookup!('card', 'issueCard', key, null)).toMatchObject({ providerRef: card.cardId, outcome: { cardId: card.cardId, state: 'frozen' } })
    expect(sim.cards).toHaveLength(1)
    expect(sim.cards[0]!.memo).toBe(memoOf(key))
  })
  it('freezes and unfreezes (a PATCH of the state); a cancelled card cannot be unfrozen; a card that does not exist is not found', async () => {
    const { card } = await aCard()
    expect((await port().freeze({ cardId: card.cardId, idempotencyKey: k('freeze', card.cardId) })).state).toBe('frozen')
    expect((await port().getCard(card.cardId)).state).toBe('frozen')
    expect((await port().unfreeze({ cardId: card.cardId, idempotencyKey: k('unfreeze', card.cardId) })).state).toBe('active')
    sim.cards[0]!.state = 'CLOSED'
    expect((await port().getCard(card.cardId)).state).toBe('cancelled')
    await expect(port().unfreeze({ cardId: card.cardId, idempotencyKey: k('unfreeze', card.cardId) })).rejects.toMatchObject({ kind: 'refused', detail: { status: 422 } })
    await expect(port().getCard('00000000-0000-4000-8000-000000000000')).rejects.toBeInstanceOf(NotFound)
  })
  it('refuses before any call what Lithic would refuse or what this program does not offer: a physical card, a limit in another currency, a reference Lithic never gave', async () => {
    const { holder } = await aCard()
    outboundLog.length = 0
    await expect(port().issueCard({ cardholderId: holder.cardholderId, kind: 'physical', spendLimit: null, spendLimitPeriod: null, idempotencyKey: k('issueCard') })).rejects.toMatchObject({ kind: 'refused' })
    await expect(port().issueCard({ cardholderId: holder.cardholderId, kind: 'virtual', spendLimit: money('INR', 1000_00), spendLimitPeriod: 'month', idempotencyKey: k('issueCard') })).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/US dollars/) })
    await expect(port().freeze({ cardId: 'not-a-lithic-token', idempotencyKey: k('freeze', 'not-a-lithic-token') })).rejects.toMatchObject({ kind: 'refused' })
    expect(outboundLog).toEqual([])
  })
  it('an unknown card state is "unknown", never a guess', async () => {
    const { card } = await aCard()
    ;(sim.cards[0] as { state: string }).state = 'SOMETHING_NEW'
    expect((await port().getCard(card.cardId)).state).toBe('unknown')
  })
})

describe('authorisations (Lithic\'s documented sandbox simulation of a merchant)', () => {
  it('a test purchase is approved and listed; the merchant clears it (captured) or reverses another (reversed)', async () => {
    const { card } = await aCard()
    const a = await port().testPurchase({ cardId: card.cardId, amount: usd(12_50), merchant: 'COFFEE SHOP', idempotencyKey: k('testPurchase', card.cardId) })
    expect(a).toMatchObject({ cardId: card.cardId, amount: usd(12_50), merchant: 'COFFEE SHOP', state: 'approved', declineReason: null })
    const b = await port().testPurchase({ cardId: card.cardId, amount: usd(3_00), merchant: 'BOOK STORE', idempotencyKey: k('testPurchase', card.cardId) })
    sim.clear(a.authorisationId); sim.void(b.authorisationId)
    const list = await port().listAuthorisations(card.cardId)
    expect(list.map((x) => [x.merchant, x.state])).toEqual([['BOOK STORE', 'reversed'], ['COFFEE SHOP', 'captured']])
    expect(list.find((x) => x.merchant === 'COFFEE SHOP')!.amount).toEqual(usd(12_50))
    noCardData(list)
  })
  it('a frozen card and a purchase over the limit are declined for Lithic\'s documented reasons, in QED\'s words', async () => {
    const { card } = await aCard({ limit: 20_00 })
    expect(await port().testPurchase({ cardId: card.cardId, amount: usd(25_00), merchant: 'ELECTRONICS', idempotencyKey: k('testPurchase', card.cardId) })).toMatchObject({ state: 'declined', declineReason: 'over-limit' })
    await port().freeze({ cardId: card.cardId, idempotencyKey: k('freeze', card.cardId) })
    expect(await port().testPurchase({ cardId: card.cardId, amount: usd(5_00), merchant: 'GROCER', idempotencyKey: k('testPurchase', card.cardId) })).toMatchObject({ state: 'declined', declineReason: 'card-frozen' })
  })
  it('a transaction status QED does not know is "unknown" (the state machine never guesses)', async () => {
    const { card } = await aCard()
    await port().testPurchase({ cardId: card.cardId, amount: usd(1_00), merchant: 'KIOSK', idempotencyKey: k('testPurchase', card.cardId) })
    ;(sim.transactions[0] as { status: string }).status = 'HELD_BY_NEW_RULE'
    expect((await port().listAuthorisations(card.cardId))[0]!.state).toBe('unknown')
  })
})

describe('3-D Secure: the program answers the challenge out of band (where QED\'s passkey can be asked)', () => {
  it('Lithic\'s documented test value: a merchant named CHALLENGE raises a challenge; another merchant is authenticated without one', async () => {
    const { card } = await aCard()
    expect(await port().testChallenge({ cardId: card.cardId, amount: usd(40_00), merchant: 'CHALLENGE SHOP', idempotencyKey: k('testChallenge', card.cardId) })).toMatchObject({ cardId: card.cardId, amount: usd(40_00), merchant: 'CHALLENGE SHOP', state: 'awaiting-cardholder' })
    expect(await port().testChallenge({ cardId: card.cardId, amount: usd(9_00), merchant: 'PLAIN SHOP', idempotencyKey: k('testChallenge', card.cardId) })).toMatchObject({ state: 'approved' })
    const ev = sim.events.find((e) => e.event_type === 'three_ds_authentication.challenge')
    expect(ev).toBeDefined()
  })
  it('approves once; an answer to a check that is no longer waiting is refused before anything is sent; declining is an answer too', async () => {
    const { card } = await aCard()
    const ch = await port().testChallenge({ cardId: card.cardId, amount: usd(40_00), merchant: 'CHALLENGE SHOP', idempotencyKey: k('testChallenge', card.cardId) })
    expect(await port().approveChallenge({ challengeId: ch.challengeId, idempotencyKey: k('approveChallenge', ch.challengeId) })).toMatchObject({ state: 'approved' })
    expect((await port().getChallenge(ch.challengeId)).state).toBe('approved')
    outboundLog.length = 0
    await expect(port().declineChallenge({ challengeId: ch.challengeId, idempotencyKey: k('declineChallenge', ch.challengeId) })).rejects.toMatchObject({ kind: 'refused' })
    expect(outboundLog.map((l) => l.method)).toEqual(['GET'])
    const ch2 = await port().testChallenge({ cardId: card.cardId, amount: usd(41_00), merchant: 'CHALLENGE TWO', idempotencyKey: k('testChallenge', card.cardId) })
    expect(await port().declineChallenge({ challengeId: ch2.challengeId, idempotencyKey: k('declineChallenge', ch2.challengeId) })).toMatchObject({ state: 'declined' })
  })
  it('after ten minutes the challenge has expired and cannot be answered', async () => {
    const { card } = await aCard()
    const ch = await port().testChallenge({ cardId: card.cardId, amount: usd(40_00), merchant: 'CHALLENGE SHOP', idempotencyKey: k('testChallenge', card.cardId) })
    sim.now = () => Date.now() + 11 * 60_000
    expect((await port().getChallenge(ch.challengeId)).state).toBe('expired')
    await expect(port().approveChallenge({ challengeId: ch.challengeId, idempotencyKey: k('approveChallenge', ch.challengeId) })).rejects.toMatchObject({ kind: 'refused' })
  })
  it('an answer cut off after Lithic took it is in doubt; the lookup by QED\'s reference finds it answered, so it is never sent again', async () => {
    const { card } = await aCard()
    const ch = await port().testChallenge({ cardId: card.cardId, amount: usd(40_00), merchant: 'CHALLENGE SHOP', idempotencyKey: k('testChallenge', card.cardId) })
    const key = k('approveChallenge', ch.challengeId)
    expect(await inst().lookup!('card', 'approveChallenge', key, null)).toBeNull() // not answered yet: a definite not-found
    // the GET that checks the challenge is answered as usual; the POST that answers it is cut after Lithic acted
    host.fault('lithic', { kind: 'delay', ms: 0 })
    host.fault('lithic', { kind: 'drop-after' })
    await expect(port().approveChallenge({ challengeId: ch.challengeId, idempotencyKey: key })).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(sim.authentications.find((a) => a.token === ch.challengeId)!.answered).toBe('APPROVE')
    expect(await inst().lookup!('card', 'approveChallenge', key, null)).toMatchObject({ providerRef: ch.challengeId, outcome: { state: 'approved' } })
  })
})

describe('disputes', () => {
  it('opens a chargeback request on a purchase and follows it to its end, in QED\'s words', async () => {
    const { card } = await aCard()
    const a = await port().testPurchase({ cardId: card.cardId, amount: usd(60_00), merchant: 'SHOE STORE', idempotencyKey: k('testPurchase', card.cardId) })
    const d = await port().openDispute({ authorisationId: a.authorisationId, amount: usd(60_00), reason: 'not-received', learnedOn: null, idempotencyKey: k('openDispute', a.authorisationId) })
    expect(d).toMatchObject({ authorisationId: a.authorisationId, amount: usd(60_00), reason: 'not-received', state: 'opened', resolution: null })
    expect(sim.disputes[0]).toMatchObject({ reason: 'GOODS_SERVICES_NOT_RECEIVED', amount: 6000 })
    sim.advanceDispute(d.disputeId, 'SUBMITTED'); expect((await port().getDispute(d.disputeId)).state).toBe('submitted')
    sim.advanceDispute(d.disputeId, 'REPRESENTMENT'); expect((await port().getDispute(d.disputeId)).state).toBe('contested')
    sim.advanceDispute(d.disputeId, 'CASE_CLOSED', 'REFUNDED'); expect(await port().getDispute(d.disputeId)).toMatchObject({ state: 'closed', resolution: 'refunded' })
  })
  it('a purchase is disputed once: a second request finds the dispute that exists and makes no other; its lookup finds it too', async () => {
    const { card } = await aCard()
    const a = await port().testPurchase({ cardId: card.cardId, amount: usd(20_00), merchant: 'CINEMA', idempotencyKey: k('testPurchase', card.cardId) })
    const d1 = await port().openDispute({ authorisationId: a.authorisationId, amount: usd(20_00), reason: 'duplicate', learnedOn: null, idempotencyKey: k('openDispute', a.authorisationId) })
    const key = k('openDispute', a.authorisationId)
    const d2 = await port().openDispute({ authorisationId: a.authorisationId, amount: usd(20_00), reason: 'duplicate', learnedOn: null, idempotencyKey: key })
    expect(d2.disputeId).toBe(d1.disputeId)
    expect(sim.disputes).toHaveLength(1)
    expect(await inst().lookup!('card', 'openDispute', key, null)).toMatchObject({ providerRef: d1.disputeId })
  })
  it('refuses a dispute of a declined purchase, of more than the purchase, and of a purchase Lithic does not have', async () => {
    const { card } = await aCard({ limit: 10_00 })
    const declined = await port().testPurchase({ cardId: card.cardId, amount: usd(15_00), merchant: 'BIG TICKET', idempotencyKey: k('testPurchase', card.cardId) })
    await expect(port().openDispute({ authorisationId: declined.authorisationId, amount: usd(15_00), reason: 'not-recognised', learnedOn: null, idempotencyKey: k('openDispute', declined.authorisationId) })).rejects.toMatchObject({ kind: 'refused' })
    const ok = await port().testPurchase({ cardId: card.cardId, amount: usd(5_00), merchant: 'SMALL', idempotencyKey: k('testPurchase', card.cardId) })
    await expect(port().openDispute({ authorisationId: ok.authorisationId, amount: usd(6_00), reason: 'wrong-amount', learnedOn: null, idempotencyKey: k('openDispute', ok.authorisationId) })).rejects.toMatchObject({ kind: 'refused' })
    await expect(port().openDispute({ authorisationId: '00000000-0000-4000-8000-000000000000', amount: usd(1_00), reason: 'other', learnedOn: null, idempotencyKey: k('openDispute', '00000000-0000-4000-8000-000000000000') })).rejects.toBeInstanceOf(NotFound)
    expect(sim.disputes).toHaveLength(0)
  })
})

describe('tokenisation', () => {
  it('a test wallet token is listed and removed; no device number leaves the adapter; removing it again is in doubt (409) and its lookup settles it', async () => {
    const { card } = await aCard()
    const t = await port().testWalletToken({ cardId: card.cardId, wallet: 'apple-pay', idempotencyKey: k('testWalletToken', card.cardId) })
    expect(t).toEqual({ tokenId: sim.tokenizations[0]!.token, cardId: card.cardId, wallet: 'apple-pay', state: 'active' })
    expect(await port().listTokens(card.cardId)).toEqual([t])
    noCardData(await port().listTokens(card.cardId))
    expect(await port().removeToken({ tokenId: t.tokenId, idempotencyKey: k('removeToken', t.tokenId) })).toMatchObject({ state: 'removed' })
    const key = k('removeToken', t.tokenId)
    await expect(port().removeToken({ tokenId: t.tokenId, idempotencyKey: key })).rejects.toMatchObject({ kind: 'in-doubt', detail: { status: 409 } })
    expect(await inst().lookup!('card', 'removeToken', key, null)).toMatchObject({ providerRef: t.tokenId, outcome: { state: 'removed' } })
  })
})

describe('failures: only the shared transport says "not sent"; everything else that is not a documented refusal is in doubt', () => {
  it('a connection refused before any byte is "not sent" (decided by the transport)', async () => {
    const srv = createServer(); await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
    const closed = (srv.address() as { port: number }).port; await new Promise<void>((r) => srv.close(() => r()))
    const base = `http://127.0.0.1:${closed}/lithic`
    const p = adapter.create({ baseUrl: base, secret: null, transport: outboundFor('lithic', 'simulator', base), now: Date.now, settings: {} }).ports.card as CardPort
    await expect(p.getCard('00000000-0000-4000-8000-000000000000')).rejects.toMatchObject({ kind: 'not-sent' })
  })
  it('a connection closed before the request was read is in doubt (the caller cannot tell), and the lookup is a definite not-found', async () => {
    const holder = await port().createCardholder({ ...PERSON, idempotencyKey: k('createCardholder') })
    const key = k('issueCard')
    host.fault('lithic', { kind: 'refuse-before' })
    await expect(port().issueCard({ cardholderId: holder.cardholderId, kind: 'virtual', spendLimit: null, spendLimitPeriod: null, idempotencyKey: key })).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(sim.cards).toHaveLength(0)
    expect(await inst().lookup!('card', 'issueCard', key, null)).toBeNull()
  })
  it('a cut after Lithic made the card is in doubt; the lookup finds the card; the same key again (inside the window) is the same card', async () => {
    const holder = await port().createCardholder({ ...PERSON, idempotencyKey: k('createCardholder') })
    const key = k('issueCard')
    const req = { cardholderId: holder.cardholderId, kind: 'virtual' as const, spendLimit: null, spendLimitPeriod: null, idempotencyKey: key }
    // the fault goes to the card's POST, not to the read of the cardholder's account that comes first
    const base = host.urlOf('lithic'), plain = outboundFor('lithic', 'simulator', base)
    const cut = ((u: Parameters<typeof fetch>[0], init?: RequestInit) => { if (init?.method === 'POST') host.fault('lithic', { kind: 'drop-after' }); return plain(u, init) }) as typeof fetch
    const pc = adapter.create({ baseUrl: base, secret: null, transport: cut, now: Date.now, settings: {} }).ports.card as CardPort
    await expect(pc.issueCard(req)).rejects.toMatchObject({ kind: 'in-doubt' })
    const found = await inst().lookup!('card', 'issueCard', key, null)
    expect(found).toMatchObject({ providerRef: sim.cards[0]!.token })
    expect((await port().issueCard(req)).cardId).toBe(sim.cards[0]!.token)
    expect(sim.cards).toHaveLength(1)
  })
  it('a timeout while Lithic goes on to act is in doubt; the provider acted; the lookup settles it', async () => {
    const holder = await port().createCardholder({ ...PERSON, idempotencyKey: k('createCardholder') })
    const base = host.urlOf('lithic')
    const base_ = outboundFor('lithic', 'simulator', base)
    const quick = ((u: Parameters<typeof fetch>[0], init?: RequestInit) => { if (init?.method === 'POST') host.fault('lithic', { kind: 'delay', ms: 600 }); return base_(u, { ...init, signal: AbortSignal.timeout(150) }) }) as typeof fetch
    const p = adapter.create({ baseUrl: base, secret: null, transport: quick, now: Date.now, settings: {} }).ports.card as CardPort
    const key = k('issueCard')
    await expect(p.issueCard({ cardholderId: holder.cardholderId, kind: 'virtual', spendLimit: null, spendLimitPeriod: null, idempotencyKey: key })).rejects.toMatchObject({ kind: 'in-doubt' })
    await new Promise((r) => setTimeout(r, 700))
    expect(sim.cards).toHaveLength(1)
    expect(await inst().lookup!('card', 'issueCard', key, null)).toMatchObject({ providerRef: sim.cards[0]!.token })
  })
  it('408, 409, 425, 429 and 5xx are in doubt; 400, 401, 404 and 422 are refusals; the refusal is QED\'s fixed reading, not Lithic\'s text', async () => {
    const { card } = await aCard()
    for (const status of [408, 409, 425, 429, 500, 502, 503, 504]) {
      host.fault('lithic', { kind: 'status', status, text: JSON.stringify({ message: 'internal detail 4111111111111111' }) })
      await expect(port().freeze({ cardId: card.cardId, idempotencyKey: k('freeze', card.cardId) }), String(status)).rejects.toMatchObject({ kind: 'in-doubt', detail: { status } })
    }
    for (const status of [400, 401, 404, 422]) {
      host.fault('lithic', { kind: 'status', status, text: JSON.stringify({ message: 'internal detail' }) })
      const e = await port().freeze({ cardId: card.cardId, idempotencyKey: k('freeze', card.cardId) }).catch((x: unknown) => x)
      expect(e, String(status)).toMatchObject({ kind: 'refused', detail: { status } })
      expect((e as Error).message).not.toMatch(/internal detail/)
    }
  })
  it('an answer that lacks the reference QED needs is in doubt, not refused; so is one that is not JSON', async () => {
    const { holder } = await aCard()
    host.fault('lithic', { kind: 'status', status: 200, text: '{}' })
    await expect(port().issueCard({ cardholderId: holder.cardholderId, kind: 'virtual', spendLimit: null, spendLimitPeriod: null, idempotencyKey: k('issueCard') })).rejects.toMatchObject({ kind: 'in-doubt' })
    host.fault('lithic', { kind: 'status', status: 200, text: '<html>gateway</html>' })
    await expect(port().createCardholder({ ...PERSON, idempotencyKey: k('createCardholder') })).rejects.toMatchObject({ kind: 'in-doubt' })
  })
  it('a wrong key is a refusal (401) and nothing is made', async () => {
    const base = host.urlOf('lithic')
    const p = adapter.create({ baseUrl: base, secret: 'wrong-key-0000000000', transport: outboundFor('lithic', 'simulator', base), now: Date.now, settings: {} }).ports.card as CardPort
    await expect(p.createCardholder({ ...PERSON, idempotencyKey: k('createCardholder') })).rejects.toMatchObject({ kind: 'refused', detail: { status: 401 }, message: expect.stringMatching(/did not accept the API key/) })
    expect(sim.holders).toHaveLength(0)
  })
})

describe('lookup by QED\'s reference alone', () => {
  it('finds a cardholder by the external id written from the key; a key never used is a definite not-found', async () => {
    const key = k('createCardholder')
    const h = await port().createCardholder({ ...PERSON, idempotencyKey: key })
    expect(sim.holders[0]!.external_id).toBe(externalIdOf(key))
    expect(await inst().lookup!('card', 'createCardholder', key, null)).toMatchObject({ providerRef: h.cardholderId })
    expect(await inst().lookup!('card', 'createCardholder', k('createCardholder'), null)).toBeNull()
  })
  it('a freeze is found by the card\'s state, the key naming the card; not yet frozen is in doubt, never a not-found (review: the card may have been frozen and unfrozen since)', async () => {
    const { card } = await aCard()
    const key = k('freeze', card.cardId)
    await expect(inst().lookup!('card', 'freeze', key, null)).rejects.toMatchObject({ kind: 'in-doubt' })
    await port().freeze({ cardId: card.cardId, idempotencyKey: key })
    expect(await inst().lookup!('card', 'freeze', key, null)).toMatchObject({ providerRef: card.cardId })
  })
  it('a test simulation, a key that names no object, and an operation that is not a card change cannot be asked: the lookup fails (an operator after a day), never "not found"', async () => {
    await expect(inst().lookup!('card', 'testPurchase', k('testPurchase', '00000000-0000-4000-8000-000000000000'), null)).rejects.toBeInstanceOf(CallFailure)
    await expect(inst().lookup!('card', 'freeze', idempotencyKey('card:freeze:new:abcdef12'), null)).rejects.toBeInstanceOf(CallFailure)
    await expect(inst().lookup!('card', 'nonsense', k('nonsense', '00000000-0000-4000-8000-000000000000'), null)).rejects.toBeInstanceOf(CallFailure)
    expect(await inst().lookup!('payments', 'payout', k('payout'), null)).toBeNull()
  })
})

describe('credentials and flavours (ADR-1 A1)', () => {
  const never: typeof fetch = (async () => { throw new Error('a test reached for a hosted Lithic address') }) as typeof fetch
  it('Lithic documents no key format: no key proves anything by its form, so a key is refused in sandbox (until the host proof joins select.ts) and paper uses the simulator', () => {
    for (const s of ['', 'a-key', '8c5a1f3e-1b2d-4e5f-9a0b-1c2d3e4f5a6b', 'sk_test_123']) expect(proveCredential(s)).toBe('unknown')
    expect(selectFlavour(adapter, 'paper', { simulatorOrigin: 'http://127.0.0.1:15810' })).toMatchObject({ flavour: 'simulator', baseUrl: 'http://127.0.0.1:15810/lithic' })
    const none = selectFlavour(adapter, 'sandbox', { simulatorOrigin: 'http://127.0.0.1:15810' })
    expect(none.flavour).toBe('simulator'); expect(none.note).toMatch(/no test-environment key/)
    expect(() => selectFlavour(adapter, 'sandbox', { simulatorOrigin: 'http://127.0.0.1:15810', secret: '8c5a1f3e-1b2d-4e5f-9a0b-1c2d3e4f5a6b' })).toThrow(FlavourRefused)
    expect(() => selectFlavour(adapter, 'live', { simulatorOrigin: 'http://127.0.0.1:15810', secret: 'anything-at-all-1' })).toThrow(FlavourRefused)
    expect(adapter.flavours['test-environment']).toEqual({ baseUrl: LITHIC_SANDBOX, hosts: ['sandbox.lithic.com'], credential: 'required' })
    expect(adapter.flavours.live).toEqual({ baseUrl: LITHIC_LIVE, hosts: ['api.lithic.com'], credential: 'required' })
  })
  it('a hosted flavour with no key refuses before any call; the simulator\'s key is the simulator\'s own', async () => {
    const p = adapter.create({ baseUrl: LITHIC_SANDBOX, secret: null, transport: never, now: Date.now, settings: {} }).ports.card as CardPort
    await expect(p.getCard('00000000-0000-4000-8000-000000000000')).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/API key/) })
    expect(SIMULATOR_KEY).toBe(SIM_KEY)
  })
  it('every test simulation is refused in live before any call', async () => {
    const p = adapter.create({ baseUrl: LITHIC_LIVE, secret: 'a-live-key-would-be-here', transport: never, now: Date.now, settings: {} }).ports.card as CardPort
    const card = '00000000-0000-4000-8000-000000000000'
    await expect(p.testPurchase({ cardId: card, amount: usd(1_00), merchant: 'X', idempotencyKey: k('testPurchase', card) })).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/only in a test environment/) })
    await expect(p.testChallenge({ cardId: card, amount: usd(1_00), merchant: 'X', idempotencyKey: k('testChallenge', card) })).rejects.toMatchObject({ kind: 'refused' })
    await expect(p.testWalletToken({ cardId: card, wallet: 'google-pay', idempotencyKey: k('testWalletToken', card) })).rejects.toMatchObject({ kind: 'refused' })
  })
})

describe('Lithic webhooks (Standard Webhooks, the documented scheme)', () => {
  const SECRET = `whsec_${Buffer.from('a-per-mode-secret-of-32-bytes!!!').toString('base64')}`
  const OTHER = `whsec_${Buffer.from('another-mode-secret-32-bytes!!!!').toString('base64')}`
  const verify = (w: { headers: Record<string, string>; body: string }, o: { secret?: string; body?: string; now?: number } = {}) => hook.verify({ rawBody: Buffer.from(o.body ?? w.body), headers: w.headers, secret: o.secret ?? SECRET, now: o.now ?? Date.now() })
  it('a purchase event verifies over the exact bytes; the hint is allow-listed (no card number, no person); the event is about the card QED issued', async () => {
    const { card } = await aCard()
    await port().testPurchase({ cardId: card.cardId, amount: usd(12_50), merchant: 'COFFEE SHOP', idempotencyKey: k('testPurchase', card.cardId) })
    const ev = sim.events.find((e) => e.event_type === 'card_transaction.updated')!
    const r = verify(sim.webhookRequest(ev, SECRET))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.event).toMatchObject({ eventId: `lithic:${ev.token}`, kind: 'card_transaction.updated', objectRef: card.cardId })
    expect(r.event.hint).toMatchObject({ status: 'PENDING', result: 'APPROVED', amount: 1250, currency: 'USD', merchant: 'COFFEE SHOP' })
    noCardData(r.event)
    expect(JSON.stringify(r.event)).not.toMatch(/holder@example\.com|Test Holder|Main Street/)
  })
  it('a challenge event names the card and carries the merchant, the amount and when it expires', async () => {
    const { card } = await aCard()
    await port().testChallenge({ cardId: card.cardId, amount: usd(40_00), merchant: 'CHALLENGE SHOP', idempotencyKey: k('testChallenge', card.cardId) })
    const r = verify(sim.webhookRequest(sim.events.find((e) => e.event_type === 'three_ds_authentication.challenge')!, SECRET))
    expect(r.ok && r.event.objectRef).toBe(card.cardId)
    expect(r.ok && r.event.hint).toMatchObject({ amount: 4000, currency: 'USD', merchant: 'CHALLENGE SHOP', expiresAt: expect.stringMatching(/^\d{4}-/) })
  })
  it('refuses: no headers; another mode\'s secret; a stale or future timestamp; the same content re-serialised; a form body; a declared length over the limit (before the body)', async () => {
    const { card } = await aCard()
    await port().freeze({ cardId: card.cardId, idempotencyKey: k('freeze', card.cardId) })
    const ev = sim.events.find((e) => e.event_type === 'card.updated')!
    const w = sim.webhookRequest(ev, SECRET)
    expect(verify({ ...w, headers: {} })).toEqual({ ok: false, reason: 'unsigned' })
    expect(verify(w, { secret: OTHER })).toEqual({ ok: false, reason: 'bad-signature' })
    expect(verify(sim.webhookRequest(ev, SECRET, Date.now() - 6 * 60_000))).toEqual({ ok: false, reason: 'stale' })
    expect(verify(sim.webhookRequest(ev, SECRET, Date.now() + 6 * 60_000))).toEqual({ ok: false, reason: 'stale' })
    expect(verify(w, { body: JSON.stringify(JSON.parse(w.body), null, 2) })).toEqual({ ok: false, reason: 'bad-signature' })
    expect(verify(w, { body: 'event_type=card.updated&state=PAUSED' })).toEqual({ ok: false, reason: 'bad-signature' }) // a form body under a JSON body's signature
    expect(headerProblem({ ...w.headers, 'content-length': String(LITHIC_MAX_BYTES + 1) }, Date.now())).toBe('malformed')
    expect(verify({ ...w, headers: { ...w.headers, 'webhook-id': 'bad id with spaces' } })).toEqual({ ok: false, reason: 'malformed' })
  })
  it('a signed body that is not a JSON event is malformed; during a secret\'s rotation one valid signature among several is enough', async () => {
    const { card } = await aCard()
    await port().freeze({ cardId: card.cardId, idempotencyKey: k('freeze', card.cardId) })
    const ev = sim.events.find((e) => e.event_type === 'card.updated')!
    const notJson = sim.webhookRequest(ev, SECRET); const crypto = await import('node:crypto')
    const raw = 'event_type=card.updated&state=PAUSED'
    const sig = crypto.createHmac('sha256', Buffer.from(SECRET.slice(6), 'base64')).update(`${notJson.headers['webhook-id']}.${notJson.headers['webhook-timestamp']}.${raw}`).digest('base64')
    expect(verify({ headers: { ...notJson.headers, 'webhook-signature': `v1,${sig}`, 'content-length': String(raw.length) }, body: raw })).toEqual({ ok: false, reason: 'malformed' })
    const w = sim.webhookRequest(ev, SECRET), o = sim.webhookRequest(ev, OTHER)
    const both = { ...w, headers: { ...w.headers, 'webhook-signature': `${o.headers['webhook-signature']} ${w.headers['webhook-signature']}` } }
    expect(verify(both).ok).toBe(true)
    expect(verify(both, { secret: OTHER }).ok).toBe(true)
    expect(verify(w, { secret: 'not-a-whsec-secret-at-all' })).toEqual({ ok: false, reason: 'bad-signature' })
  })
  it('the headers are checked first: an unsigned, malformed or stale delivery is refused by the headers alone', () => {
    expect(headerProblem({}, Date.now())).toBe('unsigned')
    expect(headerProblem({ 'webhook-id': 'msg_1', 'webhook-timestamp': 'yesterday', 'webhook-signature': 'v1,abc' }, Date.now())).toBe('malformed')
    expect(headerProblem({ 'webhook-id': 'msg_1', 'webhook-timestamp': String(Math.floor(Date.now() / 1000) - 3600), 'webhook-signature': 'v1,abc' }, Date.now())).toBe('stale')
    expect(headerProblem({ 'webhook-id': 'msg_1', 'webhook-timestamp': String(Math.floor(Date.now() / 1000)), 'webhook-signature': 'v1,abc' }, Date.now())).toBeNull()
    expect(hook.toleranceMs).toBe(5 * 60_000)
  })
  it('a delivery refused by its headers never touches the body (a body that throws when read is not read)', () => {
    const untouchable = new Proxy(Buffer.alloc(8), { get() { throw new Error('the body was read') } }) as Buffer
    const now = Date.now(), ts = String(Math.floor(now / 1000))
    expect(hook.verify({ rawBody: untouchable, headers: {}, secret: SECRET, now })).toEqual({ ok: false, reason: 'unsigned' })
    expect(hook.verify({ rawBody: untouchable, headers: { 'webhook-id': 'msg_1', 'webhook-timestamp': String(Math.floor(now / 1000) - 3600), 'webhook-signature': 'v1,abc' }, secret: SECRET, now })).toEqual({ ok: false, reason: 'stale' })
    expect(hook.verify({ rawBody: untouchable, headers: { 'webhook-id': 'msg_1', 'webhook-timestamp': ts, 'webhook-signature': 'v1,abc', 'content-length': String(LITHIC_MAX_BYTES + 1) }, secret: SECRET, now })).toEqual({ ok: false, reason: 'malformed' })
  })
})

// ------------------------------------------------------------------------------------------------ review round 1 (10 Dec): each written before its fix

/** The adapter over the simulator with test-sized options (a short deadline, a small page). */
const tuned = (o: { budgetMs?: number; pageSize?: number }) => { const base = host.urlOf('lithic'); return createLithicWith({ baseUrl: base, secret: null, transport: outboundFor('lithic', 'simulator', base), now: Date.now, settings: {} }, o) }
const luhn = (d: string): boolean => { let sum = 0; for (let i = 0; i < d.length; i++) { let x = Number(d[d.length - 1 - i]); if (i % 2) { x *= 2; if (x > 9) x -= 9 }; sum += x }; return sum % 10 === 0 }

describe('idempotency is declared per operation, as Lithic documents it (review M1)', () => {
  it('the adapter as a whole honours no key, so the worker never sends again after a not-found; card issue alone honours one for 30 days, and a PATCH is declarative', () => {
    expect(adapter.abilities.idempotency).toEqual({ supported: false, windowMs: null })
    expect(Object.keys(IDEMPOTENCY_BY_OPERATION).sort()).toEqual([...CARD_PORT_DEF.changes].sort())
    expect(IDEMPOTENCY_BY_OPERATION.issueCard).toMatchObject({ kind: 'key', windowMs: 30 * 86_400_000 })
    expect(IDEMPOTENCY_BY_OPERATION.freeze).toMatchObject({ kind: 'declarative' })
    expect(IDEMPOTENCY_BY_OPERATION.unfreeze).toMatchObject({ kind: 'declarative' })
    for (const op of ['createCardholder', 'openDispute', 'approveChallenge', 'declineChallenge', 'removeToken', 'testPurchase', 'testChallenge', 'testWalletToken']) expect(IDEMPOTENCY_BY_OPERATION[op], op).toMatchObject({ kind: 'none' })
    for (const v of Object.values(IDEMPOTENCY_BY_OPERATION)) expect(v.source).toMatch(/^https:\/\/docs\.lithic\.com\//)
  })
  it('createCardholder cut after Lithic acted: in doubt; the lookup finds it by the external id; one cardholder', async () => {
    const key = k('createCardholder')
    host.fault('lithic', { kind: 'drop-after' })
    await expect(port().createCardholder({ ...PERSON, idempotencyKey: key })).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(await inst().lookup!('card', 'createCardholder', key, null)).toMatchObject({ providerRef: sim.holders[0]!.token })
    expect(sim.holders).toHaveLength(1)
  })
  it('createCardholder that never arrived: the lookup is a definite not-found, and with no idempotency the worker hands it to an operator, never sends again', async () => {
    const key = k('createCardholder')
    host.fault('lithic', { kind: 'refuse-before' })
    await expect(port().createCardholder({ ...PERSON, idempotencyKey: key })).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(await inst().lookup!('card', 'createCardholder', key, null)).toBeNull()
    expect(adapter.abilities.idempotency.supported).toBe(false)
    expect(sim.holders).toHaveLength(0)
  })
  it('openDispute cut after Lithic acted: in doubt; the lookup finds the dispute of that purchase; one dispute', async () => {
    const { card } = await aCard()
    const a = await port().testPurchase({ cardId: card.cardId, amount: usd(20_00), merchant: 'CINEMA', idempotencyKey: k('testPurchase', card.cardId) })
    const key = k('openDispute', a.authorisationId)
    host.fault('lithic', { kind: 'delay', ms: 0 }) // the read of the purchase is answered
    host.fault('lithic', { kind: 'drop-after' })   // the dispute is made, the answer lost
    await expect(port().openDispute({ authorisationId: a.authorisationId, amount: usd(20_00), reason: 'duplicate', learnedOn: null, idempotencyKey: key })).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(await inst().lookup!('card', 'openDispute', key, null)).toMatchObject({ providerRef: sim.disputes[0]!.token })
    expect(sim.disputes).toHaveLength(1)
  })
  it('removeToken cut after Lithic acted: in doubt; the lookup finds the token removed', async () => {
    const { card } = await aCard()
    const t = await port().testWalletToken({ cardId: card.cardId, wallet: 'google-pay', idempotencyKey: k('testWalletToken', card.cardId) })
    const key = k('removeToken', t.tokenId)
    host.fault('lithic', { kind: 'drop-after' })
    await expect(port().removeToken({ tokenId: t.tokenId, idempotencyKey: key })).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(await inst().lookup!('card', 'removeToken', key, null)).toMatchObject({ providerRef: t.tokenId, outcome: { state: 'removed' } })
  })
  it('an answer to a check refused with 422 after the check was read as waiting is in doubt (an earlier attempt may have answered it), not a refusal', async () => {
    const { card } = await aCard()
    const ch = await port().testChallenge({ cardId: card.cardId, amount: usd(40_00), merchant: 'CHALLENGE SHOP', idempotencyKey: k('testChallenge', card.cardId) })
    host.fault('lithic', { kind: 'delay', ms: 0 })
    host.fault('lithic', { kind: 'status', status: 422, text: JSON.stringify({ message: 'A challenge response was already set' }) })
    await expect(port().approveChallenge({ challengeId: ch.challengeId, idempotencyKey: k('approveChallenge', ch.challengeId) })).rejects.toMatchObject({ kind: 'in-doubt', detail: { status: 422 } })
  })
})

describe('a lookup that matches a state never settles on a changed state or a lapse (review minor)', () => {
  it('a freeze or an unfreeze whose card is now in the other state is in doubt (it may have been changed meanwhile), never a not-found that would send it again', async () => {
    const { card } = await aCard()
    await expect(inst().lookup!('card', 'freeze', k('freeze', card.cardId), null)).rejects.toMatchObject({ name: 'CallFailure', kind: 'in-doubt' })
    await port().freeze({ cardId: card.cardId, idempotencyKey: k('freeze', card.cardId) })
    await expect(inst().lookup!('card', 'unfreeze', k('unfreeze', card.cardId), null)).rejects.toMatchObject({ kind: 'in-doubt' })
  })
  it('a token still active is in doubt for its removal; a check that lapsed or was answered the other way is in doubt; only a waiting check is a definite not-found', async () => {
    const { card } = await aCard()
    const t = await port().testWalletToken({ cardId: card.cardId, wallet: 'apple-pay', idempotencyKey: k('testWalletToken', card.cardId) })
    await expect(inst().lookup!('card', 'removeToken', k('removeToken', t.tokenId), null)).rejects.toMatchObject({ kind: 'in-doubt' })
    const waiting = await port().testChallenge({ cardId: card.cardId, amount: usd(10_00), merchant: 'CHALLENGE ONE', idempotencyKey: k('testChallenge', card.cardId) })
    expect(await inst().lookup!('card', 'approveChallenge', k('approveChallenge', waiting.challengeId), null)).toBeNull()
    await port().declineChallenge({ challengeId: waiting.challengeId, idempotencyKey: k('declineChallenge', waiting.challengeId) })
    await expect(inst().lookup!('card', 'approveChallenge', k('approveChallenge', waiting.challengeId), null)).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(await inst().lookup!('card', 'declineChallenge', k('declineChallenge', waiting.challengeId), null)).toMatchObject({ outcome: { state: 'declined' } })
    const lapsed = await port().testChallenge({ cardId: card.cardId, amount: usd(11_00), merchant: 'CHALLENGE TWO', idempotencyKey: k('testChallenge', card.cardId) })
    sim.now = () => Date.now() + 11 * 60_000
    await expect(inst().lookup!('card', 'approveChallenge', k('approveChallenge', lapsed.challengeId), null)).rejects.toMatchObject({ kind: 'in-doubt' })
    await expect(inst().lookup!('card', 'declineChallenge', k('declineChallenge', lapsed.challengeId), null)).rejects.toMatchObject({ kind: 'in-doubt' })
  })
  it('the lookup reads the original request when the worker passes it (the framework\'s round 3): a key that names no object still finds its card', async () => {
    const { card } = await aCard()
    await port().freeze({ cardId: card.cardId, idempotencyKey: k('freeze', card.cardId) })
    const bare = idempotencyKey('card:freeze:new:abcdef12')
    const withRequest = inst().lookup as (p: string, o: string, k: string, request?: unknown) => Promise<unknown>
    expect(await withRequest('card', 'freeze', bare, { cardId: card.cardId })).toMatchObject({ providerRef: card.cardId })
  })
})

describe('a deadline bounds every call of several steps, and every list ends or answers in doubt (review minor)', () => {
  it('when the deadline has passed before its last request, that request is never sent', async () => {
    const { card } = await aCard()
    const ch = await port().testChallenge({ cardId: card.cardId, amount: usd(40_00), merchant: 'CHALLENGE SHOP', idempotencyKey: k('testChallenge', card.cardId) })
    host.fault('lithic', { kind: 'delay', ms: 400 })
    outboundLog.length = 0
    await expect((tuned({ budgetMs: 200 }).ports.card as CardPort).approveChallenge({ challengeId: ch.challengeId, idempotencyKey: k('approveChallenge', ch.challengeId) })).rejects.toMatchObject({ kind: 'in-doubt' })
    await new Promise((r) => setTimeout(r, 450))
    expect(outboundLog.map((l) => l.method)).toEqual(['GET'])
    expect(sim.authentications.find((a) => a.token === ch.challengeId)!.answered).toBeNull()
  })
  it('a list longer than five pages is in doubt, never cut short in silence (a short list could be read as a not-found)', async () => {
    const { card } = await aCard()
    for (let i = 0; i < 6; i++) await port().testPurchase({ cardId: card.cardId, amount: usd(1_00 + i), merchant: `SHOP ${i}`, idempotencyKey: k('testPurchase', card.cardId) })
    await expect((tuned({ pageSize: 1 }).ports.card as CardPort).listAuthorisations(card.cardId)).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(await (tuned({ pageSize: 2 }).ports.card as CardPort).listAuthorisations(card.cardId)).toHaveLength(6)
  })
})

describe('the simulator\'s numbers are Lithic\'s documented test numbers, never a made-up card number (review minor)', () => {
  it('the first cards carry the documented test numbers; any further one fails Luhn\'s check, so it can be no real card; the same for token device numbers', async () => {
    expect(DOCUMENTED_PANS).toEqual(['4111111289144142', '4111111187423657', '4111111503827704'])
    expect(DOCUMENTED_DPANS).toEqual(['5489123487251234'])
    const holder = await port().createCardholder({ ...PERSON, idempotencyKey: k('createCardholder') })
    for (let i = 0; i < 4; i++) await port().issueCard({ cardholderId: holder.cardholderId, kind: 'virtual', spendLimit: null, spendLimitPeriod: null, idempotencyKey: k('issueCard') })
    expect(sim.cards.slice(0, 3).map((c) => c.pan)).toEqual(DOCUMENTED_PANS)
    expect(luhn(sim.cards[3]!.pan)).toBe(false)
    const t1 = await port().testWalletToken({ cardId: sim.cards[0]!.token, wallet: 'apple-pay', idempotencyKey: k('testWalletToken', sim.cards[0]!.token) })
    await port().testWalletToken({ cardId: sim.cards[1]!.token, wallet: 'apple-pay', idempotencyKey: k('testWalletToken', sim.cards[1]!.token) })
    expect(sim.tokenizations.find((t) => t.token === t1.tokenId)!.dpan).toBe(DOCUMENTED_DPANS[0])
    expect(luhn(sim.tokenizations[1]!.dpan)).toBe(false)
  })
})

describe('the credential\'s third proof: Lithic\'s own answer on a read-only endpoint of the flavour\'s fixed host (the lead, 10 Dec)', () => {
  it('names the fixed hosts and the documented read, and proves a key by a read the host answers; a key the host refuses proves nothing', async () => {
    expect(CREDENTIAL_PROOF).toMatchObject({ formats: { test: [], live: [] }, hosts: { test: 'sandbox.lithic.com', live: 'api.lithic.com' }, lookup: { method: 'GET', path: '/v1/card_programs', source: 'https://docs.lithic.com/reference/getcardprograms', readOn: '2026-12-10' } })
    const base = host.urlOf('lithic')
    expect(await proveByLookup({ key: SIMULATOR_KEY, baseUrl: base, environment: 'test', transport: outboundFor('lithic', 'simulator', base) })).toBe('test')
    expect(await proveByLookup({ key: 'not-a-key-of-this-host', baseUrl: base, environment: 'test', transport: outboundFor('lithic', 'simulator', base) })).toBeNull()
  })
})

describe('a webhook hint carries the event\'s own time, where the body states one (review M5)', () => {
  const verify = (w: { headers: Record<string, string>; body: string }) => hook.verify({ rawBody: Buffer.from(w.body), headers: w.headers, secret: `whsec_${Buffer.from('a-per-mode-secret-of-32-bytes!!!').toString('base64')}`, now: Date.now() })
  it('a settled purchase\'s hint is timed by its `updated`, not when it was made; a card\'s change carries no time, so its hint has none', async () => {
    const { card } = await aCard()
    const a = await port().testPurchase({ cardId: card.cardId, amount: usd(12_50), merchant: 'COFFEE SHOP', idempotencyKey: k('testPurchase', card.cardId) })
    sim.now = () => Date.now() + 60_000
    sim.clear(a.authorisationId)
    const settled = sim.events.filter((e) => e.event_type === 'card_transaction.updated').pop()!
    const tx = sim.transactions.find((t) => t.token === a.authorisationId)!
    expect(tx.updated).not.toBe(tx.created)
    const r = verify(sim.webhookRequest(settled, `whsec_${Buffer.from('a-per-mode-secret-of-32-bytes!!!').toString('base64')}`))
    expect(r.ok && r.event.hint).toMatchObject({ status: 'SETTLED', at: new Date(tx.updated).toISOString() })
    await port().freeze({ cardId: card.cardId, idempotencyKey: k('freeze', card.cardId) })
    const c = verify(sim.webhookRequest(sim.events.find((e) => e.event_type === 'card.updated')!, `whsec_${Buffer.from('a-per-mode-secret-of-32-bytes!!!').toString('base64')}`))
    expect(c.ok && c.event.hint).toEqual({ state: 'PAUSED' })
  })
})

describe('an enrolment\'s details are resolved at send time, never carried in the request a row holds (the lead, 10 Dec)', () => {
  it('a request whose details were not resolved is refused before anything is sent', async () => {
    outboundLog.length = 0
    await expect(port().createCardholder({ personRef: 'person-0001', details: null as never, detailsHash: PERSON.detailsHash, idempotencyKey: k('createCardholder') })).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/not resolved/) })
    expect(outboundLog).toHaveLength(0)
    expect(sim.holders).toHaveLength(0)
  })
})

describe('the approval binds the enrolment details by their hash (the lead, round 2)', () => {
  it('details resolved at send time that are not the ones approved are refused before anything is sent; the approved ones are sent', async () => {
    outboundLog.length = 0
    const other = { ...DETAILS, address: { ...DETAILS.address, line1: '2 Other Street' } }
    await expect(port().createCardholder({ personRef: 'person-0001', details: other, detailsHash: contentHash(DETAILS), idempotencyKey: k('createCardholder') })).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/not the ones approved/) })
    await expect(port().createCardholder({ personRef: 'person-0001', details: DETAILS, detailsHash: 'not-a-hash', idempotencyKey: k('createCardholder') })).rejects.toMatchObject({ kind: 'refused' })
    expect(outboundLog).toHaveLength(0)
    expect(sim.holders).toHaveLength(0)
    expect(await port().createCardholder({ ...PERSON, idempotencyKey: k('createCardholder') })).toMatchObject({ state: 'accepted' })
  })
})

describe('a dispute says when the processor received it (review round 2: the issuer\'s clock starts there)', () => {
  it('the dispute\'s own creation time at the processor, as an exact time', async () => {
    const { card } = await aCard()
    const a = await port().testPurchase({ cardId: card.cardId, amount: usd(20_00), merchant: 'CINEMA', idempotencyKey: k('testPurchase', card.cardId) })
    const d = await port().openDispute({ authorisationId: a.authorisationId, amount: usd(20_00), reason: 'duplicate', learnedOn: null, idempotencyKey: k('openDispute', a.authorisationId) })
    expect(d.filedAt).toBe(new Date(sim.disputes[0]!.created).toISOString())
  })
})
