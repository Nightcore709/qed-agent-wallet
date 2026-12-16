/**
 * Stage B: the China and Hong Kong paper desk, on a fake clock and a fake price feed. Exact figures, hand-worked in comments.
 * Money comes the way it does in the product: rupees changed into CNH or HKD at the paper FX desk (server/fx.ts), then an order is
 * approved (the approval table, as every approval), placed, worked by `tick`, booked, settled. Nothing here touches a network.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { approveWithPasskey } from './test-passkey.ts'
import { consumeApproval } from './approvals.ts'
import { sha256hex } from './receipts.ts'
import { CnhkDesk, QUOTA_MINOR, type OrderTermsIn } from './cn-hk-desk.ts'
import { CNHK_PROVIDER, type CnhkQuote, type PriceFeed, SyntheticFeed } from './cn-hk-prices.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { noneRecorded, referenceRates, useRecordedReferences } from './fx-rates.ts'
import { countedValue } from './foreign-worst.ts'
import { available, balance, heldAmount, verifyLedger } from './ledger.ts'
import { dueLater, worstCase } from './valuation.ts'
import { type Kit, makeKit } from './testkit.ts'
import { listingById, LISTINGS } from '../shared/cnhk/identity.ts'
import { parsePx } from '../shared/cnhk/market-rules.ts'
import { ZONE } from '../shared/cnhk/calendar.ts'
import { zonedInstant } from '../shared/zone.ts'

const at = (date: string, t: string): number => zonedInstant(date, t, ZONE)
const L = (code: string) => LISTINGS.find((l) => l.code === code)!

class FakeFeed implements PriceFeed {
  private readonly qs = new Map<string, Omit<CnhkQuote, 'recvTs'> & { recvTs: number | null }>()
  private readonly heldIds = new Set<string>()
  readonly now: () => number
  constructor(now: () => number) { this.now = now }
  /** Set a quote; `ageMs` makes it that old now and keeps it so (a stale quote); otherwise it is received at the moment it is read. */
  set(code: string, p: { bid: string; ask: string; last?: string; prev: string; size?: number }, ageMs: number | null = null): void {
    const l = L(code)
    this.qs.set(l.id, { listingId: l.id, bid: parsePx(p.bid)!, ask: parsePx(p.ask)!, last: parsePx(p.last ?? p.ask)!, prevClose: parsePx(p.prev)!, bidSize: BigInt(p.size ?? 100_000), askSize: BigInt(p.size ?? 100_000), provider: CNHK_PROVIDER, sourceTs: this.now(), recvTs: ageMs === null ? null : this.now() - ageMs })
  }
  drop(code: string): void { this.qs.delete(L(code).id) }
  hold(code: string): void { this.heldIds.add(L(code).id) }
  release(code: string): void { this.heldIds.delete(L(code).id) }
  held(id: string): boolean { return this.heldIds.has(id) }
  quote(id: string, now: number): CnhkQuote | null { const q = this.qs.get(id); return q ? { ...q, recvTs: q.recvTs ?? now } : null }
}
interface Rig { k: Kit; feed: FakeFeed; desk: CnhkDesk }
const restore: (() => void)[] = []
afterEach(() => { while (restore.length) restore.pop()!() })
function rig(date = '2026-11-30', t = '10:00', profile: { line?: number; personalLoanEmi?: number; homeLoanEmi?: number } = { line: 3_000_000 }): Rig {
  const k = makeKit({ start: at(date, t), profile })
  const feed = new FakeFeed(() => k.clock.now())
  const desk = new CnhkDesk(k.db, k.clock, k.market, feed)
  return { k, feed, desk }
}
const confirm = (k: Kit, a: { id: string; docHash: string }): void => { approveWithPasskey(k.db, k.userId, a.id, k.clock.now()) }
function change(k: Kit, buy: 'CNH' | 'HKD', amount: string): void {
  const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy, amount, fixed: 'buy' })
  approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now())
  convertApproved(k.ctx, k.userId, q.approvalId)
}
const NB = 'northbound-shanghai' as const, NZ = 'northbound-shenzhen' as const, HK = 'hk-direct' as const
const terms = (route: string, code: string, side: string, qty: number | string, limit: string | null, type = 'limit'): OrderTermsIn => ({ route, listingId: L(code).id, side, type, qty: String(qty), limitPrice: limit })
/** Prepare, approve with the passkey, place: returns the order. */
function go(r: Rig, t: OrderTermsIn) {
  const s = r.desk.prepare(r.k.userId, t)
  if (s.refusal || !s.approval) throw new Error(`refused: ${s.refusal?.code} ${s.refusal?.text}`)
  confirm(r.k, s.approval)
  return { order: r.desk.place(r.k.userId, s.approval.id), sheet: s }
}
const bank = (r: Rig, c: string): bigint => balance(r.k.db, r.k.userId, `bank:${c}`)
const code = (r: Rig, t: OrderTermsIn): string => r.desk.prepare(r.k.userId, t, false).refusal?.code ?? 'ok'

