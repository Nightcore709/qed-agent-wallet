/**
 * R15 FIN-A, the China and Hong Kong desk by test (server/cn-hk-desk.ts): the set-aside released to the minor unit under random
 * sequences in CNH and HKD, conservation, and one order worked by hand in each currency from the stated charges. Same-model-family
 * reviewer, not an external audit. The rig is the lane's own (cn-hk-desk.test.ts: a fake clock, a fake feed, the paper FX desk for
 * the money, approvals signed with the passkey). All inputs are SYNTHETIC.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { CnhkDesk, type OrderTermsIn } from './cn-hk-desk.ts'
import { CNHK_PROVIDER, type CnhkQuote, type PriceFeed } from './cn-hk-prices.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { balance, heldAmount, verifyLedger } from './ledger.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { type Kit, makeKit } from './testkit.ts'
import { LISTINGS } from '../shared/cnhk/identity.ts'
import { parsePx } from '../shared/cnhk/market-rules.ts'
import { ZONE } from '../shared/cnhk/calendar.ts'
import { zonedInstant } from '../shared/zone.ts'

const at = (date: string, t: string): number => zonedInstant(date, t, ZONE)
const L = (code: string) => LISTINGS.find((l) => l.code === code)!
class Feed implements PriceFeed {
  private readonly qs = new Map<string, CnhkQuote>()
  private readonly now: () => number
  constructor(now: () => number) { this.now = now }
  set(code: string, bid: string, ask: string, prev: string, size: number): void {
    const l = L(code)
    this.qs.set(l.id, { listingId: l.id, bid: parsePx(bid)!, ask: parsePx(ask)!, last: parsePx(ask)!, prevClose: parsePx(prev)!, bidSize: BigInt(size), askSize: BigInt(size), provider: CNHK_PROVIDER, sourceTs: this.now(), recvTs: this.now() })
  }
  held(): boolean { return false }
  quote(id: string, now: number): CnhkQuote | null { const q = this.qs.get(id); return q ? { ...q, recvTs: now, sourceTs: now } : null }
}
afterEach(() => undefined)
function rig(date: string, t: string, profile: { personalLoanEmi?: number; homeLoanEmi?: number } = {}) {
  const k = makeKit({ start: at(date, t), profile: { line: 0, spending: 0, ...profile } })
  const feed = new Feed(() => k.clock.now())
  return { k, feed, desk: new CnhkDesk(k.db, k.clock, k.market, feed) }
}
const change = (k: Kit, buy: 'CNH' | 'HKD', amount: string) => { const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy, amount, fixed: 'buy' }); approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now()); convertApproved(k.ctx, k.userId, q.approvalId) }
const terms = (route: string, code: string, side: string, qty: number, limit: string): OrderTermsIn => ({ route, listingId: L(code).id, side, type: 'limit', qty: String(qty), limitPrice: limit })
function rng(seed: number) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let x = s; x = Math.imul(x ^ (x >>> 15), x | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296 } }

describe('the set-aside is released to the minor unit and money is conserved, under random sequences (Hong Kong ETF 2800 in HKD)', () => {
  it('20 seeded sequences of place, part fill, price move, cancel and the day\'s end', async () => {
    const report: string[] = []
    let anySpent = 0, anyOrders = 0, anyEndedUnfilled = 0
    for (let seed = 1; seed <= 20; seed++) {
      const r = rand(seed)
      const { k, feed, desk } = rig('2026-11-30', '10:00') // a Monday, Hong Kong open
      change(k, 'HKD', '50000.00')
      const start = balance(k.db, k.userId, 'bank:HKD')
      const refs: string[] = []
      const px = () => { const ask = ['25.00', '25.02', '25.04', '25.06'][Math.floor(r() * 4)]!; const bid = (Number(ask) - 0.02).toFixed(2); feed.set('2800', bid, ask, '25.02', 500 * (1 + Math.floor(r() * 2))) }
      px()
      for (let step = 0; step < 12; step++) {
        const x = r()
        if (x < 0.4 && refs.length < 4) {
          const lim = ['25.02', '25.04', '25.06'][Math.floor(r() * 3)]!
          const s = desk.prepare(k.userId, terms('hk-direct', '2800', 'buy', 500 * (1 + Math.floor(r() * 2)), lim))
          if (s.approval && !s.refusal) { approveWithPasskey(k.db, k.userId, s.approval.id, k.clock.now()); refs.push(desk.place(k.userId, s.approval.id).clientRef) }
        } else if (x < 0.55 && refs.length) { try { desk.cancelOrder(k.userId, refs[Math.floor(r() * refs.length)]!) } catch { /* already ended */ } }
        else px()
        k.clock.advance(30_000); await desk.tick()
        if (verifyLedger(k.db, k.userId).length) throw new Error(`seed ${seed} step ${step}: ledger ${JSON.stringify(verifyLedger(k.db, k.userId))}`)
        expect(balance(k.db, k.userId, 'bank:HKD') >= 0n).toBe(true)
      }
      k.clock.advance(at('2026-11-30', '17:00') - k.clock.now()); await desk.tick() // past the day's end: every order has ended
      const held = heldAmount(k.db, k.userId, 'bank:HKD')
      const spent = k.db.all<{ amount: string; fee: string; tax: string }>("SELECT CAST(f.amount AS TEXT) amount, CAST(f.fee AS TEXT) fee, CAST(f.tax AS TEXT) tax FROM pv_fills f WHERE f.user_id = ? AND f.side = 'buy'", k.userId).reduce((t, f) => t + BigInt(f.amount) + BigInt(f.fee) + BigInt(f.tax), 0n)
      report.push(`seed ${seed}: orders ${refs.length}, held after ${held}, spent ${spent}, balance moved ${start - balance(k.db, k.userId, 'bank:HKD')}`)
      if (spent > 0n) anySpent++
      anyOrders += refs.length
      anyEndedUnfilled += k.db.get<{ n: number }>("SELECT COUNT(*) n FROM pv_orders WHERE user_id = ? AND state IN ('cancelled', 'expired')", k.userId)!.n
      expect(held, report.at(-1)).toBe(0n)
      expect(start - balance(k.db, k.userId, 'bank:HKD'), report.at(-1)).toBe(spent)
    }
    // not vacuous: orders were placed, some filled, some ended unfilled or part-filled (cancelled or expired)
    expect([anySpent > 5, anyOrders > 20, anyEndedUnfilled > 3], `${anySpent} seeds spent, ${anyOrders} orders, ${anyEndedUnfilled} ended unfilled`).toEqual([true, true, true])
  }, 300_000)
})
const rand = rng

