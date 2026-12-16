/**
 * Resting limit orders on the two Indian paper desks (R15, orders lane): the paper exchange (shares, ETFs) and the paper
 * government-securities desk (a bill, a bond). They rest until they fill, expire or are cancelled, may fill in parts, and are
 * checked again at every fill. Prices here are fixtures that exercise the rules; the desks are paper and say so.
 *
 * Hand figures. NIFTYBEES, bid 99.95 / ask 100.00, Wed 18 Nov 2026 10:30 IST (open).
 * Costs (terms table): brokerage 0.03% capped at Rs 20, exchange 0.00307% + SEBI 0.0001%, GST 18% on those, stamp duty 0.015% on a buy.
 * One pass fills at most Rs 50,000 of value (securities.ts IN_PART_FILL_PAISE): 500 units at Rs 100.00.
 */
import { describe, expect, it } from 'vitest'
import { istInstant, AppError } from './core.ts'
import { cancelAction, getAction, stepAllActions } from './execute.ts'
import { available, balance, verifyLedger } from './ledger.ts'
import { previewAction } from './owner.ts'
import { maxOrder } from './capacity.ts'
import { verifyChain } from './receipts.ts'
import { securityCosts, sessionOf, settlementInstant } from './securities.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import type { OrderParams } from './types.ts'
import { venueHolding } from './venues.ts'

const ETF = 'xchg:NIFTYBEES'
const BILL = 'gsec:TB91'
const WED_10 = istInstant('2026-11-18', '10:30')
const px = (k: Kit, id: string, bid: string, ask: string): void => { k.quote(id, 'bid', bid); k.quote(id, 'ask', ask) }
const params = (p: Partial<OrderParams> & { instrumentId: string; side: 'buy' | 'sell' }): OrderParams => ({ type: 'limit', purpose: 'manual', ...p } as OrderParams)
// R17 (the floor lane, P8): signed knowingly for the second floor figure (the worst case less the example household's ₹1,20,000 of instalments
// due after the next 30 days), which a purchase of more than ₹1,20,000 of an index ETF goes below. This file is about part fills; the first
// floor check and every other check are as they were.
function owner(k: Kit, eid: string, p: OrderParams) {
  return k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(p.instrumentId).venue, economicId: eid, params: p }, { acknowledged: { belowFloorWithLaterDues: true } })
}
const desk = (k: Kit, id: string) => (k.inst(id).venue === 'paper-gsec' ? k.venues.debt! : k.venues.exchange!)
const bank = (k: Kit) => balance(k.db, k.userId, 'bank')
const free = (k: Kit) => available(k.db, k.userId, 'bank')
const units = (k: Kit, id = ETF) => balance(k.db, k.userId, `pos:${id}`)
const freeUnits = (k: Kit, id = ETF) => available(k.db, k.userId, `pos:${id}`)
const fills = (k: Kit, id = ETF) => k.db.all<{ qty: string; price: string; amount: string; fee: string; tax: string; cash_at: number | null }>(
  `SELECT CAST(qty AS TEXT) qty, price, CAST(amount AS TEXT) amount, CAST(fee AS TEXT) fee, CAST(tax AS TEXT) tax, cash_at FROM pv_fills WHERE user_id = ? AND instrument_id = ? ORDER BY ts, rowid`, k.userId, id)
const holds = (k: Kit) => k.db.all<{ ref: string; t: string }>('SELECT ref, amount_text t FROM holds WHERE user_id = ? AND released_at IS NULL', k.userId)
const sound = (k: Kit) => { expect(verifyLedger(k.db, k.userId)).toEqual([]); expect(verifyChain(k.db, k.userId).ok).toBe(true) }
/** One pass of the engine and the Indian desks, advancing the clock a little. */
async function pass(k: Kit, stepMs = 1000): Promise<void> {
  await stepAllActions(k.ctx); await k.venues.exchange!.tick(); await k.venues.debt!.tick(); await stepAllActions(k.ctx); k.clock.advance(stepMs)
}
const feed = (k: Kit, id: string, bid: string, ask: string): void => px(k, id, bid, ask)

