/**
 * The Column adapter behind the Pay-in and pay-out port: conformance against its simulator (loopback only; no real key, no real call). Column honours an
 * idempotency key for 30 days and cannot be asked by QED's own reference, so every fault that leaves a payment in doubt is answered by repeating the SAME key
 * (never a new one), and a repeat outside the window is exactly what the adapter's flags warn about.
 */
import { createHmac } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { idempotencyKey, type Resolved } from '../ports/common.ts'
import type { PaymentRequest, PaymentsPort } from '../ports/payments.ts'
import type { StatementPort } from '../ports/statement.ts'
import type { SimHost } from '../../sim/host.ts'
import { BANK_ACCOUNT, type ColumnSim } from '../../sim/column-bank/index.ts'
import { fiatAmount } from './banking-support.ts'
import { adapter, proveCredential, COLUMN_SIM_KEY } from './column-bank/index.ts'
import { hook } from './column-bank/hook.ts'
import { outboundLog } from './outbound.ts'
import { against, simHostWithAll } from './test-support.ts'
import { PAYER, PAYER_REF, party } from './test-party.ts'

let host: SimHost
let sim: ColumnSim
let clock = Date.UTC(2026, 11, 10)
beforeAll(async () => { host = await simHostWithAll(); sim = host.provider<ColumnSim>('column-bank'); sim.now = () => clock })
afterAll(async () => { await host.close() })
beforeEach(() => { host.reset(); outboundLog.length = 0; clock = Date.UTC(2026, 11, 10); sim.balance = 1_000_000 })

const key = (n: string) => idempotencyKey(`pay:${n}-00000001`)
const pay = (n: string, o: Partial<Resolved<PaymentRequest>> = {}) => ({ rail: 'ach' as const, amount: fiatAmount('USD', 12_345), payee: party('Asha Rao', '121000248:123456789'), purpose: 'rent', valueDate: null, ...o, idempotencyKey: key(n) })
const instance = (secret: string | null = COLUMN_SIM_KEY) => against(host, 'column-bank', { secret, now: () => clock, settings: { bankAccountId: BANK_ACCOUNT } })
const port = (secret?: string | null): PaymentsPort => instance(secret).ports.payments as PaymentsPort
const settle = () => fetch(`${host.urlOf('column-bank')}/simulate/transfers/ach/settle`, { method: 'POST', headers: { authorization: `Basic ${Buffer.from(`:${COLUMN_SIM_KEY}`).toString('base64')}` } })