describe('a Northbound buy and its sale next day, with exact figures', () => {
  it('buys 100 of 601318 at 50.00, cannot resell it the same day, sells it next day, and the cash settles T+1', async () => {
    const r = rig()
    change(r.k, 'CNH', '10000.00')
    expect(bank(r, 'CNH')).toBe(1_000_000n)
    r.feed.set('601318', { bid: '49.99', ask: '50.00', prev: '50.00' })
    // ---- the sheet: gross 100 x 50.00 = 5,000.00 = 500,000 fen. handling 0.00341% = 17.05 -> 17; CSRC 0.002% = 10; transfer 0.001% = 5; HKSCC 0.002% = 10; commission 0.1% = 500 (the 5.00 minimum equals it)
    const s = r.desk.prepare(r.k.userId, terms(NB, '601318', 'buy', 100, '50.00'))
    expect(s.refusal).toBeNull()
    expect(s.costs.map((c) => [c.id, c.amount])).toEqual([['cn.handling', 17n], ['cn.csrc', 10n], ['cn.transfer', 5n], ['cn.hkscc', 10n], ['desk.commission', 500n]])
    expect(s.lines.find((l) => l.label === 'Leaves your balance')!.value).toBe('CNH 5,005.42')
    expect(s.lines.find((l) => l.label === 'Route')!.value).toBe('Northbound, Shanghai Connect')
    expect(s.notVerified.length).toBeGreaterThanOrEqual(0)
    confirm(r.k, s.approval!)
    const o = r.desk.place(r.k.userId, s.approval!.id)
    expect(o.state).toBe('new')
    // ---- set aside: 500,000 + costs 542 + the rounding allowance 2 = 500,544; settled is unchanged, buying power falls
    expect(heldAmount(r.k.db, r.k.userId, 'bank:CNH')).toBe(500_544n)
    let c = r.desk.cash(r.k.userId, 'CNH')
    expect([c.settled, c.setAside, c.buyingPower, c.unsettled, c.withdrawable]).toEqual([1_000_000n, 500_544n, 499_456n, 0n, 499_456n])
    await r.desk.tick()
    const f = r.desk.get(o.clientRef)!
    expect(f.state).toBe('filled')
    expect(f.fills).toHaveLength(1)
    expect([f.fills[0]!.qty, f.fills[0]!.price, f.fills[0]!.amount, f.fills[0]!.fee, f.fills[0]!.tax]).toEqual([100n, '50.0000', 500_000n, 542n, 0n])
    expect(bank(r, 'CNH')).toBe(1_000_000n - 500_542n)
    expect(heldAmount(r.k.db, r.k.userId, 'bank:CNH')).toBe(0n)
    expect(balance(r.k.db, r.k.userId, 'pos:xcn:601318')).toBe(100n)
    // ---- early resale: refused the same day, because the deciding condition is a lot bought today
    r.feed.set('601318', { bid: '51.00', ask: '51.01', last: '51.00', prev: '50.00' })
    const same = r.desk.prepare(r.k.userId, terms(NB, '601318', 'sell', 100, '51.00'))
    expect(same.refusal?.code).toBe('t-plus-1')
    expect(same.approval).toBeNull()
    expect(r.desk.sellable(r.k.userId, L('601318'), NB, '2026-11-30')).toMatchObject({ held: 100n, locked: 100n, sellable: 0n })
    // ---- next day: prev close is now 51.00; sale of 100 at 51.00 -> gross 510,000; stamp 0.05% = 255; handling 17.39 -> 17; CSRC 10.2 -> 10; transfer 5.1 -> 5; HKSCC 10.2 -> 10; commission 510
    r.k.clock.set(at('2026-12-01', '10:00'))
    r.feed.set('601318', { bid: '51.00', ask: '51.01', last: '51.00', prev: '51.00' })
    const sale = go(r, terms(NB, '601318', 'sell', 100, '51.00'))
    expect(sale.sheet.costs.map((x) => [x.id, x.amount])).toEqual([['cn.stamp', 255n], ['cn.handling', 17n], ['cn.csrc', 10n], ['cn.transfer', 5n], ['cn.hkscc', 10n], ['desk.commission', 510n]])
    await r.desk.tick()
    const sold = r.desk.get(sale.order.clientRef)!
    expect(sold.state).toBe('filled')
    expect([sold.fills[0]!.amount, sold.fills[0]!.fee, sold.fills[0]!.tax]).toEqual([510_000n, 552n, 255n])
    // net = 510,000 - 807 = 509,193 is unsettled until Wed 2 Dec (T+1), then it is the balance
    c = r.desk.cash(r.k.userId, 'CNH')
    expect([c.settled, c.unsettled, c.withdrawable]).toEqual([499_458n, 509_193n, 499_458n])
    // ---- withdrawal of unsettled proceeds: the deciding condition is that proceeds are in recv:CNH, not in the balance
    expect(() => prepareConversion(r.k.ctx, r.k.userId, { sell: 'CNH', buy: 'INR', amount: '9000.00', fixed: 'sell' })).toThrowError(/CNH 4,994\.58 free; this needs CNH 9,000\.00/)
    r.k.clock.set(at('2026-12-02', '09:30'))
    await r.desk.tick()
    c = r.desk.cash(r.k.userId, 'CNH')
    expect([c.settled, c.unsettled, c.withdrawable]).toEqual([499_458n + 509_193n, 0n, 1_008_651n])
    expect(prepareConversion(r.k.ctx, r.k.userId, { sell: 'CNH', buy: 'INR', amount: '9000.00', fixed: 'sell' }).summary).toMatch(/CNH 9,000\.00/)
    expect(r.desk.reconcile(r.k.userId)).toEqual({ state: 'reconciled', breaks: [] })
    expect(verifyLedger(r.k.db, r.k.userId)).toEqual([])
    // one record: terms, fills with cost lines, the synthetic label, the ledger entry
    const rec = r.desk.record(r.k.userId, sold.clientRef) as { synthetic: boolean; routeLabel: string; fills: { entryId: string | null; costs: { costs: unknown[] } }[] }
    expect(rec.synthetic).toBe(true)
    expect(rec.routeLabel).toBe('Northbound, Shanghai Connect')
    expect(rec.fills[0]!.entryId).not.toBeNull()
    expect(rec.fills[0]!.costs.costs).toHaveLength(6)
  })
  it('works a part fill in whole lots, with the commission minimum charged once', async () => {
    const r = rig()
    change(r.k, 'CNH', '19000.00')
    r.feed.set('000333', { bid: '59.99', ask: '60.00', prev: '60.00', size: 200 })
    const { order } = go(r, terms(NZ, '000333', 'buy', 300, '60.00'))
    await r.desk.tick()
    let o = r.desk.get(order.clientRef)!
    expect(o.state).toBe('accepted')
    expect(o.filledQty).toBe(200n)
    // first fill 200 x 60.00 = 12,000.00 = 1,200,000: handling 0.00341% = 40.92 -> 41; CSRC 24; transfer 12; HKSCC 24; commission 0.1% = 1,200 (above the 500 minimum)
    expect(o.fills.find((f) => f.qty === 200n)!.fee).toBe(41n + 24n + 12n + 24n + 1_200n)
    await r.desk.tick()
    o = r.desk.get(order.clientRef)!
    // second fill 100 x 60.00 = 6,000.00 = 600,000: handling 20.46 -> 20; CSRC 12; transfer 6; HKSCC 12; commission 600 (no second minimum)
    const second = o.fills.find((f) => f.qty === 100n)!
    expect([o.state, o.filledQty, second.fee]).toEqual(['filled', 300n, 20n + 12n + 6n + 12n + 600n])
    expect(balance(r.k.db, r.k.userId, 'pos:xcn:000333')).toBe(300n)
    expect(r.desk.reconcile(r.k.userId).state).toBe('reconciled')
    expect(heldAmount(r.k.db, r.k.userId, 'bank:CNH')).toBe(0n)
  })
})

describe('the securities desks\' tick marks every venue\'s fills settled; the cash still moves exactly once', () => {
  it('settles a sale whose pv_fills.cash_done another desk\'s tick has already set', async () => {
    const r = rig()
    change(r.k, 'CNH', '10000.00')
    r.feed.set('601318', { bid: '49.99', ask: '50.00', prev: '50.00' })
    go(r, terms(NB, '601318', 'buy', 100, '50.00')); await r.desk.tick()
    r.k.clock.set(at('2026-12-01', '10:00'))
    r.feed.set('601318', { bid: '50.00', ask: '50.01', last: '50.00', prev: '50.00' })
    go(r, terms(NB, '601318', 'sell', 100, '50.00')); await r.desk.tick()
    expect(r.desk.cash(r.k.userId, 'CNH').unsettled).toBeGreaterThan(0n)
    r.k.clock.set(at('2026-12-02', '10:00'))
    r.k.db.run('UPDATE pv_fills SET cash_done = 1 WHERE cash_done = 0 AND cash_at IS NOT NULL AND cash_at <= ?', r.k.clock.now()) // what PaperSecuritiesDesk.tick does to every venue's rows
    await r.desk.tick(); await r.desk.tick()
    expect(r.desk.cash(r.k.userId, 'CNH').unsettled).toBe(0n)
    expect(r.k.db.get(`SELECT count(*) n FROM entries WHERE LOWER(ref) LIKE LOWER('cnhk:cash:%')`)).toMatchObject({ n: 1 })
    expect(r.desk.reconcile(r.k.userId).state).toBe('reconciled')
  })
})

