/**
 * The card programme's request-path half (server/cards.ts): the view of a household's cards, purchases, 3-D Secure checks, disputes and wallet
 * tokens, built from QED's own record of its calls (outbox rows, here written as the worker records an answer: the port's result in QED's words,
 * produced by the real adapter against the real simulator) and from the processor's webhooks delivered through the framework's dispatcher over
 * HTTP. And the checks before any request. No row is written by a flow: sending is switched off until the outbox's fix lands (the lead, 10 Dec).
 */
import { createServer, type Server } from 'node:http'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { against, simHostWithAll } from './adapters/test-support.ts'
import { hook } from './adapters/lithic/hook.ts'
import { CARD_SENDING, cardDocument, cardView, disputeClocks, prepareCardRequest, type CardView } from './cards.ts'
import { flowRule, modeWords } from './mode.ts'
import { gate, partOfRoute } from './parts-table.ts'
import { createHooks, hookSecretName } from './hooks.ts'
import { toRequestJson } from './outbox.ts'
import { savePartyRecord } from './party-records.ts'
import { requestFieldProblem } from './recordings.ts'
import { cardCallKey, type CardPort } from './ports/card.ts'
import { idempotencyKey } from './ports/common.ts'
import { makeKit, T0, type Kit } from './testkit.ts'
import { getProfile } from './household.ts'
import { money } from '../shared/currency.ts'
import { contentHash } from '../shared/sha256.ts'
import type { SimHost } from '../sim/host.ts'
import type { LithicSim } from '../sim/lithic/index.ts'

const PROVIDER = 'lithic'
const SECRET = `whsec_${Buffer.from('a-per-mode-secret-of-32-bytes!!!').toString('base64')}`
const usd = (c: number) => money('USD', c)
/** A run of 15 to 19 digits that passes Luhn's check: the shape of a card or token number (a time in milliseconds is 13 digits). */
const cardLike = (text: string): string[] => (text.match(/\d{15,19}/g) ?? []).filter((d) => { let sum = 0; for (let i = 0; i < d.length; i++) { let x = Number(d[d.length - 1 - i]); if (i % 2) { x *= 2; if (x > 9) x -= 9 }; sum += x }; return sum % 10 === 0 })
const DETAILS = { givenName: 'Test', familyName: 'Holder', email: 'holder@example.com', phone: '+15555550100', address: { line1: '1 Main Street', line2: null, city: 'New York', region: 'NY', postalCode: '10001', country: 'USA' } }
const PERSON_REF = 'party:prt_cardsfixture01'
const PERSON = { personRef: PERSON_REF, details: DETAILS, detailsHash: contentHash(DETAILS) }

let host: SimHost, sim: LithicSim, port: CardPort
let kit: Kit
let n = 0
const key = (op: string, target: string | null = null) => idempotencyKey(cardCallKey(op, target, `t${String(++n).padStart(7, '0')}`))
beforeAll(async () => { host = await simHostWithAll(); sim = host.provider<LithicSim>('lithic'); port = against(host, 'lithic').ports.card as CardPort })
afterAll(async () => { await host.close() })
/** A household of the card programme: a US-dollar home in the United States (the parts table's row for cards). */
const US_HOME = { homeCurrency: 'USD', jurisdiction: 'US' } as const
beforeEach(() => { host.reset(); kit = makeKit({ profile: US_HOME }) })

/** One row as the worker leaves it once the provider answered: the request and the result in QED's words, the provider's own reference. */
function record(userId: string, operation: string, request: object, outcome: object | null, o: { state?: string; ref?: string | null; at?: number } = {}): string {
  const prot = operation === 'freeze', id = `obx_fixture_${++n}`, at = o.at ?? T0 + n * 1000
  kit.db.run(`INSERT INTO outbox (id, user_id, port, provider, operation, idempotency_key, request_json, request_hash, authority, direction, lane, approval_id, written_mode, state, provider_ref, outcome_json, next_attempt_at, created_at, updated_at)
    VALUES (?, ?, 'card', ?, ?, ?, ?, 'fixture', 'approval', ?, ?, ?, 'paper', ?, ?, ?, ?, ?, ?)`, id, userId, PROVIDER, operation, `card:${operation}:new:f${n}aaaaa`, JSON.stringify(toRequestJson(request)), prot ? 'protective' : 'raising', prot ? 'protective' : 'normal', `apr_fixture_${n}`, o.state ?? 'accepted', o.ref && !kit.db.get('SELECT 1 AS x FROM outbox WHERE provider = ? AND provider_ref = ?', PROVIDER, o.ref) ? o.ref : null, outcome ? JSON.stringify(toRequestJson(outcome)) : null, at, at, at)
  return id
}
/** A household with a cardholder and a card, made by the real adapter against the simulator and recorded as the worker would. */
async function enrolled(o: { limit?: number } = {}) {
  const holder = await port.createCardholder({ ...PERSON, idempotencyKey: key('createCardholder') })
  // the row holds no personal details (review C): the request the flow writes names the person and leaves the details to a reference
  record(kit.userId, 'createCardholder', { personRef: PERSON.personRef, details: null, detailsHash: PERSON.detailsHash }, holder, { ref: holder.cardholderId })
  expect(kit.db.get<{ request_json: string }>("SELECT request_json FROM outbox WHERE operation = 'createCardholder' ORDER BY created_at DESC LIMIT 1")!.request_json).not.toMatch(/holder@example|Main Street|5555550100|Holder/)
  const req = { cardholderId: holder.cardholderId, kind: 'virtual' as const, spendLimit: o.limit ? usd(o.limit) : null, spendLimitPeriod: o.limit ? 'transaction' as const : null }
  const card = await port.issueCard({ ...req, idempotencyKey: key('issueCard') })
  record(kit.userId, 'issueCard', req, card, { ref: card.cardId })
  return { holder, card }
}
const view = (now = T0 + 60_000): CardView => cardView(kit.db, kit.userId, kit.userId, now)
const aj = (c: number) => ({ instrument: 'iso4217:USD', exponent: 2, minor: String(c) })
const show = (v: unknown): string => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x))

