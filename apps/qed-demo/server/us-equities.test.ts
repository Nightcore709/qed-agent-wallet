/**
 * US shares and ETFs on the paper US exchange (R14, priority 5, capability 1): the session and its holidays, T+1, the desk's
 * fills and its resting limit orders, the money (a US-dollar balance filled by the existing FX desk, never rupees), the kernel's
 * independent checks, the worst case, a US-dollar household, the provenance labels, and the observed-price adapter's refusal
 * without a key. Prices are fixtures; no network is used.
 */
import { confirmPrepared } from './us-test-helpers.ts'
import { describe, expect, it } from 'vitest'
import { confirmApproval } from './approvals.ts'
import { createAction, getAction, stepAllActions } from './execute.ts'
import { balancesByCurrency, convertApproved, lrsStatus, prepareConversion } from './fx.ts'
import { getProfile, saveProfile } from './household.ts'
import { balance, verifyLedger } from './ledger.ts'
import { previewAction, submitApprovedAction } from './owner.ts'
import { verifyChain } from './receipts.ts'
import { reconcileUser } from './recon.ts'
import { NOT_OFFERED, sessionOf, settlementInstant } from './securities.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import { FLOOR_LATER_CHECK } from './policy.ts'
import type { OrderParams } from './types.ts'
import { FINNHUB, FinnhubProvider, NO_KEY_REASON, NO_PERMISSION_REASON, observedUsPrices } from './us-prices.ts'
import { NYSE_HOLIDAYS, usClosedText, usCosts, usSession, usSessionEnd, usSettlementDate, usSettlementInstant } from './us-equities.ts'
import { holdings, worstCase } from './valuation.ts'
import { venueHolding } from './venues.ts'
import { addWatch, watchlistView } from './watchlist.ts'
import { SecuritiesProvider } from './securities.ts'
import { approveWithPasskey } from './test-passkey.ts'

const SPY = 'xus:SPY', AAPL = 'xus:AAPL'
/** Wed 18 Nov 2026, 11:00 New York time (EST): the exchange is open, and the recorded FBIL rate of that day is in force. */
const WED_11_NY = Date.parse('2026-11-18T16:00:00Z')
const at = (iso: string): number => Date.parse(iso)

const kitOpen = (opts: Parameters<typeof makeKit>[0] = {}): Kit => makeKit({ start: WED_11_NY, ...opts })
function px(k: Kit, id = SPY, bid = '500.00', ask = '500.05'): void {
  // the synthetic feed's own provider name, so the sheet labels them as the desk's synthetic prices
  for (const [type, price] of [['bid', bid], ['ask', ask]] as const) k.market.update({ instrumentId: id, type, price, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' })
}
const approve = (k: Kit, q: { approvalId: string; docHash: string }): void => { confirmPrepared(k, q) }
/** Dollars into the US-dollar balance the only way a rupee household gets them: the paper FX desk's quoted, approved conversion. */
function buyDollars(k: Kit, dollars: string): void {
  const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: dollars, fixed: 'buy' })
  approve(k, q); convertApproved(k.ctx, k.userId, q.approvalId)
}
const usdBal = (k: Kit): bigint => balance(k.db, k.userId, 'bank:USD')
const bankBal = (k: Kit): bigint => balance(k.db, k.userId, 'bank')
// R17 (the floor lane, P8): counting this household's ₹1,20,000 of instalments that fall due after the next 30 days, a purchase of $1,000
// or more of a US share takes its worst case below its floor, so the sheet now warns of it and the owner signs it knowingly. A test whose
// purchase must go through signs so; the first floor check and every other check are as they were.
const KNOWING = { acknowledged: { belowFloorWithLaterDues: true as const } }
function order(k: Kit, eid: string, p: Partial<OrderParams> & { instrumentId: string; side: 'buy' | 'sell' }, origin: 'owner' | 'program' = 'owner', signed?: typeof KNOWING) {
  const params: OrderParams = { type: 'market', currency: 'USD', purpose: 'manual', ...p } as OrderParams
  // R15 AUTHFIX: an owner's order under a passkey-signed document of exactly this order (server/testkit.ts ownerAction)
  return origin === 'owner' ? k.ownerAction({ userId: k.userId, origin, kind: 'order', venue: 'paper-us-exchange', economicId: eid, params }, signed)
    : createAction(k.ctx, { userId: k.userId, origin, kind: 'order', venue: 'paper-us-exchange', economicId: eid, params, approvalId: null })
}
const checks = (k: Kit, id: string) => getAction(k.db, id)!.policy.checks ?? []
const failed = (k: Kit, id: string): string[] => checks(k, id).filter((c) => !c.ok).map((c) => c.name)
const sound = (k: Kit) => { expect(verifyLedger(k.db, k.userId)).toEqual([]); expect(verifyChain(k.db, k.userId).ok).toBe(true) }

