/**
 * R15-L1 (D-236), the fix lane's tests beside the lead's (resting-orders-floor.r15-lead.test.ts, not edited here):
 *   (a) from the moment a buy rests the worst case counts it as filled at what is still set aside for it, at that holding's worst;
 *   (b) every fill of a buy is decided again by the engine, with the acknowledgements the owner signed;
 *   (c) a sale needs none of this; (d) one copy of the rule.
 * Approvals only through the kit's helpers (ownerAction, approveOwner) and the software passkey (approveWithPasskey). SYNTHETIC.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { maxOrder } from './capacity.ts'
import { istInstant } from './core.ts'
import { cancelAction, createAction, getAction, stepAllActions } from './execute.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { getProfile } from './household.ts'
import { heldAmount, verifyLedger } from './ledger.ts'
import { previewAction } from './owner.ts'
import { atRiskUnderLimit } from './policy.ts'
import { stressView } from './stress.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { type Kit, makeKit } from './testkit.ts'
import type { OrderParams, PaymentParams } from './types.ts'
import { buyAtRisk, dueLater, limitFor, worstCase } from './valuation.ts'
import { homeMoneyMinor } from '../shared/home-money.ts'
import { countedUsd } from './us-money.ts'
import { CnhkDesk, type OrderTermsIn } from './cn-hk-desk.ts'
import { CNHK_PROVIDER, type CnhkQuote, type PriceFeed } from './cn-hk-prices.ts'
import { countedValue } from './foreign-worst.ts'
import { referenceRates } from './fx-rates.ts'
import { LISTINGS } from '../shared/cnhk/identity.ts'
import { parsePx } from '../shared/cnhk/market-rules.ts'
import { ZONE } from '../shared/cnhk/calendar.ts'
import { zonedInstant } from '../shared/zone.ts'

const ETF = 'xchg:NIFTYBEES', GOLD = 'xchg:GOLDBEES', SPY = 'xus:SPY'
const IST_OPEN = istInstant('2026-11-18', '10:30')
const NY_OPEN = Date.parse('2026-11-18T16:00:00Z') // 11:00 in New York, a Wednesday
const px = (k: Kit, id: string, bid: string, ask: string): void => { for (const [type, price] of [['bid', bid], ['ask', ask]] as const) k.market.update({ instrumentId: id, type, price, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' }) }
const pass = async (k: Kit): Promise<void> => { await stepAllActions(k.ctx); await k.venues.exchange!.tick(); await k.venues.debt!.tick(); if (k.ctx.venues.usExchange) await k.ctx.venues.usExchange.tick(); await stepAllActions(k.ctx); k.clock.advance(1000) }
const W = (k: Kit) => worstCase(k.db, k.ctx.market, k.userId, k.clock.now(), undefined, getProfile(k.db, k.userId))
const setLine = (k: Kit, paise: bigint): void => { k.db.run(`UPDATE users SET profile_json = json_set(profile_json, '$.line', CAST(? AS BIGINT)) WHERE id = ?`, Number(paise), k.userId) }
// R17 (the floor lane, P8): this file is about the first floor check with orders resting. The owner's orders are signed knowingly for the
// second (the worst case less the example household's ₹1,20,000 of instalments due after the next 30 days), so each test exercises the
// first as written; nothing here acknowledges the first. The second check with resting orders is the floor lane's (floor-reserve-*.r17-floor).
const order = (k: Kit, eid: string, p: Partial<OrderParams> & { instrumentId: string }, venue = k.inst(p.instrumentId).venue) =>
  k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue, economicId: eid, params: { side: 'buy', purpose: 'manual', ...p } as OrderParams }, { acknowledged: { belowFloorWithLaterDues: true } })
const limitBuy = (k: Kit, eid: string, id: string, amount: bigint, limit: string, extra: Partial<OrderParams> = {}) => order(k, eid, { instrumentId: id, type: 'limit', amount: String(amount), limitPrice: limit, validity: { kind: 'gtc' }, ...extra } as Partial<OrderParams> & { instrumentId: string })
const fall = (k: Kit, id: string) => limitFor(k.db, k.inst(id)).fall
const held = (k: Kit, actionId: string): bigint => BigInt(k.db.get<{ t: string }>(`SELECT amount_text t FROM holds WHERE user_id = ? AND ref = ? AND released_at IS NULL`, k.userId, `act:${actionId}`)?.t ?? '0')
/** The rest of an order as the engine counts it (R15-FA-27): its terms' charges less what its parts have been charged, and the parts so far. */
const restOf = (k: Kit, eid: string, size: bigint) => {
  const vo = k.db.get<{ id: string }>('SELECT id FROM pv_orders WHERE client_ref = ?', eid)
  const fills = vo ? k.db.all<{ fee: string; tax: string }>('SELECT CAST(fee AS TEXT) fee, CAST(tax AS TEXT) tax FROM pv_fills WHERE order_id = ?', vo.id) : []
  return fills.length ? { size, charged: fills.reduce((t, r) => t + BigInt(r.fee) + BigInt(r.tax), 0n), parts: fills.length } : undefined
}
const sound = (k: Kit) => expect(verifyLedger(k.db, k.userId)).toEqual([])