describe('a resting limit order on the Indian desks', () => {
  it('rests with its reason while the price is above the limit, sets money aside, and never fills above the limit', async () => {
    const k = makeKit({ start: WED_10 }); px(k, ETF, '99.95', '100.00')
    const before = bank(k)
    const a = owner(k, 'r1', params({ instrumentId: ETF, side: 'buy', amount: '100000', limitPrice: '95.00', validity: { kind: 'gtc' } }))
    await pass(k, 2000)
    expect(getAction(k.db, a.id)!.state).toBe('working')
    expect(bank(k)).toBe(before) // nothing left the bank
    expect(free(k)).toBe(before - 100_000n) // Rs 1,000.00 is set aside
    expect(holds(k)).toEqual([{ ref: `act:${a.id}`, t: '100000' }])
    for (const ask of ['99.00', '96.00', '95.01']) { px(k, ETF, '94.00', ask); await pass(k); expect(fills(k), `ask ${ask}`).toEqual([]) }
    expect(String(desk(k, ETF).get('r1')!.meta.lastNote)).toMatch(/Waiting for the price to reach your limit of 95.00/)
    px(k, ETF, '94.90', '95.00'); await pass(k)
    expect(fills(k)).toHaveLength(1); expect(fills(k)[0]!.price).toBe('95.00'); expect(Number(fills(k)[0]!.price)).toBeLessThanOrEqual(95)
    sound(k)
  })

  it('rests while the exchange is shut, and fills when it opens; a market order is refused', async () => {
    const k = makeKit({ start: istInstant('2026-11-18', '16:00') }); px(k, ETF, '99.95', '100.00')
    const sheet = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: ETF, side: 'buy', amount: 100_000, type: 'market' })
    expect((sheet as { refusal?: string }).refusal).toMatch(/The exchange is closed/)
    const lim = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: ETF, side: 'buy', amount: 100_000, type: 'limit', limitPrice: '100.00', validity: 'gtc' })
    expect((lim as { refusal?: string }).refusal).toBeUndefined()
    const a = owner(k, 'shut', params({ instrumentId: ETF, side: 'buy', amount: '100000', limitPrice: '100.00', validity: { kind: 'gtc' } }))
    await pass(k, 2000); expect(getAction(k.db, a.id)!.state).toBe('working'); expect(fills(k)).toEqual([])
    expect(String(desk(k, ETF).get('shut')!.meta.lastNote)).toBe('Waiting for the exchange to open.')
    k.clock.set(istInstant('2026-11-19', '09:20')); px(k, ETF, '99.95', '100.00')
    await pass(k, 1000); await pass(k, 1000)
    expect(fills(k)).toHaveLength(1)
    sound(k)
  })

  it('never fills on a price that is stale or crossed, whatever the limit; it rests with the reason, then fills on a good price', async () => {
    const k = makeKit({ start: WED_10 }); px(k, ETF, '99.95', '100.50')
    owner(k, 's1', params({ instrumentId: ETF, side: 'buy', amount: '100000', limitPrice: '100.00', validity: { kind: 'gtc' } }))
    await pass(k, 1000) // it rests
    k.clock.advance(60_000) // no new price
    await pass(k); expect(fills(k)).toEqual([])
    expect(String(desk(k, ETF).get('s1')!.meta.lastNote)).toMatch(/fresh price/)
    px(k, ETF, '101.00', '100.00') // a crossed book is not a price to fill on
    await pass(k); expect(fills(k)).toEqual([])
    expect(String(desk(k, ETF).get('s1')!.meta.lastNote)).toMatch(/not usable for a fill now \(Crossed\)/)
    px(k, ETF, '99.95', '100.00'); await pass(k); expect(fills(k)).toHaveLength(1)
  })

  it('fills in parts, one per pass, each with its own charges, and the rest keeps resting until the budget is used', async () => {
    const k = makeKit({ start: WED_10 }); px(k, ETF, '99.95', '100.00')
    const a = owner(k, 'p1', params({ instrumentId: ETF, side: 'buy', amount: '12000000', limitPrice: '100.00', validity: { kind: 'gtc' } })) // Rs 1,20,000.00
    await pass(k, 2000)
    // By hand, part 1: 500 units x 100.00 = 50,000.00 = 5,000,000 paise.
    let f = fills(k); expect(f).toHaveLength(1); expect(f[0]).toMatchObject({ qty: '500', price: '100.00', amount: '5000000' })
    const c1 = securityCosts(k.db, k.inst(ETF), 'buy', 5_000_000n)
    expect(BigInt(f[0]!.fee)).toBe(c1.fee); expect(BigInt(f[0]!.tax)).toBe(c1.tax) // brokerage capped at Rs 20, stamp 0.015% = 750
    expect(getAction(k.db, a.id)!.state).toBe('working') // the rest still rests
    expect(units(k)).toBe(500n)
    const left1 = 12_000_000n - 5_000_000n - c1.fee - c1.tax
    expect(holds(k)).toEqual([{ ref: `act:${a.id}`, t: String(left1) }]) // set aside = what the fills have not yet taken
    await pass(k); await pass(k); await pass(k)
    f = fills(k); expect(f.length).toBeGreaterThanOrEqual(3)
    const cost = f.reduce((s, x) => s + BigInt(x.amount) + BigInt(x.fee) + BigInt(x.tax), 0n)
    expect(cost).toBeLessThanOrEqual(12_000_000n) // no fill beyond the signed amount, charges included
    expect(getAction(k.db, a.id)!.state).toBe('done')
    expect(holds(k)).toEqual([]) // what was left is free again, to the paisa
    expect(free(k)).toBe(bank(k)); expect(units(k)).toBe(f.reduce((s, x) => s + BigInt(x.qty), 0n))
    sound(k)
  })

  it('a part fill of a sale settles on its own T+1 day, and each part has its own line in the record', async () => {
    const k = makeKit({ start: WED_10 }); px(k, ETF, '99.95', '100.00')
    owner(k, 'b', params({ instrumentId: ETF, side: 'buy', amount: '5600000', limitPrice: '100.00', validity: { kind: 'gtc' } })); await pass(k, 2000); await pass(k)
    const held = units(k); expect(held).toBeGreaterThan(540n)
    px(k, ETF, '100.00', '100.05')
    const s = owner(k, 's', params({ instrumentId: ETF, side: 'sell', qty: String(held), limitPrice: '100.00', validity: { kind: 'gtc' } }))
    await pass(k, 2000)
    expect(freeUnits(k)).toBe(0n); expect(getAction(k.db, s.id)!.state).toBe('working') // the holding is set aside from the moment it rests
    await pass(k); await pass(k)
    const sells = k.db.all<{ qty: string; cash_at: number; fee: string }>(`SELECT CAST(qty AS TEXT) qty, cash_at, CAST(fee AS TEXT) fee FROM pv_fills WHERE user_id = ? AND side = 'sell' ORDER BY ts, rowid`, k.userId)
    expect(sells.length).toBe(2) // 500, then the rest
    expect(sells[0]!.qty).toBe('500')
    const day = '2026-11-19' // T+1 from Wed 18 Nov
    for (const x of sells) expect(x.cash_at).toBe(settlementInstant('2026-11-18', 1)), expect(x.cash_at).toBe(istInstant(day, '10:00'))
    expect(sells.every((x) => BigInt(x.fee) > 0n)).toBe(true) // each part has its own charges, with the depository's charge once for each
    expect(getAction(k.db, s.id)!.state).toBe('working') // proceeds are on their way
    k.clock.set(istInstant(day, '10:05')); await pass(k)
    expect(getAction(k.db, s.id)!.state).toBe('done')
    expect(venueHolding(k.db, k.userId, ETF)).toBe(units(k))
    expect(balance(k.db, k.userId, 'recv:mf')).toBe(0n)
    sound(k)
  })

  it('expires at the time chosen: what has not filled is cancelled and what was set aside is free again to the paisa', async () => {
    const k = makeKit({ start: WED_10 }); px(k, ETF, '99.95', '100.00')
    const before = free(k)
    const until = istInstant('2026-11-18', '14:00')
    const a = owner(k, 'e1', params({ instrumentId: ETF, side: 'buy', amount: '100000', limitPrice: '90.00', validity: { kind: 'until', expiresAt: until } }))
    await pass(k, 2000); expect(free(k)).toBe(before - 100_000n)
    k.clock.set(until - 1000); px(k, ETF, '99.95', '100.00'); await pass(k, 500); expect(getAction(k.db, a.id)!.state).toBe('working')
    k.clock.set(until + 1000); px(k, ETF, '99.95', '100.00'); await pass(k)
    const row = getAction(k.db, a.id)!
    expect(row.state).toBe('expired'); expect(row.result.releasedPaise).toBe('100000')
    expect(free(k)).toBe(before); expect(holds(k)).toEqual([]); expect(fills(k)).toEqual([])
    sound(k)
  })

  it('an expiry after a part fill keeps what filled, releases only the rest, and ends as a partly done order', async () => {
    const k = makeKit({ start: WED_10 }); px(k, ETF, '99.95', '100.00')
    const until = istInstant('2026-11-18', '14:00')
    const a = owner(k, 'e2', params({ instrumentId: ETF, side: 'buy', amount: '12000000', limitPrice: '100.00', validity: { kind: 'until', expiresAt: until } }))
    await pass(k, 2000)
    expect(fills(k)).toHaveLength(1)
    px(k, ETF, '99.95', '100.50') // the price leaves the limit: nothing more fills
    await pass(k); expect(fills(k)).toHaveLength(1)
    const c = securityCosts(k.db, k.inst(ETF), 'buy', 5_000_000n)
    k.clock.set(until + 5000); px(k, ETF, '99.95', '100.50'); await pass(k)
    const row = getAction(k.db, a.id)!
    expect(row.state).toBe('partial'); expect(row.result.expired).toBe(true)
    expect(row.result.releasedPaise).toBe(String(12_000_000n - 5_000_000n - c.fee - c.tax))
    expect(units(k)).toBe(500n); expect(holds(k)).toEqual([]); expect(free(k)).toBe(bank(k))
    sound(k)
  })

  it('the owner cancels a resting order at any time without a new approval; everything set aside is free again', async () => {
    const k = makeKit({ start: WED_10 }); px(k, ETF, '99.95', '100.00')
    const before = free(k)
    const a = owner(k, 'c1', params({ instrumentId: ETF, side: 'buy', amount: '12000000', limitPrice: '100.00', validity: { kind: 'gtc' } }))
    await pass(k, 2000); expect(fills(k)).toHaveLength(1)
    const approvals = k.db.get<{ n: number }>('SELECT COUNT(*) n FROM approvals')!.n
    const done = cancelAction(k.ctx, k.userId, a.id)
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM approvals')!.n).toBe(approvals)
    expect(done.state).toBe('partial'); expect(holds(k)).toEqual([]); expect(free(k)).toBe(bank(k))
    expect(before - bank(k)).toBe(BigInt(fills(k)[0]!.amount) + BigInt(fills(k)[0]!.fee) + BigInt(fills(k)[0]!.tax))
    await pass(k); expect(fills(k)).toHaveLength(1) // a cancelled order never fills again
    sound(k)
  })

  it('a resting sale sets its holding aside: it cannot be sold twice, and cancelling frees it', async () => {
    const k = makeKit({ start: WED_10 }); px(k, ETF, '99.95', '100.00')
    owner(k, 'b1', params({ instrumentId: ETF, side: 'buy', amount: '2000000', limitPrice: '100.00', type: 'limit', validity: { kind: 'gtc' } })); await pass(k, 2000)
    const have = units(k); expect(have).toBeGreaterThan(0n)
    const s = owner(k, 's1', params({ instrumentId: ETF, side: 'sell', qty: String(have), limitPrice: '120.00', validity: { kind: 'gtc' } })); await pass(k, 2000)
    expect(freeUnits(k)).toBe(0n)
    await expect(previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: ETF, side: 'sell', qty: '1', type: 'limit', limitPrice: '120.00', validity: 'gtc' })).rejects.toMatchObject({ code: 'insufficient_holding' })
    cancelAction(k.ctx, k.userId, s.id); expect(freeUnits(k)).toBe(have)
    sound(k)
  })

  it('the government desk rests too, in its own lots of 100, on its own hours, and settles T+1', async () => {
    const k = makeKit({ start: istInstant('2026-11-18', '09:30') }); px(k, BILL, '98.50', '98.55')
    const a = owner(k, 'g1', params({ instrumentId: BILL, side: 'buy', amount: '5000000', limitPrice: '98.00', validity: { kind: 'gtc' } }))
    await pass(k, 2000); expect(getAction(k.db, a.id)!.state).toBe('working'); expect(fills(k, BILL)).toEqual([])
    px(k, BILL, '97.90', '97.95'); await pass(k); await pass(k)
    const f = fills(k, BILL); expect(f.length).toBeGreaterThanOrEqual(1)
    for (const x of f) { expect(BigInt(x.qty) % 100n).toBe(0n); expect(Number(x.price)).toBeLessThanOrEqual(98) }
    expect(units(k, BILL)).toBe(f.reduce((s, x) => s + BigInt(x.qty), 0n))
    expect(sessionOf(k.inst(BILL), istInstant('2026-11-18', '16:30')).open).toBe(true) // its own hours (to 17:00), not the exchange's
    sound(k)
  })

  it('a stop order is not offered on these desks: refused at the sheet, and by the desk', async () => {
    const k = makeKit({ start: WED_10 }); px(k, ETF, '99.95', '100.00')
    await expect(previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: ETF, side: 'sell', qty: '1', type: 'stop', stopPrice: '90.00' })).rejects.toBeInstanceOf(AppError)
    const o = k.venues.exchange!.submit({ clientRef: 'stop1', userId: k.userId, instrumentId: ETF, side: 'sell', type: 'stop', qty: 1n, stopPrice: '90.00' })
    expect(o.state).toBe('rejected'); expect(o.rejectReason).toMatch(/market and limit orders only/)
  })

  it('an instruction does not place a resting order: the engine refuses it, whatever it asks', async () => {
    const k = makeKit({ start: WED_10 }); px(k, ETF, '99.95', '100.00')
    const { createAction } = await import('./execute.ts')
    const before = free(k)
    const a = createAction(k.ctx, { userId: k.userId, origin: 'program', kind: 'order', venue: 'paper-exchange', economicId: 'ins1', params: params({ instrumentId: ETF, side: 'buy', amount: '100000', limitPrice: '100.00', validity: { kind: 'gtc' } }) })
    await pass(k, 2000)
    const row = getAction(k.db, a.id)!
    expect(['blocked', 'rejected', 'cancelled']).toContain(row.state)
    expect(JSON.stringify(row.policy)).toMatch(/resting-owner-only/)
    expect(free(k)).toBe(before); expect(holds(k)).toEqual([])
  })

  it('refuses at the sheet, with the engine\'s own reason, an order beyond what can be put in; the capacity figure stays true while an order rests', async () => {
    const k = makeKit({ start: WED_10 }); px(k, ETF, '99.95', '100.00')
    const total = free(k)
    const why = async (raw: Record<string, unknown>): Promise<string> => { try { return (await previewAction(k.ctx, k.userId, raw as never) as { refusal?: string }).refusal ?? '' } catch (e) { return (e as Error).message } }
    expect(await why({ kind: 'order', instrumentId: ETF, side: 'buy', amount: Number(total) + 100, type: 'limit', limitPrice: '100.00', validity: 'gtc' })).toMatch(/available.*needs|needed.*available/)
    const cap0 = await maxOrder(k.ctx, k.userId, ETF, 'buy', k.clock.now())
    const a = owner(k, 'cap1', params({ instrumentId: ETF, side: 'buy', amount: '5000000', limitPrice: '90.00', validity: { kind: 'gtc' } })); await pass(k, 2000)
    const cap1 = await maxOrder(k.ctx, k.userId, ETF, 'buy', k.clock.now())
    expect(BigInt(cap1.max)).toBeLessThanOrEqual(free(k)); expect(BigInt(cap1.max)).toBeLessThanOrEqual(BigInt(cap0.max)) // the floor and the reserve count the held money as the US desk's do
    expect(free(k)).toBe(total - 5_000_000n)
    expect(await why({ kind: 'order', instrumentId: ETF, side: 'buy', amount: Number(free(k) + 1n), type: 'limit', limitPrice: '90.00', validity: 'gtc' })).toMatch(/available.*needs/) // money set aside is not free to use
    expect(await why({ kind: 'order', instrumentId: ETF, side: 'buy', amount: Number(BigInt(cap1.max)), type: 'limit', limitPrice: '90.00', validity: 'gtc' })).toBe('')
    cancelAction(k.ctx, k.userId, a.id)
    const cap2 = await maxOrder(k.ctx, k.userId, ETF, 'buy', k.clock.now()); expect(cap2.max).toBe(cap0.max)
  })

  it('no fill exceeds the signed terms: the sum of every fill stays inside the amount, each at or inside the limit', async () => {
    const k = makeKit({ start: WED_10 }); px(k, ETF, '99.95', '100.00')
    owner(k, 'sig', params({ instrumentId: ETF, side: 'buy', amount: '7777777', limitPrice: '100.00', validity: { kind: 'gtc' } }))
    for (let i = 0; i < 6; i++) { px(k, ETF, '99.00', i % 2 ? '100.00' : '99.50'); await pass(k) }
    const f = fills(k); expect(f.length).toBeGreaterThan(1)
    expect(f.reduce((s, x) => s + BigInt(x.amount) + BigInt(x.fee) + BigInt(x.tax), 0n)).toBeLessThanOrEqual(7_777_777n)
    for (const x of f) expect(Number(x.price)).toBeLessThanOrEqual(100)
  })
})