describe('Hong Kong: a buy and a sale of one lot, same day, stamp duty rounded up; the ETF is exempt; the RMB counter is paid in CNH', () => {
  it('buys one lot of 700 at 479.80 and sells it the same day at 481.00', async () => {
    const r = rig('2026-11-30', '10:00', { line: 3_000_000, personalLoanEmi: 0, homeLoanEmi: 0 }) // R17 (P8): no instalment figures. The second floor check counts the example household's ₹1,20,000 of instalments due after the next 30 days, and after converting rupees into Hong Kong dollars no floor, not even zero, leaves room for one lot of 700 (about ₹4.6 lakh counted). This test is about the desk, not the loans
    change(r.k, 'HKD', '55000.00')
    r.feed.set('700', { bid: '479.60', ask: '479.80', last: '479.80', prev: '480.00' })
    const b = go(r, terms(HK, '700', 'buy', 100, '479.80'))
    await r.desk.tick()
    const f = r.desk.get(b.order.clientRef)!
    // gross 47,980.00; stamp 47.98 up to 48.00; SFC 1.30; AFRC 0.07; exchange 2.71; commission 47.98 -> 100.06
    expect([f.fills[0]!.amount, f.fills[0]!.tax, f.fills[0]!.fee]).toEqual([4_798_000n, 4_800n, 5_206n])
    expect(f.fills[0]!.price).toBe('479.8000')
    // T+0: the shares can be sold at once (Hong Kong), while their securities settle T+2
    r.feed.set('700', { bid: '481.00', ask: '481.20', last: '481.00', prev: '480.00' })
    const s = go(r, terms(HK, '700', 'sell', 100, '481.00'))
    await r.desk.tick()
    const sold = r.desk.get(s.order.clientRef)!
    // gross 48,100.00: stamp 49.00 (48.10 up); SFC 1.30; AFRC 0.07; exchange 2.72; commission 48.10 -> 101.19. Cash on T+2 = Wed 2 Dec.
    expect([sold.fills[0]!.amount, sold.fills[0]!.tax, sold.fills[0]!.fee]).toEqual([4_810_000n, 4_900n, 5_219n])
    expect(sold.fills[0]!.cashAt).toBe(at('2026-12-02', '09:00'))
    expect(r.desk.cash(r.k.userId, 'HKD').unsettled).toBe(4_810_000n - 4_900n - 5_219n)
    r.k.clock.set(at('2026-12-02', '10:00'))
    await r.desk.tick()
    expect(r.desk.cash(r.k.userId, 'HKD').unsettled).toBe(0n)
    expect(r.desk.reconcile(r.k.userId).state).toBe('reconciled')
  })
  it('the ETF 2800 pays no stamp duty; 80016 settles in CNH while 16 settles in HKD', async () => {
    const r = rig()
    change(r.k, 'HKD', '15000.00'); change(r.k, 'CNH', '8000.00')
    r.feed.set('2800', { bid: '25.00', ask: '25.02', last: '25.02', prev: '25.00' })
    const e = go(r, terms(HK, '2800', 'buy', 500, '25.02'))
    await r.desk.tick()
    const f = r.desk.get(e.order.clientRef)!
    // gross 12,510.00: no stamp duty; SFC 0.34; AFRC 0.02; exchange 0.71; commission 12.51 -> 13.58
    expect([f.fills[0]!.amount, f.fills[0]!.tax, f.fills[0]!.fee]).toEqual([1_251_000n, 0n, 1_358n])
    // the same ETF sold at the bid 24.98 = 12,490.00: SFC 0.34, AFRC 0.02, exchange 0.71, commission 12.49 -> 13.56, no stamp duty; net 12,476.44
    r.feed.set('2800', { bid: '24.98', ask: '25.00', last: '25.00', prev: '25.00' })
    const es = go(r, terms(HK, '2800', 'sell', 500, '24.98')); await r.desk.tick()
    const sold = r.desk.get(es.order.clientRef)!
    expect([sold.fills[0]!.amount, sold.fills[0]!.tax, sold.fills[0]!.fee]).toEqual([1_249_000n, 0n, 1_356n])
    expect(es.sheet.lines.find((l) => l.label === 'Reaches your balance')!.value).toBe('HKD 12,476.44')
    r.feed.set('80016', { bid: '9.99', ask: '10.00', last: '10.00', prev: '10.00' })
    const cn = go(r, terms(HK, '80016', 'buy', 500, '10.00'))
    expect(cn.sheet.terms!.currency).toBe('CNH')
    await r.desk.tick()
    expect(bank(r, 'CNH')).toBeLessThan(800_000n) // paid from CNH
    expect(L('16').currency).toBe('HKD')
    expect(listingById(L('80016').id)!.securityId).toBe(L('16').securityId)
  })
})