describe('1. the same two-order case on the US desk', () => {
  it('two resting US limit buys that each fit the room above the floor and together do not: the floor holds', async () => {
    const k = makeKit({ start: NY_OPEN }); px(k, SPY, '500.00', '500.05')
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '3000.00', fixed: 'buy' })
    approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now()); convertApproved(k.ctx, k.userId, q.approvalId)
    const size = 120_000n // USD 1,200.00
    const one = countedUsd(k.ctx.market, k.clock.now(), size, 'INR').counted
    const w0 = W(k)
    setLine(k, BigInt(w0.gHat) - (one * 3n) / 2n) // room is one and a half orders
    const a1 = limitBuy(k, 'us-1', SPY, size, '490.00', { currency: 'USD' }); await pass(k)
    expect(getAction(k.db, a1.id)!.state).toBe('working')
    expect(BigInt(w0.gHat) - BigInt(W(k).gHat)).toBe(countedUsd(k.ctx.market, k.clock.now(), held(k, a1.id), 'INR').counted) // counted as filled, at nothing
    const a2 = limitBuy(k, 'us-2', SPY, size, '490.00', { currency: 'USD' }); await pass(k)
    px(k, SPY, '489.90', '490.00'); for (let i = 0; i < 20; i++) await pass(k)
    const w = W(k)
    expect(BigInt(w.gHat), `second ended ${getAction(k.db, a2.id)!.state}`).toBeGreaterThanOrEqual(BigInt(w.line))
    expect(getAction(k.db, a2.id)!.state).toBe('blocked')
    sound(k)
  }, 120_000)
})