describe('what is offered, and how it is labelled', () => {
  it('offers six US instruments quoted in US dollars, and no longer lists US shares as not offered', () => {
    const k = kitOpen()
    for (const t of ['AAPL', 'MSFT', 'NVDA', 'SPY', 'QQQ', 'VTI']) {
      const i = k.inst(`xus:${t}`)
      expect(i.tradable).toBe(1); expect(i.venue).toBe('paper-us-exchange'); expect(i.quote_asset).toBe('USD'); expect(i.meta.zone).toBe('America/New_York')
      expect(i.meta.anchor!.basis).toBe('round') // a round number chosen by QED, never presented as the real price
      expect(i.provider).toBe('synthetic-markets')
    }
    expect(k.inst(SPY).kind).toBe('etf'); expect(k.inst(AAPL).kind).toBe('equity')
    expect(NOT_OFFERED.map((x) => x.id)).not.toContain('us-equities')
  })
  it('states each rule with its status: the hours are checked against nyse.com (26 Nov 2026); the commission and the 10:00 hand-over are QED\'s modelling', () => {
    const k = kitOpen()
    const row = (id: string) => k.db.get<{ status: string; source: string }>('SELECT status, source FROM terms WHERE id = ?', id)!
    expect(row('rule.us.hours').status).toBe('verified'); expect(row('rule.us.hours').source).toMatch(/nyse\.com\/markets\/hours-calendars.*26 Nov 2026/)
    expect(row('fee.us.commission').status).toBe('modelled')
    expect(row('rule.us.settlement').status).toBe('modelled'); expect(row('rule.us.settlement').source).toMatch(/SEC release 2023-29.*QED's modelling choice/)
  })
})

describe('the session: New York hours, the holiday list, and T+1', () => {
  it('opens 9:30 to 16:00 New York time in both winter and summer time', () => {
    const k = kitOpen()
    const ny = (iso: string) => sessionOf(k.inst(SPY), at(iso)).open
    expect(ny('2026-11-18T14:29:00Z')).toBe(false); expect(ny('2026-11-18T14:30:00Z')).toBe(true) // EST: 9:30 is 14:30 UTC
    expect(ny('2026-11-18T20:59:00Z')).toBe(true); expect(ny('2026-11-18T21:00:00Z')).toBe(false)
    expect(ny('2027-07-14T13:29:00Z')).toBe(false); expect(ny('2027-07-14T13:30:00Z')).toBe(true) // EDT: 9:30 is 13:30 UTC
    expect(ny('2026-11-21T16:00:00Z')).toBe(false) // a Saturday
  })
  it('is closed on a holiday, says which, and opens at the next trading day', () => {
    expect(NYSE_HOLIDAYS['2026-11-26']).toBe('Thanksgiving Day')
    const s = usSession(at('2026-11-26T16:00:00Z'))
    expect(s.open).toBe(false); expect(s.why).toBe('holiday'); expect(s.holiday).toBe('Thanksgiving Day')
    expect(new Date(s.nextOpenAt!).toISOString()).toBe('2026-11-27T14:30:00.000Z')
    expect(usClosedText(at('2026-11-26T16:00:00Z'))).toMatch(/closed today for Thanksgiving Day.*checked 26 Nov 2026/)
  })
  it('closes at 1:00 pm on an early-close day, and treats dates past its calendar as closed, never open', () => {
    expect(usSession(at('2026-11-27T17:59:00Z')).open).toBe(true); expect(usSession(at('2026-11-27T18:00:00Z')).open).toBe(false)
    const far = usSession(at('2028-03-01T16:00:00Z'))
    expect(far.open).toBe(false); expect(far.why).toBe('calendar')
  })
  it('settles T+1 on US business days: a Wednesday sale before Thanksgiving settles on Friday, at 10:00 New York time', () => {
    expect(usSettlementDate('2026-11-25', 1)).toBe('2026-11-27')
    expect(usSettlementDate('2026-11-20', 1)).toBe('2026-11-23')
    expect(new Date(usSettlementInstant('2026-11-25', 1)).toISOString()).toBe('2026-11-27T15:00:00.000Z')
    expect(new Date(settlementInstant('2026-11-20', 1)).toISOString()).toBe('2026-11-23T04:30:00.000Z') // the Indian desks are unchanged
  })
  it('"until the end of the day" for a US order is the session\'s close, not midnight India time', () => {
    expect(new Date(usSessionEnd(at('2026-11-18T16:00:00Z'))!).toISOString()).toBe('2026-11-18T21:00:00.000Z')
    expect(new Date(usSessionEnd(at('2026-11-25T22:00:00Z'))!).toISOString()).toBe('2026-11-27T18:00:00.000Z') // after Wednesday's close: Friday's early close
  })
  it('costs: a modelled commission of 0.10%, at least $1.00', () => {
    expect(usCosts(10_000n).fee).toBe(100n); expect(usCosts(500_000n).fee).toBe(500n); expect(usCosts(0n).fee).toBe(0n)
    expect(usCosts(100_000n).parts[0]!.label).toContain('modelled')
  })
})

describe('the desk: fills, limits, validity and expiry', () => {
  it('fills a market buy at the ask in whole shares with the commission inside the amount, and refuses it when closed', async () => {
    const k = kitOpen(); px(k)
    const o = k.venues.usExchange!.submit({ clientRef: 'u1', userId: k.userId, instrumentId: SPY, side: 'buy', type: 'market', amount: 100_000n })
    expect(o.state).toBe('new')
    await k.venues.usExchange!.tick()
    const f = k.venues.usExchange!.get('u1')!
    expect(f.state).toBe('filled'); expect(f.fills[0]!.qty).toBe(1n); expect(f.fills[0]!.price).toBe('500.05')
    expect(f.fills[0]!.amount + f.fills[0]!.fee + f.fills[0]!.tax).toBeLessThanOrEqual(100_000n)
    expect(f.fills[0]!.fee).toBeGreaterThanOrEqual(100n)
    k.clock.set(at('2026-11-26T16:00:00Z')); px(k) // Thanksgiving
    const closed = k.venues.usExchange!.submit({ clientRef: 'u2', userId: k.userId, instrumentId: SPY, side: 'buy', type: 'market', amount: 100_000n })
    expect(closed.state).toBe('rejected'); expect(closed.rejectReason).toMatch(/Thanksgiving/)
  })
  it('a limit buy rests, waits for the price, fills at the displayed price once it is at the limit, and a limit placed while shut rests until open', async () => {
    const k = kitOpen(); px(k, SPY, '500.00', '500.05')
    const o = k.venues.usExchange!.submit({ clientRef: 'l1', userId: k.userId, instrumentId: SPY, side: 'buy', type: 'limit', limitPrice: '495.00', amount: 100_000n })
    expect(o.state).toBe('new')
    await k.venues.usExchange!.tick()
    expect(k.venues.usExchange!.get('l1')!.state).toBe('new') // price above the limit: it waits
    expect(k.venues.usExchange!.get('l1')!.meta.lastNote).toMatch(/limit of 495.00/)
    k.clock.advance(1000); px(k, SPY, '494.00', '494.50')
    await k.venues.usExchange!.tick()
    const f = k.venues.usExchange!.get('l1')!
    expect(f.state).toBe('filled'); expect(f.fills[0]!.price).toBe('494.50') // at the displayed price, which is better than the limit
    // placed while the exchange is shut: accepted, and it does nothing until the open
    k.clock.set(at('2026-11-26T16:00:00Z')); px(k, SPY, '490.00', '490.50')
    const rest = k.venues.usExchange!.submit({ clientRef: 'l2', userId: k.userId, instrumentId: SPY, side: 'buy', type: 'limit', limitPrice: '495.00', amount: 100_000n })
    expect(rest.state).toBe('new')
    await k.venues.usExchange!.tick()
    expect(k.venues.usExchange!.get('l2')!.state).toBe('new'); expect(k.venues.usExchange!.get('l2')!.meta.lastNote).toMatch(/open/)
    k.clock.set(at('2026-11-27T14:35:00Z')); px(k, SPY, '490.00', '490.50')
    await k.venues.usExchange!.tick()
    expect(k.venues.usExchange!.get('l2')!.state).toBe('filled')
  })
  it('a limit order with a time to stand until expires, and what was reserved is free again', async () => {
    const k = kitOpen(); px(k); buyDollars(k, '2000.00')
    const before = usBalAvail(k)
    const until = WED_11_NY + 3_600_000
    const a = order(k, 'ex1', { instrumentId: SPY, side: 'buy', type: 'limit', limitPrice: '400.00', amount: '100000', validity: { kind: 'until', expiresAt: until } }, 'owner', KNOWING)
    await settle(k, 3)
    expect(getAction(k.db, a.id)!.state).toBe('working')
    expect(usBalAvail(k)).toBe(before - 100_000n)
    k.clock.set(until + 1000); px(k)
    await settle(k, 3)
    const done = getAction(k.db, a.id)!
    expect(done.state).toBe('expired')
    expect(usBalAvail(k)).toBe(before) // the reservation is freed exactly once
    sound(k)
  })
  it('rejects a limit order with no price, and a market order that names a time to stand until', () => {
    const k = kitOpen(); px(k)
    expect(k.venues.usExchange!.submit({ clientRef: 'b1', userId: k.userId, instrumentId: SPY, side: 'buy', type: 'limit', amount: 100_000n }).state).toBe('rejected')
    expect(k.venues.usExchange!.submit({ clientRef: 'b2', userId: k.userId, instrumentId: SPY, side: 'buy', type: 'market', amount: 100_000n, expiresAt: WED_11_NY + 9_999_999 }).rejectReason).toMatch(/resting order/)
    expect(k.venues.usExchange!.submit({ clientRef: 'b3', userId: k.userId, instrumentId: SPY, side: 'buy', type: 'stop' as never, amount: 100_000n }).state).toBe('rejected')
  })
})
const usBalAvail = (k: Kit): bigint => balance(k.db, k.userId, 'bank:USD') - heldIn(k, 'bank:USD')
function heldIn(k: Kit, code: string): bigint {
  const r = k.db.get<{ s: string | null }>(`SELECT amount_sum(h.amount_text) s FROM holds h JOIN accounts a ON a.id = h.account_id WHERE a.user_id = ? AND a.code = ? AND h.released_at IS NULL`, k.userId, code)
  return BigInt(r?.s ?? '0')
}

describe('paying: from the US-dollar balance the FX desk filled, never from rupees', () => {
  it('a rupee household changes rupees into dollars first (spread, fee and the remittance count shown there), then buys with the dollars; the purchase counts nothing more', async () => {
    const k = kitOpen(); px(k)
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '2000.00', fixed: 'buy' })
    expect(q.quote.spreadBps).toBeGreaterThan(0); expect(BigInt(q.quote.fee.minor)).toBeGreaterThan(0n)
    approve(k, q); convertApproved(k.ctx, k.userId, q.approvalId)
    const counted = lrsStatus(k.db, k.userId, k.clock.now()).usedCents
    expect(counted).toBeGreaterThanOrEqual(200_000n)
    const bank0 = bankBal(k)
    const a = order(k, 'buy1', { instrumentId: SPY, side: 'buy', amount: '120000' }, 'owner', KNOWING)
    await settle(k, 4)
    const done = getAction(k.db, a.id)!
    expect(done.state).toBe('done')
    expect(bankBal(k)).toBe(bank0) // not a rupee left the bank account
    const fill = k.venues.usExchange!.get(done.economic_id)!.fills[0]!
    expect(usdBal(k)).toBe(200_000n - fill.amount - fill.fee - fill.tax)
    expect(balance(k.db, k.userId, `pos:${SPY}`)).toBe(fill.qty)
    expect(lrsStatus(k.db, k.userId, k.clock.now()).usedCents).toBe(counted) // buying a share is not another conversion
    expect(done.result.currency).toBe('USD'); expect(done.result.movedPaise).toBeUndefined()
    expect(reconcileUser(k.ctx, k.userId).breaks ?? []).toEqual([])
    sound(k)
    // the position, in dollars and translated into rupees at the reference rate, labelled
    const h = holdings(k.db, k.market, k.userId, k.clock.now()).find((x) => x.instrumentId === SPY)!
    expect(h.quoteCurrency).toBe('USD'); expect(h.nativeValue).toBe(Number(fill.qty * 50_000n))
    expect(h.translation!.label).toBe('historical'); expect(h.translation!.source).toMatch(/FBIL/); expect(h.translation!.rate).toBe('93.3558')
    expect(h.value).toBe(Math.floor(h.nativeValue! * 93.3558))
    // the worst case counts it as zero (the floor cannot sell a US share); only the dollars left in the balance count
    const w = worstCase(k.db, k.market, k.userId, k.clock.now())
    expect(w.usShares).toBe(h.value); expect(w.holdingsWorst).toBe(0)
    expect(w.parts.find((p) => /US shares: not counted toward your floor/.test(p.label))!.amount).toBe(0)
  })
  it('refuses, naming the check, when the dollar balance does not cover it; the sheet says to change rupees first', async () => {
    const k = kitOpen(); px(k)
    const a = order(k, 'nofunds', { instrumentId: SPY, side: 'buy', amount: '120000' })
    await settle(k, 2)
    expect(getAction(k.db, a.id)!.state).toBe('blocked'); expect(failed(k, a.id)).toEqual(['funds-available', FLOOR_LATER_CHECK]) // R17 (P8): and the second floor check, which this purchase also fails
    expect(checks(k, a.id).find((c) => c.name === 'funds-available')!.detail).toMatch(/quoted conversion of rupees/)
    await expect(previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: SPY, side: 'buy', amount: 120_000 })).rejects.toThrow(/change some rupees into dollars/)
  })
})