describe('the five named refusals, each by one deciding condition, with the books still balanced', () => {
  it('attempted early resale: a lot bought today (t-plus-1); a Hong Kong lot is free to sell at once', async () => {
    const r = rig()
    change(r.k, 'CNH', '10000.00')
    r.feed.set('601318', { bid: '49.99', ask: '50.00', prev: '50.00' })
    go(r, terms(NB, '601318', 'buy', 100, '50.00')); await r.desk.tick()
    expect(code(r, terms(NB, '601318', 'sell', 100, '50.00'))).toBe('t-plus-1')
    expect(() => r.desk.place(r.k.userId, 'apr_none')).toThrowError(/not found/)
    expect(r.desk.reconcile(r.k.userId).state).toBe('reconciled')
  })
  it('a stale quote: the sheet is not approvable, and a resting order does not fill on it', async () => {
    const r = rig()
    change(r.k, 'CNH', '10000.00')
    r.feed.set('601318', { bid: '49.99', ask: '50.00', prev: '50.00' }, 16_000) // 16 s old
    const s = r.desk.prepare(r.k.userId, terms(NB, '601318', 'buy', 100, '50.00'))
    expect(s.refusal?.code).toBe('stale-price')
    expect(s.approval).toBeNull()
    expect(s.lines.find((l) => l.label === 'Price status')!.value).toBe('Stale')
    r.feed.set('601318', { bid: '49.99', ask: '50.00', prev: '50.00' }, 14_000)
    expect(r.desk.prepare(r.k.userId, terms(NB, '601318', 'buy', 100, '50.00'), false).refusal).toBeNull()
  })
  it('unavailable FX: with no CNH rate recorded the conversion is refused, so the order cannot be funded or sized', async () => {
    const r = rig()
    change(r.k, 'CNH', '10000.00')
    r.feed.set('601318', { bid: '49.99', ask: '50.00', prev: '50.00' })
    restore.push(useRecordedReferences({ CNH: noneRecorded('CNH') }))
    expect(() => prepareConversion(r.k.ctx, r.k.userId, { sell: 'INR', buy: 'CNH', amount: '1000.00', fixed: 'buy' })).toThrowError(/No reference rate for CNH/)
    const s = r.desk.prepare(r.k.userId, terms(NB, '601318', 'buy', 100, '50.00'))
    expect(s.refusal?.code).toBe('no-fx')
    expect(s.refusal?.text).toMatch(/No reference rate for CNH/)
    // a sale is never held up by the rate
    expect(bank(r, 'CNH')).toBe(1_000_000n)
  })
  it('an ineligible order, three kinds, and the household route', () => {
    const r = rig()
    change(r.k, 'CNH', '10000.00')
    r.feed.set('200725', { bid: '0.99', ask: '1.00', prev: '1.00' }); r.feed.set('000010', { bid: '4.99', ask: '5.00', prev: '5.00' })
    r.feed.set('688981', { bid: '89.99', ask: '90.00', prev: '90.00' }); r.feed.set('300750', { bid: '199.99', ask: '200.00', prev: '200.00' }); r.feed.set('600519', { bid: '1499.99', ask: '1500.00', prev: '1500.00' })
    expect(code(r, terms(NZ, '200725', 'buy', 100, '1.00'))).toBe('not-eligible')
    expect(code(r, terms(NZ, '000010', 'buy', 100, '5.00'))).toBe('sell-only')
    expect(code(r, terms(NB, '688981', 'buy', 200, '90.00'))).toBe('institutional-professional-only')
    expect(code(r, terms(NZ, '300750', 'buy', 100, '200.00'))).toBe('institutional-professional-only')
    expect(code(r, terms('cn-domestic', '600519', 'buy', 100, '1500.00'))).toBe('route-not-allowed')
    expect(r.desk.prepare(r.k.userId, terms(NB, '688981', 'buy', 200, '90.00')).refusal!.text).toContain('2026-11-27')
    // the refusals leave nothing behind
    expect(r.k.db.get('SELECT count(*) n FROM pv_orders')).toMatchObject({ n: 0 })
    expect(bank(r, 'CNH')).toBe(1_000_000n)
  })
  it('a sell-only code can be sold from a holding the paper desk\'s fixture path creates, and cannot be bought', async () => {
    const r = rig()
    change(r.k, 'CNH', '10000.00')
    r.feed.set('000010', { bid: '4.99', ask: '5.00', prev: '5.00' })
    fixtureHolding(r, '000010', 200n, '2026-11-25')
    const s = go(r, terms(NZ, '000010', 'sell', 200, '4.99'))
    await r.desk.tick()
    expect(r.desk.get(s.order.clientRef)!.state).toBe('filled')
    expect(code(r, terms(NZ, '000010', 'buy', 100, '5.00'))).toBe('sell-only')
  })
  it('refuses an order dated into 2027 and one in the lunch break, with the reason', () => {
    const r = rig('2027-01-04', '10:00')
    r.feed.set('601318', { bid: '49.99', ask: '50.00', prev: '50.00' })
    expect(code(r, terms(NB, '601318', 'buy', 100, '50.00'))).toBe('calendar-ends')
    const lunch = rig('2026-11-30', '12:00')
    lunch.feed.set('601318', { bid: '49.99', ask: '50.00', prev: '50.00' })
    expect(code(lunch, terms(NB, '601318', 'buy', 100, '50.00'))).toBe('market-closed')
  })
})

const fixtureHolding = (r: Rig, codeStr: string, qty: bigint, date: string): void => r.desk.fixtureOpen(r.k.userId, L(codeStr), qty, date)