describe('1. the same two-order case on the China and Hong Kong desk (HKD)', () => {
  class Feed implements PriceFeed {
    q: CnhkQuote | null = null
    readonly now: () => number
    constructor(now: () => number) { this.now = now }
    set(bid: string, ask: string): void { const l = LISTINGS.find((x) => x.code === '2800')!; this.q = { listingId: l.id, bid: parsePx(bid)!, ask: parsePx(ask)!, last: parsePx(ask)!, prevClose: parsePx('25.00')!, bidSize: 100_000n, askSize: 100_000n, provider: CNHK_PROVIDER, sourceTs: this.now(), recvTs: this.now() } }
    quote(): CnhkQuote | null { return this.q ? { ...this.q, recvTs: this.now(), sourceTs: this.now() } : null }
    held(): boolean { return false }
  }
  it('two resting buys of 2800 that each fit the room above the floor and together do not: the floor holds', async () => {
    const k = makeKit({ start: zonedInstant('2026-11-30', '10:00', ZONE) })
    const feed = new Feed(() => k.clock.now()), desk = new CnhkDesk(k.db, k.clock, k.market, feed)
    feed.set('25.00', '25.02')
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'HKD', amount: '30000.00', fixed: 'buy' })
    approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now()); convertApproved(k.ctx, k.userId, q.approvalId)
    const t: OrderTermsIn = { route: 'hk-direct', listingId: LISTINGS.find((x) => x.code === '2800')!.id, side: 'buy', type: 'limit', qty: '500', limitPrice: '24.50' }
    // one order: 500 at most 24.50, about HKD 12,500 with its charges; counted toward the floor at its reference rate less its measured haircut
    const one = countedValue(referenceRates(k.market, k.clock.now()), 'HKD', 1_250_000n, k.clock.now(), 'INR').counted
    // R17 (P8): the desk asks one acknowledgement for both floor figures, so the room of one and a half orders is set below the binding one,
    // the worst case less what falls due after the next 30 days (until R17, below the worst case itself)
    const w0 = W(k); setLine(k, BigInt(w0.gHat) - BigInt(dueLater(k.db, k.userId, k.clock.now()).total) - (one * 3n) / 2n)
    const go = () => { const s = desk.prepare(k.userId, t); if (s.refusal || !s.approval) return s.refusal!.code; approveWithPasskey(k.db, k.userId, s.approval.id, k.clock.now()); desk.place(k.userId, s.approval.id); return 'placed' }
    expect(go()).toBe('placed')
    expect(W(k).waiting).toBeGreaterThan(0) // the HKD set aside counts as nothing toward the floor while it rests
    const second = go()
    feed.set('24.48', '24.50'); for (let i = 0; i < 5; i++) { await desk.tick(); k.clock.advance(1000) }
    const w = W(k)
    expect(BigInt(w.gHat), `second: ${second}`).toBeGreaterThanOrEqual(BigInt(w.line))
    expect(second).toBe('floor')
    sound(k)
  }, 120_000)
})

describe('2. each later decision sees the resting order', () => {
  // a resting buy of 3,05,000.00 puts its charges and spread in full and the rest after a 25% fall at risk (D-243 b): what is left of the
  // 1,50,000.00 room is that much less, and every later decision reads the worst case with it counted
  const setup = async () => {
    const k = makeKit({ start: IST_OPEN }); px(k, ETF, '99.95', '100.00')
    const a = limitBuy(k, 'r-1', ETF, 30_500_000n, '95.00'); await pass(k)
    expect(getAction(k.db, a.id)!.state).toBe('working')
    return { k, w: W(k) }
  }
  it('an owner payment that fits the room without the resting order and not with it is refused, and its check reads the figure with the order counted', async () => {
    const { k, w } = await setup()
    expect(BigInt(w.gHat) - BigInt(w.line)).toBe(15_000_000n - buyAtRisk(k.db, k.ctx.market, k.inst(ETF), 30_500_000n).atRisk)
    const p = k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'payment', venue: 'paper-rail', economicId: 'pay-1', params: { payeeHandle: 'shop@paper', payeeName: 'Shop', amount: '10000000', purpose: 'spend' } satisfies PaymentParams })
    await pass(k)
    const c = getAction(k.db, p.id)!.policy.checks!.find((x) => x.name === 'worst-case-stays-above-floor')!
    expect(c.ok).toBe(false)
    expect(c.detail.startsWith(`Worst case ${homeMoneyMinor(w.gHat)}, floor ₹5,00,000`)).toBe(true)
  }, 60_000)
  it('a goal set-aside (which does not lower the worst case) is decided on the figure with the order counted', async () => {
    const { k, w } = await setup()
    const g = k.db.get<{ id: string }>(`SELECT id FROM programs WHERE kind = 'goal' LIMIT 1`)
    const p = k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'payment', venue: 'paper-rail', economicId: 'goal-1', params: { payeeHandle: 'goal@paperbank', payeeName: 'Holiday', amount: '100000', purpose: 'goal', ...(g ? { goalId: g.id } : {}) } as PaymentParams })
    await pass(k)
    const c = getAction(k.db, p.id)!.policy.checks!.find((x) => x.name === 'worst-case-stays-above-floor')
    expect((c?.detail ?? '').startsWith(`Worst case ${homeMoneyMinor(w.gHat)}`)).toBe(true)
  }, 60_000)
  it('an instruction\'s run that fits without the resting order and not with it is refused by the floor', async () => {
    const { k, w } = await setup()
    const buy = createAction(k.ctx, { userId: k.userId, origin: 'program', kind: 'order', venue: k.inst(GOLD).venue, economicId: 'run-1', params: { instrumentId: GOLD, side: 'buy', type: 'market', amount: '40000000', purpose: 'invest' } as OrderParams, approvalId: null })
    px(k, GOLD, '59.95', '60.00'); await pass(k)
    const c = getAction(k.db, buy.id)!.policy.checks!.find((x) => x.name === 'worst-case-stays-above-floor')
    expect((c?.detail ?? '').startsWith(`Worst case ${homeMoneyMinor(w.gHat)}`)).toBe(true)
    expect(getAction(k.db, buy.id)!.state).toBe('blocked')
  }, 60_000)
})