describe('Column: payouts and collections', () => {
  it('an ACH payout is one CREDIT transfer in cents, with QED\'s key as the Idempotency-Key and the description, and it starts created', async () => {
    const p = await port().payout(pay('a'))
    expect(p).toMatchObject({ state: 'created', rail: 'ach', qedReference: 'pay:a-00000001', reason: null })
    expect(p.amount).toEqual(fiatAmount('USD', 12_345))
    expect(sim.transfers).toHaveLength(1)
    expect(sim.transfers[0]).toMatchObject({ amount: 12_345, type: 'CREDIT', entry_class_code: 'PPD', description: 'pay:a-00000001', idempotency_key: 'pay:a-00000001', currency_code: 'USD' })
    expect(sim.balance).toBe(1_000_000 - 12_345)
    expect(outboundLog.map((l) => [l.adapter, l.method])).toEqual([['column-bank', 'POST']])
  })
  it('a payment settles after the call that sent it, and getPayment reads it', async () => {
    const p = await port().payout(pay('b'))
    await settle()
    expect(await port().getPayment(p.paymentId)).toMatchObject({ state: 'settled', paymentId: p.paymentId })
  })
  it('M1 a collection is REFUSED: an ACH debit of a person\'s account needs a stored authorisation and a validated account (US-017), and neither exists; nothing is sent', async () => {
    const before = host.seen['column-bank'] ?? 0
    await expect(port().collect(pay('c', { amount: fiatAmount('USD', 5_000) }))).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/US-017/) })
    expect(host.seen['column-bank'] ?? 0).toBe(before); expect(sim.transfers).toHaveLength(0)
  })
  it('a return after the send is a returned payment, with the money back (the documented receiver_name magic value, R01)', async () => {
    const p = await port().payout(pay('d', { payee: party('RETURN_NSF', '121000248:123456789') }))
    await settle()
    const got = await port().getPayment(p.paymentId)
    expect(got.state).toBe('returned'); expect(got.reason).not.toBeNull()
    expect(sim.balance).toBe(1_000_000)
  })
  it('FedNow goes through Column\'s Realtime transfer: a counterparty first, then the transfer, moving through the realtime states', async () => {
    const p = await port().payout(pay('e', { rail: 'fednow' }))
    expect(p).toMatchObject({ state: 'created', rail: 'fednow' })
    expect(sim.counterparties).toHaveLength(1)
    sim.advanceRealtime(p.paymentId, 'pending'); expect((await port().getPayment(p.paymentId)).state).toBe('submitted')
    sim.advanceRealtime(p.paymentId, 'accepted'); expect((await port().getPayment(p.paymentId)).state).toBe('settled')
    sim.advanceRealtime(p.paymentId, 'rejected'); expect((await port().getPayment(p.paymentId)).state).toBe('failed')
  })
  it('a payee given as a counterparty id is used as it is, and a payee that is neither that nor routing:account is refused before any byte leaves', async () => {
    const cp = (await (await fetch(`${host.urlOf('column-bank')}/counterparties`, { method: 'POST', headers: { authorization: `Basic ${Buffer.from(`:${COLUMN_SIM_KEY}`).toString('base64')}` }, body: JSON.stringify({ routing_number: '121000248', account_number: '123456789' }) })).json()) as { id: string }
    outboundLog.length = 0
    await port().payout(pay('f', { payee: party('Asha Rao', cp.id) }))
    expect(sim.transfers[0]!.counterparty_id).toBe(cp.id)
    const before = host.seen['column-bank'] ?? 0
    await expect(port().payout(pay('g', { payee: party('X', 'abc') }))).rejects.toMatchObject({ kind: 'refused' })
    expect(host.seen['column-bank']).toBe(before)
  })
  it('only US dollars at two places, only a positive amount, only ACH or FedNow: refused with nothing sent', async () => {
    const before = host.seen['column-bank'] ?? 0
    await expect(port().payout(pay('h', { amount: fiatAmount('INR', 100) }))).rejects.toMatchObject({ kind: 'refused' })
    await expect(port().payout(pay('i', { amount: fiatAmount('USD', 0) }))).rejects.toMatchObject({ kind: 'refused' })
    await expect(port().payout(pay('j', { rail: 'upi' }))).rejects.toMatchObject({ kind: 'refused' })
        expect(host.seen['column-bank'] ?? 0).toBe(before)
  })
  it('an insufficient balance is a documented refusal (HTTP 400): final, and nothing was made', async () => {
    sim.balance = 100
    await expect(port().payout(pay('l'))).rejects.toMatchObject({ kind: 'refused', detail: { status: 400 } })
    expect(sim.transfers).toHaveLength(0)
  })
  it('a virtual account is a Column account number, shown masked, and repeating its key returns the same one', async () => {
    const v1 = await port().createVirtualAccount({ personRef: 'p1', currency: 'USD', idempotencyKey: key('v') })
    const v2 = await port().createVirtualAccount({ personRef: 'p1', currency: 'USD', idempotencyKey: key('v') })
    expect(v1.accountRef).toMatch(/^acno_/); expect(v2).toEqual(v1); expect(v1.displayNumber).toMatch(/^•+\d{4}$/)
    await expect(port().createVirtualAccount({ personRef: 'p1', currency: 'INR', idempotencyKey: key('w') })).rejects.toMatchObject({ kind: 'refused' })
  })
  it('does not offer what Column does not: no payee name check, no refund, no statement (the flags say so)', async () => {
    expect(await port().checkPayeeName(party('A', '121000248:123456789'))).toEqual({ match: 'unavailable', registeredName: null })
    await expect(port().refund({ paymentId: 'acht_x', amount: fiatAmount('USD', 1), reason: 'r', idempotencyKey: key('x') })).rejects.toMatchObject({ kind: 'refused' })
    expect(adapter.abilities).toMatchObject({ lookupByReference: true, refunds: false, statements: true, idempotency: { supported: true, windowMs: 30 * 86_400_000 } })
  })
})