describe('a resting order fills only when every condition still holds at the fill', () => {
  /**
   * Each case: place an order that rests (its limit is below the ask), move the price so it could fill, change exactly one thing, tick and see
   * that it did not fill and why, undo that one thing, tick and see it fill. A fill on a stale check fails the first tick.
   */
  interface Case { name: string; code: string; route?: typeof NB | typeof HK; listing?: string; qty?: number; limit?: string; marketable: boolean; change: (r: Rig) => void; undo: (r: Rig) => void }
  const nbRest = (r: Rig): void => r.feed.set('601318', { bid: '49.99', ask: '50.00', prev: '50.00' })
  const nbFill = (r: Rig): void => r.feed.set('601318', { bid: '48.90', ask: '49.00', last: '49.00', prev: '50.00' })
  const hkRest = (r: Rig): void => r.feed.set('2800', { bid: '25.00', ask: '25.02', last: '25.02', prev: '25.00' })
  const hkFill = (r: Rig): void => r.feed.set('2800', { bid: '23.90', ask: '24.00', last: '24.00', prev: '25.00' })
  const cases: Case[] = [
    { name: 'the price is held for checking', code: 'price-held', marketable: true, change: (r) => r.feed.hold('601318'), undo: (r) => r.feed.release('601318') },
    { name: 'the price goes stale', code: 'stale-price', marketable: true, change: (r) => r.feed.set('601318', { bid: '48.90', ask: '49.00', last: '49.00', prev: '50.00' }, 20_000), undo: nbFill },
    { name: 'the price becomes unavailable', code: 'no-price', marketable: true, change: (r) => r.feed.drop('601318'), undo: nbFill },
    { name: 'the price leaves the daily limit', code: 'price-limit', marketable: true, change: (r) => r.feed.set('601318', { bid: '55.99', ask: '56.00', last: '56.00', prev: '50.00' }), undo: nbFill },
    { name: 'the limit price is not reached', code: 'price-limit', marketable: false, change: () => undefined, undo: nbFill },
    { name: 'the eligibility on the list moves to sell-only', code: 'sell-only', marketable: true, change: (r) => r.desk.applyConnectList('2026-11-30', { '601318': 'sell-only' }), undo: (r) => r.desk.applyConnectList('2026-11-30', { '601318': 'buy-and-sell' }) },
    { name: 'the day\'s quota is used up', code: 'quota-exhausted', marketable: true, change: (r) => r.desk.setOtherQuotaUse('shanghai', '2026-11-30', QUOTA_MINOR - 1_000n), undo: (r) => r.desk.setOtherQuotaUse('shanghai', '2026-11-30', 0n) },
    { name: 'the approval is revoked', code: 'approval-lapsed', marketable: true, change: (r) => { r.k.db.run('UPDATE approvals SET cancelled_at = ? WHERE purpose = ?', r.k.clock.now(), 'cnhk-order') }, undo: (r) => { r.k.db.run('UPDATE approvals SET cancelled_at = NULL WHERE purpose = ?', 'cnhk-order') } },
    { name: 'the household is paused', code: 'household-paused', marketable: true, change: (r) => { r.k.db.run('UPDATE users SET stop_at = ?', r.k.clock.now()) }, undo: (r) => { r.k.db.run('UPDATE users SET stop_at = NULL') } },
    { name: 'the reference rate is removed', code: 'no-fx', marketable: true, change: () => { restore.push(useRecordedReferences({ CNH: noneRecorded('CNH') })) }, undo: () => { restore.pop()!() } },
    { name: 'the settled money set aside is gone', code: 'insufficient-buying-power', marketable: true, change: (r) => { r.k.db.run(`UPDATE holds SET released_at = ? WHERE LOWER(ref) LIKE LOWER('cnhk:%')`, r.k.clock.now()); convertAway(r) }, undo: (r) => { change(r.k, 'CNH', '10000.00') } },
    { name: 'the household\'s floor now sits above its worst case', code: 'floor', route: HK, listing: '2800', limit: '24.00', qty: 500, marketable: true, change: (r) => { r.k.db.run(`UPDATE users SET profile_json = json_set(COALESCE(profile_json, '{}'), '$.line', 90000000000)`) }, undo: (r) => { r.k.db.run(`UPDATE users SET profile_json = json_set(COALESCE(profile_json, '{}'), '$.line', 3000000)`) } },
  ]
  function convertAway(r: Rig): void {
    const left = bank(r, 'CNH') - 100n
    const q = prepareConversion(r.k.ctx, r.k.userId, { sell: 'CNH', buy: 'INR', amount: `${left / 100n}.${String(left % 100n).padStart(2, '0')}`, fixed: 'sell' })
    approveWithPasskey(r.k.db, r.k.userId, q.approvalId, r.k.clock.now()); convertApproved(r.k.ctx, r.k.userId, q.approvalId)
  }
  it.each(cases)('$name: it stays resting with the reason $code, and fills when it is undone', async (c) => {
    const r = rig()
    change(r.k, 'CNH', '10000.00'); change(r.k, 'HKD', '15000.00')
    const hk = c.route === HK
    ;(hk ? hkRest : nbRest)(r)
    const placed = go(r, hk ? terms(HK, '2800', 'buy', c.qty!, c.limit!) : terms(NB, '601318', 'buy', 100, c.limit ?? '49.00'))
    if (c.marketable) (hk ? hkFill : nbFill)(r)
    c.change(r)
    await r.desk.tick()
    const waiting = r.desk.get(placed.order.clientRef)!
    expect(waiting.filledQty, `${c.name}: it must not fill`).toBe(0n)
    expect(['new', 'accepted']).toContain(waiting.state)
    expect(waiting.meta.lastCode).toBe(c.code)
    expect(String(waiting.meta.lastNote).length).toBeGreaterThan(10)
    expect((r.desk.record(r.k.userId, placed.order.clientRef) as { waitingCode: string }).waitingCode).toBe(c.code)
    c.undo(r)
    ;(hk ? hkFill : nbFill)(r)
    await r.desk.tick()
    expect(r.desk.get(placed.order.clientRef)!.filledQty, `${c.name}: it fills once it holds again`).toBe(BigInt(hk ? c.qty! : 100))
  })
  it.each(cases)('$name: cancelled while it waits, the hold comes back to the minor unit in its own currency and nothing was spent', async (c) => {
    const r = rig()
    change(r.k, 'CNH', '10000.00'); change(r.k, 'HKD', '15000.00')
    const hk = c.route === HK
    ;(hk ? hkRest : nbRest)(r)
    const cur0 = hk ? 'HKD' : 'CNH', other = hk ? 'CNH' : 'HKD'
    const before = { own: bank(r, cur0), other: bank(r, other) }
    const placed = go(r, hk ? terms(HK, '2800', 'buy', c.qty!, c.limit!) : terms(NB, '601318', 'buy', 100, c.limit ?? '49.00'))
    expect(heldAmount(r.k.db, r.k.userId, `bank:${cur0}`)).toBeGreaterThan(0n)
    expect(heldAmount(r.k.db, r.k.userId, `bank:${other}`)).toBe(0n) // the other currency is untouched
    if (c.marketable) (hk ? hkFill : nbFill)(r)
    c.change(r)
    await r.desk.tick()
    expect(r.desk.get(placed.order.clientRef)!.filledQty).toBe(0n)
    if (c.code === 'insufficient-buying-power') return // its set-aside was removed and the money converted away on purpose: nothing left to compare
    r.desk.cancelOrder(r.k.userId, placed.order.clientRef)
    await r.desk.tick()
    expect(r.desk.get(placed.order.clientRef)!.state).toBe('cancelled')
    expect(heldAmount(r.k.db, r.k.userId, `bank:${cur0}`)).toBe(0n)
    expect(bank(r, cur0)).toBe(before.own)
    expect(bank(r, other)).toBe(before.other)
    expect(r.desk.cash(r.k.userId, cur0 as 'CNH' | 'HKD').buyingPower).toBe(before.own)
    expect(verifyLedger(r.k.db, r.k.userId)).toEqual([])
  })
  it('a session that does not match orders does not fill: an auction and the lunch break hold the order until continuous trading', async () => {
    const r = rig('2026-11-30', '09:17')
    change(r.k, 'CNH', '10000.00')
    r.feed.set('601318', { bid: '49.99', ask: '50.00', prev: '50.00' })
    const { order } = go(r, terms(NB, '601318', 'buy', 100, '50.00'))
    await r.desk.tick()
    expect(r.desk.get(order.clientRef)!.filledQty).toBe(0n)
    expect(r.desk.get(order.clientRef)!.meta.lastCode).toBe('market-closed')
    r.k.clock.set(at('2026-11-30', '11:45')) // lunch break
    await r.desk.tick()
    expect(r.desk.get(order.clientRef)!.filledQty).toBe(0n)
    r.k.clock.set(at('2026-11-30', '13:30'))
    await r.desk.tick()
    expect(r.desk.get(order.clientRef)!.filledQty).toBe(100n)
  })
  it('the T+1 resale rule is read again at the fill', async () => {
    const r = rig('2026-12-01', '10:00')
    change(r.k, 'CNH', '10000.00')
    r.feed.set('601318', { bid: '50.99', ask: '51.00', prev: '51.00' })
    fixtureHolding(r, '601318', 100n, '2026-11-30')
    const { order } = go(r, terms(NB, '601318', 'sell', 100, '52.00'))
    r.k.db.run(`UPDATE pv_fills SET effective_date = '2026-12-01' WHERE id = 'pvf_fix_601318_2026-11-30'`) // the lot's date is corrected to today
    r.feed.set('601318', { bid: '52.00', ask: '52.01', last: '52.00', prev: '51.00' })
    await r.desk.tick()
    expect(r.desk.get(order.clientRef)!.filledQty).toBe(0n)
    expect(r.desk.get(order.clientRef)!.meta.lastCode).toBe('t-plus-1')
    r.k.db.run(`UPDATE pv_fills SET effective_date = '2026-11-30' WHERE id = 'pvf_fix_601318_2026-11-30'`)
    r.feed.set('601318', { bid: '52.00', ask: '52.01', last: '52.00', prev: '51.00' })
    await r.desk.tick()
    expect(r.desk.get(order.clientRef)!.filledQty).toBe(100n)
  })
})