describe('3. the market falls below the floor while a buy rests: it does not fill, says why, and fills when it recovers', () => {
  it('holds GOLDBEES, rests a NIFTYBEES buy, GOLDBEES falls: not filled at the limit; GOLDBEES recovers: filled', async () => {
    // GOLDBEES ₹4,00,000 puts ₹60,000 at risk (15%), the resting NIFTYBEES buy of ₹2,00,000 ₹50,000 (25%): ₹40,000 of room is left.
    // GOLDBEES halving takes ₹1,70,000 more off its worst (₹4,00,000 x 0.5 x 0.85): the worst case is then below the floor.
    const k = makeKit({ start: IST_OPEN }); px(k, ETF, '99.95', '100.00'); px(k, GOLD, '59.95', '60.00')
    order(k, 'g-1', { instrumentId: GOLD, type: 'market', amount: '40000000' }); for (let i = 0; i < 3; i++) { px(k, GOLD, '59.95', '60.00'); await pass(k) }
    const a = limitBuy(k, 'n-1', ETF, 20_000_000n, '95.00'); await pass(k)
    expect(getAction(k.db, a.id)!.state).toBe('working')
    for (let i = 0; i < 5; i++) { px(k, GOLD, '29.95', '30.00'); px(k, ETF, '94.90', '95.00'); await pass(k) }
    expect(BigInt(W(k).gHat)).toBeLessThan(BigInt(W(k).line))
    expect(getAction(k.db, a.id)!.state).toBe('working')
    expect(held(k, a.id)).toBe(20_000_000n) // nothing bought
    const note = String(k.db.get<{ m: string }>(`SELECT meta_json m FROM pv_orders WHERE client_ref = 'n-1'`)!.m)
    expect(note).toMatch(/Not filled now: with this order counted as filled, your worst case is ₹[\d,.]+, below your floor of ₹5,00,000/)
    for (let i = 0; i < 10; i++) { px(k, GOLD, '59.95', '60.00'); px(k, ETF, '94.90', '95.00'); await pass(k) }
    expect(['done', 'partial']).toContain(getAction(k.db, a.id)!.state)
    expect(BigInt(W(k).gHat)).toBeGreaterThanOrEqual(BigInt(W(k).line))
    sound(k)
  }, 120_000)
})

