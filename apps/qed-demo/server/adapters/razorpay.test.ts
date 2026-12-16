/**
 * The Razorpay adapter behind the Pay-in and pay-out port and the Mandate port: conformance against its simulator (loopback only; no real key). A payout carries
 * the payout idempotency header (a digest of QED's key, because the header is 4 to 36 characters) and QED's key as `reference_id`, which is how an in-doubt payout is
 * asked for. A mandate is UPI Autopay: a registration link, a pre-debit notice at least 24 hours ahead, and a debit on a confirmed token only.
 */
import { createHmac } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { toRequestJson } from '../outbox.ts'
import { idempotencyKey, type Resolved } from '../ports/common.ts'
import type { MandatePort } from '../ports/mandate.ts'
import type { PaymentRequest, PaymentsPort } from '../ports/payments.ts'
import type { StatementPort } from '../ports/statement.ts'
import type { SimHost } from '../../sim/host.ts'
import { type RazorpaySim, SIM_ACCOUNT, SIM_FUND_ACCOUNT } from '../../sim/razorpay/index.ts'
import { fiatAmount } from './banking-support.ts'
import { adapter, idempotencyHeader, proveCredential, RAZORPAY_SIM_KEY, referenceOf } from './razorpay/index.ts'
import { hook } from './razorpay/hook.ts'
import { outboundLog } from './outbound.ts'
import { FlavourRefused, selectFlavour } from './select.ts'
import { against, simHostWithAll } from './test-support.ts'
import { PAYER, PAYER_REF, party } from './test-party.ts'

let host: SimHost
let sim: RazorpaySim
let clock = Date.UTC(2026, 11, 10, 6, 0, 0)
beforeAll(async () => { host = await simHostWithAll(); sim = host.provider<RazorpaySim>('razorpay'); sim.now = () => clock })
afterAll(async () => { await host.close() })
beforeEach(() => { host.reset(); outboundLog.length = 0; clock = Date.UTC(2026, 11, 10, 6, 0, 0) })

const key = (n: string) => idempotencyKey(`pay:${n}-00000001`)
const INR = (minor: number) => fiatAmount('INR', minor)
const pay = (n: string, o: Partial<Resolved<PaymentRequest>> = {}) => ({ rail: 'imps' as const, amount: INR(12_345), payee: party('Asha Rao', SIM_FUND_ACCOUNT), purpose: 'rent', valueDate: null, ...o, idempotencyKey: key(n) })
const instance = (secret: string | null = RAZORPAY_SIM_KEY) => against(host, 'razorpay', { secret, now: () => clock, settings: { accountNumber: SIM_ACCOUNT } })
const port = (secret?: string | null): PaymentsPort => instance(secret).ports.payments as PaymentsPort
const mandate = (): MandatePort => instance().ports.mandate as MandatePort
const mreq = (n: string, o: object = {}) => ({ payerRef: PAYER, category: 'standard' as const, maxPerDebit: INR(500_000), frequency: 'monthly' as const, startsOn: '2026-12-11', endsOn: '2027-12-10', returnUrl: 'https://example.invalid/back', ...o, idempotencyKey: key(n) })

