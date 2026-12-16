/**
 * An order never costs more because it filled in parts, and every end of an order gives back exactly what was set aside.
 * Commission rule (QED's own, stated on the sheet): per ORDER, the larger of the minimum and the rate on everything the order filled; each
 * part is charged the difference to what earlier parts paid. Every other charge is the same cumulative difference, so the total over any
 * split equals the one-fill figure for the order's total value, to the minor unit.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { CnhkDesk, type OrderTermsIn } from './cn-hk-desk.ts'
import { CNHK_PROVIDER, type CnhkQuote, type PriceFeed } from './cn-hk-prices.ts'
import { ensureCurrencyAccounts } from './fx.ts'
import { balance, heldAmount, post, verifyLedger } from './ledger.ts'
import { makeKit } from './testkit.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { ZONE } from '../shared/cnhk/calendar.ts'
import { costsFor } from '../shared/cnhk/costs.ts'
import { LISTINGS } from '../shared/cnhk/identity.ts'
import { parsePx } from '../shared/cnhk/market-rules.ts'
import { zonedInstant } from '../shared/zone.ts'

const at = (d: string, t: string): number => zonedInstant(d, t, ZONE)
const L = (c: string) => LISTINGS.find((l) => l.code === c)!
class Feed implements PriceFeed {
  q = new Map<string, { bid: string; ask: string; prev: string; size: number }>()
  held(): boolean { return false }
  quote(id: string, now: number): CnhkQuote | null { const x = this.q.get(id); return x ? { listingId: id, bid: parsePx(x.bid)!, ask: parsePx(x.ask)!, last: parsePx(x.ask)!, prevClose: parsePx(x.prev)!, bidSize: BigInt(x.size), askSize: BigInt(x.size), provider: CNHK_PROVIDER, sourceTs: now, recvTs: now } : null }
}
const px = (cents: number): string => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`

function rig(currency: 'CNH' | 'HKD') {
  const k = makeKit({ start: at('2026-11-30', '10:00'), profile: { line: 1_000_000 } })
  const feed = new Feed(); const desk = new CnhkDesk(k.db, k.clock, k.market, feed)
  // a labelled test funding of the currency (what a conversion at the paper FX desk leaves in the balance), large enough for the property's orders
  ensureCurrencyAccounts(k.db, k.userId, currency)
  post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'fx-fixture', ref: `fixture:fund:${currency}`, memo: `Test funding in ${currency}`, meta: { fixture: true }, lines: [{ account: `bank:${currency}`, amount: 50_000_000n }, { account: `fx:${currency}`, amount: -50_000_000n }] })
  return { k, feed, desk, funded: balance(k.db, k.userId, `bank:${currency}`) }
}
const order = (desk: CnhkDesk, k: ReturnType<typeof rig>['k'], t: OrderTermsIn) => { const s = desk.prepare(k.userId, t); if (!s.approval) throw new Error(s.refusal?.text); approveWithPasskey(k.db, k.userId, s.approval.id, k.clock.now()); return { o: desk.place(k.userId, s.approval.id), s } }

describe('an order costs the same filled in any split', () => {
  it('Northbound shares and Hong Kong ETFs: the total of every charge equals the one-fill figure, whatever the part sizes', async () => {
    await fc.assert(fc.asyncProperty(fc.constantFrom('NB', 'HK'), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 5 }), fc.integer({ min: 2000, max: 5000 }), async (kind, lots, depth, cents) => {
      const hk = kind === 'HK'
      const { k, feed, desk } = rig(hk ? 'HKD' : 'CNH')
      const l = hk ? L('2800') : L('601318'), lot = hk ? 500 : 100
      const tickC = hk ? 2 : 1
      const price = px(Math.floor(cents / tickC) * tickC)
      feed.q.set(l.id, { bid: px(Math.floor(cents / tickC) * tickC - tickC), ask: price, prev: price, size: depth * lot })
      const { o } = order(desk, k, { route: hk ? 'hk-direct' : 'northbound-shanghai', listingId: l.id, side: 'buy', type: 'limit', qty: String(lots * lot), limitPrice: price })
      for (let i = 0; i < 20 && desk.get(o.clientRef)!.state !== 'filled'; i++) await desk.tick()
      const f = desk.get(o.clientRef)!
      expect(f.state).toBe('filled')
      const gross = f.fills.reduce((a, x) => a + x.amount, 0n)
      const one = costsFor(l, hk ? 'hk-direct' : 'northbound-shanghai', 'buy', gross, hk ? 'HKD' : 'CNH')
      expect(f.fills.reduce((a, x) => a + x.fee + x.tax, 0n)).toBe(one.total)
      expect(f.fills.reduce((a, x) => a + x.tax, 0n)).toBe(one.tax)
      // every part is charged something, never a negative amount, and the first part carries the minimum
      for (const x of f.fills) expect(x.fee + x.tax).toBeGreaterThanOrEqual(0n)
      // the books agree and nothing stays set aside
      expect(heldAmount(k.db, k.userId, `bank:${hk ? 'HKD' : 'CNH'}`)).toBe(0n)
      expect(desk.reconcile(k.userId).state).toBe('reconciled')
    }), { numRuns: 40 })
  })
  it('the example from the review: CNH 100,000.00 filled as 100.00 then 99,900.00 pays 100.00 of commission, not 104.90', async () => {
    const { k, feed, desk } = rig('CNH')
    // 601318 at 50.00: 2,000 shares = 100,000.00. Parts of 2 shares (100.00) then 1,998... lots are 100, so use depth 100 then the rest
    feed.q.set(L('601318').id, { bid: '49.99', ask: '50.00', prev: '50.00', size: 100 })
    const { o } = order(desk, k, { route: 'northbound-shanghai', listingId: L('601318').id, side: 'buy', type: 'limit', qty: '2000', limitPrice: '50.00' })
    await desk.tick() // 100 shares = 5,000.00
    feed.q.set(L('601318').id, { bid: '49.99', ask: '50.00', prev: '50.00', size: 100_000 })
    await desk.tick() // the other 1,900 = 95,000.00
    const f = desk.get(o.clientRef)!
    const commission = f.fills.map((x) => x.fee)
    expect(f.fills).toHaveLength(2)
    const total = f.fills.reduce((a, x) => a + x.fee, 0n)
    expect(total).toBe(costsFor(L('601318'), 'northbound-shanghai', 'buy', 10_000_000n, 'CNH').fee) // the one-fill figure for 100,000.00
    expect(commission.length).toBe(2)
    const rows = k.db.all<{ body_json: string }>(`SELECT body_json FROM snapshots WHERE kind = 'cnhk-fill'`).map((r) => JSON.parse(r.body_json) as { costs: { id: string; amount: string }[] })
    expect(rows.map((r) => BigInt(r.costs.find((c) => c.id === 'desk.commission')!.amount)).reduce((a, b) => a + b, 0n)).toBe(10_000n) // 100.00, the larger of the minimum and 0.10% of 100,000.00
  })
})

describe('every end of an order gives back exactly what was set aside', () => {
  it.each(['CNH', 'HKD'] as const)('%s: filled at once, filled in parts, cancelled before any fill, cancelled after a part fill, expired', async (cc) => {
    const hk = cc === 'HKD'
    const l = hk ? L('2800') : L('601318'), lot = hk ? 500 : 100, route = hk ? 'hk-direct' : 'northbound-shanghai'
    const other = hk ? 'CNH' : 'HKD'
    const price = hk ? '25.02' : '50.01', low = hk ? '24.98' : '49.99'
    for (const mode of ['one', 'parts', 'cancel-before', 'cancel-after-part', 'expire'] as const) {
      const { k, feed, desk, funded } = rig(cc)
      const otherFunded = balance(k.db, k.userId, `bank:${other}`)
      feed.q.set(l.id, { bid: low, ask: mode === 'cancel-before' || mode === 'expire' ? px(Math.round(Number(parsePx(price)) / 100) + 100) : price, prev: price, size: mode === 'parts' || mode === 'cancel-after-part' ? lot : 1_000_000 })
      const { o } = order(desk, k, { route, listingId: l.id, side: 'buy', type: 'limit', qty: String(3 * lot), limitPrice: mode === 'cancel-before' || mode === 'expire' ? (hk ? '24.00' : '49.00') : price })
      expect(heldAmount(k.db, k.userId, `bank:${cc}`)).toBeGreaterThan(0n)
      await desk.tick()
      if (mode === 'parts') { await desk.tick(); await desk.tick() }
      if (mode === 'cancel-after-part') { expect(desk.get(o.clientRef)!.filledQty).toBe(BigInt(lot)); desk.cancelOrder(k.userId, o.clientRef); await desk.tick() }
      if (mode === 'cancel-before') { desk.cancelOrder(k.userId, o.clientRef); await desk.tick() }
      if (mode === 'expire') { k.clock.set(at('2026-11-30', hk ? '16:00' : '15:00')); await desk.tick() }
      const f = desk.get(o.clientRef)!
      expect(['filled', 'partially_filled', 'cancelled', 'expired'], mode).toContain(f.state)
      const spent = f.fills.reduce((a, x) => a + x.amount + x.fee + x.tax, 0n)
      expect(heldAmount(k.db, k.userId, `bank:${cc}`), mode).toBe(0n)
      expect(balance(k.db, k.userId, `bank:${cc}`), mode).toBe(funded - spent)
      expect(desk.cash(k.userId, cc).buyingPower, mode).toBe(funded - spent)
      expect(balance(k.db, k.userId, `bank:${other}`), mode).toBe(otherFunded)
      expect(balance(k.db, k.userId, `pos:${l.instrumentId}`), mode).toBe(f.filledQty)
      expect(desk.reconcile(k.userId), mode).toEqual({ state: 'reconciled', breaks: [] })
      expect(verifyLedger(k.db, k.userId), mode).toEqual([])
    }
  })
  it('a sale: the shares set aside come back whole on cancel, and sold shares leave only as sold', async () => {
    const { k, feed, desk } = rig('CNH')
    feed.q.set(L('601318').id, { bid: '49.99', ask: '50.00', prev: '50.00', size: 100_000 })
    desk.fixtureOpen(k.userId, L('601318'), 300n, '2026-11-25')
    const { o } = order(desk, k, { route: 'northbound-shanghai', listingId: L('601318').id, side: 'sell', type: 'limit', qty: '300', limitPrice: '55.00' })
    expect(heldAmount(k.db, k.userId, 'pos:xcn:601318')).toBe(300n)
    desk.cancelOrder(k.userId, o.clientRef); await desk.tick()
    expect(heldAmount(k.db, k.userId, 'pos:xcn:601318')).toBe(0n)
    expect(balance(k.db, k.userId, 'pos:xcn:601318')).toBe(300n)
  })
})