describe('4. part fills, cancel and expiry: what is counted equals what is still set aside, exactly', () => {
  it('after every step the worst case is lowered by exactly the at-risk part of what is still held', async () => {
    const k = makeKit({ start: IST_OPEN }); px(k, ETF, '99.95', '100.00')
    k.venues.exchange!.partFillPaise = 2_000_000n // ₹20,000 a pass
    const base = BigInt(W(k).gHat)
    const a = limitBuy(k, 'p-1', ETF, 10_000_000n, '95.00'); await pass(k)
    const check = () => { const w = W(k); expect(BigInt(w.waiting)).toBe(held(k, a.id) > 0n ? buyAtRisk(k.db, k.ctx.market, k.inst(ETF), held(k, a.id), undefined, restOf(k, 'p-1', 10_000_000n)).atRisk : 0n) }
    check()
    px(k, ETF, '94.90', '95.00')
    for (let i = 0; i < 3; i++) { px(k, ETF, '94.90', '95.00'); await pass(k); check() }
    cancelAction(k.ctx, k.userId, a.id); await pass(k)
    expect(held(k, a.id)).toBe(0n); expect(W(k).waiting).toBe(0)
    // an expiry gives the whole remainder back too
    const b = limitBuy(k, 'p-2', ETF, 5_000_000n, '90.00', { validity: { kind: 'until', expiresAt: k.clock.now() + 60_000 } } as Partial<OrderParams>); await pass(k)
    expect(BigInt(W(k).waiting)).toBe(buyAtRisk(k.db, k.ctx.market, k.inst(ETF), held(k, b.id)).atRisk)
    k.clock.advance(120_000); for (let i = 0; i < 3; i++) await pass(k)
    expect(held(k, b.id)).toBe(0n); expect(W(k).waiting).toBe(0)
    expect(base).toBeGreaterThan(0n)
    sound(k)
  }, 120_000)
})

describe('5. the capacity line with an order resting is what the engine then allows, and comes back after a cancel', () => {
  it('maxOrder is accepted clean and one paisa more is not, with a buy resting; after the cancel it is the old figure', async () => {
    const k = makeKit({ start: IST_OPEN }); px(k, ETF, '99.95', '100.00'); px(k, GOLD, '59.95', '60.00')
    const before = BigInt((await maxOrder(k.ctx, k.userId, GOLD, 'buy', k.clock.now())).max)
    const a = limitBuy(k, 'c-1', ETF, 10_000_000n, '95.00'); await pass(k)
    const c = BigInt((await maxOrder(k.ctx, k.userId, GOLD, 'buy', k.clock.now())).max)
    expect(c).toBeLessThan(before)
    const clean = async (amount: bigint) => { const p = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: GOLD, side: 'buy', amount: Number(amount) }); if (p.refusal) return false; const ack = (JSON.parse(p.document) as { acknowledged: { belowFloor: boolean; intoReserve: boolean; belowFloorWithLaterDues?: boolean } }).acknowledged; return !ack.belowFloor && !ack.intoReserve && !ack.belowFloorWithLaterDues }
    expect(await clean(c)).toBe(true)
    expect(await clean(c + 1n)).toBe(false)
    cancelAction(k.ctx, k.userId, a.id); await pass(k)
    expect(BigInt((await maxOrder(k.ctx, k.userId, GOLD, 'buy', k.clock.now())).max)).toBe(before)
  }, 120_000)
})