describe('a desk marks only its own fills settled', () => {
  it('the Indian exchange\'s pass leaves a US fill due later untouched, and marks its own when due', async () => {
    const k = makeKit({ start: WED_10 })
    const now = k.clock.now()
    const o = (id: string, venue: string): void => { k.db.run(`INSERT INTO pv_orders (id, venue, client_ref, user_id, instrument_id, side, type, qty, state, created_at, updated_at, meta_json) VALUES (?, ?, ?, ?, ?, 'sell', 'market', 1, 'filled', ?, ?, '{}')`, id, venue, id, k.userId, venue === 'paper-us-exchange' ? 'xus:SPY' : ETF, now, now) }
    const f = (id: string, order: string, at: number): void => { k.db.run(`INSERT INTO pv_fills (id, order_id, user_id, instrument_id, side, ts, qty, price, amount, fee, tax, cash_at, cash_done) VALUES (?, ?, ?, 'x', 'sell', ?, 1, '1', 1, 0, 0, ?, 0)`, id, order, k.userId, now, at) }
    o('o_in', 'paper-exchange'); o('o_us', 'paper-us-exchange'); o('o_gs', 'paper-gsec')
    f('f_in', 'o_in', now + 1000); f('f_us', 'o_us', now + 3_600_000); f('f_gs', 'o_gs', now + 1000)
    k.clock.advance(5000); await k.venues.exchange!.tick()
    const done = (id: string) => k.db.get<{ d: number }>('SELECT cash_done d FROM pv_fills WHERE id = ?', id)!.d
    expect([done('f_in'), done('f_us'), done('f_gs')]).toEqual([1, 0, 0]) // the exchange marks its own only
    await k.venues.debt!.tick(); expect(done('f_gs')).toBe(1); expect(done('f_us')).toBe(0)
    k.clock.advance(3_600_000); await k.venues.usExchange!.tick(); expect(done('f_us')).toBe(1)
  })
})

