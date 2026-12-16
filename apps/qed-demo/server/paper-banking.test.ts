/**
 * The paper flavours of the banking ports equal today's desks (A6), compared in a canonical form (ids and times replaced by their order) over generated sequences
 * of payments, and refuse what the desks never did.
 */
import { describe, expect, it } from 'vitest'
import { makeKit } from './testkit.ts'
import { idempotencyKey } from './ports/common.ts'
import { fiatAmount } from './adapters/banking-support.ts'
import { PAYER, party } from './adapters/test-party.ts'
import { LocalPaperBank, type PaperBankMandates } from './bank-mandates.ts'
import { type ChannelTerms, derive, PAPER_CEILINGS } from './channel-terms.ts'
import { paperMandates, paperPayments } from './paper-banking.ts'
import { PaperRail, type VenuePayment } from './venues.ts'

const HANDLES = ['asha@paperbank', 'rohan@upi', 'decline@paper', 'slow@paper', 'timeout@paper', 'reverse@paper', 'plain@bank']
const AMOUNTS = [1n, 100n, 9_999n, 10_000_000n, 10_000_001n, 50_000_000n, 50_000_001n, 20_000_000n, 0n, -5n]
const RAILS = [undefined, 'upi', 'imps', 'neft', 'rtgs'] as const
const canon = (xs: VenuePayment[]) => xs.map((p, i) => ({ n: i, rail: p.rail, handle: p.payeeHandle, amount: p.amount, state: p.state, reason: p.reason, hasResolve: p.resolveAt !== null, outcome: p.meta.outcome ?? null }))

describe('the paper payments flavour equals the paper rail', () => {
  it('over every handle, amount and rail: the same payments in canonical form, directly and through the port, and again after the clock moves and the rail ticks', async () => {
    const direct = makeKit(), wrapped = makeKit()
    const port = paperPayments(wrapped.venues.rail, wrapped.db, { userId: wrapped.userId, currency: 'INR' })
    const refs: string[] = []
    let n = 0
    for (const h of HANDLES) for (const a of AMOUNTS) for (const r of RAILS) {
      const ref = `pay:gen${String(++n).padStart(4, '0')}-00000001`; refs.push(ref)
      direct.venues.rail.submit({ clientRef: ref, userId: direct.userId, payeeHandle: h, amount: a, ...(r ? { rail: r } : {}) })
      if (r === undefined) { wrapped.venues.rail.submit({ clientRef: ref, userId: wrapped.userId, payeeHandle: h, amount: a }); await expect(port.lookupByReference(ref)).resolves.not.toBeNull(); continue }
      await port.payout({ rail: r, amount: { instrument: 'iso4217:INR', exponent: 2, minor: a }, payee: party('X', h), purpose: 'p', valueDate: null, idempotencyKey: idempotencyKey(ref) })
    }
    const read = (k: typeof direct) => canon(refs.map((r) => k.venues.rail.get(r)!))
    expect(read(wrapped)).toEqual(read(direct))
    for (const k of [direct, wrapped]) { k.clock.advance(5 * 60_000); await k.venues.rail.tick() }
    expect(read(wrapped)).toEqual(read(direct))
  })
  it('the same key twice is one payment, as on the rail; getPayment and lookup read the desk\'s rows and only this household\'s', async () => {
    const k = makeKit(); const port = paperPayments(k.venues.rail, k.db, { userId: k.userId, currency: 'INR' })
    const req = { rail: 'imps' as const, amount: fiatAmount('INR', 5_000), payee: party('X', 'asha@paperbank'), purpose: 'p', valueDate: null, idempotencyKey: idempotencyKey('pay:one-00000001') }
    const a = await port.payout(req), b = await port.payout(req)
    expect(b.paymentId).toBe(a.paymentId)
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM pv_payments')!.n).toBe(1)
    expect(await port.getPayment(a.paymentId)).toMatchObject({ state: 'submitted' })
    await k.venues.rail.tick()
    expect(await port.getPayment(a.paymentId)).toMatchObject({ state: 'settled' })
    const other = paperPayments(k.venues.rail, k.db, { userId: 'usr_other', currency: 'INR' })
    await expect(other.getPayment(a.paymentId)).rejects.toMatchObject({ kind: 'refused' }); expect(await other.lookupByReference('pay:one-00000001')).toBeNull()
  })
  it('refuses what the paper rail never did: a collection, a refund, a virtual account, another rail or currency', async () => {
    const k = makeKit(); const port = paperPayments(k.venues.rail, k.db, { userId: k.userId, currency: 'INR' })
    const req = { rail: 'imps' as const, amount: fiatAmount('INR', 5_000), payee: party('X', 'a@b'), purpose: 'p', valueDate: null, idempotencyKey: idempotencyKey('pay:two-00000001') }
    await expect(port.collect(req)).rejects.toMatchObject({ kind: 'refused' })
    await expect(port.refund({ paymentId: 'x', amount: req.amount, reason: 'r', idempotencyKey: req.idempotencyKey })).rejects.toMatchObject({ kind: 'refused' })
    await expect(port.createVirtualAccount({ personRef: 'p', currency: 'INR', idempotencyKey: req.idempotencyKey })).rejects.toMatchObject({ kind: 'refused' })
    await expect(port.payout({ ...req, rail: 'ach' })).rejects.toMatchObject({ kind: 'refused' })
    await expect(port.payout({ ...req, amount: fiatAmount('USD', 5_000) })).rejects.toMatchObject({ kind: 'refused' })
    await expect(port.payout({ ...req, amount: fiatAmount('INR', 5_000, 3) })).rejects.toMatchObject({ kind: 'refused' })   // m4: two decimal places
    expect(k.db.get('SELECT 1 FROM pv_payments')).toBeUndefined()
  })
})