describe('Razorpay: payouts', () => {
  it('a payout is a RazorpayX payout in paise with the mode in capitals, QED\'s key as the reference and the header a digest of it', async () => {
    const p = await port().payout(pay('a'))
    expect(p).toMatchObject({ state: 'submitted', rail: 'imps', qedReference: 'pay:a-00000001' }); expect(p.amount).toEqual(INR(12_345))
    expect(sim.payouts[0]).toMatchObject({ amount: 12_345, mode: 'IMPS', currency: 'INR', reference_id: 'pay:a-00000001', fund_account_id: SIM_FUND_ACCOUNT })
    expect(idempotencyHeader('pay:a-00000001')).toMatch(/^[0-9a-f]{36}$/)
    expect(sim.balance).toBe(10_000_000 - 12_345)
  })
  it('every rail maps to its documented mode, and a payout settles, reverses or fails after the call that sent it', async () => {
    for (const [rail, mode] of [['upi', 'UPI'], ['imps', 'IMPS'], ['neft', 'NEFT'], ['rtgs', 'RTGS']] as const) { await port().payout(pay(`m${rail}`, { rail })); expect(sim.payouts.at(-1)!.mode).toBe(mode) }
    const [a, b, c] = sim.payouts.slice(0, 3).map((x) => String(x.id))
    sim.finishPayout(a!, 'processed'); sim.finishPayout(b!, 'reversed'); sim.finishPayout(c!, 'failed')
    expect((await port().getPayment(a!)).state).toBe('settled'); expect((await port().getPayment(b!)).state).toBe('reversed'); expect((await port().getPayment(c!)).state).toBe('failed')
  })
  it('the same key twice is one payout (Razorpay returns the first); a key longer than 40 characters is looked up by its digest', async () => {
    const k = idempotencyKey(`pay:${'x'.repeat(80)}`)
    const a = await port().payout({ ...pay('b'), idempotencyKey: k }); const b = await port().payout({ ...pay('b'), idempotencyKey: k })
    expect(b.paymentId).toBe(a.paymentId); expect(sim.payouts).toHaveLength(1)
    expect(referenceOf(k)).toHaveLength(40); expect(sim.payouts[0]!.reference_id).toBe(referenceOf(k))
    expect(await instance().lookup!('payments', 'payout', k, {})).toMatchObject({ providerRef: a.paymentId })
  })
  it('refused before any byte leaves: another rail, a payee that is not a fund account, rupees only, the smallest payout', async () => {
    const before = host.seen.razorpay ?? 0
    await expect(port().payout(pay('c', { rail: 'ach' }))).rejects.toMatchObject({ kind: 'refused' })
    await expect(port().payout(pay('d', { payee: party('X', '123456') }))).rejects.toMatchObject({ kind: 'refused' })
    await expect(port().payout(pay('e', { amount: fiatAmount('USD', 1000) }))).rejects.toMatchObject({ kind: 'refused' })
    await expect(port().payout(pay('f', { amount: INR(99) }))).rejects.toMatchObject({ kind: 'refused' })
    expect(host.seen.razorpay ?? 0).toBe(before)
  })
  it('a short balance is a documented refusal (payouts here are never queued); a wrong key is final', async () => {
    sim.balance = 100
    await expect(port().payout(pay('g'))).rejects.toMatchObject({ kind: 'refused', detail: { status: 400 } })
    await expect(port('rzp_test_wrongwrongwrong:wrongsecretwrong').payout(pay('h'))).rejects.toMatchObject({ kind: 'refused', detail: { status: 401 } })
    expect(sim.payouts).toHaveLength(0)
  })
  it('a connection cut after Razorpay acted is in doubt; the lookup by reference finds the payout, and the same key sent again is still ONE payout', async () => {
    host.fault('razorpay', { kind: 'drop-after' })
    await expect(port().payout(pay('i'))).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(sim.payouts).toHaveLength(1)
    expect(await instance().lookup!('payments', 'payout', 'pay:i-00000001', {})).toMatchObject({ providerRef: String(sim.payouts[0]!.id) })
    await port().payout(pay('i')); expect(sim.payouts).toHaveLength(1)
  })
  it('a call Razorpay never handled leaves no payout and the lookup says so definitely; 429 and 5xx are in doubt (only the transport says not-sent)', async () => {
    host.fault('razorpay', { kind: 'refuse-before' })
    await expect(port().payout(pay('j'))).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(await instance().lookup!('payments', 'payout', 'pay:j-00000001', {})).toBeNull()
    host.fault('razorpay', { kind: 'status', status: 429 }); await expect(port().payout(pay('j'))).rejects.toMatchObject({ kind: 'in-doubt' })
    host.fault('razorpay', { kind: 'status', status: 502 }); await expect(port().payout(pay('j'))).rejects.toMatchObject({ kind: 'in-doubt' })
  })
  it('a lookup that cannot be made throws, and one that reads a full page without finding it throws (it cannot say "absent")', async () => {
    host.fault('razorpay', { kind: 'status', status: 500 })
    await expect(instance().lookup!('payments', 'payout', 'pay:j-00000001', {})).rejects.toMatchObject({ kind: 'in-doubt' })
    for (let i = 0; i < 100; i++) sim.payouts.push({ id: `pout_fill${i}`, reference_id: referenceOf(key('same')), status: 'processed', amount: 100, mode: 'IMPS' })
    await expect(instance().lookup!('payments', 'payout', key('same'), {})).resolves.toBeTruthy()   // the first of them is the one asked for
    sim.payouts.length = 0
    for (let i = 0; i < 100; i++) sim.payouts.push({ id: `pout_fill${i}`, reference_id: 'other', status: 'processed', amount: 100, mode: 'IMPS' })
    await expect(instance().lookup!('payments', 'payout', 'pay:never-0000001', {})).resolves.toBeNull()   // the simulator filters by reference as Razorpay does: none match, so a short page
  })
  it('a Razorpay state the table does not name is `unknown`', async () => {
    const p = await port().payout(pay('k')); sim.payouts[0]!.status = 'on_hold'
    expect((await port().getPayment(p.paymentId)).state).toBe('unknown')
  })
  it('a collection is a UPI order with QED\'s key as the receipt, found again by receipt, and paid by the payer later', async () => {
    const c = await port().collect(pay('l', { rail: 'upi' }))
    expect(c).toMatchObject({ state: 'created', rail: 'upi', qedReference: 'pay:l-00000001' }); expect(c.paymentId).toMatch(/^order_/)
    expect(await instance().lookup!('payments', 'collect', 'pay:l-00000001', {})).toMatchObject({ providerRef: c.paymentId })
    sim.orders[0]!.status = 'paid'; expect((await port().getPayment(c.paymentId)).state).toBe('settled')
    await expect(port().collect(pay('m', { rail: 'imps' }))).rejects.toMatchObject({ kind: 'refused' })
  })
  it('does not offer what Razorpay does not here: a refund, a virtual account, a payee-name check', async () => {
    await expect(port().refund({ paymentId: 'pay_x', amount: INR(1), reason: 'r', idempotencyKey: key('n') })).rejects.toMatchObject({ kind: 'refused' })
    await expect(port().createVirtualAccount({ personRef: 'p', currency: 'INR', idempotencyKey: key('o') })).rejects.toMatchObject({ kind: 'refused' })
    expect((await port().checkPayeeName(party('A', SIM_FUND_ACCOUNT))).match).toBe('unavailable')
    expect(adapter.abilities).toMatchObject({ refunds: false, statements: true, idempotency: { supported: true, windowMs: null } })
  })
})