describe('6. property: random place, part fill, cancel, expiry, price moves and payments never take the worst case below the floor unseen', () => {
  it('Indian desk: after every step the worst case is at or above the floor, and the ledger and holds reconcile', async () => {
    await fc.assert(fc.asyncProperty(fc.array(fc.record({ op: fc.constantFrom('place', 'fall', 'rise', 'reach', 'cancel', 'pay', 'wait'), amount: fc.integer({ min: 1_000_000, max: 20_000_000 }) }), { minLength: 3, maxLength: 10 }), async (ops) => {
      const k = makeKit({ start: IST_OPEN }); px(k, ETF, '99.95', '100.00')
      k.venues.exchange!.partFillPaise = 3_000_000n
      const placed: string[] = []
      let bid = 99.95
      for (const [i, s] of ops.entries()) {
        if (s.op === 'place') placed.push(limitBuy(k, `x-${i}`, ETF, BigInt(s.amount), '95.00', i % 2 ? { validity: { kind: 'until', expiresAt: k.clock.now() + 30_000 } } as Partial<OrderParams> : {}).id)
        else if (s.op === 'fall') bid = Math.max(60, bid - 10)
        else if (s.op === 'rise') bid = Math.min(110, bid + 10)
        else if (s.op === 'reach') bid = 94.9
        else if (s.op === 'cancel' && placed.length) { try { cancelAction(k.ctx, k.userId, placed[0]!) } catch { /* already ended */ } }
        else if (s.op === 'pay') k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'payment', venue: 'paper-rail', economicId: `py-${i}`, params: { payeeHandle: 'shop@paper', payeeName: 'Shop', amount: String(s.amount), purpose: 'spend' } satisfies PaymentParams })
        px(k, ETF, bid.toFixed(2), (bid + 0.05).toFixed(2))
        await pass(k); await pass(k)
        const w = W(k)
        if (BigInt(w.gHat) < BigInt(w.line)) {
          // only the market may have done it (a holding fell), never a fill or a payment: then nothing bought or paid after
          const acted = k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM actions WHERE user_id = ? AND state IN ('done', 'partial') AND updated_at >= ?`, k.userId, k.clock.now() - 1500)!.n
          if (acted > 0 && s.op !== 'fall') return false
        }
        if (verifyLedger(k.db, k.userId).length) return false
        for (const id of placed) { const st = getAction(k.db, id)!.state; if (['done', 'blocked', 'cancelled', 'expired', 'failed', 'rejected'].includes(st) && held(k, id) !== 0n) return false }
        if (BigInt(heldAmount(k.db, k.userId, 'bank')) < 0n) return false
      }
      return true
    }), { numRuns: 15, seed: 20261128 })
  }, 600_000)
})

describe('6. the same property on the US desk', () => {
  it('US desk: after every step the worst case is at or above the floor unless the market moved it, and the ledger reconciles', async () => {
    await fc.assert(fc.asyncProperty(fc.array(fc.record({ op: fc.constantFrom('place', 'reach', 'rise', 'cancel', 'wait'), cents: fc.integer({ min: 10_000, max: 150_000 }) }), { minLength: 3, maxLength: 8 }), async (ops) => {
      const k = makeKit({ start: NY_OPEN }); px(k, SPY, '500.00', '500.05')
      const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '3000.00', fixed: 'buy' })
      approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now()); convertApproved(k.ctx, k.userId, q.approvalId)
      setLine(k, BigInt(W(k).gHat) - countedUsd(k.ctx.market, k.clock.now(), 150_000n, 'INR').counted)
      const placed: string[] = []
      let ask = 500.05
      for (const [i, s] of ops.entries()) {
        if (s.op === 'place') placed.push(limitBuy(k, `u-${i}`, SPY, BigInt(s.cents), '490.00', { currency: 'USD' }).id)
        else if (s.op === 'reach') ask = 490
        else if (s.op === 'rise') ask = 500.05
        else if (s.op === 'cancel' && placed.length) { try { cancelAction(k.ctx, k.userId, placed[0]!) } catch { /* ended */ } }
        px(k, SPY, (ask - 0.05).toFixed(2), ask.toFixed(2))
        await pass(k); await pass(k)
        const w = W(k)
        if (BigInt(w.gHat) < BigInt(w.line)) return false // no holding here can fall: only an order could take it below, and none may
        if (verifyLedger(k.db, k.userId).length) return false
        for (const id of placed) { const st = getAction(k.db, id)!.state; if (['done', 'blocked', 'cancelled', 'expired', 'failed', 'rejected'].includes(st) && held(k, id) !== 0n) return false }
      }
      return true
    }), { numRuns: 12, seed: 20261128 })
  }, 600_000)
})

describe('7. the stress view reads the same figure', () => {
  it('its worst case before equals the worst case with the resting order counted, and its own-limit scenario equals it exactly', async () => {
    const k = makeKit({ start: IST_OPEN }); px(k, ETF, '99.95', '100.00')
    limitBuy(k, 's-1', ETF, 30_500_000n, '95.00'); await pass(k)
    const w = W(k), v = stressView(k.ctx, k.userId, k.clock.now())
    const own = v.scenarios.find((s) => s.id === 'own-limit')!
    expect(own.worst.before).toBe(w.gHat)
    expect(own.worst.after).toBe(w.gHat)
    expect(w.waiting).toBe(Number(buyAtRisk(k.db, k.ctx.market, k.inst(ETF), 30_500_000n).atRisk))
  }, 60_000)
})
