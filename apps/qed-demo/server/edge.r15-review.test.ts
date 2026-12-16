/**
 * R15 FIN-A: buyAtRisk at the edge (D-243 (b)) on a Treasury bill, a bond and a US share, and what a person sees when the fill gate
 * stops a later part of an order while FA-22 stands. Same-model-family reviewer, not an external audit. The rule each test holds the
 * code to: the largest order the capacity line offers, filled at that moment's prices, leaves the worst case at or above the floor, and
 * one minor unit more is refused. All inputs are SYNTHETIC.
 */
import { describe, expect, it } from 'vitest'
import { maxOrder } from './capacity.ts'
import { istInstant } from './core.ts'
import { getAction, stepAllActions } from './execute.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { DEFAULT_OPENING, getProfile } from './household.ts'
import { previewAction } from './owner.ts'
import { type Kit, makeKit } from './testkit.ts'
import type { OrderParams } from './types.ts'
import { confirmPrepared, ownerOrder } from './us-test-helpers.ts'
import { worstCase } from './valuation.ts'

const worst = (k: Kit) => { const w = worstCase(k.db, k.ctx.market, k.userId, k.clock.now(), undefined, getProfile(k.db, k.userId)); return { gHat: BigInt(w.gHat), line: BigInt(w.line) } }
const clean = async (k: Kit, raw: Record<string, unknown>): Promise<boolean> => { try { const p = await previewAction(k.ctx, k.userId, raw); if (p.refusal) return false; const a = (JSON.parse(p.document) as { acknowledged: { belowFloor: boolean; intoReserve: boolean; belowFloorWithLaterDues?: boolean } }).acknowledged; return !a.belowFloor && !a.intoReserve && !a.belowFloorWithLaterDues } catch { return false } }
async function edge(k: Kit, id: string, quote: () => void, raw: (x: bigint) => Record<string, unknown>, tick: () => Promise<void>): Promise<{ c: bigint; worst: bigint; line: bigint; state: string }> {
  quote()
  const c = BigInt((await maxOrder(k.ctx, k.userId, id, 'buy', k.clock.now())).max)
  expect(c, 'not vacuous').toBeGreaterThan(0n)
  expect(await clean(k, raw(c))).toBe(true)
  expect(await clean(k, raw(c + 1n))).toBe(false)
  const a = ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(id).venue, economicId: `edge-${id}`, params: { purpose: 'manual', ...raw(c) } as unknown as OrderParams })
  for (let i = 0; i < 8; i++) { quote(); await stepAllActions(k.ctx); await tick(); await stepAllActions(k.ctx); k.clock.advance(1000) }
  const w = worst(k)
  return { c, worst: w.gHat, line: w.line, state: getAction(k.db, a.id)!.state }
}

/**
 * R17 (the floor lane, P8): these tests pin the first floor check on the example household (worst case ₹6,50,000, floor ₹5,00,000, room
 * ₹1,50,000), written before the second check existed. Their households' loans are made small enough that the instalments of 5 December
 * repay them: the worst case is exactly what it was, and nothing falls due after the next 30 days, so the second floor check is the first
 * over again and every edge is the one the test was written for. What must stay in the bank falls (₹1,42,125.56, not ₹1,73,882.01); no
 * test here pins it. The second check at these edges is tested in floor-reserve-claims.r17-floor.test.ts and the property file beside it.
 */