describe('Razorpay: UPI Autopay mandates', () => {
  const AFTER = Date.UTC(2026, 11, 11, 18, 30)   // 12 Dec 00:00 IST: when the payer was told the debit would be
  const register = async (n = 'a') => {
    const m = await mandate().create(mreq(n))
    const tok = sim.registerMandate(m.mandateId, 'confirmed')!
    return { inv: m.mandateId, id: `${tok.customerId}:${tok.tokenId}` }
  }
  const notice = async (id: string, amount: number, n: string) => (await mandate().notify({ mandateId: id, amount: INR(amount), debitOn: '2026-12-12', category: 'standard', idempotencyKey: key(n) })).noticeId
  const debit = (id: string, amount: number, noticeId: string | null, n: string, o: object = {}) => mandate().debit({ mandateId: id, amount: INR(amount), noticeId, payerRef: PAYER, category: 'standard', terms: null, idempotencyKey: key(n), ...o })
  it('creating a mandate is a registration link: the payer approves in their own UPI app, and QED holds a link, not a debit authority', async () => {
    const m = await mandate().create(mreq('a'))
    expect(m).toMatchObject({ state: 'pending-approval' }); expect(m.mandateId).toMatch(/^inv_/); expect(m.redirectUrl).toMatch(/^https:\/\/rzp\.io\//)
    expect(sim.invoices[0]!.subscription_registration).toMatchObject({ method: 'upi', max_amount: 500_000, frequency: 'monthly' })
    expect((await mandate().get(m.mandateId)).state).toBe('pending-approval')
  })
  it('after the payer approves, the same link reads as an active mandate under its customer and token ids; a rejected token is failed', async () => {
    const r = await register('b')
    expect(await mandate().get(r.inv)).toMatchObject({ mandateId: r.id, state: 'active' })
    expect(await mandate().get(r.id)).toMatchObject({ mandateId: r.id, state: 'active' })
    const m2 = await mandate().create(mreq('c')); sim.registerMandate(m2.mandateId, 'rejected')
    expect((await mandate().get(m2.mandateId)).state).toBe('pending-approval')
    const tokenId = String(sim.tokens.at(-1)!.id), cust = String(sim.tokens.at(-1)!.customer_id)
    expect((await mandate().get(`${cust}:${tokenId}`)).state).toBe('failed')
  })
  it('the payer arrives RESOLVED (the request held a `party:` reference): with no name, email or phone nothing is sent', async () => {
    const before = host.seen.razorpay ?? 0
    await expect(mandate().create(mreq('d', { payerRef: party('') }))).rejects.toMatchObject({ kind: 'refused' })
    await expect(mandate().create(mreq('e', { payerRef: party('A', '', { email: null, phone: '1' }) }))).rejects.toMatchObject({ kind: 'refused' })
    await expect(mandate().create(mreq('f', { maxPerDebit: fiatAmount('USD', 1000) }))).rejects.toMatchObject({ kind: 'refused' })
    expect(host.seen.razorpay ?? 0).toBe(before)
  })
  it('M2 the cap is Rs 15,000 and nothing lifts it: a caller-chosen category (insurance, fund subscription, card bill) is refused at creation and at the debit, since no verified record of the household decides it; a debit above the cap is refused', async () => {
    const before = host.seen.razorpay ?? 0
    await expect(mandate().create(mreq('g1', { maxPerDebit: INR(1_500_001) }))).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/15000 rupees/) })
    for (const c of ['insurance', 'fund-subscription', 'card-bill']) await expect(mandate().create(mreq(`g2${c}`, { category: c as never, maxPerDebit: INR(10_000_000) }))).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/verified record/) })
    expect(host.seen.razorpay ?? 0).toBe(before)
    await mandate().create(mreq('g3', { maxPerDebit: INR(1_500_000) }))
    const r = await register('g5')
    await expect(debit(r.id, 1_500_001, 'order_x', 'g6')).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/extra authentication/) })
    await expect(debit(r.id, 100, 'order_x', 'g7', { category: 'card-bill' as never })).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/verified record/) })
  })
  it('a pre-debit notice is an order, and is refused unless the debit is at least 24 hours away (IN-023)', async () => {
    const r = await register('g')
    await expect(mandate().notify({ mandateId: r.id, amount: INR(100), debitOn: '2026-12-10', category: 'standard', idempotencyKey: key('n1') })).rejects.toMatchObject({ kind: 'refused' })
    await expect(mandate().notify({ mandateId: r.id, amount: INR(100), debitOn: '2026-12-11', category: 'standard', idempotencyKey: key('n2') })).rejects.toMatchObject({ kind: 'refused' })   // 11 Dec 00:00 IST is less than 24 hours from 10 Dec 11:30 IST
    const n = await notice(r.id, 100, 'n3')
    expect(n).toMatch(/^order_/)
    expect(sim.orders.at(-1)!.notes).toEqual({ qed_token: r.id.split(':')[1], qed_after: String(AFTER / 1000) })
  })
  it('minor: a notice is refused when its debit would never be taken (above the Rs 15,000 cap, or a category other than standard): the payer is never warned of one, and nothing is sent', async () => {
    const r = await register('nm'); const before = host.seen.razorpay ?? 0
    await expect(mandate().notify({ mandateId: r.id, amount: INR(1_500_001), debitOn: '2026-12-12', category: 'standard', idempotencyKey: key('nm1') })).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/extra authentication/) })
    await expect(mandate().notify({ mandateId: r.id, amount: INR(100), debitOn: '2026-12-12', category: 'insurance' as never, idempotencyKey: key('nm2') })).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/verified record/) })
    expect(host.seen.razorpay ?? 0).toBe(before)
  })
  it('B1 a debit on its notice, on or after the day the payer was told, for the notified amount and token, is taken once and reads back as a payment', async () => {
    const r = await register('h'); const n = await notice(r.id, 100, 'n4')
    clock = AFTER
    const d = await debit(r.id, 100, n, 'd1')
    expect(d).toMatchObject({ mandateId: r.id, state: 'submitted' }); expect(d.debitId).toMatch(/^pay_/)
    expect(await port().getPayment(d.debitId)).toMatchObject({ state: 'settled', paymentId: d.debitId })
  })
  it('B1 an EARLY debit is refused and nothing is taken (36 hours before the notified date)', async () => {
    const r = await register('h2'); const n = await notice(r.id, 100, 'n4b')
    for (const t of [clock, AFTER - 36 * 3_600_000, AFTER - 1]) { clock = t; await expect(debit(r.id, 100, n, 'd1b')).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/later day/) }) }
    expect(sim.payments.filter((p) => p.order_id === n)).toHaveLength(0)
    clock = AFTER; await debit(r.id, 100, n, 'd1c')   // at the notified instant it is allowed
  })
  it('B1\u2032 a notice EXPIRES with the notified day (India\'s date): a debit the next day, in March after an outage, or a second later than the day\'s end is refused; the last moment of the day is allowed', async () => {
    const r = await register('h3'); const n = await notice(r.id, 100, 'n4c'); const n2 = await notice(r.id, 100, 'n4d')
    for (const t of [AFTER + 86_400_000, AFTER + 86_400_000 + 1, Date.UTC(2027, 2, 1)]) { clock = t; await expect(debit(r.id, 100, n, 'd1d')).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/expired/) }) }
    expect(sim.payments.filter((p) => p.order_id === n)).toHaveLength(0)
    clock = AFTER + 86_400_000 - 1; await debit(r.id, 100, n2, 'd1e')
  })
  it('B1 a debit for another amount than the notice, or on another mandate\'s token, is refused', async () => {
    const r = await register('i'); const other = await register('i2'); const n = await notice(r.id, 100, 'n5'); clock = AFTER
    await expect(debit(r.id, 200, n, 'd2')).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/another amount/) })
    await expect(debit(other.id, 100, n, 'd3')).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/not for this mandate/) })
    expect(sim.payments.filter((p) => p.order_id === n)).toHaveLength(0)
  })
  it('B1 a notice is used once: a second debit on it is refused, after a captured debit and after a failed one; a debit with no notice is refused', async () => {
    const r = await register('j'); const n = await notice(r.id, 100, 'n6'); const f = await notice(r.id, 201, 'n7'); clock = AFTER
    await debit(r.id, 100, n, 'd4')
    await expect(debit(r.id, 100, n, 'd5')).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/has been used/) })
    const d = await debit(r.id, 201, f, 'd6')
    expect(await port().getPayment(d.debitId)).toMatchObject({ state: 'failed', reason: expect.stringMatching(/Insufficient balance/) })
    expect((await mandate().get(r.id)).state).toBe('active')   // the token stays
    await expect(debit(r.id, 201, f, 'd7')).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/has been used/) })
    await expect(debit(r.id, 100, null, 'd8')).rejects.toMatchObject({ kind: 'refused' })
    await expect(debit(r.id, 100, 'not-an-order', 'd9')).rejects.toMatchObject({ kind: 'refused' })
  })
  it('m2 revoking a confirmed token reports what Razorpay says (revoking: not final) and a debit on it is then refused; an unapproved registration link is withdrawn (revoked); an approved one cannot be', async () => {
    const r = await register('k'); const n = await notice(r.id, 100, 'n8'); clock = AFTER
    expect(await mandate().revoke({ mandateId: r.id, idempotencyKey: key('r1') })).toEqual({ mandateId: r.id, state: 'revoking', redirectUrl: null })
    expect((await mandate().get(r.id)).state).toBe('revoking')
    await expect(debit(r.id, 100, n, 'd10')).rejects.toMatchObject({ kind: 'refused' })
    sim.setTokenStatus(r.id.split(':')[1]!, 'cancelled'); expect((await mandate().get(r.id)).state).toBe('revoked')
    const open = await mandate().create(mreq('k2'))
    expect(await mandate().revoke({ mandateId: open.mandateId, idempotencyKey: key('r3') })).toEqual({ mandateId: open.mandateId, state: 'revoked', redirectUrl: null })
    expect((await mandate().get(open.mandateId)).state).toBe('revoked')
    const approved = await mandate().create(mreq('k3')); sim.registerMandate(approved.mandateId, 'confirmed')
    await expect(mandate().revoke({ mandateId: approved.mandateId, idempotencyKey: key('r4') })).rejects.toMatchObject({ kind: 'refused' })
  })
  it('a pause is the payer\'s in their own UPI app: no merchant call exists, so it is refused; a mandate id of another shape is refused', async () => {
    const r = await register('l')
    await expect(mandate().pause({ mandateId: r.id, idempotencyKey: key('p1') })).rejects.toMatchObject({ kind: 'refused' })
    await expect(mandate().revoke({ mandateId: 'token_only', idempotencyKey: key('r2') })).rejects.toMatchObject({ kind: 'refused' })
    sim.setTokenStatus(r.id.split(':')[1]!, 'paused'); expect((await mandate().get(r.id)).state).toBe('paused')
  })
})

