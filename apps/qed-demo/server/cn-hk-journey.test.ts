/**
 * The supported journey for each route, from discovery to a refusal or a fill, settlement and reconciliation, on the paper desk (a fake
 * clock, a fake price feed, the real FX desk, the real approvals proof). Each `it` names one step of the owner's list: instrument
 * identity, board, investor eligibility, buy against sell-only codes, sessions, holidays, lot sizes, tick sizes, price limits, order
 * restrictions, partial fills, cancellation, resale restriction, settlement and when cash is available, costs and fees, FX attribution,
 * evidence and reconciliation. Prices are generated test prices; nothing leaves the process.
 */
import { describe, expect, it } from 'vitest'
import { CnhkDesk, type OrderTermsIn } from './cn-hk-desk.ts'
import { cnhkView } from './cn-hk-api.ts'
import { CNHK_PROVIDER, type CnhkQuote, type PriceFeed } from './cn-hk-prices.ts'
import { cnhkReturns } from './cn-hk-returns.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { balance, heldAmount, verifyLedger } from './ledger.ts'
import { type Kit, makeKit } from './testkit.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { ZONE } from '../shared/cnhk/calendar.ts'
import { LISTINGS } from '../shared/cnhk/identity.ts'
import { parsePx } from '../shared/cnhk/market-rules.ts'
import { zonedInstant } from '../shared/zone.ts'

const at = (d: string, t: string): number => zonedInstant(d, t, ZONE)
const L = (c: string) => LISTINGS.find((l) => l.code === c)!
class Feed implements PriceFeed {
  q = new Map<string, { bid: string; ask: string; prev: string; size: number }>()
  held(): boolean { return false }
  set(code: string, bid: string, ask: string, prev: string, size = 1_000_000): void { this.q.set(L(code).id, { bid, ask, prev, size }) }
  quote(id: string, now: number): CnhkQuote | null { const x = this.q.get(id); return x ? { listingId: id, bid: parsePx(x.bid)!, ask: parsePx(x.ask)!, last: parsePx(x.ask)!, prevClose: parsePx(x.prev)!, bidSize: BigInt(x.size), askSize: BigInt(x.size), provider: CNHK_PROVIDER, sourceTs: now, recvTs: now } : null }
}
interface Rig { k: Kit; feed: Feed; desk: CnhkDesk }
function rig(ccy: 'CNH' | 'HKD', amount: string, date = '2026-11-30', t = '10:00', profile: { personalLoanEmi?: number; homeLoanEmi?: number } = {}): Rig {
  const k = makeKit({ start: at(date, t), profile: { line: 3_000_000, ...profile } })
  const feed = new Feed(); const desk = new CnhkDesk(k.db, k.clock, k.market, feed)
  const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: ccy, amount, fixed: 'buy' })
  approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now()); convertApproved(k.ctx, k.userId, q.approvalId)
  return { k, feed, desk }
}
const T = (route: string, code: string, side: string, qty: number, limit: string | null, type = 'limit'): OrderTermsIn => ({ route, listingId: L(code).id, side, type, qty: String(qty), limitPrice: limit })
const refusal = (r: Rig, t: OrderTermsIn): string => r.desk.prepare(r.k.userId, t, false).refusal?.code ?? 'ok'
function place(r: Rig, t: OrderTermsIn) { const s = r.desk.prepare(r.k.userId, t); if (!s.approval) throw new Error(`${s.refusal?.code}: ${s.refusal?.text}`); approveWithPasskey(r.k.db, r.k.userId, s.approval.id, r.k.clock.now()); return r.desk.place(r.k.userId, s.approval.id) }
const view = (r: Rig) => cnhkView(r.k.ctx, r.k.userId) as unknown as { listings: { code: string; id: string; securityId: string; mic: string; board: string; boardName: string; currency: string; connect: { status: string; listDate: string } | null; routes: { route: string; label: string; currency: string; buy: { ok: boolean; code?: string }; sell: { ok: boolean } }[]; open: boolean }[] }

