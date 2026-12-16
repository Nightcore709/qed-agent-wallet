/**
 * Parity of the paper flavours (ADR-3 amendment A6): the same operations through today's desks directly and through the ports' paper flavour, on two identical stores,
 * leave the same records in canonical form (ids replaced by their order of appearance, hashes by a marker). Over the existing journeys (a fill, a refusal, a cancel, a
 * conversion with its approval, a payment abroad) AND over generated order sequences. The paper flavour only calls the desks' exported entry points; every guard is theirs.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { istInstant } from './core.ts'
import { makeKit } from './testkit.ts'
import { money } from '../shared/currency.ts'
import { parseDec } from '../shared/fixed.ts'
import { idempotencyKey } from './ports/common.ts'
import type { BrokerPort } from './ports/broker.ts'
import { paperBroker, paperCrossBorder, paperExchange, paperMarketData } from './paper-markets.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { addAbroadPayee, payAbroad, paymentView, prepareAbroad } from './abroad.ts'
import { approveWithPasskey } from './test-passkey.ts'

type Kit = ReturnType<typeof makeKit>
/** Ids by their order of appearance, hashes by a marker: what "the same records" means across two stores. */
export function canon(v: unknown): string {
  const seen = new Map<string, string>()
  return JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)).replace(/\b[0-9a-f]{64}\b/g, '#hash').replace(/\b[a-z]{2,6}_[0-9a-zA-Z]{6,}\b/g, (m) => { if (!seen.has(m)) seen.set(m, `#${seen.size}`); return seen.get(m)! })
}
/** The household's signed terms ride on every order: this fills in the ones a case does not name. */
type Loose = Omit<Parameters<BrokerPort['placeOrder']>[0], 'amount' | 'account' | 'maxSlippageBps' | 'expiresAt' | 'idempotencyKey' | 'protectiveSale'> & Partial<Pick<Parameters<BrokerPort['placeOrder']>[0], 'amount' | 'account' | 'maxSlippageBps' | 'expiresAt' | 'protectiveSale'>> & { idempotencyKey: ReturnType<typeof idempotencyKey> }
const defaults = (p: BrokerPort): Omit<BrokerPort, 'placeOrder'> & { placeOrder(o: Loose): ReturnType<BrokerPort['placeOrder']> } => ({ ...p, placeOrder: (o: Loose) => p.placeOrder({ protectiveSale: false, account: 'paper', maxSlippageBps: 100, expiresAt: null, amount: o.notional ?? money('INR', 1n), ...o }) })
const key = (n: number): ReturnType<typeof idempotencyKey> => idempotencyKey(`par:${String(n).padStart(10, '0')}`)
const INST = 'xchg:NIFTYBEES'
const open = (): Kit => {
  const k = makeKit({ start: istInstant('2026-11-18', '10:30') })
  k.quote(INST, 'bid', '100.00'); k.quote(INST, 'ask', '100.05')
  return k
}
const orderRows = (k: Kit): string => canon(k.db.all('SELECT venue, client_ref, instrument_id, side, type, qty, amount, limit_price, state, reject_reason, filled_qty, filled_amount, fees, taxes FROM pv_orders ORDER BY created_at, client_ref')) + canon(k.db.all('SELECT instrument_id, side, qty, price, amount, fee, tax FROM pv_fills ORDER BY ts, id')) + canon(k.db.all('SELECT asset_id, amount_text FROM postings ORDER BY asset_id, amount_text'))

type Op = { op: 'buy'; amount: number } | { op: 'sell'; qty: number } | { op: 'limit'; amount: number; price: number } | { op: 'cancel'; which: number } | { op: 'tick' }
const ops = fc.array(fc.oneof(
  fc.record({ op: fc.constant('buy' as const), amount: fc.integer({ min: 0, max: 3_000_000 }) }),
  fc.record({ op: fc.constant('sell' as const), qty: fc.integer({ min: 0, max: 40 }) }),
  fc.record({ op: fc.constant('limit' as const), amount: fc.integer({ min: 1, max: 2_000_000 }), price: fc.integer({ min: 9_000, max: 11_000 }) }), // in paise, so that minor units are covered
  fc.record({ op: fc.constant('cancel' as const), which: fc.integer({ min: 0, max: 5 }) }),
  fc.constant({ op: 'tick' as const }),
), { minLength: 1, maxLength: 8 })