describe('the kernel decides again, whatever the sheet said', () => {
  it('refuses a market order while the exchange is shut, and refuses an instruction\'s order for a US share outright', async () => {
    const k = kitOpen(); px(k); buyDollars(k, '2000.00')
    k.clock.set(at('2026-11-26T16:00:00Z')); px(k)
    const a = order(k, 'shut', { instrumentId: SPY, side: 'buy', amount: '100000' })
    await settle(k, 2)
    expect(failed(k, a.id)).toEqual(['market-open', FLOOR_LATER_CHECK]) // R17 (P8): and the second floor check, which this purchase also fails
    k.clock.set(at('2026-11-27T15:00:00Z')); px(k)
    const prog = createAction(k.ctx, { userId: k.userId, origin: 'commerce', kind: 'order', venue: 'paper-us-exchange', economicId: 'sneak', params: { instrumentId: SPY, side: 'buy', type: 'market', currency: 'USD', amount: '100000', purpose: 'manual' } })
    await settle(k, 2)
    expect(failed(k, prog.id)).toContain('us-owner-only')
    expect(getAction(k.db, prog.id)!.state).toBe('blocked')
  })
  it('refuses an order that is not stated in US dollars, a purchase by quantity, a bad limit, an order over the cap, and an instrument outside the curated list', async () => {
    const k = kitOpen(); px(k); buyDollars(k, '2000.00')
    const noCur = order(k, 'c1', { instrumentId: SPY, side: 'buy', amount: '100000', currency: undefined })
    const byQty = order(k, 'c2', { instrumentId: SPY, side: 'buy', qty: '1' })
    const badLimit = order(k, 'c3', { instrumentId: SPY, side: 'buy', type: 'limit', amount: '100000', limitPrice: '0' })
    const big = order(k, 'c4', { instrumentId: SPY, side: 'buy', amount: '9000000' })
    k.db.run(`INSERT INTO assets (id, kind, name, scale) VALUES ('US:ZZZ', 'security_unit', 'zzz', 0)`)
    k.db.run(`INSERT INTO instruments (id, kind, name, base_asset, quote_asset, provider, venue, symbol, tradable, meta_json) VALUES ('xus:ZZZ', 'equity', 'ZZZ', 'US:ZZZ', 'USD', 'synthetic-markets', 'paper-us-exchange', 'ZZZ', 1, '{"zone":"America/New_York"}')`)
    px(k, 'xus:ZZZ')
    const outside = k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-us-exchange', economicId: 'c5', params: { instrumentId: 'xus:ZZZ', side: 'buy', type: 'market', currency: 'USD', amount: '100000', purpose: 'manual' } })
    await settle(k, 2)
    expect(failed(k, noCur.id)).toContain('us-order-in-dollars')
    expect(failed(k, byQty.id)).toContain('us-buy-by-amount')
    expect(failed(k, badLimit.id)).toContain('us-limit-price')
    expect(failed(k, big.id)).toContain('us-order-within-cap')
    expect(failed(k, outside.id)).toContain('us-instrument-in-scope')
    for (const a of [noCur, byQty, badLimit, big, outside]) expect(getAction(k.db, a.id)!.state).toBe('blocked')
    expect(usdBal(k)).toBe(200_000n) // nothing was reserved or spent
  })
  it('keeps the floor: a purchase that would take the worst case below it is refused unless the owner signed knowing it', async () => {
    const k = kitOpen(); px(k); buyDollars(k, '2000.00')
    const w = worstCase(k.db, k.market, k.userId, k.clock.now())
    saveProfile(k.db, k.userId, { line: w.gHat - 100 })
    const a = order(k, 'floor', { instrumentId: SPY, side: 'buy', amount: '120000' })
    await settle(k, 2)
    expect(failed(k, a.id)).toEqual(['worst-case-stays-above-floor', FLOOR_LATER_CHECK]) // R17 (P8): below the floor on the worst case is below it on the second figure too
    expect(checks(k, a.id).find((c) => c.name === 'worst-case-stays-above-floor')!.detail).toMatch(/reference rate less 12%/)
    expect(getAction(k.db, a.id)!.state).toBe('blocked')
  })
  it('refuses a buy when the dollar rate cannot be used (out of date), rather than size it on nothing', async () => {
    const k = kitOpen(); px(k); buyDollars(k, '2000.00')
    k.clock.set(Date.parse('2027-12-20T16:00:00Z')); px(k) // after the recorded set lapsed (9 Dec 2027 since R17 G-RATES)
    const a = order(k, 'stale-rate', { instrumentId: SPY, side: 'buy', amount: '100000' })
    await settle(k, 2)
    expect(getAction(k.db, a.id)!.state).toBe('blocked'); expect(failed(k, a.id)).toContain('reference-rate-usable')
  })
})