describe('the paper mandates flavour gives the bank what today\'s caller gives it (B2)', () => {
  const NOW = Date.UTC(2026, 11, 10, 6, 0, 0)
  const spy = () => { const got: { id: string; terms: ChannelTerms | undefined }[] = []; const real = new LocalPaperBank(); return { got, bank: { register: (id: string, t?: ChannelTerms) => { got.push({ id, terms: t }); return real.register(id, t) }, revoke: (r: string) => real.revoke(r) } as PaperBankMandates } }
  const req = (o: object = {}) => ({ payerRef: party('Payee', 'payee@paperbank'), category: 'standard' as const, maxPerDebit: fiatAmount('INR', 100_000), frequency: 'monthly' as const, startsOn: '2026-12-11', endsOn: '2027-06-30', returnUrl: 'https://example.invalid', idempotencyKey: idempotencyKey('mnd:abcdefgh-0000001'), ...o })
  it('the bank is given TERMS derived from the request (its maximum, its monthly limit, its expiry, its payee), as programs.ts does; they are never wider than the request', async () => {
    const { got, bank } = spy(); const port = paperMandates(() => bank, () => NOW)
    const m = await port.create(req({ frequency: 'weekly' }))
    expect(got[0]!.terms).toEqual({ channel: 'e-mandate', simulated: true, perPayment: 100_000, perMonth: 500_000, expiresAt: Date.parse('2027-06-30T23:59:59Z'), scope: ['payee@paperbank'] })
    expect(m.state).toBe('active'); expect(m.mandateId).toMatch(/^PB-MANDATE-/)
    expect(got[0]!.terms).toEqual(derive('e-mandate', { maxPerRun: 100_000, maxPerMonth: 500_000, expiresAt: Date.parse('2027-06-30T23:59:59Z'), scope: ['payee@paperbank'] }, NOW))
  })
  it('a mandate above the paper bank\'s ceilings is narrowed to them (as the paper bank narrows today), never registered wider; a bank given wider terms refuses', async () => {
    const { got, bank } = spy(); const port = paperMandates(() => bank, () => NOW)
    await port.create(req({ maxPerDebit: fiatAmount('INR', 99_999_999), frequency: 'daily' }))
    expect(got[0]!.terms!.perPayment).toBe(PAPER_CEILINGS['e-mandate'].perPayment); expect(got[0]!.terms!.perMonth).toBe(PAPER_CEILINGS['e-mandate'].perMonth)
    expect(got[0]!.terms!.expiresAt).toBeLessThanOrEqual(Date.parse('2027-06-30T23:59:59Z'))
    expect(() => new LocalPaperBank().register('mnd_x', { channel: 'e-mandate', simulated: true, perPayment: 10_000_001, perMonth: 1, expiresAt: NOW, scope: ['a'] })).toThrow(/ceilings/)
    const far = paperMandates(() => bank, () => NOW); await far.create(req({ endsOn: '2031-01-01', idempotencyKey: idempotencyKey('mnd:abcdefgh-0000002') }))
    expect(got[1]!.terms!.expiresAt).toBe(NOW + 365 * 86_400_000)   // the bank's own 365-day ceiling
  })
  it('a bank that refuses is a refusal in its words (final); a rupee-less, zero, past or malformed mandate is refused before the bank is asked', async () => {
    const refusing = paperMandates(() => ({ register: () => { throw new Error('The paper bank (a simulated institution) refuses a mandate above its own ceilings.') }, revoke: () => ({ acknowledged: true }) }), () => NOW)
    await expect(refusing.create(req())).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/ceilings/) })
    const { got, bank } = spy(); const port = paperMandates(() => bank, () => NOW)
    for (const o of [{ maxPerDebit: fiatAmount('USD', 100) }, { maxPerDebit: fiatAmount('INR', 0) }, { maxPerDebit: fiatAmount('INR', 100, 3) }, { endsOn: '2026-12-09' }, { endsOn: 'soon' }]) await expect(port.create(req(o))).rejects.toMatchObject({ kind: 'refused' })
    expect(got).toHaveLength(0)
  })
  it('revoke asks the bank and returns the MANDATE id (m4); a silent bank is unknown; the rest is closed', async () => {
    const bank = new LocalPaperBank(); const port = paperMandates(() => bank, () => NOW)
    const m = await port.create(req())
    expect(await port.revoke({ mandateId: m.mandateId, idempotencyKey: idempotencyKey('rev:abcdefgh-0000001') })).toEqual({ mandateId: m.mandateId, state: 'revoked', redirectUrl: null })
    const silent = paperMandates(() => ({ register: () => ({ reference: 'x' }), revoke: () => ({ acknowledged: false }) }), () => NOW)
    expect((await silent.revoke({ mandateId: 'x', idempotencyKey: idempotencyKey('rev:abcdefgh-0000002') })).state).toBe('unknown')
    await expect(port.notify({ mandateId: 'x', amount: fiatAmount('INR', 1), debitOn: '2026-12-20', category: 'standard', idempotencyKey: idempotencyKey('ntc:abcdefgh-0000001') })).rejects.toMatchObject({ kind: 'refused' })
    await expect(port.debit({ mandateId: 'x', amount: fiatAmount('INR', 1), noticeId: null, payerRef: party('P', 'p'), category: 'standard', terms: null, idempotencyKey: idempotencyKey('dbt:abcdefgh-0000001') })).rejects.toMatchObject({ kind: 'refused' })
    await expect(port.pause({ mandateId: 'x', idempotencyKey: idempotencyKey('pse:abcdefgh-0000001') })).rejects.toMatchObject({ kind: 'refused' })
    await expect(port.get('x')).rejects.toMatchObject({ kind: 'refused' })
  })
})