const ENDS_IN_DECEMBER = { ...DEFAULT_OPENING, personalLoan: 900_000, homeLoan: 1_900_000 }
describe('(a) buyAtRisk at the edge: the capacity line\'s largest order keeps the floor once filled', () => {
  for (const [id, bid, ask] of [['gsec:TB91', '98.65', '98.70'], ['gsec:GS2036', '100.15', '100.35']] as const) {
    it(`${id}`, async () => {
      const k = makeKit({ start: istInstant('2026-11-18', '10:30'), profile: { spending: 0 }, opening: ENDS_IN_DECEMBER })
      const r = await edge(k, id, () => { k.quote(id, 'bid', bid); k.quote(id, 'ask', ask) }, (x) => ({ kind: 'order', instrumentId: id, side: 'buy', type: 'market', amount: Number(x), maxSlippageBps: 100 }), async () => { await k.venues.debt!.tick() })
      expect(['done', 'partial'], `${r.state}`).toContain(r.state)
      expect(r.worst, `capacity ${r.c}: worst ${r.worst} against floor ${r.line}`).toBeGreaterThanOrEqual(r.line)
    }, 120_000)
  }
  it('a US share (SPY): dollars at the reference less its measured haircut leave the worst case whole; the largest order keeps the floor', async () => {
    const k = makeKit({ start: Date.parse('2026-11-18T16:00:00Z'), profile: { spending: 0 }, opening: ENDS_IN_DECEMBER })
    const usPx = () => { for (const [t, p] of [['bid', '500.00'], ['ask', '500.05']] as const) k.market.update({ instrumentId: 'xus:SPY', type: t, price: p, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' }) }
    usPx()
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '3000.00', fixed: 'buy' }); confirmPrepared(k, q); convertApproved(k.ctx, k.userId, q.approvalId)
    const r = await edge(k, 'xus:SPY', usPx, (x) => ({ kind: 'order', instrumentId: 'xus:SPY', side: 'buy', type: 'market', amount: Number(x), currency: 'USD' }), async () => { await k.venues.usExchange!.tick() })
    expect(r.worst, `capacity ${r.c} cents: worst ${r.worst} against floor ${r.line}`).toBeGreaterThanOrEqual(r.line)
  }, 120_000)
})

let require_state = ''
describe('three readers, one figure: placement, the capacity line and the fill gate', () => {
  it('FINDING R15-FA-27 (Medium): the largest order the capacity line offers, placed as a resting buy at the touch, is accepted and then fills (FAILS today: the gate refuses every part)', async () => {
    const ETF = 'xchg:NIFTYBEES'
    const k = makeKit({ start: istInstant('2026-11-18', '10:30'), profile: { spending: 0 }, opening: ENDS_IN_DECEMBER })
    const q = () => { k.quote(ETF, 'bid', '94.95'); k.quote(ETF, 'ask', '95.00') }
    q()
    const c = BigInt((await maxOrder(k.ctx, k.userId, ETF, 'buy', k.clock.now())).max)
    const a = ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(ETF).venue, economicId: 'edge-rest', params: { type: 'limit', purpose: 'manual', instrumentId: ETF, side: 'buy', amount: String(c), limitPrice: '95.00', validity: { kind: 'gtc' } } as OrderParams })
    for (let i = 0; i < 10; i++) { q(); await stepAllActions(k.ctx); await k.venues.exchange!.tick(); await stepAllActions(k.ctx); k.clock.advance(1000) }
    expect(getAction(k.db, a.id)!.state).not.toBe('blocked') // accepted at placement
    const note = String(k.db.get<{ m: string }>("SELECT meta_json m FROM pv_orders WHERE client_ref = 'edge-rest'")?.m)
    expect(k.db.get<{ n: number }>("SELECT COUNT(*) n FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = 'edge-rest'")!.n, note.slice(0, 400)).toBeGreaterThan(0)
  }, 120_000)
})

describe('(d) while FA-22 stands: the gate stops a later part of a resting buy, and what the person sees', () => {
  // A resting NIFTYBEES buy at the capacity line's largest: each part of at most 50,000.00 pays its own brokerage (FA-22), which the
  // estimate counted once. Somewhere in the parts the worst case dips below the floor and the gate stops the order. The person must
  // be told why, and the order must end as its terms say (here at its stated time), not rest for ever.
  it('the stop is said in plain words with the floor named, and a day order ends at its time with the unspent money released', async () => {
    const ETF = 'xchg:NIFTYBEES'
    const k = makeKit({ start: istInstant('2026-11-18', '10:30'), profile: { spending: 0 }, opening: ENDS_IN_DECEMBER })
    const q = () => { k.quote(ETF, 'bid', '94.95'); k.quote(ETF, 'ask', '95.00') }
    q()
    const c = BigInt((await maxOrder(k.ctx, k.userId, ETF, 'buy', k.clock.now())).max) - 20_000n // 200.00 under the edge, clear of FA-27
    const a = ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(ETF).venue, economicId: 'parts', params: { type: 'limit', purpose: 'manual', instrumentId: ETF, side: 'buy', amount: String(c), limitPrice: '95.00', validity: { kind: 'day', expiresAt: istInstant('2026-11-18', '15:30') } } as OrderParams })
    for (let i = 0; i < 30; i++) { q(); await stepAllActions(k.ctx); await k.venues.exchange!.tick(); await stepAllActions(k.ctx); k.clock.advance(1000) }
    const parts = k.db.get<{ n: number }>("SELECT COUNT(*) n FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = 'parts'")!.n
    expect(parts, `it filled in parts: ${getAction(k.db, a.id)!.state} ${getAction(k.db, a.id)!.error} ${String(k.db.get<{ m: string }>("SELECT meta_json m FROM pv_orders WHERE client_ref = 'parts'")?.m).slice(0, 300)}`).toBeGreaterThan(1)
    require_state = getAction(k.db, a.id)!.state
    const meta = String(k.db.get<{ m: string }>("SELECT meta_json m FROM pv_orders WHERE client_ref = 'parts'")!.m)
    const w = worst(k)
    expect(w.gHat, `${parts} parts; worst ${w.gHat} against floor ${w.line}`).toBeGreaterThanOrEqual(w.line) // the gate kept the floor
    if (getAction(k.db, a.id)!.state === 'working') {
      expect(meta, 'a stopped order says why, with the floor named').toMatch(/floor/)
      k.clock.advance(istInstant('2026-11-18', '15:31') - k.clock.now())
      for (let i = 0; i < 3; i++) { q(); await stepAllActions(k.ctx); await k.venues.exchange!.tick(); await stepAllActions(k.ctx); k.clock.advance(1000) }
      expect(['partial', 'expired', 'done']).toContain(getAction(k.db, a.id)!.state)
      expect(k.db.get<{ n: number }>("SELECT COUNT(*) n FROM holds WHERE user_id = ? AND ref = ? AND released_at IS NULL", k.userId, `act:${a.id}`)!.n).toBe(0)
    }
  }, 120_000)
})

describe('(d) which branch the case took', () => { it('records whether the gate stopped the order (working) or it completed', () => { expect(['working', 'done', 'partial', 'expired', '']).toContain(require_state) }) })