describe('selling, and settlement on T+1', () => {
  it('a sale is in the venue\'s book at once and its proceeds reach the dollar balance on the next US business day, not before', async () => {
    const k = makeKit({ start: at('2026-11-25T16:00:00Z') }); px(k); buyDollars(k, '2000.00')
    const buy = order(k, 'sb', { instrumentId: SPY, side: 'buy', amount: '120000' }, 'owner', KNOWING)
    await settle(k, 4)
    expect(getAction(k.db, buy.id)!.state).toBe('done')
    const qty = balance(k.db, k.userId, `pos:${SPY}`)
    const cash0 = usdBal(k)
    const sell = order(k, 'ss', { instrumentId: SPY, side: 'sell', qty: String(qty) })
    await settle(k, 4)
    const s = getAction(k.db, sell.id)!
    expect(['working', 'done']).toContain(s.state)
    expect(balance(k.db, k.userId, `pos:${SPY}`)).toBe(0n); expect(venueHolding(k.db, k.userId, SPY)).toBe(0n)
    expect(usdBal(k)).toBe(cash0) // not yet: Thursday is Thanksgiving, the money is due on Friday
    const onItsWay = balance(k.db, k.userId, 'recv:USD')
    expect(onItsWay).toBeGreaterThan(0n)
    expect(worstCase(k.db, k.market, k.userId, k.clock.now()).foreign).toBeGreaterThan(0) // proceeds on their way still count
    k.clock.set(at('2026-11-27T15:01:00Z')); px(k)
    await settle(k, 4)
    expect(getAction(k.db, sell.id)!.state).toBe('done')
    expect(balance(k.db, k.userId, 'recv:USD')).toBe(0n)
    expect(usdBal(k)).toBe(cash0 + onItsWay)
    sound(k)
    expect(reconcileUser(k.ctx, k.userId).breaks ?? []).toEqual([])
  })
  it('refuses a sale of more than is held', async () => {
    const k = kitOpen(); px(k)
    const a = order(k, 'over', { instrumentId: SPY, side: 'sell', qty: '5' })
    await settle(k, 2)
    expect(failed(k, a.id)).toContain('holding-available')
  })
})