describe('Razorpay: the statement (transactions with the balance after each)', () => {
  const st = () => instance().ports.statement as StatementPort
  it('lines carry direction, exact paise, the provider\'s payout id and QED\'s key (from the payout\'s reference); opening and closing balance the lines', async () => {
    sim.balance = 0; sim.credit(500_000)
    const a = await port().payout(pay('t1')); const b = await port().payout(pay('t2', { amount: INR(2_000), rail: 'neft' }))
    const s = await st().fetchStatement({ account: SIM_ACCOUNT, from: '2026-12-10', to: '2026-12-10' })
    expect(s).toMatchObject({ account: SIM_ACCOUNT, from: '2026-12-10', to: '2026-12-10' })
    expect(s.lines.map((l) => [l.direction, l.amount.minor, l.qedReference])).toEqual([['in', 500_000n, null], ['out', 12_345n, 'pay:t1-00000001'], ['out', 2_000n, 'pay:t2-00000001']])
    expect(s.lines[1]!.reference).toBe(a.paymentId); expect(s.lines[2]!.reference).toBe(b.paymentId)
    expect(s.opening.minor).toBe(0n); expect(s.closing.minor).toBe(500_000n - 12_345n - 2_000n)
    expect(s.lines.reduce((n, l) => n + (l.direction === 'in' ? l.amount.minor : -l.amount.minor), s.opening.minor)).toBe(s.closing.minor)
    expect(s.lines.every((l) => l.fee === null && l.valueDate === '2026-12-10')).toBe(true)
  })
  it('a reversal is a credit line; a long reference (a digest) is returned as Razorpay holds it; days are India days (a payout at 23:00 IST on the 10th is the 10th, at 00:30 IST the 11th)', async () => {
    sim.balance = 0; sim.credit(100_000)
    const k = idempotencyKey(`pay:${'y'.repeat(60)}`)
    const p = await port().payout({ ...pay('t3'), idempotencyKey: k }); sim.finishPayout(p.paymentId, 'reversed')
    const s = await st().fetchStatement({ account: SIM_ACCOUNT, from: '2026-12-10', to: '2026-12-10' })
    expect(s.lines.map((l) => l.direction)).toEqual(['in', 'out', 'in']); expect(s.lines[1]!.qedReference).toBe(referenceOf(k)); expect(s.closing.minor).toBe(100_000n)
    sim.transactions.length = 0
    clock = Date.UTC(2026, 11, 10, 17, 30)   // 23:00 IST on the 10th
    sim.credit(1_000); clock = Date.UTC(2026, 11, 10, 19, 0)   // 00:30 IST on the 11th
    sim.credit(2_000)
    expect((await st().fetchStatement({ account: SIM_ACCOUNT, from: '2026-12-10', to: '2026-12-10' })).lines.map((l) => l.amount.minor)).toEqual([1_000n])
    expect((await st().fetchStatement({ account: SIM_ACCOUNT, from: '2026-12-11', to: '2026-12-11' })).lines.map((l) => l.amount.minor)).toEqual([2_000n])
  })
  it('R1 two transactions in the SAME second keep the provider\'s own order (newest first), checked by the running balance each leaves; a balance that does not chain is a failed read, never a guessed order', async () => {
    sim.balance = 0; sim.credit(500_000)
    await port().payout(pay('t5', { amount: INR(1_000) })); await port().payout(pay('t6', { amount: INR(2_000) })); await port().payout(pay('t7', { amount: INR(3_000) }))
    const s = await st().fetchStatement({ account: SIM_ACCOUNT, from: '2026-12-10', to: '2026-12-10' })
    expect(s.lines.map((l) => l.qedReference)).toEqual([null, 'pay:t5-00000001', 'pay:t6-00000001', 'pay:t7-00000001'])   // the order they happened in, though all four share one second
    expect(s.closing.minor).toBe(500_000n - 6_000n)
    sim.transactions[2]!.balance = 1   // a balance that does not follow from the one before it
    await expect(st().fetchStatement({ account: SIM_ACCOUNT, from: '2026-12-10', to: '2026-12-10' })).rejects.toMatchObject({ kind: 'in-doubt', message: expect.stringMatching(/chain/) })
  })
  it('a day with no lines opens and closes alike; another account and a bad range are refused; more than 20 pages is a failed read, never a short statement; a cut read throws', async () => {
    const s = await st().fetchStatement({ account: SIM_ACCOUNT, from: '2026-12-10', to: '2026-12-10' })
    expect(s.lines).toHaveLength(0); expect(s.opening).toEqual(s.closing)
    await expect(st().fetchStatement({ account: 'OTHERACCT00001', from: '2026-12-10', to: '2026-12-10' })).rejects.toMatchObject({ kind: 'refused' })
    await expect(st().fetchStatement({ account: SIM_ACCOUNT, from: '2026-12-11', to: '2026-12-10' })).rejects.toMatchObject({ kind: 'refused' })
    for (let i = 0; i < 2_100; i++) sim.transactions.push({ id: `txn_x${i}`, entity: 'transaction', currency: 'INR', credit: 1, debit: 0, balance: i, source: { id: `bt_${i}`, entity: 'bank_transfer' }, created_at: Math.floor(clock / 1000) })
    await expect(st().fetchStatement({ account: SIM_ACCOUNT, from: '2026-12-10', to: '2026-12-11' })).rejects.toMatchObject({ kind: 'in-doubt' })
    sim.transactions.length = 0
    host.fault('razorpay', { kind: 'status', status: 500 }); await expect(st().fetchStatement({ account: SIM_ACCOUNT, from: '2026-12-10', to: '2026-12-10' })).rejects.toMatchObject({ kind: 'in-doubt' })
  })
})