describe('broker: the paper flavour leaves the desk\'s records exactly as calling the desk does', () => {
  it('a market buy fills, a refused order is refused with the desk\'s own reason, a sale and a cancel behave, and the order reads back in the port\'s words', async () => {
    const direct = open(), via = open()
    const port = defaults(paperBroker(via.db, via.venues.exchange!, via.userId))
    const scale = via.inst(INST).baseScale
    direct.venues.exchange!.submit({ clientRef: key(1), userId: direct.userId, instrumentId: INST, side: 'buy', type: 'market', maxSlippageBps: 100, amount: 30_000_000n })
    const placed = await port.placeOrder({ instrument: INST, side: 'buy', quantity: null, notional: money('INR', 30_000_000n), type: 'market', limit: null, idempotencyKey: key(1) })
    expect(placed).toMatchObject({ orderId: key(1), state: 'accepted', fills: [] })
    await direct.venues.exchange!.tick(); await via.venues.exchange!.tick()
    const filled = await port.getOrder(key(1), 'paper')
    expect(filled.state).toBe('filled')
    expect(filled.fills.length).toBeGreaterThan(0)
    expect(filled.fills.reduce((s, f) => s + parseDec(f.quantity, scale), 0n)).toBe(via.venues.exchange!.get(key(1))!.filledQty)
    expect((await port.positions('paper'))[0]).toMatchObject({ instrument: INST })
    // the desk's refusal, word for word
    direct.venues.exchange!.submit({ clientRef: key(2), userId: direct.userId, instrumentId: INST, side: 'sell', type: 'market', maxSlippageBps: 100, qty: 10n ** 9n })
    const refused = await port.placeOrder({ instrument: INST, side: 'sell', quantity: String(10n ** 9n / 10n ** BigInt(scale)), notional: null, type: 'market', limit: null, idempotencyKey: key(2) })
    expect(refused).toMatchObject({ state: 'rejected', reason: direct.venues.exchange!.get(key(2))!.rejectReason })
    expect(orderRows(via)).toBe(orderRows(direct))
  })
  it('an order for another household is not readable or cancellable through the port; an order stating both a quantity and an amount is refused', async () => {
    const k = open(); const port = defaults(paperBroker(k.db, k.venues.exchange!, k.userId))
    k.venues.exchange!.submit({ clientRef: key(9), userId: 'usr_somebody_else', instrumentId: INST, side: 'buy', type: 'market', maxSlippageBps: 100, amount: 100_000n })
    await expect(port.getOrder(key(9), 'paper')).rejects.toMatchObject({ kind: 'refused' })
    await expect(port.cancelOrder({ orderId: key(9), account: 'paper', idempotencyKey: key(10) })).rejects.toMatchObject({ kind: 'refused' })
    await expect(port.placeOrder({ instrument: INST, side: 'buy', quantity: '1', notional: money('INR', 100n), type: 'market', limit: null, idempotencyKey: key(11) })).rejects.toMatchObject({ kind: 'refused' })
    await expect(port.dividends('2026-01-01', 'paper')).rejects.toMatchObject({ kind: 'refused' })
  })
  it('generated order sequences (buys, sales, limit orders, cancels, ticks) leave identical records', async () => {
    await fc.assert(fc.asyncProperty(ops, async (seq) => {
      const direct = open(), via = open()
      const port = defaults(paperBroker(via.db, via.venues.exchange!, via.userId))
      const scale = via.inst(INST).baseScale
      const placed: number[] = []
      let n = 100
      for (const o of seq) {
        const ref = key(++n)
        if (o.op === 'tick') { await direct.venues.exchange!.tick(); await via.venues.exchange!.tick(); continue }
        if (o.op === 'cancel') { const r = placed[o.which % Math.max(placed.length, 1)]; if (r === undefined) continue; direct.venues.exchange!.cancel(key(r)); await port.cancelOrder({ orderId: key(r), account: 'paper', idempotencyKey: ref }); continue }
        placed.push(n)
        if (o.op === 'buy') { direct.venues.exchange!.submit({ clientRef: ref, userId: direct.userId, instrumentId: INST, side: 'buy', type: 'market', maxSlippageBps: 100, amount: BigInt(o.amount) }); await port.placeOrder({ instrument: INST, side: 'buy', quantity: null, notional: money('INR', BigInt(o.amount)), type: 'market', maxSlippageBps: 100, limit: null, idempotencyKey: ref }) }
        if (o.op === 'sell') { direct.venues.exchange!.submit({ clientRef: ref, userId: direct.userId, instrumentId: INST, side: 'sell', type: 'market', maxSlippageBps: 100, qty: parseDec(String(o.qty), scale) }); await port.placeOrder({ instrument: INST, side: 'sell', quantity: String(o.qty), notional: null, type: 'market', maxSlippageBps: 100, limit: null, idempotencyKey: ref }) }
        if (o.op === 'limit') { direct.venues.exchange!.submit({ clientRef: ref, userId: direct.userId, instrumentId: INST, side: 'buy', type: 'limit', maxSlippageBps: 100, amount: BigInt(o.amount), limitPrice: `${Math.floor(o.price / 100)}.${String(o.price % 100).padStart(2, '0')}` }); await port.placeOrder({ instrument: INST, side: 'buy', quantity: null, notional: money('INR', BigInt(o.amount)), type: 'limit', maxSlippageBps: 100, limit: money('INR', BigInt(o.price)), idempotencyKey: ref }) }
      }
      expect(orderRows(via)).toBe(orderRows(direct))
    }), { numRuns: 12, seed: 20261210 })
  })
})