describe('the sheet the passkey signs', () => {
  it('names the source of the price (Synthetic), the New York hours and the holiday status, the modelled commission, the dollar balance and the rupee translation as a reference', async () => {
    const k = kitOpen(); px(k); buyDollars(k, '2000.00')
    const pv = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: SPY, side: 'buy', amount: 120_000 })
    const by = Object.fromEntries(pv.lines.map((l) => [l.label, l]))
    expect(by['Price source']!.value).toBe('Synthetic')
    expect(by['Price source']!.note).toMatch(/not market data|not US market prices/)
    expect(by['Trading hours']!.value).toMatch(/9:30 am to 4:00 pm New York time/)
    expect(by['Trading hours']!.note).toMatch(/nyse\.com\/markets\/hours-calendars.*checked 26 Nov 2026.*SEC release 2023-29.*QED's own modelling choice/)
    expect(by['Trading hours']!.note).not.toMatch(/NOT VERIFIED/)
    expect(by['Commission (modelled)']!.value).toMatch(/^USD.1\.01$/)
    expect(by['In rupees, about']!.note).toMatch(/reference rate of ₹93.3558.*FBIL.*not a price anyone can trade at/)
    expect(by['Remittance count this financial year']!.note).toMatch(/changes nothing here/)
    const doc = JSON.parse(pv.document) as { foreign?: { currency: string; account: string; minor: string }; action: { params: OrderParams } }
    expect(doc.foreign).toEqual({ currency: 'USD', account: 'bank:USD', minor: '120000' }) // the currency, the paying account and the amount are in what is signed
    expect(doc.action.params.currency).toBe('USD')
    expect(pv.summary).toMatch(/^Buy USD.1,200\.00 of /)
    // approved and sent through the real path: the order is the signed one
    approve(k, pv)
    const a = submitApprovedAction(k.ctx, k.userId, pv.approvalId)
    await settle(k, 4)
    expect(getAction(k.db, a.id)!.state).toBe('done')
  })
  it('a limit sheet carries its validity in New York time', async () => {
    const k = kitOpen(); px(k); buyDollars(k, '2000.00')
    const pv = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: SPY, side: 'buy', type: 'limit', limitPrice: '450.00', amount: 120_000, validity: 'day' })
    const doc = JSON.parse(pv.document) as { action: { params: OrderParams } }
    expect(doc.action.params.validity).toEqual({ kind: 'day', expiresAt: Date.parse('2026-11-18T21:00:00Z') })
    expect(pv.lines.find((l) => l.label === 'Stands until')!.value).toMatch(/18 Nov 2026, 16:00 EST/)
  })
})