describe('the view of a household\'s card programme', () => {
  it('a new household: nothing yet, the programme offered, sending switched off with the reason said', () => {
    const v = view()
    expect(v).toMatchObject({ mode: 'paper', offered: { ok: true }, sending: { on: false }, cardholder: null, cards: [], purchases: [], challenges: [], disputes: [], tokens: [], requests: [] })
    expect(v.sending.why).toMatch(/not sent in this build/)
    expect(CARD_SENDING.on).toBe(false)
    expect(cardView(kit.db, kit.userId, 'usr_someone_else', T0).offered).toMatchObject({ ok: false, why: expect.stringMatching(/own household/) })
  })
  it('shows the cardholder, the card, purchases approved and declined, a check, a dispute with its clocks and a wallet token, in QED\'s words and no card number', async () => {
    const { card } = await enrolled({ limit: 20_00 })
    const ok = await port.testPurchase({ cardId: card.cardId, amount: usd(12_50), merchant: 'COFFEE SHOP', idempotencyKey: key('testPurchase', card.cardId) })
    record(kit.userId, 'testPurchase', { cardId: card.cardId, amount: usd(12_50), merchant: 'COFFEE SHOP' }, ok, { ref: ok.authorisationId })
    const no = await port.testPurchase({ cardId: card.cardId, amount: usd(25_00), merchant: 'ELECTRONICS', idempotencyKey: key('testPurchase', card.cardId) })
    record(kit.userId, 'testPurchase', { cardId: card.cardId, amount: usd(25_00), merchant: 'ELECTRONICS' }, no, { ref: no.authorisationId })
    const ch = await port.testChallenge({ cardId: card.cardId, amount: usd(40_00), merchant: 'CHALLENGE SHOP', idempotencyKey: key('testChallenge', card.cardId) })
    record(kit.userId, 'testChallenge', { cardId: card.cardId, amount: usd(40_00), merchant: 'CHALLENGE SHOP' }, ch, { ref: ch.challengeId })
    const d = await port.openDispute({ authorisationId: ok.authorisationId, amount: usd(12_50), reason: 'not-received', learnedOn: null, idempotencyKey: key('openDispute', ok.authorisationId) })
    record(kit.userId, 'openDispute', { authorisationId: ok.authorisationId, amount: usd(12_50), reason: 'not-received', learnedOn: null }, d, { ref: d.disputeId })
    const t = await port.testWalletToken({ cardId: card.cardId, wallet: 'apple-pay', idempotencyKey: key('testWalletToken', card.cardId) })
    record(kit.userId, 'testWalletToken', { cardId: card.cardId, wallet: 'apple-pay' }, t, { ref: t.tokenId })
    const v = view()
    expect(v.cardholder).toMatchObject({ state: 'accepted', accountRef: expect.any(String) })
    expect(v.processor).toBe(PROVIDER)
    expect(v.cards).toEqual([{ cardId: card.cardId, last4: card.last4, state: 'active', kind: 'virtual', limit: { currency: 'USD', minor: '2000', text: 'USD 20.00' }, period: 'transaction', issuedAt: expect.any(Number), working: null, reported: null }])
    expect(v.purchases.map((p) => [p.merchant, p.state, p.declineReason, p.amount.text, p.disputable])).toEqual(expect.arrayContaining([['COFFEE SHOP', 'approved', null, 'USD 12.50', false], ['ELECTRONICS', 'declined', 'over-limit', 'USD 25.00', false]]))
    expect(v.challenges).toEqual([expect.objectContaining({ challengeId: ch.challengeId, merchant: 'CHALLENGE SHOP', state: 'awaiting-cardholder', last4: card.last4 })])
    expect(v.disputes).toEqual([expect.objectContaining({ disputeId: d.disputeId, merchant: 'COFFEE SHOP', state: 'opened', reason: 'not-received', amount: { currency: 'USD', minor: '1250', text: 'USD 12.50' } })])
    // a purchase not received: no two-day clock (review M3), only the issuer's
    expect(v.disputes[0]!.clocks.map((c) => c.id)).toEqual(['issuer-investigates'])
    expect(v.tokens).toEqual([{ tokenId: t.tokenId, cardId: card.cardId, last4: card.last4, wallet: 'apple-pay', state: 'active', working: null }])
    expect(cardLike(show(v))).toEqual([])
    for (const c of sim.cards) expect(show(v)).not.toContain(c.pan)
    expect(show(v)).not.toMatch(/holder@example\.com|Main Street|\+1555/)
  })
  it('a request still on its way is said as such; one that failed is listed with QED\'s reading; a challenge unanswered past ten minutes has lapsed', async () => {
    const { card } = await enrolled()
    record(kit.userId, 'freeze', { cardId: card.cardId }, null, { state: 'in_doubt' })
    const ch = await port.testChallenge({ cardId: card.cardId, amount: usd(9_00), merchant: 'CHALLENGE ONE', idempotencyKey: key('testChallenge', card.cardId) })
    record(kit.userId, 'testChallenge', { cardId: card.cardId, amount: usd(9_00), merchant: 'CHALLENGE ONE' }, ch, { at: T0 })
    let v = view(T0 + 60_000)
    expect(v.cards[0]).toMatchObject({ state: 'active', working: 'freezing' })
    expect(v.requests[0]).toMatchObject({ operation: 'freeze', state: 'in_doubt' })
    expect(v.challenges[0]!.state).toBe('awaiting-cardholder')
    v = view(T0 + 11 * 60_000)
    expect(v.challenges[0]!.state).toBe('expired')
  })
  it('another household\'s rows never appear', async () => {
    const { card } = await enrolled()
    record('usr_other', 'issueCard', { cardholderId: 'x', kind: 'virtual', spendLimit: null, spendLimitPeriod: null }, { ...card, cardId: '11111111-1111-4111-8111-111111111111', last4: '9999' }, { ref: '11111111-1111-4111-8111-111111111111' })
    expect(view().cards.map((c) => c.last4)).toEqual([card.last4])
  })
})