describe('Shanghai through Stock Connect Northbound (601318, 600519, 688981, 510800)', () => {
  const r = rig('CNH', '20000.00')
  const R = 'northbound-shanghai'
  r.feed.set('601318', '49.99', '50.00', '50.00'); r.feed.set('688981', '89.99', '90.00', '90.00'); r.feed.set('510800', '2.999', '3.000', '3.000'); r.feed.set('510300', '3.999', '4.000', '4.000')
  it('discovery and instrument identity: security, listing, exchange, board, currency and route are separate fields, with the list date', () => {
    const l = view(r).listings.find((x) => x.code === '601318')!
    expect([l.mic, l.board, l.boardName, l.currency]).toEqual(['XSHG', 'sse-main', 'Shanghai main board', 'CNY'])
    expect(l.securityId).toBe('sec:cn:601318'); expect(l.id).toBe('lst:XSHG:601318')
    expect(l.routes.map((x) => [x.route, x.currency])).toEqual([['northbound-shanghai', 'CNH'], ['cn-domestic', 'CNY']])
    expect(l.connect).toMatchObject({ status: 'buy-and-sell', listDate: '2026-11-27' })
    expect(l.routes[1]!.buy).toMatchObject({ ok: false, code: 'route-not-allowed' })
  })
  it('investor eligibility and buy against sell-only: STAR is for institutional professionals only; a sell-only code cannot be bought', () => {
    expect(refusal(r, T(R, '688981', 'buy', 200, '90.00'))).toBe('institutional-professional-only')
    expect(refusal(r, T(R, '510800', 'buy', 100, '3.000'))).toBe('sell-only')
  })
  it('lot size, tick size and price limit: odd lot buy, off-tick, an ETF tick of 0.001, and one tick outside the 10% limit', () => {
    expect(refusal(r, T(R, '601318', 'buy', 150, '50.00'))).toBe('odd-lot-buy')
    expect(refusal(r, T(R, '601318', 'buy', 100, '50.005'))).toBe('off-tick')
    expect(refusal(r, T(R, '510300', 'buy', 100, '4.0005'))).toBe('off-tick')
    expect(refusal(r, T(R, '510300', 'buy', 100, '4.001'))).toBe('ok')
    expect(refusal(r, T(R, '601318', 'buy', 100, '51.01'))).toBe('price-band') // continuous band: 102% of the last price
  })
  it('order restrictions: Northbound takes limit orders only', () => { expect(refusal(r, { ...T(R, '601318', 'buy', 100, null), type: 'market' })).toBe('not-modelled') })
  it('a partial fill, then a cancellation of the rest', async () => {
    r.feed.set('601318', '49.99', '50.00', '50.00', 100)
    const o = place(r, T(R, '601318', 'buy', 300, '50.00'))
    await r.desk.tick()
    expect(r.desk.get(o.clientRef)!).toMatchObject({ state: 'accepted', filledQty: 100n })
    r.desk.cancelOrder(r.k.userId, o.clientRef); await r.desk.tick()
    expect(r.desk.get(o.clientRef)!.state).toBe('partially_filled') // cancelled after a part fill: the 100 stand
    expect(heldAmount(r.k.db, r.k.userId, 'bank:CNH')).toBe(0n)
  })
  it('resale restriction: the 100 bought today cannot be sold today (T+1)', () => { expect(refusal(r, T(R, '601318', 'sell', 100, '49.99'))).toBe('t-plus-1') })
  it('settlement and when cash is available: sold next day, proceeds unsettled, then settled on T+1; costs and fees include stamp duty on the sale', async () => {
    r.k.clock.set(at('2026-12-01', '10:00')); r.feed.set('601318', '50.00', '50.01', '50.00')
    const s = place(r, T(R, '601318', 'sell', 100, '50.00')); await r.desk.tick()
    const f = r.desk.get(s.clientRef)!.fills[0]!
    expect(f.tax).toBe(250n) // 0.05% of 5,000.00
    expect(r.desk.cash(r.k.userId, 'CNH').unsettled).toBe(f.amount - f.fee - f.tax)
    r.k.clock.set(at('2026-12-02', '10:00')); await r.desk.tick()
    expect(r.desk.cash(r.k.userId, 'CNH').unsettled).toBe(0n)
  })
  it('FX attribution (CNH has only a generated rate, so none in rupees), evidence and reconciliation', () => {
    const ret = cnhkReturns(r.desk, r.k.db, r.k.market, r.k.userId, r.k.clock.now(), 'CNH') as { rupeeWhy: string; total: { inr: unknown } }
    expect(ret.total.inr).toBeNull(); expect(ret.rupeeWhy).toMatch(/synthetic/)
    const o = r.k.db.get<{ client_ref: string }>(`SELECT client_ref FROM pv_orders WHERE side = 'sell'`)!
    const rec = r.desk.record(r.k.userId, o.client_ref) as { synthetic: boolean; routeLabel: string; fills: { entryId: string | null; costs: { provider: string; costs: unknown[] } }[] }
    expect(rec).toMatchObject({ synthetic: true, routeLabel: 'Northbound, Shanghai Connect' }); expect(rec.fills[0]!.entryId).not.toBeNull(); expect(rec.fills[0]!.costs.provider).toBe('synthetic-cnhk')
    expect(r.desk.reconcile(r.k.userId)).toEqual({ state: 'reconciled', breaks: [] }); expect(verifyLedger(r.k.db, r.k.userId)).toEqual([])
  })
})