describe('a household whose home currency is the US dollar holds US shares natively', () => {
  it('pays from its bank account in dollars, with no translation and no haircut, and keeps the rupee-only parts closed', async () => {
    const k = kitOpen({ profile: { homeCurrency: 'USD' } }); px(k)
    expect(getProfile(k.db, k.userId).homeCurrency).toBe('USD')
    const bank0 = bankBal(k)
    const a = order(k, 'usd-home', { instrumentId: SPY, side: 'buy', amount: '100000' })
    await settle(k, 4)
    expect(getAction(k.db, a.id)!.state).toBe('done')
    const fill = k.venues.usExchange!.get(a.economic_id)!.fills[0]!
    expect(bankBal(k)).toBe(bank0 - fill.amount - fill.fee - fill.tax)
    const h = holdings(k.db, k.market, k.userId, k.clock.now()).find((x) => x.instrumentId === SPY)!
    expect(h.value).toBe(h.nativeValue); expect(h.translation!.rate).toBeNull()
    expect(h.worst).toBe(Math.floor(h.nativeValue! * (1 - 0.30)))
    sound(k)
    // an Indian instrument stays closed to this household, with the reason
    k.quote('xchg:NIFTYBEES', 'bid', '289.00'); k.quote('xchg:NIFTYBEES', 'ask', '289.03')
    await expect(previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: 'xchg:NIFTYBEES', side: 'buy', type: 'market', amount: 100_000 })).rejects.toThrow(/works in rupees only/)
  })
  it('a household in another foreign currency is refused with the reason, in the sheet and in the kernel', async () => {
    const k = kitOpen({ profile: { homeCurrency: 'EUR' } }); px(k)
    await expect(previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: SPY, side: 'buy', amount: 100_000 })).rejects.toThrow(/never converts one foreign currency into another, so it keeps your money in your own currency/)
    const a = order(k, 'eur', { instrumentId: SPY, side: 'buy', amount: '100000' })
    await settle(k, 2)
    expect(failed(k, a.id)).toContain('us-home-currency')
  })
})