describe('cancellation, expiry, replay and restart', () => {
  it('cancels an order, and refuses a cancellation in the 09:20-09:25 and 14:57-15:00 windows', async () => {
    const r = rig('2026-11-30', '09:17')
    change(r.k, 'CNH', '20000.00')
    r.feed.set('601318', { bid: '49.99', ask: '50.00', prev: '50.00' })
    const a = go(r, terms(NB, '601318', 'buy', 100, '50.00'))
    const b = go(r, terms(NB, '601318', 'buy', 100, '49.90'))
    r.desk.cancelOrder(r.k.userId, a.order.clientRef)
    expect(r.desk.get(a.order.clientRef)!.state).toBe('cancelled')
    expect(heldAmount(r.k.db, r.k.userId, 'bank:CNH')).toBeGreaterThan(0n) // b's still stands
    r.k.clock.set(at('2026-11-30', '09:22'))
    expect(() => r.desk.cancelOrder(r.k.userId, b.order.clientRef)).toThrowError(/cancellation is not taken now/)
    expect(r.desk.get(b.order.clientRef)!.state).toBe('new')
    r.k.clock.set(at('2026-11-30', '14:58'))
    expect(() => r.desk.cancelOrder(r.k.userId, b.order.clientRef)).toThrowError(/Closing call auction/)
    r.k.clock.set(at('2026-11-30', '14:56'))
    r.desk.cancelOrder(r.k.userId, b.order.clientRef)
    expect(heldAmount(r.k.db, r.k.userId, 'bank:CNH')).toBe(0n)
    expect(r.desk.cash(r.k.userId, 'CNH').buyingPower).toBe(2_000_000n)
  })
  it('a day order expires at the close and frees what was set aside', async () => {
    const r = rig()
    change(r.k, 'CNH', '10000.00')
    r.feed.set('601318', { bid: '49.99', ask: '50.00', prev: '50.00' })
    const { order } = go(r, terms(NB, '601318', 'buy', 100, '49.00'))
    r.k.clock.set(at('2026-11-30', '15:00'))
    await r.desk.tick()
    const o = r.desk.get(order.clientRef)!
    expect(o.state).toBe('expired')
    expect(heldAmount(r.k.db, r.k.userId, 'bank:CNH')).toBe(0n)
    expect(r.desk.cash(r.k.userId, 'CNH').buyingPower).toBe(1_000_000n)
  })
  it('replaying the same approval, or a concurrent duplicate, gives one order, one hold and one booking', async () => {
    const r = rig()
    change(r.k, 'CNH', '10000.00')
    r.feed.set('601318', { bid: '49.99', ask: '50.00', prev: '50.00' })
    const s = r.desk.prepare(r.k.userId, terms(NB, '601318', 'buy', 100, '50.00'))
    confirm(r.k, s.approval!)
    const [a, b] = await Promise.all([Promise.resolve().then(() => r.desk.place(r.k.userId, s.approval!.id)), Promise.resolve().then(() => r.desk.place(r.k.userId, s.approval!.id))])
    expect(a.id).toBe(b.id)
    expect(r.k.db.get('SELECT count(*) n FROM pv_orders')).toMatchObject({ n: 1 })
    expect(r.k.db.get(`SELECT count(*) n FROM holds WHERE LOWER(ref) LIKE LOWER('cnhk:%')`)).toMatchObject({ n: 1 })
    await r.desk.tick(); await r.desk.tick()
    expect(r.k.db.get(`SELECT count(*) n FROM entries WHERE LOWER(ref) LIKE LOWER('cnhk:fill:%')`)).toMatchObject({ n: 1 })
    expect(() => r.desk.place('usr_other', s.approval!.id)).toThrowError()
    expect(r.desk.reconcile(r.k.userId).state).toBe('reconciled')
  })
  it('a stop between the fill and its booking: one consistent outcome after the restart', async () => {
    const r = rig()
    change(r.k, 'CNH', '10000.00')
    r.feed.set('601318', { bid: '49.99', ask: '50.00', prev: '50.00' })
    const { order } = go(r, terms(NB, '601318', 'buy', 100, '50.00'))
    r.desk.crashBetweenFillAndBooking = true
    await expect(r.desk.tick()).rejects.toThrowError(/stopped between/)
    expect(r.desk.get(order.clientRef)!.fills).toHaveLength(1)
    expect(balance(r.k.db, r.k.userId, 'pos:xcn:601318')).toBe(0n) // the venue filled, the books did not move
    expect(r.desk.reconcile(r.k.userId).state).toBe('break')
    const restarted = new CnhkDesk(r.k.db, r.k.clock, r.k.market, r.feed)
    await restarted.tick(); await restarted.tick()
    expect(balance(r.k.db, r.k.userId, 'pos:xcn:601318')).toBe(100n)
    expect(bank(r, 'CNH')).toBe(1_000_000n - 500_542n)
    expect(heldAmount(r.k.db, r.k.userId, 'bank:CNH')).toBe(0n)
    expect(restarted.reconcile(r.k.userId)).toEqual({ state: 'reconciled', breaks: [] })
    expect(verifyLedger(r.k.db, r.k.userId)).toEqual([])
  })
  it('the day\'s quota counts net buys only: a sale never needs quota, and a buy the remainder cannot cover is refused', () => {
    const r = rig()
    change(r.k, 'CNH', '10000.00')
    r.feed.set('601318', { bid: '49.99', ask: '50.00', prev: '50.00' })
    r.desk.setOtherQuotaUse('shanghai', '2026-11-30', QUOTA_MINOR - 1_000n)
    expect(code(r, terms(NB, '601318', 'buy', 100, '50.00'))).toBe('quota-exhausted')
    expect(r.desk.quotaLeft(NB, '2026-11-30')).toBe(1_000n)
    r.desk.setOtherQuotaUse('shanghai', '2026-11-30', QUOTA_MINOR)
    expect(r.desk.quotaLeft(NB, '2026-11-30')).toBe(0n)
    expect(r.desk.quotaLeft(NZ, '2026-11-30')).toBe(QUOTA_MINOR) // Shenzhen's quota is separate
  })
  it('the synthetic feed is labelled, registered, and inside the daily limits', () => {
    const f = new SyntheticFeed()
    const now = at('2026-11-30', '10:00')
    for (const l of LISTINGS) { const q = f.quote(l.id, now)!; expect(q.provider).toBe('synthetic-cnhk'); expect(q.bid).toBeLessThan(q.ask) }
    expect(f.quote('lst:XSHG:600519', now)!.recvTs).toBe(now)
    f.pause('lst:XSHG:600519'); expect(f.quote('lst:XSHG:600519', now)).toBeNull()
  })
})
void available