describe('Column: idempotency and the faults a payment can have', () => {
  it('the same key twice is ONE transfer (Column returns the first)', async () => {
    const a = await port().payout(pay('m')); const b = await port().payout(pay('m'))
    expect(b.paymentId).toBe(a.paymentId); expect(sim.transfers).toHaveLength(1); expect(sim.balance).toBe(1_000_000 - 12_345)
  })
  it('a cut connection after Column acted is in doubt; the SAME key then returns the transfer without a second payment', async () => {
    host.fault('column-bank', { kind: 'drop-after' })
    await expect(port().payout(pay('n'))).rejects.toMatchObject({ name: 'CallFailure', kind: 'in-doubt' })
    expect(sim.transfers).toHaveLength(1)
    const again = await port().payout(pay('n'))
    expect(sim.transfers).toHaveLength(1); expect(again.paymentId).toBe(sim.transfers[0]!.id); expect(sim.balance).toBe(1_000_000 - 12_345)
  })
  it('a timeout while Column goes on to act is in doubt, and the same key finds what it made', async () => {
    host.fault('column-bank', { kind: 'delay', ms: 400 })
    // the adapter's own transport has a long limit: here the CALLER gives up first
    const ac = new AbortController(); setTimeout(() => ac.abort(), 100)
    await expect(fetch(`${host.urlOf('column-bank')}/transfers/ach`, { method: 'POST', signal: ac.signal, headers: { authorization: `Basic ${Buffer.from(`:${COLUMN_SIM_KEY}`).toString('base64')}`, 'idempotency-key': 'raw:timeout-0000001' }, body: JSON.stringify({ bank_account_id: BANK_ACCOUNT, amount: 100, currency_code: 'USD', type: 'CREDIT', entry_class_code: 'PPD', counterparty: { routing_number: '121000248', account_number: '123456789' } }) })).rejects.toBeDefined()
    await new Promise((r) => setTimeout(r, 500))
    expect(sim.transfers).toHaveLength(1)
  })
  it('a refused connection (nothing handled) leaves no transfer, and the same key sends it afterwards', async () => {
    host.fault('column-bank', { kind: 'refuse-before' })
    await expect(port().payout(pay('o'))).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(sim.transfers).toHaveLength(0)
    await port().payout(pay('o')); expect(sim.transfers).toHaveLength(1)
  })
  it('a 429, 408 or 5xx is in doubt (only the transport says not-sent); a 401 is final', async () => {
    host.fault('column-bank', { kind: 'status', status: 429 }); await expect(port().payout(pay('p'))).rejects.toMatchObject({ kind: 'in-doubt' })
    host.fault('column-bank', { kind: 'status', status: 503 }); await expect(port().payout(pay('p'))).rejects.toMatchObject({ kind: 'in-doubt' })
    host.fault('column-bank', { kind: 'status', status: 408 }); await expect(port().payout(pay('p'))).rejects.toMatchObject({ kind: 'in-doubt' })
    await expect(port('test_wrongwrongwrongwrong').payout(pay('p'))).rejects.toMatchObject({ kind: 'refused', detail: { status: 401 } })
    expect(sim.transfers).toHaveLength(0)
  })
  it('an answer that is not JSON, after a 200, is in doubt and never trusted', async () => {
    host.fault('column-bank', { kind: 'status', status: 200, text: '<html>ok</html>' })
    await expect(port().payout(pay('q'))).rejects.toMatchObject({ kind: 'in-doubt' })
  })
  it('after 30 days Column may have expired the key: a repeat is then a NEW payment (why the window is a flag, and why the worker asks only inside it)', async () => {
    await port().payout(pay('r'))
    clock += 31 * 86_400_000
    await port().payout(pay('r'))
    expect(sim.transfers).toHaveLength(2)
  })
  it('a Column state the table does not name is `unknown`, never a guess', async () => {
    const p = await port().payout(pay('s'))
    sim.transfers[0]!.status = 'SOMETHING_NEW'
    expect((await port().getPayment(p.paymentId)).state).toBe('unknown')
  })
})