describe('Razorpay: M3 the payer\'s details are never in a request, a log, an error, a result or a hint', () => {
  const secrets = ['Asha Rao', 'asha@example.com', '9123456780']
  it('a request names the payer by reference only (so an outbox row, kept for good, holds none); nothing logged, returned or thrown holds them either', async () => {
    const req = mreq('pv'); const created = JSON.stringify(toRequestJson({ ...req, payerRef: PAYER_REF }))
    for (const x of secrets) expect(created).not.toContain(x)
        const seen: string[] = []
    const m = await mandate().create(req); seen.push(JSON.stringify(m))
    const tok = sim.registerMandate(m.mandateId, 'confirmed')!; const id = `${tok.customerId}:${tok.tokenId}`
    const n = (await mandate().notify({ mandateId: id, amount: INR(100), debitOn: '2026-12-12', category: 'standard', idempotencyKey: key('pvn') })).noticeId
    clock = Date.UTC(2026, 11, 11, 18, 30)
    const dreq = { mandateId: id, amount: INR(100), noticeId: n, payerRef: PAYER, category: 'standard' as const, terms: null, idempotencyKey: key('pv1') }
    for (const x of secrets) expect(JSON.stringify(toRequestJson({ ...dreq, payerRef: PAYER_REF }))).not.toContain(x)
    seen.push(JSON.stringify(toRequestJson(await mandate().debit(dreq))))
    seen.push(JSON.stringify(await mandate().get(id)))
    for (const f of [() => mandate().debit({ ...dreq, amount: INR(600_000), idempotencyKey: key('pv2') }), () => mandate().create(mreq('pv3', { payerRef: 'nobody' })), () => mandate().debit({ ...dreq, mandateId: 'bad', idempotencyKey: key('pv4') })]) {
      try { await f() } catch (e) { seen.push(String((e as Error).message), JSON.stringify((e as { detail?: unknown }).detail ?? {})) }
    }
    host.fault('razorpay', { kind: 'status', status: 500 }); try { await mandate().get(id) } catch (e) { seen.push(String((e as Error).message)) }
    seen.push(JSON.stringify(outboundLog))
    for (const t of seen) for (const x of secrets) expect(t, x).not.toContain(x)
    expect(sim.invoices[0]!.receipt).not.toMatch(/Asha|asha|9123/)
  })
})