describe('the signed terms bind every fill', () => {
  it('an order on an approval that does not state its terms never rests: another limit price, another amount, or a session-only approval', async () => {
    const { createAction } = await import('./execute.ts')
    const { createApproval, confirmApproval } = await import('./approvals.ts')
    const k = makeKit({ start: WED_10 }); px(k, ETF, '99.95', '100.00')
    const real = params({ instrumentId: ETF, side: 'buy', amount: '100000', limitPrice: '90.00', validity: { kind: 'gtc' } })
    const doc = (p: OrderParams, eid: string): string => JSON.stringify({ v: 1, economicId: eid, action: { kind: 'order', venue: 'paper-exchange', params: p } })
    // (a) signed for 90.00, carried out at 100.00; (b) signed for Rs 1,000, carried out for Rs 10,000
    for (const [eid, signed, run] of [['f1', real, { ...real, limitPrice: '100.00' }], ['f2', real, { ...real, amount: '1000000' }]] as const) {
      const a = createAction(k.ctx, { userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-exchange', economicId: eid, params: run as OrderParams, approvalId: k.approveOwner(`action:${eid}`, doc(signed, eid)) })
      await pass(k, 2000)
      expect(['blocked', 'rejected', 'cancelled', 'failed']).toContain(getAction(k.db, a.id)!.state)
    }
    // (c) an approval row confirmed by a session only, with no passkey proof
    const ap = createApproval(k.db, k.userId, { purpose: 'action', subject: 'action:f3', document: doc(real, 'f3'), requiresStepUp: false }, k.clock.now())
    confirmApproval(k.db, k.userId, ap.id, { method: 'session', docHash: ap.doc_hash }, k.clock.now())
    const c = createAction(k.ctx, { userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-exchange', economicId: 'f3', params: real, approvalId: ap.id })
    await pass(k, 2000)
    expect(['blocked', 'rejected', 'cancelled', 'failed']).toContain(getAction(k.db, c.id)!.state)
    expect(holds(k)).toEqual([]); expect(k.venues.exchange!.get('f1')).toBeUndefined(); expect(k.venues.exchange!.get('f2')).toBeUndefined(); expect(k.venues.exchange!.get('f3')).toBeUndefined()
    expect(free(k)).toBe(bank(k)); expect(fills(k)).toEqual([])
  })

  it('a fill outside the signed terms is not booked: a price above the signed limit, or more than the signed amount, ends the order and frees what it set aside', async () => {
    const k = makeKit({ start: WED_10 }); px(k, ETF, '99.95', '100.00')
    const a = owner(k, 'sg1', params({ instrumentId: ETF, side: 'buy', amount: '100000', limitPrice: '90.00', validity: { kind: 'gtc' } }))
    await pass(k, 2000); expect(getAction(k.db, a.id)!.state).toBe('working')
    // a writer to the desk's own row raises the limit, so the desk would fill at 100.00, above the 90.00 that was signed
    k.db.run("UPDATE pv_orders SET limit_price = '120.00' WHERE client_ref = 'sg1'")
    await pass(k); await pass(k)
    const row = getAction(k.db, a.id)!
    expect(row.state).toBe('failed'); expect(String(row.error)).toMatch(/outside the terms you signed/)
    expect(balance(k.db, k.userId, `pos:${ETF}`)).toBe(0n); expect(holds(k)).toEqual([]); expect(free(k)).toBe(bank(k))
    expect(k.venues.exchange!.get('sg1')!.state).not.toBe('new') // the desk's order is ended, so nothing more fills
    sound(k)
  })
})

describe('what a resting order sets aside is conserved over any sequence of place, part fill, cancel and expiry', () => {
  // A small deterministic generator, so a failing sequence can be replayed from its seed.
  const rng = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32)
  for (const seed of [1, 7, 42, 2026, 31337, 9001, 123456, 777]) {
    it(`seed ${seed}: ledger, holds and positions reconcile after every step and nothing is counted twice`, async () => {
      const r = rng(seed)
      const k = makeKit({ start: WED_10 }); px(k, ETF, '99.95', '100.00')
      const ids: string[] = []
      let n = 0
      const check = (): void => {
        expect(verifyLedger(k.db, k.userId)).toEqual([])
        // every open hold is exactly one open order's reservation, and equals what that order's budget has not yet taken
        const open = k.db.all<{ id: string; side: string; amount: string | null; qty: string | null; ts: number }>(
          `SELECT a.id, json_extract(a.params_json, '$.side') side, json_extract(a.params_json, '$.amount') amount, json_extract(a.params_json, '$.qty') qty, 0 ts FROM actions a WHERE a.user_id = ? AND a.state IN ('working', 'submitting')`, k.userId)
        const hs = holds(k)
        const money = hs.filter((h) => open.find((o) => `act:${o.id}` === h.ref && o.side === 'buy'))
        expect(new Set(hs.map((h) => h.ref)).size).toBe(hs.length) // nothing is held twice
        let heldMoney = 0n, heldUnits = 0n
        for (const h of hs) {
          const o = open.find((x) => `act:${x.id}` === h.ref); expect(o, `hold ${h.ref} belongs to an open order`).toBeDefined()
          const vo = desk(k, ETF).get(getAction(k.db, o!.id)!.economic_id)!
          if (o!.side === 'buy') { expect(BigInt(h.t)).toBe(vo.amount! - vo.filledAmount - vo.fees - vo.taxes); heldMoney += BigInt(h.t) }
          else { expect(BigInt(h.t)).toBe(vo.qty! - vo.filledQty); heldUnits += BigInt(h.t) }
        }
        expect(money.length).toBe(open.filter((o) => o.side === 'buy').length)
        expect(free(k)).toBe(bank(k) - heldMoney); expect(freeUnits(k)).toBe(units(k) - heldUnits)
        expect(venueHolding(k.db, k.userId, ETF)).toBe(units(k)) // the desk's own book and the ledger agree
        expect(balance(k.db, k.userId, 'bank')).toBeGreaterThanOrEqual(0n)
        // a sale's cash is marked done exactly when its ledger entry posts: never before, never missing after the pass
        for (const f of k.db.all<{ id: string; cash_done: number; cash_at: number | null }>(`SELECT id, cash_done, cash_at FROM pv_fills WHERE user_id = ? AND side = 'sell'`, k.userId)) {
          const posted = !!k.db.get('SELECT 1 FROM entries WHERE user_id = ? AND ref = ?', k.userId, `cash:${f.id}`)
          expect(posted, `fill ${f.id}: entry posted iff cash_done`).toBe(f.cash_done === 1)
          if (f.cash_done === 1) expect(f.cash_at!).toBeLessThanOrEqual(k.clock.now())
        }
      }
      for (let step = 0; step < 24; step++) {
        const roll = r()
        const ask = (95 + Math.floor(r() * 10)).toFixed(2)
        px(k, ETF, (Number(ask) - 0.05).toFixed(2), ask)
        if (roll < 0.35) {
          const buy = units(k) === 0n || r() < 0.6
          const p = buy ? params({ instrumentId: ETF, side: 'buy', amount: String(100_000 + Math.floor(r() * 12_000_000)), limitPrice: (96 + Math.floor(r() * 8)).toFixed(2), validity: r() < 0.4 ? { kind: 'until', expiresAt: k.clock.now() + (5 + Math.floor(r() * 20)) * 1000 } : { kind: 'gtc' } })
            : params({ instrumentId: ETF, side: 'sell', qty: String(1 + Math.floor(r() * Math.max(1, Number(freeUnits(k))))), limitPrice: (96 + Math.floor(r() * 8)).toFixed(2), validity: { kind: 'gtc' } })
          if (!buy && freeUnits(k) <= 0n) continue
          try { ids.push(owner(k, `o${n++}`, p).id) } catch (e) { if (!(e instanceof AppError)) throw e }
        } else if (roll < 0.5 && ids.length) {
          const id = ids[Math.floor(r() * ids.length)]!
          try { cancelAction(k.ctx, k.userId, id) } catch (e) { if (!(e instanceof AppError)) throw e }
        }
        await pass(k, 1000 + Math.floor(r() * 4000))
        check()
      }
      // end every order, and the books are whole: nothing is held, free equals the balance, units are what the fills made
      for (const id of ids) { try { cancelAction(k.ctx, k.userId, id) } catch (e) { if (!(e instanceof AppError)) throw e } }
      await pass(k); check()
      expect(holds(k)).toEqual([]); expect(free(k)).toBe(bank(k)); expect(freeUnits(k)).toBe(units(k))
      expect(verifyChain(k.db, k.userId).ok).toBe(true)
      expect(ids.length).toBeGreaterThan(3); expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM pv_fills')!.n).toBeGreaterThan(2) // the sequence did something
    })
  }
})

describe('the fill gate runs in the household\'s home currency (D-250)', () => {
  it('a gate that writes money text does not fail the fill for want of a home-currency scope', async () => {
    const { setFillGate } = await import('./venues.ts')
    const { homeMoneyExact } = await import('../shared/home-money.ts')
    const k = makeKit({ start: WED_10 }); px(k, ETF, '99.95', '100.00')
    setFillGate(() => { homeMoneyExact(12_345n); return null })
    try {
      owner(k, 'hc1', params({ instrumentId: ETF, side: 'buy', amount: '100000', limitPrice: '100.00', validity: { kind: 'gtc' } }))
      await pass(k, 2000); await pass(k)
      expect(String(desk(k, ETF).get('hc1')!.meta.lastNote ?? '')).not.toMatch(/Not evaluated/)
      expect(fills(k)).toHaveLength(1)
    } finally { setFillGate(null) }
  })
})