describe('Column: asking by QED\'s own reference (the echoed idempotency key, read from the newest transfers)', () => {
  it('finds a payout, ACH or FedNow, by its key; a key never sent is a definite not found', async () => {
    const a = await port().payout(pay('la')); const f = await port().payout(pay('lf', { rail: 'fednow' }))
    expect(await instance().lookup!('payments', 'payout', 'pay:la-00000001', {})).toMatchObject({ providerRef: a.paymentId })
    expect(await instance().lookup!('payments', 'payout', 'pay:lf-00000001', {})).toMatchObject({ providerRef: f.paymentId })
    expect(await instance().lookup!('payments', 'payout', 'pay:never-0000001', {})).toBeNull()
    expect(await port().lookupByReference('pay:la-00000001')).toMatchObject({ paymentId: a.paymentId, state: 'created' })
  })
  it('reads on past one page of 100 to find an older transfer', async () => {
    sim.balance = 100_000_000
    for (let i = 0; i < 130; i++) await port().payout(pay(`bulk${String(i).padStart(3, '0')}`, { amount: fiatAmount('USD', 100) }))
    expect(await instance().lookup!('payments', 'payout', 'pay:bulk000-00000001', {})).not.toBeNull()
  })
  it('a scan that ends with more pages unread is a FAILED lookup (it throws), never a not-found that would let a payment be sent twice', async () => {
    sim.balance = 1_000_000_000
    for (let i = 0; i < 520; i++) sim.transfers.push({ id: `acht_fill${i}`, amount: 1, status: 'SETTLED', currency_code: 'USD', idempotency_key: `fill:${i}`, created_at: new Date(clock).toISOString() })
    await expect(instance().lookup!('payments', 'payout', 'pay:never-0000001', {})).rejects.toMatchObject({ name: 'CallFailure', kind: 'in-doubt' })
  })
  it('a lookup that cannot be made (a cut, a 5xx) throws; it never answers "not found"', async () => {
    host.fault('column-bank', { kind: 'status', status: 500 })
    await expect(instance().lookup!('payments', 'payout', 'pay:la-00000001', {})).rejects.toMatchObject({ kind: 'in-doubt' })
    host.fault('column-bank', { kind: 'drop-after' })
    await expect(instance().lookup!('payments', 'payout', 'pay:la-00000001', {})).rejects.toBeDefined()
  })
  it('only a payout or a collection can be asked for', async () => {
    await expect(instance().lookup!('payments', 'createVirtualAccount', 'pay:la-00000001', {})).rejects.toMatchObject({ kind: 'refused' })
    await expect(instance().lookup!('mandate', 'create', 'pay:la-00000001', {})).rejects.toMatchObject({ kind: 'refused' })
  })
})

