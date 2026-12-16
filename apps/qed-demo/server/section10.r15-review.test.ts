/**
 * R15 FIN-A review, mandate section 10 items left "not verified" (29 Nov 2026): (1) a cancel on the Indian desk, (2) a fund redemption
 * and a payment against the floor, including the mandate's USD 99,800 against a USD 100,000 floor in a dollar household, (3) a refusal at
 * the fill or at sending, after the market moved, names the move. Same-model-family reviewer, not an external audit. SYNTHETIC prices.
 *
 *   npx vitest run server/section10.r15-review.test.ts --maxWorkers=2
 */
import { describe, expect, it } from 'vitest'
import { istInstant } from './core.ts'
import { cancelAction, createAction, getAction, stepAllActions } from './execute.ts'
import { getProfile } from './household.ts'
import { householdHome, inHomeCurrency } from './home-currency.ts'
import { available, balance, heldAmount, verifyLedger } from './ledger.ts'
import { decide } from './policy.ts'
import { type Kit, makeKit } from './testkit.ts'
import type { OrderParams, PaymentParams } from './types.ts'
import { worstCase } from './valuation.ts'

const ETF = 'xchg:NIFTYBEES', FUND = 'amfi:120716', LIQUID = 'amfi:118701'
const IST = istInstant('2026-11-18', '10:30')
const W = (k: Kit) => worstCase(k.db, k.ctx.market, k.userId, k.clock.now(), undefined, getProfile(k.db, k.userId))
const g = (k: Kit) => BigInt(W(k).gHat)
const line = (k: Kit) => BigInt(W(k).line)
const setLine = (k: Kit, v: bigint) => k.db.run(`UPDATE users SET profile_json = json_set(profile_json, '$.line', CAST(? AS BIGINT)) WHERE id = ?`, Number(v), k.userId)
const px = (k: Kit, id: string, bid: string, ask: string): void => { for (const [type, price] of [['bid', bid], ['ask', ask]] as const) k.market.update({ instrumentId: id, type, price, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' }) }
const pass = async (k: Kit): Promise<void> => { await stepAllActions(k.ctx); await k.venues.exchange!.tick(); await k.venues.debt!.tick(); await k.venues.funds.tick(); await k.venues.rail.tick(); await stepAllActions(k.ctx); k.clock.advance(1000) }
// R17 (the floor lane, P8): this file is about the first floor check with orders resting. The owner's purchases are signed knowingly for
// the second (the worst case less the example household's ₹1,20,000 of instalments due after the next 30 days), so each test exercises the
// first as written, with the order in fact resting; nothing here acknowledges the first.
const KNOWING = { acknowledged: { belowFloorWithLaterDues: true as const } }
const order = (k: Kit, eid: string, p: Partial<OrderParams> & { instrumentId: string }) => k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(p.instrumentId).venue, economicId: eid, params: { side: 'buy', purpose: 'manual', ...p } as OrderParams }, KNOWING)
const entries = (k: Kit) => k.db.get<{ n: number }>('SELECT COUNT(*) n FROM entries WHERE user_id = ?', k.userId)!.n
const floorCheck = (k: Kit, id: string) => decide(k.ctx, getAction(k.db, id)!, k.clock.now()).checks.find((c) => c.name === 'worst-case-stays-above-floor')
/** A payment an instruction makes (origin 'program'): no owner acknowledgement can take it below the floor. */
const programPay = (k: Kit, eid: string, amount: bigint) => createAction(k.ctx, { userId: k.userId, origin: 'program', kind: 'payment', venue: 'paper-rail', economicId: eid, params: { payeeHandle: 'shop@paper', payeeName: 'Shop', amount: String(amount), purpose: 'spend' } as PaymentParams })

describe('(1) a cancel on the Indian desk', () => {
  it('a resting buy cancelled before any fill: the money set aside comes back exactly, nothing is charged, the worst case is as before', async () => {
    const k = makeKit({ start: IST }); px(k, ETF, '99.95', '100.00')
    const bank0 = balance(k.db, k.userId, 'bank'), free0 = available(k.db, k.userId, 'bank'), g0 = g(k), e0 = entries(k)
    const a = order(k, 'rest', { instrumentId: ETF, type: 'limit', amount: '30500000', limitPrice: '95.00', validity: { kind: 'gtc' } } as never); await pass(k)
    expect(getAction(k.db, a.id)!.state).toBe('working')
    expect(free0 - available(k.db, k.userId, 'bank')).toBe(30_500_000n) // set aside
    expect(g(k)).toBeLessThan(g0) // and counted against the floor while it rests
    cancelAction(k.ctx, k.userId, a.id); for (let i = 0; i < 3; i++) { px(k, ETF, '99.95', '100.00'); await pass(k) }
    expect([balance(k.db, k.userId, 'bank'), available(k.db, k.userId, 'bank'), heldAmount(k.db, k.userId, 'bank'), g(k), entries(k)]).toEqual([bank0, free0, 0n, g0, e0])
    expect(verifyLedger(k.db, k.userId)).toEqual([])
  }, 60_000)
  it('a resting sell cancelled: the units set aside come back exactly, nothing is charged', async () => {
    const k = makeKit({ start: IST }); px(k, ETF, '99.95', '100.00')
    order(k, 'b', { instrumentId: ETF, type: 'market', amount: '10000000', maxSlippageBps: 100 }); for (let i = 0; i < 4; i++) { px(k, ETF, '99.95', '100.00'); await pass(k) }
    const pos = `pos:${ETF}`, units = balance(k.db, k.userId, pos), bank0 = balance(k.db, k.userId, 'bank'), e0 = entries(k), g0 = g(k)
    expect(units).toBeGreaterThan(0n)
    const s = order(k, 's', { instrumentId: ETF, side: 'sell', type: 'limit', qty: String(units), limitPrice: '120.00', validity: { kind: 'gtc' } } as never); await pass(k)
    expect(getAction(k.db, s.id)!.state).toBe('working')
    expect(available(k.db, k.userId, pos)).toBe(0n)
    cancelAction(k.ctx, k.userId, s.id); for (let i = 0; i < 3; i++) { px(k, ETF, '99.95', '100.00'); await pass(k) }
    expect([balance(k.db, k.userId, pos), available(k.db, k.userId, pos), balance(k.db, k.userId, 'bank'), entries(k), g(k)]).toEqual([units, units, bank0, e0, g0])
  }, 60_000)
})

describe('(2) a redemption and a payment against the floor', () => {
  it('a payment an instruction makes: one paisa inside the room is allowed, one paisa past it is refused (rupee household)', async () => {
    const k = makeKit({ start: IST, profile: { spending: 0 } })
    const room = g(k) - line(k)
    expect(floorCheck(k, programPay(k, 'p-in', room).id)?.ok).toBe(true)
    expect(floorCheck(k, programPay(k, 'p-out', room + 1n).id)?.ok).toBe(false)
  })
  it('the mandate\'s example in a dollar household: a payment leaving USD 99,800.00 against a USD 100,000.00 floor is refused; one leaving USD 100,000.00 is allowed', async () => {
    const k = makeKit({ start: IST, profile: { spending: 0, homeCurrency: 'USD' } as never })
    const w0 = g(k); setLine(k, 10_000_000n) // USD 100,000.00 in cents
    expect(householdHome(k.db, k.userId)).toBe('USD')
    expect(w0, 'the kit holds more than USD 100,000.00 at its worst').toBeGreaterThan(10_000_000n)
    const at = await inHomeCurrency('USD', () => floorCheck(k, programPay(k, 'u-at', w0 - 10_000_000n).id))
    const short = await inHomeCurrency('USD', () => floorCheck(k, programPay(k, 'u-short', w0 - 9_980_000n).id))
    expect([at?.ok, short?.ok]).toEqual([true, false])
    expect(short?.detail).toMatch(/USD 99,800\.00/)
    expect(short?.detail).toMatch(/USD 100,000\.00/)
  })
  it('a fund redemption never lowers the worst case, so the floor check that sales skip (policy.ts: !(order && !isBuy)) has nothing to stop: struck proceeds >= the fund counted at its worst (an equity fund, and a liquid fund inside its exit-load days)', async () => {
    for (const id of [FUND, LIQUID]) {
      const k = makeKit({ start: IST, profile: { spending: 0 } }); k.nav(id, '2026-11-17', '205.0000')
      order(k, 'f', { instrumentId: id, type: 'nav' as never, amount: '10000000' }); await pass(k)
      k.nav(id, '2026-11-18', '205.0000'); k.clock.advance(istInstant('2026-11-19', '10:30') - k.clock.now()); for (let i = 0; i < 3; i++) await pass(k)
      const units = balance(k.db, k.userId, `pos:${id}`); expect(units).toBeGreaterThan(0n)
      const before = g(k)
      order(k, 'r', { instrumentId: id, side: 'sell', type: 'nav' as never, qty: String(units) }); await pass(k)
      k.nav(id, '2026-11-19', '205.0000'); k.clock.advance(istInstant('2026-11-20', '10:30') - k.clock.now()); k.nav(id, '2026-11-20', '205.0000'); for (let i = 0; i < 4; i++) await pass(k)
      expect(balance(k.db, k.userId, `pos:${id}`), id).toBe(0n)
      expect(g(k), `${id}: worst case after the redemption`).toBeGreaterThanOrEqual(before)
    }
  }, 120_000)
})

describe('(3) a refusal after the market moved names the move', () => {
  // hold ₹2,00,000.00 of NIFTYBEES at 100.00; room set to ₹1,00,000.00; a resting buy of ₹2,00,000.00 at 30.00 fits when it is decided;
  // the price falls from 100.00 to 30.00, which takes the worst case below the floor; the fill is refused. The person should read why.
  it('FINDING R15-FA-35 (Medium; a mandate section 10 requirement, no money at risk): the sentence on a resting buy not filled after a fall names the price then and now and what the fall did to the worst case (FAILS today: only the worst case and the floor)', async () => {
    const k = makeKit({ start: IST, profile: { line: 30_000_000 } }); px(k, ETF, '99.95', '100.00')
    order(k, 'h1', { instrumentId: ETF, type: 'market', amount: '20000000', maxSlippageBps: 100 }); for (let i = 0; i < 6; i++) { px(k, ETF, '99.95', '100.00'); await pass(k) }
    setLine(k, g(k) - 10_000_000n)
    const r = order(k, 'r2', { instrumentId: ETF, type: 'limit', amount: '20000000', limitPrice: '30.00', validity: { kind: 'gtc' } } as never); await pass(k)
    expect(getAction(k.db, r.id)!.state).toBe('working')
    px(k, ETF, '29.95', '30.00'); for (let i = 0; i < 10; i++) await pass(k)
    const a = getAction(k.db, r.id)!
    const note = (JSON.parse(k.db.get<{ m: string }>("SELECT meta_json m FROM pv_orders WHERE client_ref = 'r2'")!.m) as { lastNote?: string }).lastNote ?? ''
    expect(k.db.get<{ n: number }>("SELECT COUNT(*) n FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = 'r2'")!.n, 'not filled').toBe(0)
    const said = JSON.stringify({ error: a.error, note })
    expect(said, 'the fill was refused on the floor').toMatch(/below your floor/)
    expect(said, `what the person reads: ${note}`).toMatch(/100\.00/) // the price when it was decided
    expect(said).toMatch(/(?:to|now) (?:₹\s?)?30\.00|30\.00 now/) // the price now
  }, 120_000)
  it('FINDING R15-FA-35: an approved market buy refused at sending after a fall names the price at approval and the price now (FAILS today)', async () => {
    const k = makeKit({ start: IST, profile: { line: 30_000_000 } }); px(k, ETF, '99.95', '100.00')
    order(k, 'h1', { instrumentId: ETF, type: 'market', amount: '20000000', maxSlippageBps: 100 }); for (let i = 0; i < 6; i++) { px(k, ETF, '99.95', '100.00'); await pass(k) }
    setLine(k, g(k) - 5_000_000n)
    // approved while it fits (₹1,00,000.00 puts about ₹25,000.00 at risk)
    const m = k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(ETF).venue, economicId: 'm2', params: { instrumentId: ETF, side: 'buy', type: 'market', amount: '10000000', maxSlippageBps: 100, purpose: 'manual' } as OrderParams })
    px(k, ETF, '79.95', '80.00') // before it is sent the holding falls 20%
    for (let i = 0; i < 3; i++) await pass(k)
    const a = getAction(k.db, m.id)!
    expect(a.state, a.error ?? '').toBe('blocked')
    expect(a.error ?? '', 'refused on the floor').toMatch(/floor/)
    expect(a.error ?? '', `what the person reads: ${a.error}`).toMatch(/100\.00/)
    expect(a.error ?? '').toMatch(/80\.00/)
  }, 120_000)
})