describe('approvals count only through the passkey proof (server/approval-proof.ts)', () => {
  const setup = (): { r: Rig; s: ReturnType<CnhkDesk['prepare']> } => {
    const r = rig(); change(r.k, 'CNH', '10000.00')
    r.feed.set('601318', { bid: '49.99', ask: '50.00', prev: '50.00' })
    const s = r.desk.prepare(r.k.userId, terms(NB, '601318', 'buy', 100, '49.00'))
    return { r, s }
  }
  const none = (r: Rig): void => { expect(r.k.db.get('SELECT count(*) n FROM pv_orders')).toMatchObject({ n: 0 }); expect(r.k.db.get(`SELECT count(*) n FROM holds WHERE LOWER(ref) LIKE LOWER('cnhk:%')`)).toMatchObject({ n: 0 }) }
  it('the document states the exact terms and the most the order can cost with every charge', () => {
    const { s } = setup()
    const d = JSON.parse(s.approval!.document) as { terms: { listingId: string; route: string; side: string; qty: string; limitPrice: string; currency: string; tif: string }; maxCostMinor: string; standsUntil: number; currency: string }
    expect(d.terms).toMatchObject({ listingId: 'lst:XSHG:601318', route: 'northbound-shanghai', side: 'buy', qty: '100', limitPrice: '49.00', currency: 'CNH', tif: 'day' })
    // 100 x 49.00 = 490,000; costs: handling 16.7 -> 17; CSRC 9.8 -> 10; transfer 4.9 -> 5; HKSCC 10; commission 490 -> 500 minimum = 542; plus a rounding allowance of one minor unit per whole lot, plus one = 2
    expect(d.maxCostMinor).toBe(String(490_000 + 542 + 2))
    expect(d.standsUntil).toBe(at('2026-11-30', '15:00'))
  })
  it('an approval row that says confirmed but carries no assertion places nothing', () => {
    const { r, s } = setup()
    r.k.db.run(`UPDATE approvals SET confirmed_at = ?, method = 'passkey' WHERE id = ?`, r.k.clock.now(), s.approval!.id)
    expect(() => r.desk.place(r.k.userId, s.approval!.id)).toThrowError(/not proven by a passkey/)
    none(r)
  })
  it('a document altered after signing is refused', () => {
    const { r, s } = setup()
    approveWithPasskey(r.k.db, r.k.userId, s.approval!.id, r.k.clock.now())
    r.k.db.run(`UPDATE approvals SET document = replace(document, '"qty":"100"', '"qty":"1000"') WHERE id = ?`, s.approval!.id)
    expect(() => r.desk.place(r.k.userId, s.approval!.id)).toThrowError(/not proven by a passkey/)
    none(r)
  })
  it('an approval signed for one listing cannot place another, even with the fingerprint recomputed', () => {
    const { r, s } = setup()
    approveWithPasskey(r.k.db, r.k.userId, s.approval!.id, r.k.clock.now())
    const doc = s.approval!.document.replace('lst:XSHG:601318', 'lst:XSHG:600519')
    r.k.db.run('UPDATE approvals SET document = ?, doc_hash = ? WHERE id = ?', doc, sha256hex(doc), s.approval!.id)
    expect(() => r.desk.place(r.k.userId, s.approval!.id)).toThrowError(/not proven by a passkey/)
    none(r)
  })
  it('an approval is spent once: the same approval is the same order, and cannot be spent again', async () => {
    const { r, s } = setup()
    approveWithPasskey(r.k.db, r.k.userId, s.approval!.id, r.k.clock.now())
    const a = r.desk.place(r.k.userId, s.approval!.id), b = r.desk.place(r.k.userId, s.approval!.id)
    expect(a.id).toBe(b.id)
    expect(r.k.db.get('SELECT count(*) n FROM pv_orders')).toMatchObject({ n: 1 })
    expect(() => consumeApproval(r.k.db, r.k.userId, s.approval!.id, `cnhk-order:x`, s.approval!.docHash, r.k.clock.now())).toThrowError()
    expect(r.k.db.get('SELECT consumed_at c FROM approvals WHERE id = ?', s.approval!.id)).not.toMatchObject({ c: null })
  })
  it('at the fill the proof is read again: an assertion removed, or the method changed, leaves the order resting', async () => {
    for (const tamper of [(r: Rig) => r.k.db.run(`UPDATE approval_signatures SET evidence_json = '{}'`), (r: Rig) => r.k.db.run(`UPDATE approvals SET method = 'session'`)]) {
      const { r, s } = setup()
      approveWithPasskey(r.k.db, r.k.userId, s.approval!.id, r.k.clock.now())
      const o = r.desk.place(r.k.userId, s.approval!.id)
      r.feed.set('601318', { bid: '48.90', ask: '49.00', last: '49.00', prev: '50.00' })
      tamper(r)
      await r.desk.tick()
      const w = r.desk.get(o.clientRef)!
      expect(w.filledQty).toBe(0n)
      expect(w.meta.lastCode).toBe('approval-lapsed')
      expect(String(w.meta.lastNote)).toMatch(/not proven by a passkey/)
    }
  })
  it('a fill outside the signed terms does not happen: more than the signed quantity, or terms that differ from the order', async () => {
    const { r, s } = setup()
    approveWithPasskey(r.k.db, r.k.userId, s.approval!.id, r.k.clock.now())
    const o = r.desk.place(r.k.userId, s.approval!.id)
    r.feed.set('601318', { bid: '48.90', ask: '49.00', last: '49.00', prev: '50.00' })
    r.k.db.run('UPDATE pv_orders SET qty = 200 WHERE id = ?', o.id) // the venue's record now asks for more than was signed
    await r.desk.tick()
    expect(r.desk.get(o.clientRef)!.filledQty).toBe(0n)
    expect(String(r.desk.get(o.clientRef)!.meta.lastNote)).toMatch(/beyond the quantity the owner signed/)
    r.k.db.run('UPDATE pv_orders SET qty = 100 WHERE id = ?', o.id)
    r.k.db.run(`UPDATE pv_orders SET meta_json = replace(meta_json, '"limitPrice":"49.00"', '"limitPrice":"60.00"') WHERE id = ?`, o.id)
    await r.desk.tick()
    expect(r.desk.get(o.clientRef)!.filledQty).toBe(0n)
    expect(String(r.desk.get(o.clientRef)!.meta.lastNote)).toMatch(/not what the signed terms state/)
  })
})