describe('the processor\'s webhooks, through the framework\'s dispatcher over HTTP, as hints', () => {
  let srv: Server, url = ''
  beforeAll(async () => {
    srv = createServer((req, res) => {
      const hooks = createHooks({ db: kit.db, mode: 'paper', env: { [hookSecretName('lithic', 'paper')]: SECRET }, verifiers: { lithic: hook } })
      void hooks.handle(req, new URL(req.url ?? '/', 'http://x').pathname, '127.0.0.1', Date.now()).then((a) => { res.writeHead(a.status, { 'content-type': 'application/json' }); res.end(JSON.stringify(a.body)) })
    })
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
    url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/hooks/lithic`
  })
  afterAll(async () => { await new Promise<void>((r) => srv.close(() => r())) })
  const deliver = async (type: string, which = -1): Promise<number> => {
    const evs = sim.events.filter((e) => e.event_type === type)
    const w = sim.webhookRequest(evs.at(which)!, SECRET)
    return (await fetch(url, { method: 'POST', headers: w.headers, body: w.body })).status
  }
  it('the merchant clears a purchase, the card is frozen elsewhere, the dispute is refunded, a challenge is raised: each reaches the household\'s view', async () => {
    const { card } = await enrolled()
    const ok = await port.testPurchase({ cardId: card.cardId, amount: usd(12_50), merchant: 'COFFEE SHOP', idempotencyKey: key('testPurchase', card.cardId) })
    record(kit.userId, 'testPurchase', { cardId: card.cardId, amount: usd(12_50), merchant: 'COFFEE SHOP' }, ok, { ref: ok.authorisationId, at: T0 })
    const d = await port.openDispute({ authorisationId: ok.authorisationId, amount: usd(12_50), reason: 'duplicate', learnedOn: null, idempotencyKey: key('openDispute', ok.authorisationId) })
    record(kit.userId, 'openDispute', { authorisationId: ok.authorisationId, amount: usd(12_50), reason: 'duplicate', learnedOn: null }, d, { ref: d.disputeId, at: T0 })
    sim.clear(ok.authorisationId)
    expect(await deliver('card_transaction.updated')).toBe(200)
    sim.cards[0]!.state = 'OPEN'
    await port.freeze({ cardId: card.cardId, idempotencyKey: key('freeze', card.cardId) }) // made outside QED's record: only the event tells the household
    const reportedAt = Date.now()
    expect(await deliver('card.updated')).toBe(200)
    sim.advanceDispute(d.disputeId, 'CASE_CLOSED', 'REFUNDED')
    expect(await deliver('dispute.updated')).toBe(200)
    await port.testChallenge({ cardId: card.cardId, amount: usd(30_00), merchant: 'CHALLENGE TWO', idempotencyKey: key('testChallenge', card.cardId) })
    expect(await deliver('three_ds_authentication.challenge')).toBe(200)
    const v = cardView(kit.db, kit.userId, kit.userId, Date.now())
    expect(v.purchases[0]).toMatchObject({ authorisationId: ok.authorisationId, state: 'captured' })
    // the card's report carries no time of its own, so it cannot be ordered and never sets the state (review M5): it is flagged for the household
    expect(v.cards[0]).toMatchObject({ state: 'active', reported: expect.any(Number) })
    expect(v.cards[0]!.reported).toBeGreaterThanOrEqual(reportedAt)
    expect(v.disputes[0]).toMatchObject({ state: 'closed', resolution: 'refunded' })
    expect(v.challenges[0]).toMatchObject({ merchant: 'CHALLENGE TWO', state: 'awaiting-cardholder', expiresAt: expect.stringMatching(/^\d{4}-/), amount: { text: 'USD 30.00' } })
    expect(cardLike(show(v))).toEqual([])
  })
  it('the same event again changes nothing; an event about a card QED did not issue is kept with no household and ignored', async () => {
    const { card } = await enrolled()
    await port.freeze({ cardId: card.cardId, idempotencyKey: key('freeze', card.cardId) })
    expect(await deliver('card.updated')).toBe(200)
    expect(await deliver('card.updated')).toBe(200)
    expect(kit.db.get<{ n: number }>("SELECT COUNT(*) n FROM webhook_events WHERE provider = 'lithic'")!.n).toBe(1)
    // a card the household never asked for: made at the processor with no row in QED's record
    const other = await port.issueCard({ cardholderId: sim.holders[0]!.token, kind: 'virtual', spendLimit: null, spendLimitPeriod: null, idempotencyKey: key('issueCard') })
    await port.freeze({ cardId: other.cardId, idempotencyKey: key('freeze', other.cardId) })
    expect(await deliver('card.updated')).toBe(200)
    expect(kit.db.get<{ user_id: string | null; outcome: string }>("SELECT user_id, outcome FROM webhook_events WHERE object_ref = ?", other.cardId)).toEqual({ user_id: null, outcome: 'ignored-unknown-object' })
    expect(cardView(kit.db, kit.userId, kit.userId, Date.now()).cards.map((c) => c.cardId)).toEqual([card.cardId])
  })
})

describe('the checks before a request (sending is off; these are what it will send)', () => {
  it('enrolment: the details a processor needs, consent asked for, no long run of digits anywhere, nothing from a country the processor refuses', () => {
    const v = view()
    const body = { operation: 'createCardholder', givenName: 'Test', familyName: 'Holder', email: 'holder@example.com', phone: '+15555550100', address: { line1: '1 Main Street', city: 'New York', region: 'NY', postalCode: '10001', country: 'USA' }, consent: true }
    const p = prepareCardRequest(v, body, PERSON_REF)
    expect(p).toMatchObject({ operation: 'createCardholder', target: null, loosens: false, testOnly: false, request: { personRef: PERSON_REF, details: null }, personal: { givenName: 'Test', address: { line2: null, country: 'USA' } } })
    // the approval binds the details by their hash (the lead, round 2): the request and the signed document carry it; any change to a detail changes it
    expect(p.request.detailsHash).toBe(contentHash(p.personal))
    expect(p.request.detailsHash).toMatch(/^[0-9a-f]{64}$/)
    expect(cardDocument(p, { economicId: 'eco_enrol', venue: PROVIDER, mode: 'paper' })).toMatchObject({ action: { params: { detailsHash: p.request.detailsHash, details: null } } })
    expect(prepareCardRequest(v, { ...body, email: 'other@example.com' }, PERSON_REF).request.detailsHash).not.toBe(p.request.detailsHash)
    expect(p.terms.join(' ')).toMatch(/receives your name, email, phone number and address/)
    expect(() => prepareCardRequest(v, { ...body, consent: false }, PERSON_REF)).toThrow(/no card is issued without it/)
    expect(() => prepareCardRequest(v, { ...body, phone: '5555550100' }, PERSON_REF)).toThrow(/phone number/)
    expect(() => prepareCardRequest(v, { ...body, address: { ...body.address, line1: 'Card 4111 1111 1111 1111' } }, PERSON_REF)).toThrow(/card or account number/)
    expect(() => prepareCardRequest(v, { ...body, address: { ...body.address, country: 'PRK' } }, PERSON_REF)).toThrow(/does not enrol/)
    expect(() => prepareCardRequest(v, { ...body, address: { ...body.address, postalCode: 'ABCDE' } }, PERSON_REF)).toThrow(/postal code/)
  })
  it('a card, a freeze and an unfreeze (which loosens), each only in the state it applies to; another household\'s card is not found', async () => {
    const { card } = await enrolled()
    const v = view()
    expect(prepareCardRequest(v, { operation: 'issueCard', limitCents: 500_00, period: 'month' }, PERSON_REF)).toMatchObject({ request: { cardholderId: v.cardholder!.cardholderId, kind: 'virtual', spendLimit: { instrument: 'iso4217:USD', exponent: 2, minor: '50000' }, spendLimitPeriod: 'month' } })
    expect(() => prepareCardRequest(v, { operation: 'issueCard', limitCents: 500_00 }, PERSON_REF)).toThrow(/each purchase, each month or each year/)
    expect(prepareCardRequest(v, { operation: 'freeze', cardId: card.cardId }, PERSON_REF)).toMatchObject({ target: card.cardId, loosens: false, request: { cardId: card.cardId } })
    expect(() => prepareCardRequest(v, { operation: 'unfreeze', cardId: card.cardId }, PERSON_REF)).toThrow(/Only a frozen card/)
    expect(() => prepareCardRequest(v, { operation: 'freeze', cardId: '11111111-1111-4111-8111-111111111111' }, PERSON_REF)).toThrow(/not one of this household/)
    const frozen = { ...v, cards: v.cards.map((c) => ({ ...c, state: 'frozen' })) }
    expect(prepareCardRequest(frozen, { operation: 'unfreeze', cardId: card.cardId }, PERSON_REF)).toMatchObject({ loosens: true })
    expect(() => prepareCardRequest({ ...v, cardholder: null }, { operation: 'issueCard' }, PERSON_REF)).toThrow(/Enrol as a cardholder first/)
  })
  it('a dispute: only of an approved or cleared purchase not disputed yet, for no more than it, with a reason; a note with a card-like number is refused', async () => {
    const { card } = await enrolled({ limit: 20_00 })
    const ok = await port.testPurchase({ cardId: card.cardId, amount: usd(12_50), merchant: 'COFFEE SHOP', idempotencyKey: key('testPurchase', card.cardId) })
    record(kit.userId, 'testPurchase', { cardId: card.cardId, amount: usd(12_50), merchant: 'COFFEE SHOP' }, ok)
    const no = await port.testPurchase({ cardId: card.cardId, amount: usd(25_00), merchant: 'ELECTRONICS', idempotencyKey: key('testPurchase', card.cardId) })
    record(kit.userId, 'testPurchase', { cardId: card.cardId, amount: usd(25_00), merchant: 'ELECTRONICS' }, no)
    const v = view()
    const p = prepareCardRequest(v, { operation: 'openDispute', authorisationId: ok.authorisationId, amountCents: 12_50, reason: 'not-received', note: 'It never came.' }, PERSON_REF)
    expect(p).toMatchObject({ target: ok.authorisationId, request: { authorisationId: ok.authorisationId, amount: { minor: '1250' }, reason: 'not-received', learnedOn: null }, householdNote: 'It never came.' })
    expect(JSON.stringify(p.request)).not.toContain('never came')
    expect(p.terms.join(' ')).toMatch(/issuer investigates and decides/)
    expect(() => prepareCardRequest(v, { operation: 'openDispute', authorisationId: no.authorisationId, amountCents: 25_00, reason: 'other' }, PERSON_REF)).toThrow(/declined purchase took no money/)
    expect(() => prepareCardRequest(v, { operation: 'openDispute', authorisationId: ok.authorisationId, amountCents: 13_00, reason: 'other' }, PERSON_REF)).toThrow(/at most/)
    expect(() => prepareCardRequest(v, { operation: 'openDispute', authorisationId: ok.authorisationId, amountCents: 12_50, reason: 'because' }, PERSON_REF)).toThrow(/Choose why/)
    expect(() => prepareCardRequest(v, { operation: 'openDispute', authorisationId: ok.authorisationId, amountCents: 12_50, reason: 'other', note: 'card 4111-1111-1111-1111', learnedOn: null }, PERSON_REF)).toThrow(/card or account number/)
    record(kit.userId, 'openDispute', { authorisationId: ok.authorisationId, amount: usd(12_50), reason: 'other', learnedOn: null }, null, { state: 'pending' })
    expect(() => prepareCardRequest(view(), { operation: 'openDispute', authorisationId: ok.authorisationId, amountCents: 12_50, reason: 'other' }, PERSON_REF)).toThrow(/already disputed/)
  })
  it('a 3-D Secure answer only while the check waits; test simulations never in live; the approval document names the operation, the venue and the exact request', async () => {
    const { card } = await enrolled()
    const ch = await port.testChallenge({ cardId: card.cardId, amount: usd(40_00), merchant: 'CHALLENGE SHOP', idempotencyKey: key('testChallenge', card.cardId) })
    record(kit.userId, 'testChallenge', { cardId: card.cardId, amount: usd(40_00), merchant: 'CHALLENGE SHOP' }, ch, { at: T0 })
    const v = view(T0 + 60_000)
    const p = prepareCardRequest(v, { operation: 'approveChallenge', challengeId: ch.challengeId }, PERSON_REF)
    expect(p).toMatchObject({ target: ch.challengeId, request: { challengeId: ch.challengeId }, title: 'Approve an online purchase', protective: false })
    expect(prepareCardRequest(v, { operation: 'declineChallenge', challengeId: ch.challengeId }, PERSON_REF)).toMatchObject({ protective: true, title: 'Decline an online purchase' })
    expect(() => prepareCardRequest(view(T0 + 11 * 60_000), { operation: 'approveChallenge', challengeId: ch.challengeId }, PERSON_REF)).toThrow(/no longer waiting/)
    expect(() => prepareCardRequest({ ...v, mode: 'live' }, { operation: 'testPurchase', cardId: card.cardId, amountCents: 100, merchant: 'X' }, PERSON_REF)).toThrow(/only on paper and in the sandbox/)
    const t = prepareCardRequest(v, { operation: 'testPurchase', cardId: card.cardId, amountCents: 12_50, merchant: 'COFFEE SHOP' }, PERSON_REF)
    expect(t.testOnly).toBe(true)
    expect(cardDocument(t, { economicId: 'eco_card_1', venue: PROVIDER, mode: 'paper' })).toEqual({ v: 2, currency: 'USD', economicId: 'eco_card_1', moneyMode: 'paper', card: { title: t.title, terms: t.terms, testOnly: true }, action: { kind: 'testPurchase', venue: PROVIDER, params: t.request } })
    expect(() => cardDocument(prepareCardRequest(v, { operation: 'freeze', cardId: card.cardId }, PERSON_REF), { economicId: 'eco_card_2', venue: PROVIDER, mode: 'paper' })).toThrow(/protective/)
    expect(() => prepareCardRequest(v, { operation: 'launchRockets' }, PERSON_REF)).toThrow(/not something a card can be asked to do/)
  })
})

// ------------------------------------------------------------------------------------------------ review round 1 (10 Dec): each written before its fix

describe('cards are offered only to a US-dollar household in the United States (review M4)', () => {
  it('the parts table opens the cards part to a USD home in the US and refuses every other household at the gate, in its own words', () => {
    expect(partOfRoute('GET', '/api/cards', 'viewer')).toBe('cards')
    const who = (home: 'INR' | 'USD' | 'EUR', country: string) => ({ home: () => home, country: () => country })
    expect(gate('cards', true, who('USD', 'US'))).toBeNull()
    expect(gate('cards', true, who('INR', 'US'))).toMatchObject({ status: 409, message: expect.stringMatching(/US dollars/) })
    expect(gate('cards', true, who('EUR', 'US'))).toMatchObject({ status: 409 })
    expect(gate('cards', true, who('USD', 'IN'))).toMatchObject({ status: 403, code: 'not_offered_here', message: expect.stringMatching(/United States/) })
    expect(gate('cards', true, who('INR', 'IN'))).not.toBeNull()
  })
  it('a dollar household that was never asked its country is not told it "is in India" (G-WALK W-15)', () => {
    // no country on record: still refused (the rule is unchanged), in words that claim no country for the household
    const unsaid = gate('cards', true, { home: () => 'USD', country: () => 'IN', countryStated: () => false })
    expect(unsaid).toMatchObject({ status: 403, code: 'not_offered_here' })
    expect(unsaid!.message).toBe('The card programme runs, on paper, for households in the United States; this household has no country on record. Everything else in QED works as before.')
    // a household that said India is told so, as before; so is a rupee household with none on record (read as India since before R13)
    expect(gate('cards', true, { home: () => 'USD', country: () => 'IN', countryStated: () => true })!.message).toMatch(/this household is in India\.$/)
    // the view of a dollar household with no country on record says the same
    const k = makeKit({ profile: { homeCurrency: 'USD' } })
    expect(getProfile(k.db, k.userId).jurisdiction).toBeUndefined()
    const v = cardView(k.db, k.userId, k.userId, T0)
    expect(v.offered.ok).toBe(false)
    expect(v.offered.why).toMatch(/no country on record/)
    expect(v.offered.why).not.toMatch(/India/)
  })
  it('the view reads the same row: a rupee household in India, or a dollar one outside the US, is not offered the programme and is told why', () => {
    for (const profile of [{ homeCurrency: 'INR', jurisdiction: 'IN' }, { homeCurrency: 'USD', jurisdiction: 'IN' }, { homeCurrency: 'INR', jurisdiction: 'US' }] as const) {
      const k = makeKit({ profile })
      const v = cardView(k.db, k.userId, k.userId, T0)
      expect(v.offered, JSON.stringify(profile)).toMatchObject({ ok: false, why: expect.any(String) })
      expect(() => prepareCardRequest(v, { operation: 'createCardholder' }, 'x')).toThrow()
    }
    expect(view().offered).toEqual({ ok: true, why: null })
  })
})

describe('a freeze always passes (review M2, decision O-22)', () => {
  it('an unfreeze left in doubt does not hold back a freeze: protective, an approver\'s session, no passkey', async () => {
    const { card } = await enrolled()
    await port.freeze({ cardId: card.cardId, idempotencyKey: key('freeze', card.cardId) })
    record(kit.userId, 'freeze', { cardId: card.cardId }, { ...card, state: 'frozen' }, { ref: card.cardId })
    record(kit.userId, 'unfreeze', { cardId: card.cardId }, null, { state: 'in_doubt' })
    const v = view()
    expect(v.cards[0]).toMatchObject({ working: 'unfreezing' })
    expect(prepareCardRequest(v, { operation: 'freeze', cardId: card.cardId }, PERSON_REF)).toMatchObject({ operation: 'freeze', protective: true, authority: 'approver-session', request: { cardId: card.cardId } })
    expect(prepareCardRequest(view(), { operation: 'freeze', cardId: card.cardId }, PERSON_REF).terms.join(' ')).toMatch(/Freeze the card ending/)
    expect(() => prepareCardRequest(v, { operation: 'unfreeze', cardId: card.cardId }, PERSON_REF)).toThrow(/on its way/)
    expect(prepareCardRequest({ ...v, cards: v.cards.map((c) => ({ ...c, working: null })) }, { operation: 'unfreeze', cardId: card.cardId }, PERSON_REF)).toMatchObject({ protective: false, authority: 'passkey', loosens: true })
  })
})

describe('a dispute\'s clocks (review M3): the right start, the right reason, each cited, all unverified', () => {
  const purchase = async () => {
    const { card } = await enrolled()
    // the purchase as made at T0 (the simulator's own clock is today's): one clock for the fixture
    const ok = { ...await port.testPurchase({ cardId: card.cardId, amount: usd(12_50), merchant: 'COFFEE SHOP', idempotencyKey: key('testPurchase', card.cardId) }), at: new Date(T0).toISOString() }
    record(kit.userId, 'testPurchase', { cardId: card.cardId, amount: usd(12_50), merchant: 'COFFEE SHOP' }, ok, { ref: ok.authorisationId, at: T0 })
    return ok
  }
  it('a purchase not recognised: the two-business-day clock runs from the day the household says it learned of it; the issuer\'s ten from the day the dispute was filed', async () => {
    const ok = await purchase()
    // T0 is Wednesday 18 Nov 2026 in New York: learned that day, two business days is Friday the 20th; filed Thursday the 19th, ten business days
    // on weekdays only is 3 Dec (Thanksgiving, 26 Nov, is not applied: the screen says so)
    const d = { ...await port.openDispute({ authorisationId: ok.authorisationId, amount: usd(12_50), reason: 'not-recognised', learnedOn: '2026-11-18', idempotencyKey: key('openDispute', ok.authorisationId) }), filedAt: new Date(T0 + 86_400_000).toISOString() }
    record(kit.userId, 'openDispute', { authorisationId: ok.authorisationId, amount: usd(12_50), reason: 'not-recognised', learnedOn: '2026-11-18' }, d, { ref: d.disputeId, at: T0 + 86_400_000 })
    const clocks = view(T0 + 2 * 86_400_000).disputes[0]!.clocks
    expect(clocks.map((c) => [c.id, c.from, c.dueDate])).toEqual([['report-loss', '2026-11-18', '2026-11-20'], ['issuer-investigates', '2026-11-19', '2026-12-03']])
    expect(clocks[0]!.source).toEqual({ cite: '12 CFR 1005.6(b)(1)', url: 'https://www.consumerfinance.gov/rules-policy/regulations/1005/6/', readOn: '2026-12-10' })
    expect(clocks[1]!.source).toEqual({ cite: '12 CFR 1005.11(c)(1) and (2)', url: 'https://www.consumerfinance.gov/rules-policy/regulations/1005/11/', readOn: '2026-12-10' })
  })
  it('any other reason has no two-day clock; every view says the clocks are QED\'s reading and not legal advice, that an issuer may set them aside, and that the network sets its own deadlines', async () => {
    const ok = await purchase()
    const d = await port.openDispute({ authorisationId: ok.authorisationId, amount: usd(12_50), reason: 'not-received', learnedOn: null, idempotencyKey: key('openDispute', ok.authorisationId) })
    record(kit.userId, 'openDispute', { authorisationId: ok.authorisationId, amount: usd(12_50), reason: 'not-received', learnedOn: null }, d, { ref: d.disputeId })
    const v = view()
    expect(v.disputes[0]!.clocks.map((c) => c.id)).toEqual(['issuer-investigates'])
    expect(v.clocksNote).toMatch(/as a guide and not legal advice/)
    expect(v.clocksNote).toMatch(/1005\.18\(e\)\(3\)/)
    expect(v.clocksNote).toMatch(/network/)
  })
  it('the date learned is asked for only for a purchase not recognised, and it cannot be in the future or before the purchase', async () => {
    const ok = await purchase()
    const v = view(T0 + 2 * 86_400_000)
    expect(() => prepareCardRequest(v, { operation: 'openDispute', authorisationId: ok.authorisationId, amountCents: 12_50, reason: 'not-recognised' }, PERSON_REF)).toThrow(/When did you learn/)
    expect(() => prepareCardRequest(v, { operation: 'openDispute', authorisationId: ok.authorisationId, amountCents: 12_50, reason: 'not-recognised', learnedOn: '2027-01-01' }, PERSON_REF)).toThrow(/future/)
    expect(() => prepareCardRequest(v, { operation: 'openDispute', authorisationId: ok.authorisationId, amountCents: 12_50, reason: 'not-recognised', learnedOn: '2026-10-01' }, PERSON_REF)).toThrow(/before the purchase/)
    expect(prepareCardRequest(v, { operation: 'openDispute', authorisationId: ok.authorisationId, amountCents: 12_50, reason: 'not-recognised', learnedOn: '2026-11-18' }, PERSON_REF).request).toMatchObject({ learnedOn: '2026-11-18' })
    expect(prepareCardRequest(v, { operation: 'openDispute', authorisationId: ok.authorisationId, amountCents: 12_50, reason: 'duplicate', learnedOn: '2026-11-18' }, PERSON_REF).request).toMatchObject({ learnedOn: null })
  })
})

describe('what the processor reports is ordered by the event\'s own time, never by when it arrived (review M5)', () => {
  /** A hint as the dispatcher stores it, arriving at `receivedAt`. */
  const hint = (kind: string, objectRef: string, h: Record<string, unknown>, receivedAt: number) =>
    kit.db.run('INSERT INTO webhook_events (id, provider, event_id, received_at, event_time, kind, object_ref, user_id, outcome, hint_json, received_mode) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', `whk_${++n}`, PROVIDER, `lithic:msg_${n}`, receivedAt, receivedAt, kind, objectRef, kit.userId, 'hint', JSON.stringify(h), 'paper')
  it('an old "card open" retried hours after "card paused" never reopens the card: a card event carries no time of its own, so it never sets a state; it is flagged to be read again', async () => {
    const { card } = await enrolled()
    const H = 3_600_000 // the enrolment's rows are at T0 plus a few seconds each; the freeze an hour later
    record(kit.userId, 'freeze', { cardId: card.cardId }, { ...card, state: 'frozen' }, { ref: card.cardId, at: T0 + H })
    hint('card.updated', card.cardId, { state: 'PAUSED' }, T0 + H + 10_000)
    hint('card.updated', card.cardId, { state: 'OPEN' }, T0 + 5 * H) // created before the pause, delivered on a retry
    const c = view(T0 + 6 * 3_600_000).cards[0]!
    expect(c.state).toBe('frozen')
    expect(c.reported).toBe(T0 + 5 * 3_600_000)
  })
  it('a purchase\'s old "pending" retried after its "settled" leaves it paid; a dispute\'s old "submitted" after its "closed" leaves it closed', async () => {
    const { card } = await enrolled()
    const ok = await port.testPurchase({ cardId: card.cardId, amount: usd(12_50), merchant: 'COFFEE SHOP', idempotencyKey: key('testPurchase', card.cardId) })
    record(kit.userId, 'testPurchase', { cardId: card.cardId, amount: usd(12_50), merchant: 'COFFEE SHOP' }, ok, { ref: ok.authorisationId, at: T0 })
    hint('card_transaction.updated', card.cardId, { purchase: ok.authorisationId, status: 'SETTLED', result: 'APPROVED', amount: 1250, currency: 'USD', merchant: 'COFFEE SHOP', at: new Date(T0 + 60_000).toISOString() }, T0 + 61_000)
    hint('card_transaction.updated', card.cardId, { purchase: ok.authorisationId, status: 'PENDING', result: 'APPROVED', amount: 1250, currency: 'USD', merchant: 'COFFEE SHOP', at: new Date(T0 + 1_000).toISOString() }, T0 + 3 * 3_600_000)
    const d = await port.openDispute({ authorisationId: ok.authorisationId, amount: usd(12_50), reason: 'duplicate', learnedOn: null, idempotencyKey: key('openDispute', ok.authorisationId) })
    record(kit.userId, 'openDispute', { authorisationId: ok.authorisationId, amount: usd(12_50), reason: 'duplicate', learnedOn: null }, d, { ref: d.disputeId, at: T0 + 2_000 })
    hint('dispute.updated', d.disputeId, { dispute: d.disputeId, status: 'CASE_CLOSED', resolution: 'REFUNDED', at: new Date(T0 + 90_000).toISOString() }, T0 + 91_000)
    hint('dispute.updated', d.disputeId, { dispute: d.disputeId, status: 'SUBMITTED', resolution: null, at: new Date(T0 + 30_000).toISOString() }, T0 + 4 * 3_600_000)
    const v = view(T0 + 5 * 3_600_000)
    expect(v.purchases[0]!.state).toBe('captured')
    expect(v.disputes[0]).toMatchObject({ state: 'closed', resolution: 'refunded' })
  })
})

describe('the review\'s smaller points', () => {
  it('a long run of digits is refused whatever separates it, and so is a security code or a PIN', () => {
    const v = view()
    const body = { operation: 'createCardholder', givenName: 'Test', familyName: 'Holder', email: 'holder@example.com', phone: '+15555550100', address: { line1: '1 Main Street', city: 'New York', region: 'NY', postalCode: '10001', country: 'USA' }, consent: true }
    for (const bad of ['4111.1111.1111.1111', '4111/1111/1111/1111', '4111_1111_1111_1111', '4111 1111 1111 1111', 'cvv 123', 'CVC: 1234', 'security code 456', 'my code is 789', 'PIN 4321']) expect(() => prepareCardRequest(v, { ...body, address: { ...body.address, line2: bad } }, PERSON_REF), bad).toThrow(/card|code|PIN/)
    expect(prepareCardRequest(v, { ...body, address: { ...body.address, line2: 'Unit 12' } }, PERSON_REF).personal).toMatchObject({ address: { line2: 'Unit 12' } })
  })
  it('the view names the money mode in the server\'s own words, and the card programme is a flow of the money mode\'s table: simulator, test environment, closed in live', () => {
    expect(view().modeWords).toBe(modeWords('paper'))
    expect(flowRule('card', 'paper')).toEqual({ offered: true, via: 'simulator' })
    // until the fixed-host proof is wired, a Lithic key proves nothing by its form and is refused, so in sandbox the simulator runs: the row says so (round 2)
    expect(flowRule('card', 'sandbox')).toEqual({ offered: true, via: 'simulator' })
    expect(flowRule('card', 'live')).toMatchObject({ offered: false, reason: expect.stringMatching(/no card issuer/) })
  })
})

// ------------------------------------------------------------------------------------------------ review round 2 (10 Dec): each written before its fix

describe('the second review\'s points', () => {
  const H = 3_600_000
  const iso = (t: number): string => new Date(t).toISOString()
  const hint = (kind: string, objectRef: string, h: Record<string, unknown>, receivedAt: number) =>
    kit.db.run('INSERT INTO webhook_events (id, provider, event_id, received_at, event_time, kind, object_ref, user_id, outcome, hint_json, received_mode) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', `whk_r2_${++n}`, PROVIDER, `lithic:msg_r2_${n}`, receivedAt, receivedAt, kind, objectRef, kit.userId, 'hint', JSON.stringify(h), 'paper')
  const disputed = async () => {
    const { card } = await enrolled()
    const ok = { ...await port.testPurchase({ cardId: card.cardId, amount: usd(12_50), merchant: 'COFFEE SHOP', idempotencyKey: key('testPurchase', card.cardId) }), at: iso(T0) }
    record(kit.userId, 'testPurchase', { cardId: card.cardId, amount: usd(12_50), merchant: 'COFFEE SHOP' }, ok, { ref: ok.authorisationId, at: T0 })
    const d = await port.openDispute({ authorisationId: ok.authorisationId, amount: usd(12_50), reason: 'duplicate', learnedOn: null, idempotencyKey: key('openDispute', ok.authorisationId) })
    return { card, ok, d }
  }
  it('a dispute\'s steps that do not end it: an older one retried later never wins, by its own time or, on the same time, by being less advanced', async () => {
    const { ok, d } = await disputed()
    record(kit.userId, 'openDispute', { authorisationId: ok.authorisationId, amount: usd(12_50), reason: 'duplicate', learnedOn: null }, d, { ref: d.disputeId, at: T0 + 2_000 })
    hint('dispute.updated', d.disputeId, { dispute: d.disputeId, status: 'PENDING_CUSTOMER', resolution: null, at: iso(T0 + 10_000) }, T0 + 11_000)
    // the same dated step, no new date stamped: "submitted" arrives first, the older "new" is retried hours later with the same time
    hint('dispute.updated', d.disputeId, { dispute: d.disputeId, status: 'SUBMITTED', resolution: null, at: iso(T0 + 30_000) }, T0 + 31_000)
    hint('dispute.updated', d.disputeId, { dispute: d.disputeId, status: 'NEW', resolution: null, at: iso(T0 + 30_000) }, T0 + 3 * H)
    // and an older step with an older time, retried last
    hint('dispute.updated', d.disputeId, { dispute: d.disputeId, status: 'PENDING_CUSTOMER', resolution: null, at: iso(T0 + 10_000) }, T0 + 4 * H)
    expect(view(T0 + 5 * H).disputes[0]).toMatchObject({ state: 'submitted', resolution: null })
  })
  it('the issuer\'s ten business days run from when the processor says the dispute reached it, not from when QED recorded the answer; with no such time, no issuer clock', async () => {
    const { ok, d } = await disputed()
    // the processor's own record: Friday 20 Nov in New York; QED recorded the answer on Monday the 23rd
    record(kit.userId, 'openDispute', { authorisationId: ok.authorisationId, amount: usd(12_50), reason: 'duplicate', learnedOn: null }, { ...d, filedAt: '2026-11-20T15:00:00.000Z' }, { ref: d.disputeId, at: T0 + 5 * 86_400_000 })
    expect(view(T0 + 6 * 86_400_000).disputes[0]!.clocks).toEqual([expect.objectContaining({ id: 'issuer-investigates', from: '2026-11-20', dueDate: '2026-12-04' })])
    expect(disputeClocks('duplicate', null, null)).toEqual([])
    expect(disputeClocks('not-recognised', '2026-11-18', null).map((c) => c.id)).toEqual(['report-loss'])
  })
  it('a purchase\'s day is New York\'s, the day both the dispute form and its check use', async () => {
    const { card } = await enrolled()
    // 22:00 on the 18th in New York is already the 19th in UTC
    const late = { ...await port.testPurchase({ cardId: card.cardId, amount: usd(9_00), merchant: 'LATE SHOP', idempotencyKey: key('testPurchase', card.cardId) }), at: '2026-11-19T03:00:00.000Z' }
    record(kit.userId, 'testPurchase', { cardId: card.cardId, amount: usd(9_00), merchant: 'LATE SHOP' }, late, { ref: late.authorisationId, at: T0 })
    const v = view(T0 + 2 * 86_400_000)
    expect(v.purchases.find((p) => p.authorisationId === late.authorisationId)).toMatchObject({ madeOn: '2026-11-18' })
    expect(prepareCardRequest(v, { operation: 'openDispute', authorisationId: late.authorisationId, amountCents: 9_00, reason: 'not-recognised', learnedOn: '2026-11-18' }, PERSON_REF).request).toMatchObject({ learnedOn: '2026-11-18' })
  })
  it('in sandbox the terms say the simulator runs, as the mode\'s row does, until a test-environment key can be proved', async () => {
    const { card } = await enrolled()
    const p = prepareCardRequest({ ...view(), mode: 'sandbox', modeWords: modeWords('sandbox') }, { operation: 'freeze', cardId: card.cardId }, PERSON_REF)
    expect(p.terms.at(-1)).toMatch(/^Test money: the card processor's simulator on this computer/)
  })
})

describe('the framework\'s rounds 4 to 6: a person only by a party record, an object only by what the household recorded', () => {
  it('enrolment refuses a person named any other way than party:prt_…', async () => {
    const v = view()
    const body = { operation: 'createCardholder', givenName: 'Test', familyName: 'Holder', email: 'holder@example.com', phone: '+15555550100', address: { line1: '1 Main Street', city: 'New York', region: 'NY', postalCode: '10001', country: 'USA' }, consent: true }
    for (const bad of ['usr_test', 'person-0001', 'party:abc', 'ada@example.com']) expect(() => prepareCardRequest(v, body, bad)).toThrow(/party record/)
    expect(() => prepareCardRequest(v, body, PERSON_REF)).not.toThrow()
  })
  it('a request names a card only if this household\'s own calls recorded it, and a person only by its own live party record', async () => {
    const { card } = await enrolled()
    const ctx = { db: kit.db, userId: kit.userId, provider: PROVIDER }
    const ref = savePartyRecord(kit.db, kit.userId, 'person', { name: 'Ada Lovelace' }, T0)
    expect(requestFieldProblem('card', { personRef: ref, details: null }, ctx)).toBeNull()
    expect(requestFieldProblem('card', { cardId: card.cardId }, ctx)).toBeNull()
    expect(requestFieldProblem('card', { cardId: '11111111-1111-4111-8111-111111111111' }, ctx)).toMatch(/names an object QED has no/)
    expect(requestFieldProblem('card', { personRef: 'party:prt_doesnotexist01' }, ctx)).toMatch(/record/)
  })
  it('a dispute\'s free text never reaches the request an outbox row would hold (O-35): it goes back apart, for the household\'s own record', async () => {
    const { card } = await enrolled()
    const ok = await port.testPurchase({ cardId: card.cardId, amount: usd(12_50), merchant: 'COFFEE SHOP', idempotencyKey: key('testPurchase', card.cardId) })
    record(kit.userId, 'testPurchase', { cardId: card.cardId }, ok, { ref: ok.authorisationId })
    const story = 'Ada Lovelace of 12 Elm Road says it never came'
    const p = prepareCardRequest(view(), { operation: 'openDispute', authorisationId: ok.authorisationId, amountCents: 12_50, reason: 'not-received', note: story }, PERSON_REF)
    expect(JSON.stringify(p.request)).not.toMatch(/Ada|Elm|never came/)
    expect(p.householdNote).toBe(story)
    expect(requestFieldProblem('card', p.request, { db: kit.db, userId: kit.userId, provider: PROVIDER })).toBeNull()
    expect(() => prepareCardRequest(view(), { operation: 'testPurchase', cardId: card.cardId, amountCents: 100, merchant: 'ADA LOVELACE' }, PERSON_REF)).toThrow(/test merchants/)
  })
  it('every request the card port prepares is within the outbox allow-list, so a row can be written once sending is on', async () => {
    const { holder, card } = await enrolled({ limit: 20_00 })
    const ok = await port.testPurchase({ cardId: card.cardId, amount: usd(12_50), merchant: 'COFFEE SHOP', idempotencyKey: key('testPurchase', card.cardId) })
    record(kit.userId, 'testPurchase', { cardId: card.cardId }, ok, { ref: ok.authorisationId })
    const ch = await port.testChallenge({ cardId: card.cardId, amount: usd(40_00), merchant: 'CHALLENGE SHOP', idempotencyKey: key('testChallenge', card.cardId) })
    record(kit.userId, 'testChallenge', { cardId: card.cardId }, ch, { ref: ch.challengeId })
    const t = await port.testWalletToken({ cardId: card.cardId, wallet: 'apple-pay', idempotencyKey: key('testWalletToken', card.cardId) })
    record(kit.userId, 'testWalletToken', { cardId: card.cardId }, t, { ref: t.tokenId })
    const party = savePartyRecord(kit.db, kit.userId, 'person', { name: 'Test Holder' }, T0)
    const ctx = { db: kit.db, userId: kit.userId, provider: PROVIDER }
    const reqs: object[] = [
      { personRef: party, details: null, detailsHash: contentHash(DETAILS) },
      { cardholderId: holder.cardholderId, kind: 'virtual', spendLimit: aj(500_00), spendLimitPeriod: 'month' },
      { cardholderId: holder.cardholderId, kind: 'virtual', spendLimit: null, spendLimitPeriod: null },
      { cardId: card.cardId },
      { challengeId: ch.challengeId },
      { tokenId: t.tokenId },
      { cardId: card.cardId, amount: aj(12_50), merchant: "COFFEE SHOP" },
      { cardId: card.cardId, wallet: 'apple-pay' },
      { authorisationId: ok.authorisationId, amount: aj(12_50), reason: 'not-recognised', learnedOn: '2026-11-18' },
      { authorisationId: ok.authorisationId, amount: aj(12_50), reason: 'refund-not-processed', learnedOn: null },
    ]
    for (const r of reqs) expect(requestFieldProblem('card', r, ctx), show(r)).toBeNull()
    // free text is kept in a row for good: a long run of digits or an address is never kept
    // decision O-35: no free text in a row, whatever it says
    expect(requestFieldProblem('card', { authorisationId: ok.authorisationId, note: 'a harmless sentence' }, ctx)).toMatch(/note/)
    expect(requestFieldProblem('card', { authorisationId: ok.authorisationId, reason: 'a story about Ada' }, ctx)).toMatch(/reason/)
    expect(requestFieldProblem('card', { cardId: card.cardId, merchant: 'ADA LOVELACE' }, ctx)).toMatch(/merchant/)
  })
})