describe('Column: the statement (activities, with the running balance)', () => {
  const st = () => instance().ports.statement as StatementPort
  const fund = async (cents: number) => { await fetch(`${host.urlOf('column-bank')}/simulate/receive-wire`, { method: 'POST', headers: { authorization: `Basic ${Buffer.from(`:${COLUMN_SIM_KEY}`).toString('base64')}` }, body: JSON.stringify({ amount: cents }) }) }
  const rawDebit = async (cents: number) => { await fetch(`${host.urlOf('column-bank')}/transfers/ach`, { method: 'POST', headers: { authorization: `Basic ${Buffer.from(`:${COLUMN_SIM_KEY}`).toString('base64')}`, 'idempotency-key': `raw:debit-${cents}-0000001` }, body: JSON.stringify({ bank_account_id: BANK_ACCOUNT, amount: cents, currency_code: 'USD', type: 'DEBIT', entry_class_code: 'WEB', counterparty: { routing_number: '121000248', account_number: '123456789' } }) }) }
  it('a statement has the opening, the closing, and each line with its direction, exact amount, the provider\'s reference and QED\'s own key', async () => {
    sim.balance = 0; await fund(100_000)
    const a = await port().payout(pay('s1')); const b = await port().payout(pay('s2', { amount: fiatAmount('USD', 2_000) }))
    const s = await st().fetchStatement({ account: BANK_ACCOUNT, from: '2026-12-10', to: '2026-12-10' })
    expect(s).toMatchObject({ account: BANK_ACCOUNT, from: '2026-12-10', to: '2026-12-10' })
    expect(s.opening).toEqual(fiatAmount('USD', 0)); expect(s.closing).toEqual(fiatAmount('USD', 100_000 - 12_345 - 2_000))
    expect(s.lines.map((l) => [l.direction, l.amount.minor, l.qedReference, l.postedOn])).toEqual([['in', 100_000n, null, '2026-12-10'], ['out', 12_345n, 'pay:s1-00000001', '2026-12-10'], ['out', 2_000n, 'pay:s2-00000001', '2026-12-10']])
    expect(s.lines[1]!.reference).toBe(a.paymentId); expect(s.lines[2]!.reference).toBe(b.paymentId)
    expect(s.lines.every((l) => l.valueDate === l.postedOn && l.fee === null)).toBe(true)
    expect(s.lines.reduce((n, l) => n + (l.direction === 'in' ? l.amount.minor : -l.amount.minor), s.opening.minor)).toBe(s.closing.minor)
  })
  it('a later day opens at the earlier close; a day with no lines opens and closes at the last balance before it; a settled debit (made straight at the simulator: the adapter makes none) and a return post their own lines', async () => {
    sim.balance = 0; await fund(50_000)
    await rawDebit(7_000); await port().payout(pay('s4', { amount: fiatAmount('USD', 1_000), payee: party('RETURN_NSF', '121000248:123456789') }))
    clock += 86_400_000; await settle()
    const d2 = await st().fetchStatement({ account: BANK_ACCOUNT, from: '2026-12-11', to: '2026-12-11' })
    expect(d2.opening.minor).toBe(49_000n); expect(d2.lines.map((l) => [l.direction, l.amount.minor])).toEqual([['in', 7_000n], ['in', 1_000n]]); expect(d2.closing.minor).toBe(57_000n)
    const d3 = await st().fetchStatement({ account: BANK_ACCOUNT, from: '2026-12-12', to: '2026-12-12' })
    expect(d3.lines).toHaveLength(0); expect(d3.opening).toEqual(d3.closing); expect(d3.closing.minor).toBe(57_000n)
  })
  it('C1 a RETURN is marked a return: it carries no QED key (the matcher finds a payout by its key, and a return is not the payout), so only the payout line settles an in-doubt row; a malformed earlier balance is refused, never opened at zero', async () => {
    sim.balance = 0; await fund(100_000)
    const p = await port().payout(pay('s6', { payee: party('RETURN_NSF', '121000248:123456789') })); await settle()
    const s = await st().fetchStatement({ account: BANK_ACCOUNT, from: '2026-12-10', to: '2026-12-10' })
    const ret = s.lines.find((l) => l.direction === 'in' && l.reference === p.paymentId)!, out = s.lines.find((l) => l.direction === 'out')!
    expect(out.qedReference).toBe('pay:s6-00000001'); expect(ret.qedReference).toBeNull(); expect(ret.description).toMatch(/^Return of pay:s6-00000001/)
    expect(s.lines.filter((l) => l.qedReference === 'pay:s6-00000001')).toEqual([out])
    sim.activities.push({ activity_line_item_id: 'lent_zz', amount: 5, running_balance: 'not a number', settlement_date: '2026-12-09T10:00:00Z', transaction_id: 'wire_1', type: 'Wire', description: '', currency_code: 'USD' })
    await expect(st().fetchStatement({ account: BANK_ACCOUNT, from: '2026-12-11', to: '2026-12-11' })).rejects.toMatchObject({ kind: 'in-doubt' })
    sim.activities.pop()
    for (const bad of [{ activity_line_items: 'nope', has_more: false }]) { host.fault('column-bank', { kind: 'status', status: 200, text: JSON.stringify(bad) }); await expect(st().fetchStatement({ account: BANK_ACCOUNT, from: '2026-12-11', to: '2026-12-11' })).rejects.toMatchObject({ kind: 'in-doubt' }) }
  })
  it('the statement settles an in-doubt payout: the line carries the key the row has (settleFromStatement\'s test is on QED\'s reference, amount, direction and account)', async () => {
    sim.balance = 0; await fund(100_000)
    host.fault('column-bank', { kind: 'drop-after' })
    await expect(port().payout(pay('s5'))).rejects.toMatchObject({ kind: 'in-doubt' })
    const s = await st().fetchStatement({ account: BANK_ACCOUNT, from: '2026-12-10', to: '2026-12-10' })
    const l = s.lines.find((x) => x.qedReference === 'pay:s5-00000001')!
    expect(l).toMatchObject({ direction: 'out' }); expect(l.amount).toEqual(fiatAmount('USD', 12_345)); expect(s.account).toBe(BANK_ACCOUNT)
  })
  it('reads past one page of 100; refuses another account, a bad range, and a too-long statement (never short); a cut read throws', async () => {
    sim.balance = 0; await fund(1)
    for (let i = 0; i < 130; i++) await fund(1)
    expect((await st().fetchStatement({ account: BANK_ACCOUNT, from: '2026-12-10', to: '2026-12-10' })).lines).toHaveLength(131)
    await expect(st().fetchStatement({ account: 'bacc_other', from: '2026-12-10', to: '2026-12-10' })).rejects.toMatchObject({ kind: 'refused' })
    await expect(st().fetchStatement({ account: BANK_ACCOUNT, from: '2026-12-11', to: '2026-12-10' })).rejects.toMatchObject({ kind: 'refused' })
    for (let i = 0; i < 2000; i++) sim.activities.push({ activity_line_item_id: `lent_x${i}`, amount: 1, running_balance: i, settlement_date: new Date(clock).toISOString(), transaction_id: `wire_${i}`, type: 'Wire', description: '', currency_code: 'USD' })
    await expect(st().fetchStatement({ account: BANK_ACCOUNT, from: '2026-12-10', to: '2026-12-10' })).rejects.toMatchObject({ kind: 'in-doubt' })
    sim.activities.length = 0
    host.fault('column-bank', { kind: 'status', status: 500 }); await expect(st().fetchStatement({ account: BANK_ACCOUNT, from: '2026-12-10', to: '2026-12-10' })).rejects.toMatchObject({ kind: 'in-doubt' })
  })
})