// ================================================================================================ R17 FIX-CNHK (SPECS-M fault 2)
describe('R17 FIX-CNHK: the floor is one rule at the sheet, at placement and at the fill, so an order the sheet approves can fill', () => {
  /** The example household after CNH 10,000 bought with rupees: worst case ₹5,08,724.82, so ₹3,88,724.82 once the ₹1,20,000 due later is counted. */
  const FLOOR_TEXT = {
    refusal: 'Counting the ₹1,20,000.00 on record that falls due after the next 30 days, your worst case (₹3,88,724.82) is below your floor (₹5,00,000.00) already, and this buy leaves it at ₹3,88,724.82: CNH counts for nothing toward it. You were not shown and did not accept buying below your floor.',
    warning: 'With the ₹1,20,000 on record that falls due after the next 30 days counted, this leaves your worst case at ₹3,88,724.82, below your floor of ₹5,00,000. You may do it yourself; QED\'s instructions may not.',
  }
  // the floor set in code and written back whole: plain SQL that both engines read alike (no json_set, server/db-ratchet-constructs.test.ts)
  const setLine = (r: Rig, line: number): void => {
    const p = r.k.db.get<{ p: string | null }>('SELECT profile_json p FROM users WHERE id = ?', r.k.userId)?.p
    r.k.db.run('UPDATE users SET profile_json = ? WHERE id = ?', JSON.stringify({ ...(JSON.parse(p ?? '{}') as object), line }), r.k.userId)
  }
  const minor = (text: string): bigint => BigInt(text.replace(/[^\d]/g, ''))
  const lineOf = (s: { lines: { label: string; value: string }[] }, label: string): string => s.lines.find((l) => l.label === label)!.value
  /** Prepare (asking for the floor knowingly or not), approve with the passkey, place, tick once: what became of it. */
  async function attempt(r: Rig, t: OrderTermsIn, acknowledgeFloor = false): Promise<{ refused: string | null; state?: string; lastCode?: unknown; belowFloor?: unknown }> {
    const s = r.desk.prepare(r.k.userId, t, true, { acknowledgeFloor })
    if (s.refusal || !s.approval) return { refused: s.refusal?.code ?? 'none' }
    confirm(r.k, s.approval)
    const o = r.desk.place(r.k.userId, s.approval.id)
    await r.desk.tick()
    const now = r.desk.get(o.clientRef)!
    return { refused: null, state: now.state, lastCode: now.meta.lastCode, belowFloor: (JSON.parse(s.approval.document) as { acknowledged: { belowFloor: unknown } }).acknowledged.belowFloor }
  }

  it('SPECS-M fault 2: a rupee household whose second floor figure is already below its floor buys CNH shares (CNH counts nothing toward the floor): refused on the sheet, where it was approved and then rested unfilled; asked for knowingly, it is signed so and fills', async () => {
    // the example household (floor ₹5,00,000; ₹1,20,000 of instalments fall due after the worst case's 30 days), then CNH 10,000 bought with rupees
    const r = rig('2026-11-30', '10:00', {})
    change(r.k, 'CNH', '10000.00')
    r.feed.set('601318', { bid: '49.99', ask: '50.01', prev: '50.00' })
    const now = r.k.clock.now()
    const w = worstCase(r.k.db, r.k.market, r.k.userId, now)
    const later = dueLater(r.k.db, r.k.userId, now).total
    expect(later).toBe(12_000_000)
    expect(w.gHat).toBeGreaterThanOrEqual(w.line)                 // the first figure is above the floor
    expect(w.gHat - later).toBeLessThan(w.line)                   // the second is below it before anything is bought
    const t = terms(NB, '601318', 'buy', 100, '50.01')
    const s = r.desk.prepare(r.k.userId, t)
    expect(s.approval).toBeNull()
    expect(s.refusal).toEqual({ code: 'floor', text: FLOOR_TEXT.refusal })
    // asked for knowingly: the sheet says it first, the signed document records it, and the order fills
    const known = r.desk.prepare(r.k.userId, t, true, { acknowledgeFloor: true })
    expect(known.refusal).toBeNull()
    expect(known.warnings[0]).toBe(FLOOR_TEXT.warning)
    // R17 FIX-CLAIMS: the warning shown is the later-dues one, so that is the acknowledgement recorded (until then: belowFloor true, which
    // waived the worst-case check too); the first figure is above the floor, so the order still fills
    expect(JSON.parse(known.approval!.document) as { acknowledged: unknown; warnings: string[] }).toMatchObject({ acknowledged: { belowFloor: false, belowFloorWithLaterDues: true }, warnings: [FLOOR_TEXT.warning] })
    confirm(r.k, known.approval!)
    const o = r.desk.place(r.k.userId, known.approval!.id)
    await r.desk.tick()
    expect(r.desk.get(o.clientRef)).toMatchObject({ state: 'filled', meta: { acknowledgedFloor: false, acknowledgedLaterDues: true } })
    expect(verifyLedger(r.k.db, r.k.userId)).toEqual([])
  })

  it('at every floor around the boundary, an order the sheet approves fills at the same clock, and one it refuses fills once asked for knowingly: a Hong Kong ETF with its limit above the ask, and a Northbound share whose CNH counts nothing', async () => {
    const cases = [
      { cur: 'HKD' as const, t: terms(HK, '2800', 'buy', 500, '25.10'), set: (f: FakeFeed) => f.set('2800', { bid: '25.00', ask: '25.02', last: '25.02', prev: '25.00' }) },
      { cur: 'CNH' as const, t: terms(NB, '601318', 'buy', 100, '50.05'), set: (f: FakeFeed) => f.set('601318', { bid: '49.99', ask: '50.01', prev: '50.00' }) },
    ]
    const ready = (c: typeof cases[number], line?: number): Rig => {
      const r = rig('2026-11-30', '10:00', { personalLoanEmi: 0, homeLoanEmi: 0 })  // nothing falls due later: the first floor figure alone
      change(r.k, c.cur, c.cur === 'HKD' ? '15000.00' : '10000.00'); c.set(r.feed)
      if (line !== undefined) setLine(r, line)
      return r
    }
    for (const c of cases) {
      // the figures at this clock: what the old sheet counted (the cost at the ask) and what the fill counts (the money set aside)
      const p = ready(c)
      const now = p.k.clock.now()
      const gHat = worstCase(p.k.db, p.k.market, p.k.userId, now).gHat
      const sheet = p.desk.prepare(p.k.userId, c.t, false)
      const counted = (amount: bigint): number => Number(countedValue(referenceRates(p.k.market, now), c.cur, amount, now, 'INR').counted)
      const atAsk = counted(minor(lineOf(sheet, 'Leaves your balance'))), setAside = counted(minor(lineOf(sheet, 'Set aside for this order')))
      expect(setAside).toBeGreaterThanOrEqual(atAsk)
      if (c.cur === 'CNH') expect(setAside).toBe(0)                          // a synthetic rate: CNH counts nothing toward the floor
      else expect(setAside - atAsk).toBeGreaterThan(30_000)                   // HKD 40 and more of difference, counted in paise
      const fillsUpTo = gHat - setAside, oldSheetUpTo = gHat - atAsk
      for (const line of [...new Set([fillsUpTo - 1, fillsUpTo, fillsUpTo + 1, Math.floor((fillsUpTo + oldSheetUpTo) / 2), oldSheetUpTo, oldSheetUpTo + 1])]) {
        const plain = await attempt(ready(c, line), c.t)
        if (line <= fillsUpTo) expect(plain, `${c.cur} at a floor of ${line}: approved and filled`).toMatchObject({ refused: null, state: 'filled', belowFloor: false })
        else {
          expect(plain, `${c.cur} at a floor of ${line}: refused on the sheet, never approved to rest unfilled`).toEqual({ refused: 'floor' })
          expect(await attempt(ready(c, line), c.t, true), `${c.cur} at a floor of ${line}, knowingly`).toMatchObject({ refused: null, state: 'filled', belowFloor: true })
        }
      }
    }
  })
})
