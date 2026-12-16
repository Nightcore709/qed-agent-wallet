/**
 * D-243 (R15-FA-24, R15-FA-25), the fix lane's tests beside the reviewer's (l1fix.r15-review, floor-invariant.r15-review; not edited):
 *   (a) money committed to a holding is never counted as cash: every in-between state, and a second action decided while the first is in it;
 *   (b) a buy's charges and spread are lost in full; the rest falls under its limit; maxOrder's largest order, once filled, keeps the floor;
 * plus what the reviewer could not verify (the gate's figure at a part fill, the owner's acknowledgement on the US and government-securities
 * desks, a rupee move with a US buy resting), the end of an Indian "day" order, and the floor as an engine invariant over payments, a goal's
 * set-aside, an instruction's runs, fund redemptions and the US desk. Approvals only through the kit's helpers. SYNTHETIC.
 */
import { describe, expect, it } from 'vitest'
import { maxOrder } from './capacity.ts'
import { istInstant } from './core.ts'
import { createAction, getAction, stepAllActions } from './execute.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { DEFAULT_OPENING, getProfile } from './household.ts'
import { balance, verifyLedger } from './ledger.ts'
import { previewAction } from './owner.ts'
import { reconcileUser } from './recon.ts'
import { securityCosts, sessionEndOf } from './securities.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { type Kit, makeKit } from './testkit.ts'
import type { OrderParams, PaymentParams } from './types.ts'
import { countedUsd } from './us-money.ts'
import { buyAtRisk, worstCase } from './valuation.ts'

/**
 * R17 (the floor lane, P8): this file pins the first floor check's arithmetic on the example household (worst case ₹6,50,000, floor
 * ₹5,00,000, room ₹1,50,000), written before the second check existed. Its households' loans are made small enough that the instalments of
 * 5 December repay them: the worst case is exactly what it was (those instalments counted at their figures, ₹30,000), and nothing falls due
 * after the next 30 days, so the second floor check is the first over again and every edge here is the edge it was. What changes is what
 * must stay in the bank (₹1,42,125.56, not ₹1,73,882.01), which this file does not pin. The second check at these edges is tested in
 * floor-reserve-claims.r17-floor.test.ts and floor-reserve-property.r17-floor.test.ts.
 */
const ENDS_IN_DECEMBER = { ...DEFAULT_OPENING, personalLoan: 900_000, homeLoan: 1_900_000 }
const ETF = 'xchg:NIFTYBEES', FUND = 'amfi:120716', SPY = 'xus:SPY', BILL = 'gsec:TB91'
const IST = istInstant('2026-11-18', '10:30'), NY = Date.parse('2026-11-18T16:00:00Z')
const W = (k: Kit) => worstCase(k.db, k.ctx.market, k.userId, k.clock.now(), undefined, getProfile(k.db, k.userId))
const g = (k: Kit) => BigInt(W(k).gHat)
const line = (k: Kit) => BigInt(W(k).line)
const px = (k: Kit, id: string, bid: string, ask: string): void => { for (const [type, price] of [['bid', bid], ['ask', ask]] as const) k.market.update({ instrumentId: id, type, price, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' }) }
const pass = async (k: Kit): Promise<void> => { await stepAllActions(k.ctx); await k.venues.exchange!.tick(); await k.venues.debt!.tick(); await k.venues.funds.tick(); if (k.ctx.venues.usExchange) await k.ctx.venues.usExchange.tick(); await k.venues.rail.tick(); await stepAllActions(k.ctx); k.clock.advance(1000) }
const order = (k: Kit, eid: string, p: Partial<OrderParams> & { instrumentId: string }) => k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(p.instrumentId).venue, economicId: eid, params: { side: 'buy', purpose: 'manual', ...p } as OrderParams })
/** An owner's order whose signed document says the owner was shown, and accepted, going below the floor (the kit's own approval helper). */
const acknowledgedOrder = (k: Kit, eid: string, p: Partial<OrderParams> & { instrumentId: string }) => {
  const params = { side: 'buy', purpose: 'manual', ...p } as OrderParams, venue = k.inst(p.instrumentId).venue
  const document = JSON.stringify({ v: 1, economicId: eid, action: { kind: 'order', venue, params }, acknowledged: { belowFloor: true, intoReserve: true } })
  return createAction(k.ctx, { userId: k.userId, origin: 'owner', kind: 'order', venue, economicId: eid, params, approvalId: k.approveOwner(`action:${eid}`, document) })
}
const pay = (k: Kit, eid: string, amount: number, extra: Partial<PaymentParams> = {}) => k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'payment', venue: 'paper-rail', economicId: eid, params: { payeeHandle: 'shop@paper', payeeName: 'Shop', amount: String(amount), purpose: 'spend', ...extra } as PaymentParams })
const dollars = (k: Kit, amount: string) => { const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount, fixed: 'buy' }); approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now()); convertApproved(k.ctx, k.userId, q.approvalId) }
const clean = async (k: Kit, raw: Record<string, unknown>) => { try { const p = await previewAction(k.ctx, k.userId, raw); if (p.refusal) return false; const a = (JSON.parse(p.document) as { acknowledged: { belowFloor: boolean; intoReserve: boolean; belowFloorWithLaterDues?: boolean } }).acknowledged; return !a.belowFloor && !a.intoReserve && !a.belowFloorWithLaterDues } catch { return false } }
/** The rest of an order as the engine counts it (R15-FA-27): its terms' charges less what its parts have been charged, and the parts so far. */
const restOf = (k: Kit, eid: string, size: bigint) => {
  const vo = k.db.get<{ id: string }>('SELECT id FROM pv_orders WHERE client_ref = ?', eid)
  const fills = vo ? k.db.all<{ fee: string; tax: string }>('SELECT CAST(fee AS TEXT) fee, CAST(tax AS TEXT) tax FROM pv_fills WHERE order_id = ?', vo.id) : []
  return fills.length ? { size, charged: fills.reduce((t, r) => t + BigInt(r.fee) + BigInt(r.tax), 0n), parts: fills.length } : undefined
}
const nextDay = async (k: Kit, nav = '205.0000') => { k.nav(FUND, '2026-11-18', nav); k.clock.advance(istInstant('2026-11-19', '10:30') - k.clock.now()); k.nav(FUND, '2026-11-19', nav); for (let i = 0; i < 4; i++) { px(k, ETF, '99.95', '100.00'); await pass(k) } }