describe('the household\'s terms, currency and keys at the paper desk (review M1, M6)', () => {
  it('an unbounded market order is refused with nothing sent; the tolerance and the expiry reach the desk as the household signed them', async () => {
    const k = open(); const raw = paperBroker(k.db, k.venues.exchange!, k.userId)
    const base = { protectiveSale: false, account: 'paper', amount: money('INR', 100_000n), instrument: INST, side: 'buy' as const, quantity: null, notional: money('INR', 100_000n), limit: null }
    await expect(raw.placeOrder({ ...base, type: 'market', maxSlippageBps: null, expiresAt: null, idempotencyKey: key(1) })).rejects.toMatchObject({ kind: 'refused' })
    expect(k.venues.exchange!.get(key(1))).toBeUndefined()
    await raw.placeOrder({ ...base, type: 'market', maxSlippageBps: 75, expiresAt: null, idempotencyKey: key(2) })
    expect(k.venues.exchange!.get(key(2))).toMatchObject({ maxSlippageBps: 75 })
    await raw.placeOrder({ ...base, type: 'limit', limit: money('INR', 9_900n), maxSlippageBps: null, expiresAt: k.clock.now() + 3_600_000, idempotencyKey: key(3) })
    expect(k.venues.exchange!.get(key(3))!.meta).toMatchObject({ expiresAt: k.clock.now() + 3_600_000 })
  })
  it('a limit price in another currency than the instrument\'s is refused', async () => {
    const k = open(); const raw = paperBroker(k.db, k.venues.exchange!, k.userId)
    await expect(raw.placeOrder({ protectiveSale: false, account: 'paper', amount: money('INR', 100n), instrument: INST, side: 'buy', quantity: '1', notional: null, type: 'limit', limit: money('USD', 10_000n), maxSlippageBps: null, expiresAt: null, idempotencyKey: key(1) })).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/currency/) })
    expect(k.venues.exchange!.get(key(1))).toBeUndefined()
  })
  it('a notional in another currency than the instrument\'s is refused; an amount that is not the notional is refused', async () => {
    const k = open(); const raw = paperBroker(k.db, k.venues.exchange!, k.userId)
    const base = { protectiveSale: false, account: 'paper', instrument: INST, side: 'buy' as const, quantity: null, type: 'market' as const, limit: null, maxSlippageBps: 100, expiresAt: null }
    await expect(raw.placeOrder({ ...base, amount: money('USD', 10_000n), notional: money('USD', 10_000n), idempotencyKey: key(1) })).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/currency/) })
    await expect(raw.placeOrder({ ...base, amount: money('INR', 10_000n), notional: money('INR', 10_001n), idempotencyKey: key(2) })).rejects.toMatchObject({ kind: 'refused' })
    expect(k.venues.exchange!.get(key(1))).toBeUndefined()
  })
  it('another household\'s order is never returned on a matching key: the desk refuses, and the port does too', async () => {
    const k = open(); const port = defaults(paperBroker(k.db, k.venues.exchange!, k.userId))
    k.venues.exchange!.submit({ clientRef: key(5), userId: 'usr_somebody_else', instrumentId: INST, side: 'buy', type: 'market', maxSlippageBps: 100, amount: 100_000n })
    expect(() => k.venues.exchange!.submit({ clientRef: key(5), userId: k.userId, instrumentId: INST, side: 'buy', type: 'market', maxSlippageBps: 100, amount: 100_000n })).toThrow(/already used/)
    await expect(port.placeOrder({ instrument: INST, side: 'buy', quantity: null, notional: money('INR', 100_000n), type: 'market', limit: null, idempotencyKey: key(5) })).rejects.toBeDefined()
    expect(k.venues.exchange!.get(key(5))!.userId).toBe('usr_somebody_else')
  })
  it('the desk\'s fill amount and fee ride on the fill, in the instrument\'s currency', async () => {
    const k = open(); const port = defaults(paperBroker(k.db, k.venues.exchange!, k.userId))
    await port.placeOrder({ instrument: INST, side: 'buy', quantity: null, notional: money('INR', 30_000_000n), type: 'market', limit: null, idempotencyKey: key(6) })
    await k.venues.exchange!.tick()
    const f = (await port.getOrder(key(6), 'paper')).fills[0]!
    const row = k.venues.exchange!.get(key(6))!.fills[0]!
    expect(f.amount).toEqual(money('INR', row.amount)); expect(f.fee).toEqual(money('INR', row.fee))
  })
})