describe('one order worked by hand in each currency, from the stated charges (docs/CN-HK-R15.md; derive.py out4)', () => {
  it('Hong Kong 700, one lot at 479.80 HKD: gross 47,980.00 and charges 100.06 leave the HKD balance', async () => {
    const { k, feed, desk } = rig('2026-11-30', '10:00', { personalLoanEmi: 0, homeLoanEmi: 0 }) // R17 (P8): no instalment figures. The second floor check counts the example household's ₹1,20,000 of instalments due after the next 30 days, and after converting rupees into Hong Kong dollars no floor, not even zero, leaves room for one lot of 700 (about ₹4.6 lakh counted). This test is about the desk, not the loans
    change(k, 'HKD', '60000.00')
    feed.set('700', '479.60', '479.80', '479.80', 100_000)
    const before = balance(k.db, k.userId, 'bank:HKD')
    const s = desk.prepare(k.userId, terms('hk-direct', '700', 'buy', 100, '479.80'))
    approveWithPasskey(k.db, k.userId, s.approval!.id, k.clock.now()); desk.place(k.userId, s.approval!.id)
    k.clock.advance(1000); await desk.tick(); k.clock.advance(at('2026-11-30', '17:00') - k.clock.now()); await desk.tick()
    expect(before - balance(k.db, k.userId, 'bank:HKD')).toBe(4_798_000n + 10_006n)
    expect(heldAmount(k.db, k.userId, 'bank:HKD')).toBe(0n)
  })
  it('Northbound 601318, 100 shares at 50.01 CNH: gross 5,001.00 and charges 5.42 leave the CNH balance', async () => {
    const { k, feed, desk } = rig('2026-11-30', '10:00')
    change(k, 'CNH', '10000.00')
    feed.set('601318', '50.00', '50.01', '50.01', 100_000)
    const before = balance(k.db, k.userId, 'bank:CNH')
    const s = desk.prepare(k.userId, terms('northbound-shanghai', '601318', 'buy', 100, '50.01'))
    if (s.refusal) throw new Error(`${s.refusal.code}: ${s.refusal.text}`)
    approveWithPasskey(k.db, k.userId, s.approval!.id, k.clock.now()); desk.place(k.userId, s.approval!.id)
    k.clock.advance(1000); await desk.tick(); k.clock.advance(at('2026-11-30', '16:00') - k.clock.now()); await desk.tick()
    expect(before - balance(k.db, k.userId, 'bank:CNH')).toBe(500_100n + 542n)
    expect(heldAmount(k.db, k.userId, 'bank:CNH')).toBe(0n)
  })
})