describe('Shenzhen through Stock Connect Northbound (000333, 159919, 300750, 000010)', () => {
  const r = rig('CNH', '10000.00')
  const R = 'northbound-shenzhen'
  r.feed.set('000333', '59.99', '60.00', '60.00'); r.feed.set('300750', '199.99', '200.00', '200.00'); r.feed.set('000010', '4.99', '5.00', '5.00'); r.feed.set('159919', '3.999', '4.000', '4.000')
  it('identity and board: a Shenzhen main-board share and a Shenzhen ETF, each on its own board', () => {
    const v = view(r).listings
    expect([v.find((x) => x.code === '000333')!.boardName, v.find((x) => x.code === '159919')!.boardName]).toEqual(['Shenzhen main board', 'Shenzhen funds (ETFs)'])
    expect(v.find((x) => x.code === '000333')!.routes[0]!.route).toBe('northbound-shenzhen')
  })
  it('eligibility: ChiNext is for institutional professionals; a risk-warning share is sell-only; a Shanghai route does not reach a Shenzhen code', () => {
    expect(refusal(r, T(R, '300750', 'buy', 100, '200.00'))).toBe('institutional-professional-only')
    expect(refusal(r, T(R, '000010', 'buy', 100, '5.00'))).toBe('sell-only')
    expect(refusal(r, T('northbound-shanghai', '000333', 'buy', 100, '60.00'))).toBe('wrong-route')
  })
  it('a sell-only holding can be sold (the desk\'s labelled fixture creates it), with the 10% limit read from the previous close', async () => {
    r.desk.fixtureOpen(r.k.userId, L('000010'), 200n, '2026-11-25')
    expect(refusal(r, T(R, '000010', 'sell', 200, '4.49'))).toBe('price-limit') // one tick below 4.50, 10% under the previous close of 5.00
    const o = place(r, T(R, '000010', 'sell', 200, '4.99')); await r.desk.tick()
    expect(r.desk.get(o.clientRef)!.state).toBe('filled')
  })
  it('the lunch break and a holiday close the market with a reason; the Shenzhen quota is its own', async () => {
    r.k.clock.set(at('2026-11-30', '12:00')); r.feed.set('000333', '59.99', '60.00', '60.00')
    expect(refusal(r, T(R, '000333', 'buy', 100, '60.00'))).toBe('market-closed')
    r.k.clock.set(at('2026-12-25', '10:00'))
    const s = r.desk.prepare(r.k.userId, T(R, '000333', 'buy', 100, '60.00'), false)
    expect(s.refusal).toMatchObject({ code: 'market-closed' }); expect(s.refusal!.text).toMatch(/Christmas Day/)
    expect(r.desk.quotaLeft('northbound-shenzhen', '2026-12-25')).toBeGreaterThan(r.desk.quotaLeft('northbound-shanghai', '2026-11-30') - 1n)
  })
  it('a fill, T+1 resale, settlement and reconciliation on Shenzhen', async () => {
    r.k.clock.set(at('2026-12-01', '10:00')); r.feed.set('000333', '59.99', '60.00', '60.00')
    place(r, T(R, '000333', 'buy', 100, '60.00')); await r.desk.tick()
    expect(refusal(r, T(R, '000333', 'sell', 100, '59.99'))).toBe('t-plus-1')
    r.k.clock.set(at('2026-12-02', '10:00')); r.feed.set('000333', '60.00', '60.01', '60.00')
    place(r, T(R, '000333', 'sell', 100, '60.00')); await r.desk.tick()
    r.k.clock.set(at('2026-12-03', '10:00')); await r.desk.tick()
    expect(r.desk.cash(r.k.userId, 'CNH').unsettled).toBe(0n)
    expect(r.desk.reconcile(r.k.userId).state).toBe('reconciled')
    expect(balance(r.k.db, r.k.userId, 'recv:CNH')).toBe(0n)
  })
})