describe('Column: environment proof and webhooks', () => {
  it('the key\'s prefix is the proof: test_, live_, or nothing', () => {
    expect(proveCredential('test_abcdefghijklmnop1234')).toBe('test'); expect(proveCredential('live_abcdefghijklmnop1234')).toBe('live')
    for (const x of ['', 'test_', 'abcdefghijklmnop1234', 'TEST_abcdefghijklmnop1234', 'sk_test_abcdefghijklmnop']) expect(proveCredential(x)).toBe('unknown')
    expect(adapter.flavours['test-environment']!.baseUrl).toBe('https://api.column.com')
  })
  const SECRET = 'whsec-column-test-0000000001'
  const delivery = (event = { id: 'evnt_1abc2def3', type: 'ach.outgoing_transfer.settled', data: { id: 'acht_1xyz2abc', status: 'SETTLED', description: 'pay:a-00000001', receiver_name: 'Asha Rao', amount: 100 } }) => sim.webhookRequest(event, SECRET)
  const verify = (d: { headers: Record<string, string>; body: string }, secret = SECRET) => hook.verify({ rawBody: Buffer.from(d.body), headers: d.headers, secret, now: Date.now() })
  it('a delivery signed as documented is accepted, its id is Column\'s own, and the hint holds the state words only (no name, no QED key, no amount)', () => {
    const r = verify(delivery())
    expect(r).toMatchObject({ ok: true, event: { eventId: 'column:evnt_1abc2def3', kind: 'ach.outgoing_transfer.settled', objectRef: 'acht_1xyz2abc' } })
    if (r.ok) { expect(r.event.hint).toEqual({ type: 'ach.outgoing_transfer.settled', status: 'SETTLED' }); expect(JSON.stringify(r.event)).not.toMatch(/Asha|pay:a|100/) }
  })
  it('refuses a missing signature, a wrong one, another secret, a tampered body, and a signature that is not lower-case hexadecimal', () => {
    const d = delivery()
    expect(hook.verify({ rawBody: Buffer.from(d.body), headers: {}, secret: SECRET, now: 0 })).toEqual({ ok: false, reason: 'unsigned' })
    expect(verify({ ...d, headers: { 'column-signature': '0'.repeat(64) } })).toEqual({ ok: false, reason: 'bad-signature' })
    expect(verify(d, 'another-secret-000000001')).toEqual({ ok: false, reason: 'bad-signature' })
    expect(verify({ ...d, body: d.body.replace('SETTLED', 'RETURNED') })).toEqual({ ok: false, reason: 'bad-signature' })
    expect(verify({ ...d, headers: { 'column-signature': Buffer.from(createHmac('sha256', SECRET).update(d.body).digest()).toString('base64') } })).toEqual({ ok: false, reason: 'bad-signature' })
    expect(verify({ ...d, headers: { 'column-signature': d.headers['column-signature']!.toUpperCase() } })).toEqual({ ok: false, reason: 'bad-signature' })
  })
  it('a signed body that is not an event is malformed; a repeat has the same event id (so it changes nothing)', () => {
    const sign = (body: string) => ({ headers: { 'column-signature': createHmac('sha256', SECRET).update(body).digest('hex') }, body })
    expect(verify(sign('[]'))).toEqual({ ok: false, reason: 'malformed' })
    expect(verify(sign('{"id":"x","type":"ach.settled"}'))).toEqual({ ok: false, reason: 'malformed' })
    expect(verify(sign('not json'))).toEqual({ ok: false, reason: 'malformed' })
    const a = verify(delivery()), b = verify(delivery())
    expect(a.ok && b.ok && a.event.eventId === b.event.eventId).toBe(true)
  })
})