describe('where the prices come from, and what is never claimed', () => {
  it('without a key observed prices are refused plainly and the desk stays synthetic; presentation mode is always synthetic', () => {
    const none = observedUsPrices({}, false)
    expect(none).toEqual({ on: false, reason: NO_KEY_REASON })
    expect(NO_KEY_REASON).toMatch(/QED_FINNHUB_KEY/)
    expect(observedUsPrices({ QED_FINNHUB_KEY: 'k' }, true).on).toBe(false)
    expect(observedUsPrices({ QED_FINNHUB_KEY: '  ' }, false).on).toBe(false)
    expect(observedUsPrices({ QED_FINNHUB_KEY: 'abc' }, false)).toEqual({ on: false, reason: NO_PERMISSION_REASON }) // the key alone is not enough: the provider's permission to show its data
    expect(NO_PERMISSION_REASON).toMatch(/permission to be shown here/)
    expect(observedUsPrices({ QED_FINNHUB_KEY: 'abc', QED_FINNHUB_DISPLAY: 'approved' }, false)).toEqual({ on: true, key: 'abc' })
    expect(observedUsPrices({ QED_FINNHUB_KEY: 'abc', QED_FINNHUB_DISPLAY: 'approved' }, true).on).toBe(false)
    const k = kitOpen()
    expect(() => new FinnhubProvider(k.market, '')).toThrow(/Finnhub key/)
  })
  it('with a key (a fake fetch, no network) it records observed last-trade prices labelled by provider, skips what it cannot read, and never puts the key in a message', async () => {
    const k = kitOpen()
    const seen: string[] = []
    const fake = async (url: string, _init?: unknown) => { seen.push(url); const t = new URL(url).searchParams.get('symbol'); return { ok: t !== 'VTI', status: t === 'VTI' ? 429 : 200, json: async () => ({ c: t === 'SPY' ? 512.3456 : 100.5, t: Math.floor(k.clock.now() / 1000) - 5 }) } }
    const p = new FinnhubProvider(k.market, 'SECRET-KEY', { fetch: fake })
    expect(await p.poll()).toBe(5)
    expect(seen.length).toBe(6)
    const ask = k.market.get(SPY, 'ask')!
    expect(ask.provider).toBe(FINNHUB); expect(ask.price).toBe('512.35'); expect(ask.sourceTs).toBe(Math.floor(k.clock.now() / 1000) * 1000 - 5000)
    expect(k.market.get('xus:VTI', 'ask')).toBeUndefined()
    const statuses = JSON.stringify(k.db.all('SELECT * FROM provider_status'))
    expect(statuses).not.toContain('SECRET-KEY')
  })
  it('the synthetic feed gives the US list prices labelled synthetic, and leaves them alone when observed prices are on', () => {
    const k = kitOpen()
    const synth = new SecuritiesProvider(k.market)
    synth.tick(k.clock.now())
    expect(k.market.get(SPY, 'ask')!.provider).toBe('synthetic-markets')
    const k2 = kitOpen()
    new SecuritiesProvider(k2.market, { observedUs: true }).tick(k2.clock.now())
    expect(k2.market.get(SPY, 'ask')).toBeUndefined()
    expect(k2.market.get('xchg:NIFTYBEES', 'ask')).toBeDefined()
  })
})