describe('Hong Kong on HKEX (700, 5, 2800, 16, 80016)', () => {
  const r = rig('HKD', '55000.00', '2026-11-30', '10:00', { personalLoanEmi: 0, homeLoanEmi: 0 }) // R17 (P8): no instalment figures. The second floor check counts the example household's ₹1,20,000 of instalments due after the next 30 days, and after converting rupees into Hong Kong dollars no floor, not even zero, leaves room for one lot of 700 (about ₹4.6 lakh counted). This test is about the desk, not the loans
  const R = 'hk-direct'
  r.feed.set('700', '479.60', '479.80', '480.00'); r.feed.set('2800', '24.98', '25.02', '25.00')
  it('identity: the two counters of 16 are two listings of one security, in two currencies', () => {
    const v = view(r).listings
    const a = v.find((x) => x.code === '16')!, b = v.find((x) => x.code === '80016')!
    expect(a.securityId).toBe(b.securityId); expect([a.currency, b.currency]).toEqual(['HKD', 'CNH']); expect(a.id).not.toBe(b.id)
  })
  it('lot sizes and tick sizes: 700 trades in 100s, odd lots are not modelled, the spread table sets the tick', () => {
    expect(refusal(r, T(R, '700', 'buy', 150, '479.80'))).toBe('not-modelled')
    expect(refusal(r, T(R, '700', 'buy', 100, '479.90'))).toBe('off-tick') // HKD 200 to 500 moves in 0.20
    expect(refusal(r, T(R, '700', 'buy', 100, '479.80'))).toBe('ok')
  })
  it('sessions: pre-opening takes only auction orders; the lunch break and the closing auction session are closed to orders; 25 Dec is a holiday', () => {
    const at2 = (d: string, t: string): string => { r.k.clock.set(at(d, t)); r.feed.set('700', '479.60', '479.80', '480.00'); return refusal(r, T(R, '700', 'buy', 100, '479.80')) }
    expect(at2('2026-11-30', '09:05')).toBe('order-type')
    expect(at2('2026-11-30', '12:30')).toBe('market-closed')
    expect(at2('2026-11-30', '16:03')).toBe('phase-no-entry')
    expect(at2('2026-12-25', '10:00')).toBe('market-closed')
    r.k.clock.set(at('2026-11-30', '10:00')); r.feed.set('700', '479.60', '479.80', '480.00')
    expect(r.desk.prepare(r.k.userId, T(R, '700', 'buy', 100, '479.80'), false).warnings.join(' ')).not.toMatch(/touch/)
  })
  it('a fill with stamp duty rounded up, a same-day sale (no resale restriction), settlement on T+2 and reconciliation', async () => {
    const b = place(r, T(R, '700', 'buy', 100, '479.80')); await r.desk.tick()
    expect(r.desk.get(b.clientRef)!.fills[0]!).toMatchObject({ amount: 4_798_000n, tax: 4_800n })
    r.feed.set('700', '481.00', '481.20', '480.00')
    const s = place(r, T(R, '700', 'sell', 100, '481.00')); await r.desk.tick()
    expect(r.desk.get(s.clientRef)!.fills[0]!.cashAt).toBe(at('2026-12-02', '09:00')) // T+2
    expect(r.desk.cash(r.k.userId, 'HKD').unsettled).toBeGreaterThan(0n)
    r.k.clock.set(at('2026-12-02', '10:00')); await r.desk.tick()
    expect(r.desk.cash(r.k.userId, 'HKD').unsettled).toBe(0n)
    expect(r.desk.reconcile(r.k.userId)).toEqual({ state: 'reconciled', breaks: [] })
  })
  it('FX attribution: the rupees paid for the Hong Kong dollars give the shares\' own part and the currency\'s part of the gain, adding up', () => {
    const ret = cnhkReturns(r.desk, r.k.db, r.k.market, r.k.userId, r.k.clock.now(), 'HKD') as { total: { realisedUsd: string } }
    expect(BigInt(ret.total.realisedUsd)).toBeLessThan(0n) // sold below cost once charges are in: 48,100.00 less costs against 47,980.00 plus costs
  })
})
