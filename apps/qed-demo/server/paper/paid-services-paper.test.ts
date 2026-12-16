/**
 * The paper flavour of the Paid services port (A6): the same purchase run once through the desk (`purchase()` as the Agent commerce page calls it) and once through the
 * port, on two fresh households with the same mandate, compared in canonical form (state, amount, payee, the books' balance and the action's policy checks). Then the
 * port's promises: the mandate still binds (a lapsed or other mandate, a limit, a service the mandate does not name), a repeat of the key buys once.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { amount } from '../../shared/instrument.ts'
import { idempotencyKey, type Amount } from '../ports/common.ts'
import { activateMandate, prepareMandate, purchase, settledPayment } from '../commerce.ts'
import { activeMandate } from '../commerce-mandate.ts'
import { OFFERS, setSimServices, type SimServices, startSimServices } from '../commerce-sim.ts'
import { stepAllActions } from '../execute.ts'
import { available } from '../ledger.ts'
import { makeKit, type Kit } from '../testkit.ts'
import { approveWithPasskey } from '../test-passkey.ts'
import { PaperPaidServices } from './paid-services-paper.ts'

let sim: SimServices
const kits: Kit[] = []
const kitOf = (): Kit => { const x = makeKit(); kits.push(x); return x }
// a kit whose test has ended may be closed (on PostgreSQL its handle is, when the test ends: R17 PG5); it holds no payment of a later test
const settledIn = (x: { db: Kit['db'] }, ref: string, amt: number, payTo: string): boolean => { try { return settledPayment(x.db)(ref, amt, payTo) } catch { return false } }
beforeAll(async () => { sim = await startSimServices((ref, amt, payTo) => kits.some((x) => settledIn(x, ref, amt, payTo))); setSimServices(sim) })
afterAll(async () => { setSimServices(null); await sim.close() })

const INR = { id: 'iso4217:INR', exponent: 2 } as Parameters<typeof amount>[0]
const paise = (n: number): Amount => amount(INR, n)
const k = (n: string) => idempotencyKey(`pay:${n}-00000001`)
function sign(kit: Kit, terms: Record<string, unknown>): void { const p = prepareMandate(kit.ctx, kit.userId, terms); approveWithPasskey(kit.db, kit.userId, p.approvalId, kit.clock.now()); activateMandate(kit.ctx, kit.userId, p.approvalId) }
const pump = (kit: Kit) => async () => { kit.clock.advance(1000); await kit.venues.rail.tick(); await stepAllActions(kit.ctx); await new Promise((r) => setTimeout(r, 5)) }
const opts = (kit: Kit) => ({ waitMs: 5000, pump: pump(kit) })
const canon = (kit: Kit, p: { state: string; amount: number | null; serviceId: string | null }) => ({ state: p.state, amount: p.amount, serviceId: p.serviceId, bank: available(kit.db, kit.userId, 'bank') })

describe('A6: the port and the desk leave the same books', () => {
  it('price then pay: the cheaper service is paid on the paper rail exactly as the desk pays it, and the receipt is the delivery', async () => {
    const a = kitOf(), b = kitOf()
    sign(a, { perPurchase: 5000, perMonth: 8000, services: ['sim-alpha', 'sim-beta'] }); sign(b, { perPurchase: 5000, perMonth: 8000, services: ['sim-alpha', 'sim-beta'] })
    const direct = await purchase(a.ctx, a.userId, { sku: 'fund-digest', serviceId: 'sim-beta', idempotencyKey: 'direct-key-0001' }, opts(a))
    const port = new PaperPaidServices(b.ctx, b.userId, opts(b))
    const q = await port.price('sim-beta/fund-digest')
    expect(q).toMatchObject({ service: 'sim-beta/fund-digest', price: paise(2800) })
    const r = await port.pay({ quoteId: q.quoteId, mandateRef: activeMandate(b.db, b.userId, b.clock.now())!.id, amount: q.price, idempotencyKey: k('a') })
    expect(r).toMatchObject({ state: 'paid', amount: paise(2800) }); expect(r.receiptRef).toBe(r.paymentId) // the receipt carries the amount actually paid
    const viaPort = await purchase(b.ctx, b.userId, { sku: 'fund-digest', serviceId: 'sim-beta', idempotencyKey: k('a') }, opts(b)) // the same key finds the first: nothing is paid twice
    expect(viaPort.id).toBe(r.paymentId)
    expect(canon(b, viaPort)).toEqual(canon(a, direct))
    expect(canon(b, viaPort).state).toBe('paid')
  })
})

describe('the mandate still binds through the port', () => {
  it('refused, with nothing paid: no mandate, another mandate\'s reference, a wrong amount, an unknown or foreign quote, a service the mandate does not name, a price over the limit', async () => {
    const kit = kitOf()
    const port = new PaperPaidServices(kit.ctx, kit.userId, opts(kit))
    const q = await port.price('sim-alpha/filing-pack')
    const before = available(kit.db, kit.userId, 'bank')
    await expect(port.pay({ quoteId: q.quoteId, mandateRef: 'cmd_none', amount: q.price, idempotencyKey: k('b1') })).rejects.toMatchObject({ kind: 'refused', detail: { code: 'no_mandate' } })
    sign(kit, { perPurchase: 5000, perMonth: 8000, services: ['sim-beta'] })
    const m = activeMandate(kit.db, kit.userId, kit.clock.now())!.id
    await expect(port.pay({ quoteId: q.quoteId, mandateRef: 'cmd_other', amount: q.price, idempotencyKey: k('b2') })).rejects.toMatchObject({ detail: { code: 'no_mandate' } })
    await expect(port.pay({ quoteId: q.quoteId, mandateRef: m, amount: paise(1), idempotencyKey: k('b3') })).rejects.toMatchObject({ detail: { code: 'amount_mismatch' } })
    await expect(port.pay({ quoteId: 'q_made_up', mandateRef: m, amount: q.price, idempotencyKey: k('b4') })).rejects.toMatchObject({ detail: { code: 'unknown_quote' } })
    const r = await port.pay({ quoteId: q.quoteId, mandateRef: m, amount: q.price, idempotencyKey: k('b5') }) // alpha's 9500 is over the 5000 limit and alpha is not named
    expect(r.state).toBe('refused'); expect(r.receiptRef).toBeNull()
    expect(available(kit.db, kit.userId, 'bank')).toBe(before)
    await expect(port.price('sim-gamma/fund-digest')).rejects.toMatchObject({ detail: { code: 'unknown_service' } })
    await expect(port.price('nonsense')).rejects.toMatchObject({ detail: { code: 'bad_service' } })
  })
  it('a repeat of the key buys once; the same key for another quote is the desk\'s own conflict', async () => {
    const kit = kitOf()
    sign(kit, { perPurchase: 5000, perMonth: 8000, services: ['sim-alpha', 'sim-beta'] })
    const port = new PaperPaidServices(kit.ctx, kit.userId, opts(kit))
    const q = await port.price('sim-beta/fund-digest')
    const m = activeMandate(kit.db, kit.userId, kit.clock.now())!.id
    const before = available(kit.db, kit.userId, 'bank')
    const one = await port.pay({ quoteId: q.quoteId, mandateRef: m, amount: q.price, idempotencyKey: k('c1') })
    const two = await port.pay({ quoteId: q.quoteId, mandateRef: m, amount: q.price, idempotencyKey: k('c1') })
    expect(two).toEqual(one)
    expect(before - available(kit.db, kit.userId, 'bank')).toBe(2800n)
    const q2 = await port.price('sim-beta/filing-pack')
    await expect(port.pay({ quoteId: q2.quoteId, mandateRef: m, amount: q2.price, idempotencyKey: k('c1') })).rejects.toMatchObject({ kind: 'refused', detail: { code: 'idempotency_conflict' } })
  })
})

describe('round 2: the approved price is the price paid, and a key names the whole request', () => {
  it('a price that moved between the quote and the payment is refused and nothing is paid (the desk re-quotes; the port holds it to the approved amount)', async () => {
    const kit = kitOf()
    sign(kit, { perPurchase: 5000, perMonth: 8000, services: ['sim-alpha', 'sim-beta'] })
    const port = new PaperPaidServices(kit.ctx, kit.userId, opts(kit))
    const q = await port.price('sim-beta/fund-digest')
    const m = activeMandate(kit.db, kit.userId, kit.clock.now())!.id
    const before = available(kit.db, kit.userId, 'bank')
    const offer = OFFERS.find((o) => o.id === 'sim-beta')!
    offer.prices['fund-digest'] = 3000
    try {
      const r = await port.pay({ quoteId: q.quoteId, mandateRef: m, amount: q.price, idempotencyKey: k('moved') })
      expect(r).toMatchObject({ state: 'refused', receiptRef: null, amount: null })
    } finally { offer.prices['fund-digest'] = 2800 }
    expect(available(kit.db, kit.userId, 'bank')).toBe(before)
  })
  it('the desk\'s own key check compares the service and the approved price too, not the product alone', async () => {
    const kit = kitOf()
    sign(kit, { perPurchase: 5000, perMonth: 8000, services: ['sim-alpha', 'sim-beta'] })
    await purchase(kit.ctx, kit.userId, { sku: 'fund-digest', serviceId: 'sim-beta', expectedAmount: 2800, idempotencyKey: 'desk-key-0001' }, opts(kit))
    await expect(purchase(kit.ctx, kit.userId, { sku: 'fund-digest', serviceId: 'sim-alpha', idempotencyKey: 'desk-key-0001' }, opts(kit))).rejects.toMatchObject({ code: 'idempotency_conflict' })
    await expect(purchase(kit.ctx, kit.userId, { sku: 'fund-digest', serviceId: 'sim-beta', expectedAmount: 2900, idempotencyKey: 'desk-key-0001' }, opts(kit))).rejects.toMatchObject({ code: 'idempotency_conflict' })
    expect((await purchase(kit.ctx, kit.userId, { sku: 'fund-digest', serviceId: 'sim-beta', expectedAmount: 2800, idempotencyKey: 'desk-key-0001' }, opts(kit))).state).toBe('paid')
  })
})