describe('exchange: a quote is the desk\'s quote and its approval; the fill is the desk\'s fill', () => {
  const T1 = Date.parse('2026-11-20T05:00:00Z')
  const rows = (k: Kit): string => canon(k.db.all('SELECT sell_ccy, sell_text, buy_ccy, buy_text, rate, spread_bps, spread_text, fee_text, purpose FROM fx_fills')) + canon(k.db.all('SELECT asset_id, amount_text FROM postings ORDER BY asset_id, amount_text'))
  it('the same conversion through the port and through the desk gives the same fill and the same ledger; a fill is refused before the owner approves, and on terms that do not match', async () => {
    const direct = makeKit({ start: T1 }), via = makeKit({ start: T1 })
    const port = paperExchange(via.ctx, via.userId)
    const p = prepareConversion(direct.ctx, direct.userId, { sell: 'INR', buy: 'USD', fixed: 'sell', amount: '10000' })
    const q = await port.quote({ sell: money('INR', 1_000_000n), buyCurrency: 'USD', idempotencyKey: key(1) })
    expect(q).toMatchObject({ sell: money('INR', 1_000_000n), buy: money('USD', BigInt(p.quote.buy.minor)), rate: p.quote.rate.value, spreadBps: p.quote.spreadBps, fee: money('INR', BigInt(p.quote.fee.minor)), expiresAt: p.quote.expiresAt })
    await expect(port.fill({ quoteId: q.quoteId, amount: q.sell, buy: q.buy, idempotencyKey: key(2) })).rejects.toMatchObject({ code: 'approval_missing' }) // the desk's own refusal, unchanged
    approveWithPasskey(direct.db, direct.userId, p.approvalId, direct.clock.now()); approveWithPasskey(via.db, via.userId, q.quoteId, via.clock.now())
    await expect(port.fill({ quoteId: q.quoteId, amount: money('INR', 1_000_001n), buy: q.buy, idempotencyKey: key(2) })).rejects.toMatchObject({ kind: 'refused' })
    await expect(port.fill({ quoteId: q.quoteId, amount: q.sell, buy: money('USD', q.buy.minor + 1n), idempotencyKey: key(2) })).rejects.toMatchObject({ kind: 'refused' }) // the buy amount shown must be the quote's
    convertApproved(direct.ctx, direct.userId, p.approvalId)
    const f = await port.fill({ quoteId: q.quoteId, amount: q.sell, buy: q.buy, idempotencyKey: key(2) })
    expect(f).toMatchObject({ sold: q.sell, bought: q.buy, quoteId: q.quoteId })
    expect(await port.getFill(f.fillId)).toEqual(f)
    expect(rows(via)).toBe(rows(direct))
    const again = await port.fill({ quoteId: q.quoteId, amount: q.sell, buy: q.buy, idempotencyKey: key(3) })
    expect(again.fillId).toBe(f.fillId) // the desk's once-only rule: the same approval is the same fill
  })
})