describe('the existing desks and the money views are unchanged', () => {
  it('lists a US balance among the currencies once it is held, and leaves Indian orders on the rupee desk', async () => {
    const k = kitOpen(); buyDollars(k, '500.00')
    expect(balancesByCurrency(k.db, k.userId).map((b) => b.currency)).toEqual(['INR', 'USD'])
    expect(k.inst('xchg:RELIANCE').venue).toBe('paper-exchange')
    await stepAllActions(k.ctx)
  })
})

describe('the watchlist', () => {
  it('takes a US share, with its price in dollars, its source labelled Synthetic, and a change worked out in dollars, never rupees', () => {
    const k = kitOpen(); px(k)
    const added = addWatch(k.db, k.market, k.userId, 'owner', SPY, k.clock.now())
    expect(added.added).toBe(true)
    k.clock.advance(60_000); px(k, SPY, '510.00', '510.05')
    const item = watchlistView(k.db, k.market, k.userId, k.clock.now()).items.find((i) => i.instrumentId === SPY)!
    expect(item.quote).toBe('USD'); expect(item.price).toBe('510.00'); expect(item.basis).toBe('synthetic'); expect(item.provider).toBe('synthetic-markets')
    expect(item.addedPrice).toBe('500.00'); expect(Number(item.change)).toBeCloseTo(10, 5)
  })
})