describe('D-243 (a): every in-between state, with a second action decided while the first is in it', () => {
  it('a fund purchase awaiting allotment counts as the fund at its worst, exactly; a second buy that the room no longer holds is refused; after allotment the floor holds', async () => {
    const k = makeKit({ start: IST, profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); px(k, ETF, '99.95', '100.00'); k.nav(FUND, '2026-11-17', '205.0000')
    const base = g(k)
    const f = order(k, 'fund', { instrumentId: FUND, type: 'nav' as never, amount: '30500000' }); await pass(k)
    expect(getAction(k.db, f.id)!.state).toBe('working')
    expect(base - g(k)).toBe(buyAtRisk(k.db, k.ctx.market, k.inst(FUND), 30_500_000n).atRisk) // in transit: the fund at its worst
    const m = order(k, 'mkt', { instrumentId: ETF, type: 'market', amount: '30000000', maxSlippageBps: 100 }); await pass(k)
    expect(getAction(k.db, m.id)!.state).toBe('blocked')
    await nextDay(k)
    expect(getAction(k.db, f.id)!.state).toBe('done')
    expect(g(k)).toBeGreaterThanOrEqual(line(k))
  }, 120_000)
  it('a redemption whose NAV is not yet struck is still the fund: placing it changes nothing', async () => {
    const k = makeKit({ start: IST, profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); px(k, ETF, '99.95', '100.00'); k.nav(FUND, '2026-11-17', '205.0000')
    order(k, 'fund', { instrumentId: FUND, type: 'nav' as never, amount: '10000000' }); await pass(k)
    // the next day, with yesterday's NAV published (the units are allotted) and today's not yet
    k.nav(FUND, '2026-11-18', '205.0000'); k.clock.advance(istInstant('2026-11-19', '10:30') - k.clock.now()); for (let i = 0; i < 3; i++) { px(k, ETF, '99.95', '100.00'); await pass(k) }
    const units = balance(k.db, k.userId, `pos:${FUND}`)
    expect(units).toBeGreaterThan(0n)
    const before = g(k)
    const r = k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-mf', economicId: 'redeem', params: { instrumentId: FUND, side: 'sell', type: 'nav', qty: String(units / 2n), purpose: 'manual' } as OrderParams })
    await pass(k)
    expect(getAction(k.db, r.id)!.state).toBe('working')
    expect(balance(k.db, k.userId, 'recv:mf')).toBe(0n) // not struck: no amount is known yet
    expect(g(k)).toBe(before)
  }, 120_000)
  it('sale proceeds at a known amount awaiting settlement count in full: settlement moves them to the bank and the worst case does not change', async () => {
    const k = makeKit({ start: IST, profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); px(k, ETF, '99.95', '100.00')
    order(k, 'buy', { instrumentId: ETF, type: 'market', amount: '10000000', maxSlippageBps: 100 }); for (let i = 0; i < 4; i++) { px(k, ETF, '99.95', '100.00'); await pass(k) }
    const units = balance(k.db, k.userId, `pos:${ETF}`)
    k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(ETF).venue, economicId: 'sell', params: { instrumentId: ETF, side: 'sell', type: 'market', qty: String(units), purpose: 'manual' } as OrderParams })
    for (let i = 0; i < 4; i++) { px(k, ETF, '99.95', '100.00'); await pass(k) }
    const due = balance(k.db, k.userId, 'recv:mf')
    expect(due).toBeGreaterThan(0n)
    const pending = g(k)
    await nextDay(k)
    expect(balance(k.db, k.userId, 'recv:mf')).toBe(0n)
    expect(g(k)).toBe(pending)
  }, 120_000)
  it('a payment in progress has left the worst case in full; a buy decided meanwhile reads that figure', async () => {
    // ₹10,000.00 to a new payee (not above the new-payee threshold) waits 90 s on the rail; a buy of ₹5,60,000.00 would fit the room of
    // ₹1,50,000.00 without it (₹1,40,000.00 after its limit, plus its charges and spread) and does not fit the ₹1,40,000.00 left with it
    const k = makeKit({ start: IST, profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); px(k, ETF, '99.95', '100.00')
    const base = g(k)
    expect(buyAtRisk(k.db, k.ctx.market, k.inst(ETF), 56_000_000n).atRisk).toBeLessThan(15_000_000n)
    expect(buyAtRisk(k.db, k.ctx.market, k.inst(ETF), 56_000_000n).atRisk).toBeGreaterThan(14_000_000n)
    const p = pay(k, 'p1', 1_000_000, { payeeHandle: 'slow@paper' }); await pass(k)
    expect(getAction(k.db, p.id)!.state).toBe('working')
    expect(base - g(k)).toBe(1_000_000n)
    const m = order(k, 'mkt', { instrumentId: ETF, type: 'market', amount: '56000000', maxSlippageBps: 100 }); await pass(k)
    expect(getAction(k.db, m.id)!.state).toBe('blocked')
    expect(g(k)).toBeGreaterThanOrEqual(line(k))
  }, 120_000)
  it('a goal\'s set-aside counts as cash in full: moving money into it does not lower the worst case', async () => {
    const k = makeKit({ start: IST, profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); px(k, ETF, '99.95', '100.00')
    k.db.run(`INSERT INTO programs (id, user_id, kind, pillar, title, state, origin, created_at, updated_at) VALUES ('prg_goal', ?, 'goal', 'save', 'Holiday', 'active', 'owner', ?, ?)`, k.userId, k.clock.now(), k.clock.now())
    const base = g(k)
    const p = pay(k, 'goal1', 5_000_000, { payeeHandle: 'goal@paperbank', payeeName: 'Holiday', purpose: 'goal', goalId: 'prg_goal' }); for (let i = 0; i < 3; i++) await pass(k)
    expect(['done', 'working']).toContain(getAction(k.db, p.id)!.state)
    expect(g(k)).toBe(base)
  }, 120_000)
  it('an instruction\'s purchase queued for a later run counts nothing until it is decided, and is then decided against the figure as it stands', async () => {
    const k = makeKit({ start: IST, profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); px(k, ETF, '99.95', '100.00')
    const queued = createAction(k.ctx, { userId: k.userId, origin: 'program', kind: 'order', venue: k.inst(ETF).venue, economicId: 'run-q', params: { instrumentId: ETF, side: 'buy', type: 'market', amount: '40000000', purpose: 'invest' } as OrderParams, approvalId: null })
    expect(getAction(k.db, queued.id)!.state).toBe('planned')
    const base = g(k)
    expect(W(k).waiting).toBe(0) // planned, not decided: nothing set aside
    const m = order(k, 'owner', { instrumentId: ETF, type: 'market', amount: '40000000', maxSlippageBps: 100 }); for (let i = 0; i < 4; i++) { px(k, ETF, '99.95', '100.00'); await pass(k) }
    expect(['done', 'partial']).toContain(getAction(k.db, m.id)!.state)
    expect(getAction(k.db, queued.id)!.state).toBe('blocked')
    expect(base).toBeGreaterThan(g(k))
    expect(g(k)).toBeGreaterThanOrEqual(line(k))
  }, 120_000)
})

describe('D-243 (b): maxOrder\'s largest order is accepted, one minor unit more is not, and once filled at that moment\'s prices the floor holds', () => {
  it('an Indian ETF', async () => {
    const k = makeKit({ start: IST, profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); px(k, ETF, '99.95', '100.00')
    const c = BigInt((await maxOrder(k.ctx, k.userId, ETF, 'buy', k.clock.now())).max)
    const raw = (x: bigint) => ({ kind: 'order', instrumentId: ETF, side: 'buy', type: 'market', amount: Number(x), maxSlippageBps: 100 })
    expect(await clean(k, raw(c))).toBe(true); expect(await clean(k, raw(c + 1n))).toBe(false)
    const a = order(k, 'cap', { instrumentId: ETF, type: 'market', amount: String(c), maxSlippageBps: 100 }); for (let i = 0; i < 6; i++) { px(k, ETF, '99.95', '100.00'); await pass(k) }
    expect(['done', 'partial']).toContain(getAction(k.db, a.id)!.state)
    expect(g(k)).toBeGreaterThanOrEqual(line(k))
  }, 120_000)
  it('a fund (filled at the next NAV, unchanged)', async () => {
    const k = makeKit({ start: IST, profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); px(k, ETF, '99.95', '100.00'); k.nav(FUND, '2026-11-17', '205.0000')
    const c = BigInt((await maxOrder(k.ctx, k.userId, FUND, 'buy', k.clock.now())).max)
    const raw = (x: bigint) => ({ kind: 'order', instrumentId: FUND, side: 'buy', amount: Number(x) })
    expect(await clean(k, raw(c))).toBe(true); expect(await clean(k, raw(c + 1n))).toBe(false)
    const a = order(k, 'capf', { instrumentId: FUND, type: 'nav' as never, amount: String(c) }); await pass(k)
    await nextDay(k)
    expect(getAction(k.db, a.id)!.state).toBe('done')
    expect(g(k)).toBeGreaterThanOrEqual(line(k))
  }, 120_000)
  it('a US share (its dollars taken off whole: charges and spread are inside them)', async () => {
    const k = makeKit({ start: NY, profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); px(k, SPY, '500.00', '500.05'); dollars(k, '3000.00')
    k.db.run(`UPDATE users SET profile_json = json_set(profile_json, '$.line', CAST(? AS BIGINT)) WHERE id = ?`, Number(g(k) - countedUsd(k.ctx.market, k.clock.now(), 150_000n, 'INR').counted), k.userId)
    const c = BigInt((await maxOrder(k.ctx, k.userId, SPY, 'buy', k.clock.now())).max)
    const raw = (x: bigint) => ({ kind: 'order', instrumentId: SPY, side: 'buy', type: 'market', currency: 'USD', amount: Number(x) })
    expect(await clean(k, raw(c))).toBe(true); expect(await clean(k, raw(c + 1n))).toBe(false)
    const a = order(k, 'capu', { instrumentId: SPY, type: 'market', currency: 'USD', amount: String(c) } as Partial<OrderParams> & { instrumentId: string }); for (let i = 0; i < 6; i++) { px(k, SPY, '500.00', '500.05'); await pass(k) }
    expect(['done', 'partial']).toContain(getAction(k.db, a.id)!.state)
    expect(g(k)).toBeGreaterThanOrEqual(line(k))
  }, 120_000)
})

describe('what the reviewer could not verify', () => {
  it('the fill gate, at a part fill, reads the same composition as the worst case: after each part, the worst case is the figure without this order less the rest still set aside at its estimate, and at or above the floor', async () => {
    // At unchanged prices each part's own figures differ from the placement estimate only by its charges: brokerage is charged per part
    // (five parts pay more than one order's ₹20 cap: FIN-A's FA-22, the orders lane's), which the gate counts with the fill's own figures.
    const k = makeKit({ start: IST, profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); px(k, ETF, '99.95', '100.00')
    k.venues.exchange!.partFillPaise = 2_000_000n
    const a = order(k, 'part', { instrumentId: ETF, type: 'limit', amount: '10000000', limitPrice: '100.00', validity: { kind: 'gtc' } } as Partial<OrderParams> & { instrumentId: string })
    await stepAllActions(k.ctx)
    for (let i = 0; i < 3; i++) {
      px(k, ETF, '99.95', '100.00'); await pass(k)
      const ref = `act:${a.id}`
      const rest = BigInt(k.db.get<{ t: string }>(`SELECT amount_text t FROM holds WHERE ref = ? AND released_at IS NULL`, ref)?.t ?? '0')
      const without = BigInt(worstCase(k.db, k.ctx.market, k.userId, k.clock.now(), undefined, getProfile(k.db, k.userId), { exceptHoldRef: ref }).gHat)
      expect(g(k)).toBe(without - (rest > 0n ? buyAtRisk(k.db, k.ctx.market, k.inst(ETF), rest, undefined, restOf(k, 'part', 10_000_000n)).atRisk : 0n))
      expect(g(k)).toBeGreaterThanOrEqual(line(k))
    }
    expect(getAction(k.db, a.id)!.state).not.toBe('blocked')
  }, 120_000)
  it('the owner\'s acknowledgement fills past the gate on the government-securities desk', async () => {
    const k = makeKit({ start: IST, profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); px(k, BILL, '98.50', '98.60')
    const a = acknowledgedOrder(k, 'ack-g', { instrumentId: BILL, type: 'limit', amount: '70000000', limitPrice: '98.00', validity: { kind: 'gtc' } } as Partial<OrderParams> & { instrumentId: string })
    await pass(k)
    expect(getAction(k.db, a.id)!.state).toBe('working')
    for (let i = 0; i < 20; i++) { px(k, BILL, '97.90', '98.00'); await pass(k) }
    expect(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = 'ack-g'`)!.n).toBeGreaterThan(0)
  }, 120_000)
  it('the owner\'s acknowledgement fills past the gate on the US desk', async () => {
    const k = makeKit({ start: NY, profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); px(k, SPY, '500.00', '500.05'); dollars(k, '3000.00')
    k.db.run(`UPDATE users SET profile_json = json_set(profile_json, '$.line', CAST(? AS BIGINT)) WHERE id = ?`, Number(g(k) - 1_000_00n), k.userId) // ₹1,000 of room
    const a = acknowledgedOrder(k, 'ack-u', { instrumentId: SPY, type: 'limit', currency: 'USD', amount: '100000', limitPrice: '490.00', validity: { kind: 'gtc' } } as Partial<OrderParams> & { instrumentId: string })
    await pass(k)
    expect(getAction(k.db, a.id)!.state).toBe('working')
    for (let i = 0; i < 10; i++) { px(k, SPY, '489.95', '490.00'); await pass(k) }
    expect(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = 'ack-u'`)!.n).toBeGreaterThan(0)
  }, 120_000)
  it('a rupee move with a US buy resting: the dollars set aside are counted at the new rate, and a fill that would then go below the floor waits', async () => {
    const k = makeKit({ start: NY, profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); px(k, SPY, '500.00', '500.05'); dollars(k, '3000.00')
    // R17 G-RATES2: a fresh reference prices only as ONE COMPLETE set, so the dollar's move comes with the set's other three, of the same instant
    const rate = (r: string) => { for (const [c, v] of Object.entries({ USD: r, EUR: '100.6385', GBP: '120.6841', JPY: '0.5738' })) k.market.update({ instrumentId: `ecb:${c}INR`, type: 'reference', price: v, sourceTs: k.clock.now(), precision: 'day', recvTs: k.clock.now(), provider: 'test-reference' }) }
    rate('83.50')
    k.db.run(`UPDATE users SET profile_json = json_set(profile_json, '$.line', CAST(? AS BIGINT)) WHERE id = ?`, Number(g(k) - countedUsd(k.ctx.market, k.clock.now(), 120_000n, 'INR').counted - 5_000_00n), k.userId)
    const a = order(k, 'us-r', { instrumentId: SPY, type: 'limit', currency: 'USD', amount: '100000', limitPrice: '490.00', validity: { kind: 'gtc' } } as Partial<OrderParams> & { instrumentId: string })
    await pass(k)
    expect(getAction(k.db, a.id)!.state).toBe('working')
    const held = BigInt(k.db.get<{ t: string }>(`SELECT amount_text t FROM holds WHERE ref = ? AND released_at IS NULL`, `act:${a.id}`)!.t)
    expect(BigInt(W(k).waiting)).toBe(countedUsd(k.ctx.market, k.clock.now(), held, 'INR').counted)
    rate('60.00') // the rupee strengthens: the dollars count for less, and so does everything they were counted for
    expect(BigInt(W(k).waiting)).toBe(countedUsd(k.ctx.market, k.clock.now(), held, 'INR').counted)
    for (let i = 0; i < 6; i++) { px(k, SPY, '489.95', '490.00'); rate('60.00'); await pass(k) }
    expect(g(k) >= line(k) || getAction(k.db, a.id)!.state === 'working').toBe(true)
  }, 120_000)
})

describe('the end of an Indian "day" order', () => {
  it('is the desk\'s close that day, not midnight India time', async () => {
    const k = makeKit({ start: IST }); px(k, ETF, '99.95', '100.00')
    const p = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: ETF, side: 'buy', type: 'limit', amount: 1_000_000, limitPrice: '95.00', validity: 'day' })
    const v = (JSON.parse(p.document) as { action: { params: { validity: { kind: string; expiresAt: number } } } }).action.params.validity
    expect(v).toEqual({ kind: 'day', expiresAt: sessionEndOf(k.inst(ETF), k.clock.now()) })
    expect(v.expiresAt).toBe(istInstant('2026-11-18', '15:30'))
    expect(v.expiresAt).not.toBe(istInstant('2026-11-19', '00:00'))
  })
})

describe('the floor as an engine invariant, with payments, a goal\'s set-aside, an instruction\'s runs, fund redemptions and the US desk', () => {
  function rng(seed: number) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let x = s; x = Math.imul(x ^ (x >>> 15), x | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296 } }
  it('no engine step takes the worst case below min(worst before, floor); the books reconcile after every step', async () => {
    const violations: string[] = []
    let steps = 0
    for (let seed = 1; seed <= 12; seed++) {
      const r = rng(seed)
      const us = seed % 3 === 0
      const k = makeKit({ start: us ? NY : IST, profile: { spending: 0 }, opening: ENDS_IN_DECEMBER })
      k.db.run(`INSERT INTO programs (id, user_id, kind, pillar, title, state, origin, created_at, updated_at) VALUES ('prg_goal', ?, 'goal', 'save', 'Holiday', 'active', 'owner', ?, ?)`, k.userId, k.clock.now(), k.clock.now())
      let p = 100, n = 0
      const quote = () => { px(k, ETF, (p - 0.05).toFixed(2), p.toFixed(2)); px(k, SPY, (p * 5 - 0.05).toFixed(2), (p * 5).toFixed(2)) }
      quote(); k.nav(FUND, '2026-11-17', '205.0000')
      if (us) dollars(k, '4000.00')
      const engine = async () => {
        const before = g(k), ln = line(k)
        quote(); await pass(k); steps++
        const after = g(k)
        if (verifyLedger(k.db, k.userId).length || reconcileUser(k.ctx, k.userId).breaks.length) throw new Error(`seed ${seed}: books do not reconcile`)
        const floor = before < ln ? before : ln
        if (after < floor) violations.push(`seed ${seed}: ${before} -> ${after} (floor ${ln})`)
      }
      for (let step = 0; step < 12; step++) {
        const x = r(), amt = 5_000_000 + Math.floor(r() * 30_000_000)
        if (us && x < 0.35) order(k, `u${seed}-${n++}`, { instrumentId: SPY, type: r() < 0.5 ? 'market' : 'limit', currency: 'USD', amount: String(Math.floor(amt / 500)), limitPrice: (p * 5 - 1).toFixed(2), validity: { kind: 'gtc' } } as Partial<OrderParams> & { instrumentId: string })
        else if (x < 0.25) order(k, `e${seed}-${n++}`, { instrumentId: ETF, type: 'market', amount: String(amt), maxSlippageBps: 100 })
        else if (x < 0.35) order(k, `f${seed}-${n++}`, { instrumentId: FUND, type: 'nav' as never, amount: String(amt) })
        else if (x < 0.45) pay(k, `p${seed}-${n++}`, Math.floor(amt / 3))
        else if (x < 0.52) pay(k, `g${seed}-${n++}`, Math.floor(amt / 5), { payeeHandle: 'goal@paperbank', payeeName: 'Holiday', purpose: 'goal', goalId: 'prg_goal' })
        else if (x < 0.6) createAction(k.ctx, { userId: k.userId, origin: 'program', kind: 'order', venue: k.inst(ETF).venue, economicId: `r${seed}-${n++}`, params: { instrumentId: ETF, side: 'buy', type: 'market', amount: String(amt), purpose: 'invest' } as OrderParams, approvalId: null })
        else if (x < 0.68) { const u = balance(k.db, k.userId, `pos:${FUND}`); if (u > 2n) k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-mf', economicId: `x${seed}-${n++}`, params: { instrumentId: FUND, side: 'sell', type: 'nav', qty: String(u / 2n), purpose: 'manual' } as OrderParams }) }
        else if (x < 0.85) { p = Math.max(60, Math.round((p + (r() < 0.5 ? -3 : 3)) * 100) / 100); quote(); continue } // a market step
        else { await nextDay(k); continue }
        await engine()
      }
    }
    expect(steps).toBeGreaterThan(60)
    expect(violations).toEqual([])
  }, 600_000)
})

describe('R15-FA-26: a crypto buy is estimated over the depth it will take, and its fill passes the engine\'s gate', () => {
  const BTC = 'coindcx:BTCINR'
  const setBook = (k: Kit, asks: [string, string][]) => { k.book(BTC, [['6499500.00', '1']], asks); k.quote('coindcx:USDTINR', 'bid', '99.95'); k.quote('coindcx:USDTINR', 'ask', '100.05'); k.quote('binance:BTCUSDT', 'bid', '64994'); k.quote('binance:BTCUSDT', 'ask', '65006') }
  const run = async (k: Kit, asks: [string, string][], rounds = 6) => { for (let i = 0; i < rounds; i++) { setBook(k, asks); await stepAllActions(k.ctx); await k.venues.crypto.tick(); await stepAllActions(k.ctx); k.clock.advance(1000) } }
  const capacityEdge = async (asks: [string, string][]) => {
    const k = makeKit({ start: IST, profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); setBook(k, asks)
    const c = BigInt((await maxOrder(k.ctx, k.userId, BTC, 'buy', k.clock.now())).max)
    const raw = (x: bigint) => ({ kind: 'order', instrumentId: BTC, side: 'buy', type: 'market', amount: Number(x), maxSlippageBps: 100 })
    expect(c).toBeGreaterThan(0n)
    expect(await clean(k, raw(c))).toBe(true); expect(await clean(k, raw(c + 1n))).toBe(false)
    const a = order(k, 'btc', { instrumentId: BTC, type: 'market', amount: String(c), maxSlippageBps: 100 })
    await run(k, asks)
    expect(['done', 'partial']).toContain(getAction(k.db, a.id)!.state)
    expect(g(k)).toBeGreaterThanOrEqual(line(k))
    return { k, c }
  }
  it('one deep level: the capacity line\'s largest buy fills within the floor', async () => { await capacityEdge([['6500500.00', '5']]) }, 120_000)
  it('several thin levels: the largest buy walks them and still fills within the floor', async () => {
    await capacityEdge([['6500500.00', '0.01'], ['6503000.00', '0.01'], ['6506000.00', '0.01'], ['6509000.00', '0.02'], ['6512000.00', '0.05']])
  }, 120_000)
  it('a book too thin to fill the order at all: it is refused at the sheet with that reason, and the capacity line offers only what the book holds', async () => {
    const k = makeKit({ start: IST, profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); setBook(k, [['6500500.00', '0.001']])
    const p = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: BTC, side: 'buy', type: 'market', amount: 2_000_000, maxSlippageBps: 100 })
    expect(p.refusal ?? '').toMatch(/order book as it stands cannot fill a purchase of ₹20,000/)
    const cap = await maxOrder(k.ctx, k.userId, BTC, 'buy', k.clock.now())
    expect(BigInt(cap.max)).toBeLessThan(2_000_000n)
    expect(BigInt(cap.max)).toBeLessThanOrEqual(660_000n) // 0.001 BTC at 65,00,500.00 is 6,500.50, plus the 0.5% fee: under 6,600
    expect(cap.text).toMatch(/as much as the order book as it stands can fill/)
  }, 120_000)
  it('a book that thins between the decision and the fill: the engine stops the fill with the reason, the order ends, and its money is released', async () => {
    const deep: [string, string][] = [['6500500.00', '5']], thinner: [string, string][] = [['6500500.00', '0.01'], ['6600000.00', '1']]
    const k = makeKit({ start: IST, profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); setBook(k, deep)
    const c = BigInt((await maxOrder(k.ctx, k.userId, BTC, 'buy', k.clock.now())).max)
    const a = order(k, 'btc-t', { instrumentId: BTC, type: 'market', amount: String(c), maxSlippageBps: 200 })
    await stepAllActions(k.ctx) // decided on the deep book: the money is set aside
    expect(getAction(k.db, a.id)!.state).toBe('working')
    await run(k, thinner) // the book thins: what was decided would now cost more than the room
    const st = getAction(k.db, a.id)!
    expect(st.state).not.toBe('working')
    // what happened, for the record: the venue order's end and reason
    const vo = k.db.get<{ state: string; r: string | null }>(`SELECT state, reject_reason r FROM pv_orders WHERE client_ref = 'btc-t'`)
    expect(vo?.state, `${st.state}: ${vo?.r}`).toBe('rejected')
    expect(vo?.r ?? '').toMatch(/^Not filled now: with this order counted as filled, your worst case is ₹[\d,.]+, below your floor of ₹5,00,000/)
    expect(g(k)).toBeGreaterThanOrEqual(line(k))
    expect(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM holds WHERE ref = ? AND released_at IS NULL`, `act:${a.id}`)!.n).toBe(0)
    if (k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = 'btc-t'`)!.n === 0) {
      expect(String(k.db.get<{ r: string | null }>(`SELECT reject_reason r FROM pv_orders WHERE client_ref = 'btc-t'`)?.r ?? st.error)).toMatch(/Not filled now|floor/)
    }
  }, 120_000)
})

describe('D-243 (b) at the edge on a Treasury bill and a bond', () => {
  for (const [what, id, bid, ask] of [['a Treasury bill', BILL, '98.50', '98.60'], ['a bond', 'gsec:GS2036', '101.00', '101.20']] as const) {
    it(`${what}: the largest order is accepted, one paisa more is not, and once filled at that moment's prices the floor holds`, async () => {
      const k = makeKit({ start: IST, profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); px(k, id, bid, ask)
      const c = BigInt((await maxOrder(k.ctx, k.userId, id, 'buy', k.clock.now())).max)
      const raw = (x: bigint) => ({ kind: 'order', instrumentId: id, side: 'buy', type: 'market', amount: Number(x), maxSlippageBps: 100 })
      expect(c).toBeGreaterThan(0n)
      expect(await clean(k, raw(c))).toBe(true); expect(await clean(k, raw(c + 1n))).toBe(false)
      const a = order(k, `cap-${id}`, { instrumentId: id, type: 'market', amount: String(c), maxSlippageBps: 100 }); for (let i = 0; i < 6; i++) { px(k, id, bid, ask); await pass(k) }
      expect(['done', 'partial']).toContain(getAction(k.db, a.id)!.state)
      expect(g(k)).toBeGreaterThanOrEqual(line(k))
    }, 120_000)
  }
})

const why = (k: Kit, eid: string) => { const r = k.db.get<{ state: string; r: string | null; m: string }>('SELECT state, reject_reason r, meta_json m FROM pv_orders WHERE client_ref = ?', eid); return r ? `${r.state}: ${r.r ?? ''} ${r.m}`.slice(0, 400) : 'no venue order' }
// The coordinator's small round after FIN-A's review (28 Nov 2026): the cases FIN-A had not tested.
describe('after FA-22: a crypto book that thins between the decision and the fill, on a limit and on a market order', () => {
  const BTC = 'coindcx:BTCINR'
  const setBook = (k: Kit, asks: [string, string][]) => { k.book(BTC, [['6499500.00', '1']], asks); k.quote('coindcx:USDTINR', 'bid', '99.95'); k.quote('coindcx:USDTINR', 'ask', '100.05'); k.quote('binance:BTCUSDT', 'bid', '64994'); k.quote('binance:BTCUSDT', 'ask', '65006') }
  const run = async (k: Kit, asks: [string, string][], rounds = 4) => { for (let i = 0; i < rounds; i++) { setBook(k, asks); await stepAllActions(k.ctx); await k.venues.crypto.tick(); await stepAllActions(k.ctx); k.clock.advance(1000) } }
  const vo = (k: Kit, eid: string) => k.db.get<{ state: string; r: string | null; m: string }>('SELECT state, reject_reason r, meta_json m FROM pv_orders WHERE client_ref = ?', eid)!
  const nFills = (k: Kit, eid: string) => k.db.get<{ n: number }>('SELECT COUNT(*) n FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = ?', eid)!.n
  const held = (k: Kit, id: string) => k.db.get<{ n: number }>('SELECT COUNT(*) n FROM holds WHERE ref = ? AND released_at IS NULL', `act:${id}`)!.n
  const deep: [string, string][] = [['6500500.00', '5']]
  it('a limit buy at the capacity edge: the book thins inside its limit, the engine stops the fill and it keeps resting with the reason and its money; when the book deepens again it fills within the floor', async () => {
    const k = makeKit({ start: IST, profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); setBook(k, deep)
    const c = BigInt((await maxOrder(k.ctx, k.userId, BTC, 'buy', k.clock.now())).max)
    const a = order(k, 'btc-l', { instrumentId: BTC, type: 'limit', amount: String(c), limitPrice: '6560000.00', validity: { kind: 'gtc' } })
    await stepAllActions(k.ctx)
    expect(getAction(k.db, a.id)!.state).toBe('working')
    await run(k, [['6500500.00', '0.0001'], ['6550000.00', '1']]) // inside the limit, but each unit now costs more than was decided
    expect(nFills(k, 'btc-l')).toBe(0)
    expect(getAction(k.db, a.id)!.state).toBe('working')
    expect(['accepted', 'open']).toContain(vo(k, 'btc-l').state)
    expect(String(JSON.parse(vo(k, 'btc-l').m).lastNote ?? '')).toMatch(/^Not filled now: with this order counted as filled, your worst case is ₹[\d,.]+, below your floor/)
    expect(held(k, a.id)).toBe(1)
    // no floor check here: the resting order is counted at its worst on the book as it stands (D-236), so the thinning itself, a market
    // move, lowers the worst case; nothing the engine did added to it, and it filled nothing
    await run(k, deep)
    expect(getAction(k.db, a.id)!.state).toBe('done')
    expect(held(k, a.id)).toBe(0)
    expect(g(k)).toBeGreaterThanOrEqual(line(k))
  }, 120_000)
  it('a market buy with room to spare: the book thins a little, the fill passes the gate at the worse price, and the floor holds', async () => {
    const k = makeKit({ start: IST, profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); setBook(k, deep)
    const c = BigInt((await maxOrder(k.ctx, k.userId, BTC, 'buy', k.clock.now())).max) / 2n
    const a = order(k, 'btc-m', { instrumentId: BTC, type: 'market', amount: String(c), maxSlippageBps: 200 })
    await stepAllActions(k.ctx)
    await run(k, [['6500500.00', '0.0001'], ['6520000.00', '1']])
    expect(getAction(k.db, a.id)!.state).toBe('done')
    expect(nFills(k, 'btc-m')).toBeGreaterThan(1) // walked both levels of the thinner book
    expect(held(k, a.id)).toBe(0)
    expect(g(k)).toBeGreaterThanOrEqual(line(k))
  }, 120_000)
  it('a market buy whose book thins below its size: it fills what the book offers, the gate counts that part with its own figures, the rest is cancelled and released', async () => {
    const k = makeKit({ start: IST, profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); setBook(k, deep)
    const c = BigInt((await maxOrder(k.ctx, k.userId, BTC, 'buy', k.clock.now())).max) / 2n
    const a = order(k, 'btc-s', { instrumentId: BTC, type: 'market', amount: String(c), maxSlippageBps: 200 })
    await stepAllActions(k.ctx)
    await run(k, [['6500500.00', '0.0005']])
    expect(vo(k, 'btc-s').state).toBe('partially_filled')
    expect(vo(k, 'btc-s').r).toMatch(/Filled what the book offered; the rest was cancelled/)
    expect(getAction(k.db, a.id)!.state).toBe('partial')
    expect(held(k, a.id)).toBe(0)
    expect(g(k)).toBeGreaterThanOrEqual(line(k))
  }, 120_000)
})

describe('after FA-22: an order\'s parts on two India days (the depository charge per security per day; brokerage at most ₹20 an order)', () => {
  const day2 = istInstant('2026-11-19', '10:30')
  const charges = (k: Kit, eid: string) => k.db.all<{ amount: number; fee: number; tax: number; d: string }>('SELECT f.amount, f.fee, f.tax, f.effective_date d FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = ? ORDER BY f.ts', eid)
  it('a sale filled one part on Wednesday and the rest on Thursday pays the depository charge once each day and brokerage capped once for the order', async () => {
    const k = makeKit({ start: IST, opening: ENDS_IN_DECEMBER }); px(k, ETF, '99.95', '100.00')
    order(k, 'own2', { instrumentId: ETF, type: 'market', amount: '16000000', maxSlippageBps: 100 }); for (let i = 0; i < 3; i++) { px(k, ETF, '99.95', '100.00'); await pass(k) }
    const units = k.db.get<{ t: string }>(`SELECT b.amount_text t FROM balances b JOIN accounts x ON x.id = b.account_id WHERE x.user_id = ? AND x.code = ?`, k.userId, `pos:${ETF}`)!.t
    k.venues.exchange!.partFillPaise = 5_000_000n // parts of at most ₹50,000
    const s = order(k, 'sale2', { instrumentId: ETF, side: 'sell', type: 'limit', qty: units, limitPrice: '105.00', validity: { kind: 'gtc' } })
    await pass(k)
    px(k, ETF, '105.00', '105.05'); await stepAllActions(k.ctx); await k.venues.exchange!.tick(); await stepAllActions(k.ctx) // one part on Wednesday
    for (let i = 0; i < 3; i++) { px(k, ETF, '99.95', '100.00'); await pass(k) } // the price leaves the limit for the rest of the day
    expect(charges(k, 'sale2').length, why(k, 'sale2')).toBe(1)
    k.clock.advance(day2 - k.clock.now())
    for (let i = 0; i < 8; i++) { px(k, ETF, '105.00', '105.05'); await pass(k) }
    const f = charges(k, 'sale2')
    expect(k.db.get<{ state: string }>("SELECT state FROM pv_orders WHERE client_ref = 'sale2'")!.state, why(k, 'sale2')).toBe('filled') // the action itself ends when the proceeds settle (T+1)
    expect(new Set(f.map((x) => x.d)).size).toBe(2)
    expect(f.length).toBeGreaterThan(2)
    const gross = f.reduce((t, x) => t + BigInt(x.amount), 0n), paid = f.reduce((t, x) => t + BigInt(x.fee) + BigInt(x.tax), 0n)
    const once = securityCosts(k.db, k.inst(ETF), 'sell', gross), dp = once.parts.find((p) => p.label === 'Depository charge')!.amount
    expect(once.parts.find((p) => p.label === 'Brokerage')!.amount).toBe(2000n) // the cap binds for the whole order
    expect(paid).toBe(once.fee + once.tax + dp) // one fill of the whole, plus the second day's depository charge
  }, 180_000)
  it('a buy filled across two days pays what one fill of the whole would (no depository charge on a buy), and every part passes the gate', async () => {
    const k = makeKit({ start: IST, opening: ENDS_IN_DECEMBER }); px(k, ETF, '99.95', '100.00')
    k.venues.exchange!.partFillPaise = 5_000_000n
    const a = order(k, 'buy2', { instrumentId: ETF, type: 'limit', amount: '15000000', limitPrice: '95.00', validity: { kind: 'gtc' } })
    await pass(k)
    px(k, ETF, '94.95', '95.00'); await stepAllActions(k.ctx); await k.venues.exchange!.tick(); await stepAllActions(k.ctx)
    for (let i = 0; i < 3; i++) { px(k, ETF, '99.95', '100.00'); await pass(k) }
    expect(charges(k, 'buy2').length).toBe(1)
    k.clock.advance(day2 - k.clock.now())
    for (let i = 0; i < 8; i++) { px(k, ETF, '94.95', '95.00'); await pass(k) }
    const f = charges(k, 'buy2')
    expect(getAction(k.db, a.id)!.state, why(k, 'buy2')).toBe('done')
    expect(new Set(f.map((x) => x.d)).size).toBe(2)
    const gross = f.reduce((t, x) => t + BigInt(x.amount), 0n), paid = f.reduce((t, x) => t + BigInt(x.fee) + BigInt(x.tax), 0n)
    const once = securityCosts(k.db, k.inst(ETF), 'buy', gross)
    expect(paid).toBe(once.fee + once.tax)
    expect(paid).toBeLessThanOrEqual(buyAtRisk(k.db, null, k.inst(ETF), 15_000_000n).charges) // never more than the order's terms
    expect(g(k)).toBeGreaterThanOrEqual(line(k))
  }, 180_000)
})

describe('after FA-22: the US desk fills an order whole (partFillPaise has no cap there)', () => {
  const nFills = (k: Kit, eid: string) => k.db.get<{ n: number }>('SELECT COUNT(*) n FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = ?', eid)!.n
  // the floor set well below: these cases are about the desk's whole fill, not the floor (which the cases above test on the US desk)
  const roomy = (k: Kit) => { k.db.run(`UPDATE users SET profile_json = json_set(profile_json, '$.line', CAST(? AS BIGINT)) WHERE id = ?`, Number(g(k) / 4n), k.userId) }
  const us = (p: Record<string, unknown>) => ({ instrumentId: SPY, currency: 'USD', ...p }) as Partial<OrderParams> & { instrumentId: string }
  it('a resting buy whose price falls well below its limit buys more shares, in one fill, and ends: what is left is less than one more share and its commission', async () => {
    const k = makeKit({ start: NY, profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); px(k, SPY, '500.00', '500.05'); dollars(k, '3000.00'); roomy(k)
    const a = order(k, 'us-low', us({ type: 'limit', amount: '200000', limitPrice: '490.00', validity: { kind: 'gtc' } }))
    await pass(k)
    for (let i = 0; i < 4; i++) { px(k, SPY, '449.95', '450.00'); await pass(k) }
    expect(nFills(k, 'us-low'), why(k, 'us-low')).toBe(1)
    expect(getAction(k.db, a.id)!.state).toBe('done')
    const f = k.db.get<{ qty: string; amount: number; fee: number }>("SELECT CAST(f.qty AS TEXT) qty, f.amount, f.fee FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = 'us-low'")!
    expect(BigInt(f.qty)).toBe(4n) // $2,000 buys 4 shares at $450 (4 at the limit of $490 too, but 4 at $450 leaves $198.19)
    expect(200_000n - BigInt(f.amount) - BigInt(f.fee)).toBeLessThan(45_000n + 100n)
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM holds WHERE ref = ? AND released_at IS NULL', `act:${a.id}`)!.n).toBe(0)
  }, 120_000)
  it('a resting sale of several shares fills whole in one fill when its price comes', async () => {
    const k = makeKit({ start: NY, profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); px(k, SPY, '500.00', '500.05'); dollars(k, '3000.00'); roomy(k)
    order(k, 'us-own', us({ type: 'market', amount: '250000' })); for (let i = 0; i < 3; i++) { px(k, SPY, '500.00', '500.05'); await pass(k) }
    const units = k.db.get<{ t: string }>(`SELECT b.amount_text t FROM balances b JOIN accounts x ON x.id = b.account_id WHERE x.user_id = ? AND x.code = ?`, k.userId, `pos:${SPY}`)!.t
    expect(BigInt(units)).toBe(4n)
    const s = order(k, 'us-sale', us({ side: 'sell', type: 'limit', qty: units, limitPrice: '510.00', validity: { kind: 'gtc' } }))
    await pass(k)
    for (let i = 0; i < 4; i++) { px(k, SPY, '510.00', '510.05'); await pass(k) }
    expect(nFills(k, 'us-sale'), `${why(k, 'us-own')} | ${why(k, 'us-sale')}`).toBe(1)
    expect(k.db.get<{ state: string }>("SELECT state FROM pv_orders WHERE client_ref = 'us-sale'")!.state).toBe('filled')
    expect(getAction(k.db, s.id)!.state).not.toBe('partial')
  }, 120_000)
  it('the sheet: a limit order says it fills whole or not at all; there is no book, so the whole is assumed to fill at the price shown; an amount under one share is refused', async () => {
    const k = makeKit({ start: NY, profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); px(k, SPY, '500.00', '500.05'); dollars(k, '3000.00'); roomy(k)
    const p = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: SPY, side: 'buy', type: 'limit', currency: 'USD', amount: 200_000, limitPrice: '500.05', validity: 'gtc' })
    const text = p.lines.map((l) => `${l.label}: ${l.value}. ${l.note ?? ''}`).join('\n')
    expect(text).toMatch(/fills whole or not at all/)
    expect(text).not.toMatch(/depth|order book|available size/i) // measured: nothing on the sheet says how much is on offer at that price
    const a = order(k, 'us-big', us({ type: 'market', amount: '200000' })); for (let i = 0; i < 3; i++) { px(k, SPY, '500.00', '500.05'); await pass(k) }
    expect(nFills(k, 'us-big')).toBe(1)
    expect(getAction(k.db, a.id)!.state).toBe('done')
    await expect(previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: SPY, side: 'buy', type: 'market', currency: 'USD', amount: 40_000 })).rejects.toThrow(/buys less than one share once its commission is taken from it/)
  }, 120_000)
})