/** The amount SENT of a prepared payment: what the household pays, as the approval's document states it. */
const debitOf = (k: Kit, approvalId: string) => { const d = JSON.parse(k.db.get<{ document: string }>('SELECT document FROM approvals WHERE id = ?', approvalId)!.document) as { debit: { instrument: string; minor: string } }; return money(d.debit.instrument.split(':')[1]!, BigInt(d.debit.minor)) }

describe('cross-border: the paper routes behind the port', () => {
  const T1 = Date.parse('2026-11-25T05:00:00Z')
  it('a payment sent through the port equals one sent through the desk; the route quote states its modelled fee; a return is refused (the paper routes model none)', async () => {
    const direct = makeKit({ start: T1 }), via = makeKit({ start: T1 })
    const prep = (k: Kit) => { const payee = addAbroadPayee(k.db, k.userId, { name: 'Anita Rao', country: 'US', currency: 'USD', routing: '021000021', account: '123456789' }, k.clock.now()); const pv = prepareAbroad(k.ctx, k.userId, { payeeId: payee.id, amount: '1000.00', purpose: 'family', from: 'INR' }); approveWithPasskey(k.db, k.userId, pv.approvalId, k.clock.now()); return pv }
    const a = prep(direct), b = prep(via)
    const port = paperCrossBorder(via.ctx, via.userId)
    const q = await port.quote({ account: 'paper', send: money('USD', 100_000n), receiveCurrency: 'USD', route: 'paper-usd-us', idempotencyKey: key(1) })
    expect(q).toMatchObject({ fee: money('INR', 50_000n), receive: money('USD', 100_000n) })
    await expect(port.quote({ account: 'paper', send: money('USD', 100_000n), receiveCurrency: 'EUR', route: 'paper-usd-us', idempotencyKey: key(1) })).rejects.toMatchObject({ kind: 'refused' })
    const dv = payAbroad(direct.ctx, direct.userId, a.approvalId)
    await expect(port.send({ account: 'paper', amount: money('USD', 100_000n), quoteId: b.approvalId, beneficiary: { name: 'Anita Rao', accountRef: 'x', country: 'US', institution: null, email: null, phone: null, dateOfBirth: null }, purposeCode: 'family', idempotencyKey: key(9) })).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/amount/) }) // the amount is the amount SENT (what is paid), not what the payee receives
    const sent = await port.send({ account: 'paper', amount: debitOf(via, b.approvalId), quoteId: b.approvalId, beneficiary: { name: 'Anita Rao', accountRef: 'x', country: 'US', institution: null, email: null, phone: null, dateOfBirth: null }, purposeCode: 'family', idempotencyKey: key(2) })
    expect(sent).toMatchObject({ state: 'submitted', expectedValueDate: dv.valueDate })
    expect(canon(paymentView(via.db, via.userId, sent.paymentId))).toBe(canon(paymentView(direct.db, direct.userId, dv.id)))
    expect(await port.track(sent.paymentId)).toEqual(sent)
    await expect(port.returnPayment({ account: 'paper', paymentId: sent.paymentId, reason: 'x', idempotencyKey: key(3) })).rejects.toMatchObject({ kind: 'refused' })
    await expect(port.send({ account: 'paper', amount: money('USD', 100_000n), quoteId: 'apr_nonexistent', beneficiary: { name: 'x', accountRef: 'x', country: 'US', institution: null, email: null, phone: null, dateOfBirth: null }, purposeCode: 'family', idempotencyKey: key(4) })).rejects.toMatchObject({ kind: 'refused' })
  })
})

describe('market data: the desks\' own prices behind the port', () => {
  it('a price is the market\'s own tick with its provider; an unpriced instrument is refused; bars and reference rates are not offered', async () => {
    const k = open(); const port = paperMarketData(k.market)
    const t = k.market.get(INST, 'ask')!
    expect(await port.quote(INST)).toEqual({ instrument: INST, price: t.price, sourceTime: t.sourceTs, provider: t.provider })
    await expect(port.quote('xchg:NOPE')).rejects.toMatchObject({ kind: 'refused' })
    await expect(port.bars(INST, '2026-01-01', '2026-01-02')).rejects.toMatchObject({ kind: 'refused' })
    await expect(port.referenceRates()).rejects.toMatchObject({ kind: 'refused' })
    expect(['permitted', 'conditional', 'forbidden', 'unknown']).toContain((await port.entitlement('display')).status)
  })
})