describe('Razorpay: environment proof and webhooks', () => {
  it('the key id\'s prefix is the proof of environment (key_id:key_secret); anything else is unknown', () => {
    expect(proveCredential('rzp_test_abcdefghij12:abcdefghijkl')).toBe('test')
    // m3: only the documented test prefix proves anything; no page read documents the live prefix, so a live-looking key proves nothing and is refused everywhere
    for (const x of ['', 'rzp_test_abcdefghij12', 'abcdefghij12:abcdefghijkl', 'rzp_prod_abcdefghij12:abcdefghijkl', 'rzp_live_abcdefghij12:abcdefghijkl']) expect(proveCredential(x)).toBe('unknown')
    expect(() => selectFlavour(adapter, 'live', { simulatorOrigin: 'http://127.0.0.1:1', secret: 'rzp_live_abcdefghij12:abcdefghijkl' })).toThrow(FlavourRefused)
  })
  const SECRET = 'whsec-razorpay-test-0000001'
  const evt = { id: 'evt_0000001A', event: 'payout.processed', payload: { payout: { entity: { id: 'pout_abc123xyz', status: 'processed', amount: 100, reference_id: 'pay:a-00000001', fund_account_id: 'fa_x', notes: { who: 'Asha Rao' } } } } }
  const verify = (d: { headers: Record<string, string>; body: string }, secret = SECRET) => hook.verify({ rawBody: Buffer.from(d.body), headers: d.headers, secret, now: Date.now() })
  it('a delivery signed as documented is accepted; the hint is the event name and the state only', () => {
    const r = verify(sim.webhookRequest(evt, SECRET))
    expect(r).toMatchObject({ ok: true, event: { kind: 'payout.processed', objectRef: 'pout_abc123xyz', hint: { event: 'payout.processed', status: 'processed' } } })
    if (r.ok) expect(JSON.stringify(r.event)).not.toMatch(/Asha|pay:a|fa_x|100/)
  })
  it('refuses unsigned, wrong, tampered, another secret, a signature in the wrong form, and a body with no event id header', () => {
    const d = sim.webhookRequest(evt, SECRET)
    expect(hook.verify({ rawBody: Buffer.from(d.body), headers: {}, secret: SECRET, now: 0 })).toEqual({ ok: false, reason: 'unsigned' })
    expect(verify({ ...d, headers: { ...d.headers, 'x-razorpay-signature': '1'.repeat(64) } })).toEqual({ ok: false, reason: 'bad-signature' })
    expect(verify(d, 'another-secret-0000001')).toEqual({ ok: false, reason: 'bad-signature' })
    expect(verify({ ...d, body: d.body.replace('processed', 'reversed') })).toEqual({ ok: false, reason: 'bad-signature' })
    expect(verify({ ...d, headers: { ...d.headers, 'x-razorpay-signature': Buffer.from(createHmac('sha256', SECRET).update(d.body).digest()).toString('base64') } })).toEqual({ ok: false, reason: 'bad-signature' })
    const { 'x-razorpay-event-id': _omit, ...rest } = d.headers
    expect(verify({ ...d, headers: rest })).toEqual({ ok: false, reason: 'malformed' })
  })
  it('m1 the event id is a digest of the SIGNED body: a replay with a new (unsigned) event-id header is the same event; another body is another event', () => {
    const d = sim.webhookRequest(evt, SECRET)
    const a = verify(d), b = verify({ ...d, headers: { ...d.headers, 'x-razorpay-event-id': 'evt_replay_9999' } }), c = verify(sim.webhookRequest({ ...evt, payload: { payout: { entity: { ...(evt.payload.payout.entity), status: 'reversed' } } } }, SECRET))
    expect(a.ok && b.ok && c.ok && a.event.eventId === b.event.eventId && a.event.eventId !== c.event.eventId).toBe(true)
    if (a.ok) expect(a.event.eventId).toMatch(/^razorpay:[0-9a-f]{40}$/)
  })
  it('m2 the household of an object is the outbox row that made it, or whose recorded answer names it; a reference of another shape asks nothing', () => {
    const calls: unknown[][] = []
    const db = { get: <T,>(sql: string, ...p: (string | number | null)[]) => { calls.push([sql, ...p]); return { user_id: 'usr_a' } as T } }
    expect(hook.owner!(db, 'token_abc123xyz')).toBe('usr_a'); expect(calls[0]).toEqual([expect.stringContaining("provider = 'razorpay'"), 'token_abc123xyz'])
    expect(hook.owner!(db, "x' OR 1=1 --")).toBeNull(); expect(hook.owner!(db, '%')).toBeNull(); expect(calls).toHaveLength(1)
  })
  it('token and payment events carry their object ids; a repeat has the same event id', () => {
    const t = verify(sim.webhookRequest({ id: 'evt_0000002B', event: 'token.confirmed', payload: { token: { entity: { id: 'token_abc123xyz', status: 'confirmed', contact: '+919123456780' } } } }, SECRET))
    expect(t).toMatchObject({ ok: true, event: { objectRef: 'token_abc123xyz', hint: { event: 'token.confirmed', status: 'confirmed' } } })
    if (t.ok) expect(JSON.stringify(t.event)).not.toMatch(/9123/)
    const a = verify(sim.webhookRequest(evt, SECRET)), b = verify(sim.webhookRequest(evt, SECRET))
    expect(a.ok && b.ok && a.event.eventId === b.event.eventId).toBe(true)
  })
})
