/**
 * Today's change in a holding's value, and in all of them (R15 final, the DAYPNL lane): server/valuation.ts dayChanges.
 *
 * The figure, exactly: the units held when the day began times (the price now less the earlier price), plus for each purchase
 * today its units times (the price now less its own price), plus for each sale today its units times (its own price less the
 * earlier price, or less its purchase price when those units were bought today). Money put in or taken out is never a gain or a
 * loss. The earlier price is the last one on record before the household's day began (the day boundary of shared/period.ts, as
 * the statement's days); for a fund, the NAV of the NAV day before the one in force. With no earlier price on record the figure
 * is null with its reason, never a zero.
 *
 * Prices are scripted and the clock is the test's own. Fills are booked with the same postings and the same entry facts (kind,
 * the fill's time, its price and its NAV day) as server/execute.ts bookFill; two cases go through the paper venues themselves.
 */
import { describe, expect, it } from 'vitest'
import { LISTINGS } from '../shared/cnhk/identity.ts'
import { notional, parsePrice } from '../shared/fixed.ts'
import { PRICED_BY_DENIED } from './fill-provenance.ts'
import { withHome } from './home-currency.ts'
import { DEFAULT_OPENING, openHousehold } from './household.ts'
import { balance, consumeLots, ensureAccount, openLot, post } from './ledger.ts'
import { Market } from './market.ts'
import { cnhkAssetId } from './registry.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import type { OrderParams } from './types.ts'
import { type DayChange, holdings, overview } from './valuation.ts'

const BTC = 'coindcx:BTCINR', FUND = 'amfi:120716', SPY = 'xus:SPY'
const ist = (local: string): number => Date.parse(`${local}+05:30`)
/** Tuesday 17 Nov 2026, 15:00 in India: "yesterday". */
const TUE_15 = ist('2026-11-17T15:00:00')
/** Wednesday 18 Nov 2026, 10:30 in India: "today"; its day began at 00:00 India time. */
const WED_1030 = ist('2026-11-18T10:30:00')
const WED_START = ist('2026-11-18T00:00:00')

let seq = 0
/** A fill booked as bookFill books one, at the clock's time: units, the consideration at the fill's own price, and a fee. */
function fill(k: Kit, userId: string, id: string, side: 'buy' | 'sell', qty: bigint, price: string, opts: { navDate?: string; fee?: bigint; unitsOnly?: boolean } = {}): void {
  const inst = k.inst(id), db = k.db, at = k.clock.now()
  const pos = `pos:${id}`, base = `trade:${inst.base_asset}`, quote = `trade:${inst.quote_asset}`
  ensureAccount(db, userId, pos, 'asset', inst.base_asset, inst.name, true)
  ensureAccount(db, userId, base, 'trading', inst.base_asset, `Trade ${inst.base_asset}`)
  if (!opts.unitsOnly) ensureAccount(db, userId, quote, 'trading', inst.quote_asset, `Trade ${inst.quote_asset}`)
  const fund = inst.kind === 'mutual_fund', fee = opts.fee ?? 0n
  const amount = notional(qty, inst.baseScale, parsePrice(price), inst.quoteScale, side === 'buy' ? 'up' : 'down')
  const ref = `fill:day${++seq}`
  const meta = { fillId: `day${seq}`, price, navDate: opts.navDate ?? null, paper: true }
  if (side === 'buy') {
    const money = opts.unitsOnly ? [] : [{ account: quote, amount }, { account: 'exp:fees', amount: fee }, { account: 'bank', amount: -(amount + fee) }]
    const e = post(db, { userId, ts: at, effectiveTs: at, kind: fund ? 'fund-units-allotted' : 'buy', ref, memo: 'a purchase (test)', meta, lines: [{ account: pos, amount: qty }, { account: base, amount: -qty }, ...money] })
    openLot(db, userId, id, qty, amount + fee, at, e.id)
  } else {
    const money = opts.unitsOnly ? [] : [{ account: 'bank', amount: amount - fee }, { account: 'exp:fees', amount: fee }, { account: quote, amount: -amount }]
    const e = post(db, { userId, ts: at, effectiveTs: at, kind: fund ? 'fund-units-redeemed' : 'sell', ref, memo: 'a sale (test)', meta, lines: [{ account: base, amount: qty }, { account: pos, amount: -qty }, ...money] })
    consumeLots(db, userId, id, qty, amount - fee, at, e.id)
  }
}
/** A price received now and recorded in the history, as the engine's flush records one. */
function price(k: Kit, id: string, bid: string): void { k.quote(id, 'bid', bid); k.market.flush() }
const view = (k: Kit, userId = k.userId, market: Market = k.market) => withHome(k.db, userId, () => overview(k.db, market, userId, k.clock.now()))
const line = (k: Kit, id: string, userId = k.userId, market: Market = k.market): DayChange => view(k, userId, market).holdings.find((h) => h.instrumentId === id)!.dayChange!
/** 0.01 BTC in atoms (eight places). */
const CENTI = 1_000_000n

/** A kit that held `qty` of BTC yesterday at 15:00 with ₹50,00,000.00 on record as what buyers offered then, and stands at today 10:30. */
function heldOvernight(qty = CENTI): Kit {
  const k = makeKit({ start: TUE_15 })
  price(k, BTC, '5000000')
  fill(k, k.userId, BTC, 'buy', qty, '5000000')
  k.clock.set(WED_1030)
  return k
}

describe('today\'s change in a holding: measured from the last price on record before the day began', () => {
  it('the scales the figures below are worked out with', () => {
    const k = makeKit()
    expect([k.inst(BTC).baseScale, k.inst(BTC).quoteScale, k.inst(BTC).quote_asset]).toEqual([8, 2, 'INR'])
    expect([k.inst(FUND).baseScale, k.inst(FUND).quoteScale, k.inst(FUND).quote_asset]).toEqual([3, 2, 'INR'])
  })

  it('held overnight and the price rises: the units times the rise, with the earlier price and its time stated', () => {
    const k = heldOvernight()
    price(k, BTC, '5100000')
    // 0.01 x (51,00,000 - 50,00,000) = 1,000.00
    expect(line(k, BTC)).toEqual({ amount: 100_000, why: null, currency: 'INR', basis: { rule: 'last-price-before-today', price: '5000000', at: TUE_15, navDate: null }, bought: 0, sold: 0 })
    const o = view(k)
    expect(o.dayChange).toMatchObject({ amount: 100_000, why: null, currency: 'INR', held: 100_000, soldInFull: 0, counted: 1, complete: true, leftOut: [], basisFrom: TUE_15, basisTo: TUE_15 })
    expect(TUE_15).toBeLessThan(WED_START)
  })

  it('held overnight and the price falls: a loss, in whole minor units', () => {
    const k = heldOvernight()
    price(k, BTC, '4900000')
    const d = line(k, BTC)
    expect(d.amount).toBe(-100_000)
    expect(Number.isInteger(d.amount)).toBe(true)
  })

  it('held overnight and the price has not moved: zero, not null', () => {
    const k = heldOvernight()
    price(k, BTC, '5000000')
    const d = line(k, BTC)
    expect(d.amount).toBe(0)
    expect(d.why).toBeNull()
  })

  it('nothing received today: the price in force is itself the last one before today, so the change is zero from its own time', () => {
    const k = heldOvernight()
    expect(line(k, BTC)).toMatchObject({ amount: 0, why: null, basis: { price: '5000000', at: TUE_15 } })
  })

  it('bought today only: measured from the purchase price, so buying is not a gain and the money put in is not one', () => {
    const k = makeKit({ start: TUE_15 })
    price(k, BTC, '5000000') // a price on record before today; nothing held then
    k.clock.set(WED_1030)
    price(k, BTC, '5050000')
    const bank0 = balance(k.db, k.userId, 'bank')
    fill(k, k.userId, BTC, 'buy', CENTI, '5050000')
    expect(bank0 - balance(k.db, k.userId, 'bank')).toBe(5_050_000n) // 50,500.00 left the bank
    // worth 50,500.00 where it was worth nothing this morning: no gain, because it was bought at this price
    expect(view(k).holdings.find((h) => h.instrumentId === BTC)!.value).toBe(5_050_000)
    expect(line(k, BTC)).toMatchObject({ amount: 0, why: null, bought: 1, sold: 0 })
    k.clock.advance(60_000); price(k, BTC, '5040000')
    // 0.01 x (50,40,000 - 50,50,000) = -100.00
    expect(line(k, BTC).amount).toBe(-10_000)
    expect(view(k).dayChange).toMatchObject({ amount: -10_000, held: -10_000, soldInFull: 0, complete: true })
  })

  it('held overnight and added to today: the overnight units from the earlier price, the new ones from their own', () => {
    const k = heldOvernight()
    price(k, BTC, '5050000')
    fill(k, k.userId, BTC, 'buy', 2n * CENTI, '5050000')
    k.clock.advance(60_000); price(k, BTC, '5100000')
    // 0.01 x (51,00,000 - 50,00,000) + 0.02 x (51,00,000 - 50,50,000) = 1,000.00 + 1,000.00
    expect(line(k, BTC)).toMatchObject({ amount: 200_000, bought: 1, sold: 0, basis: { price: '5000000', at: TUE_15 } })
    // the holding's value rose by far more (1,01,000.00 of new money went in): none of that is in the figure
    const h = view(k).holdings.find((x) => x.instrumentId === BTC)!
    expect(h.value).toBe(15_300_000)
  })

  it('sold part today: the units kept from the earlier price to now, the units sold from the earlier price to the sale price; charges are not in it', () => {
    const k = heldOvernight(3n * CENTI)
    price(k, BTC, '5080000')
    fill(k, k.userId, BTC, 'sell', CENTI, '5080000', { fee: 2_500n })
    k.clock.advance(60_000); price(k, BTC, '5100000')
    // 0.02 x (51,00,000 - 50,00,000) + 0.01 x (50,80,000 - 50,00,000) = 2,000.00 + 800.00
    expect(line(k, BTC)).toMatchObject({ amount: 280_000, bought: 0, sold: 1 })
  })

  it('bought today and partly sold today: the sale is measured from its purchase price, not from the earlier price', () => {
    const k = makeKit({ start: TUE_15 })
    price(k, BTC, '5000000')
    k.clock.set(WED_1030)
    price(k, BTC, '5050000')
    fill(k, k.userId, BTC, 'buy', 2n * CENTI, '5050000')
    k.clock.advance(60_000); price(k, BTC, '5080000')
    fill(k, k.userId, BTC, 'sell', CENTI, '5080000')
    k.clock.advance(60_000); price(k, BTC, '5100000')
    // 0.01 x (51,00,000 - 50,50,000) + 0.01 x (50,80,000 - 50,50,000) = 500.00 + 300.00
    expect(line(k, BTC)).toMatchObject({ amount: 80_000, bought: 1, sold: 1 })
  })

  it('held overnight, added to and partly sold today: one figure whichever units the sale is taken from', () => {
    const k = heldOvernight(10n * CENTI) // 0.1 BTC
    price(k, BTC, '5040000')
    fill(k, k.userId, BTC, 'buy', 5n * CENTI, '5040000')
    k.clock.advance(60_000); price(k, BTC, '5060000')
    fill(k, k.userId, BTC, 'sell', 3n * CENTI, '5060000')
    k.clock.advance(60_000); price(k, BTC, '5100000')
    // first in, first out: 0.07 x 1,00,000 + 0.05 x 60,000 + 0.03 x (50,60,000 - 50,00,000) = 7,000 + 3,000 + 1,800
    // last in, first out:  0.10 x 1,00,000 + 0.02 x 60,000 + 0.03 x (50,60,000 - 50,40,000) = 10,000 + 1,200 + 600
    expect(line(k, BTC)).toMatchObject({ amount: 1_180_000, bought: 1, sold: 1 })
  })

  it('sold all today: the holding is gone, and the total still carries what the day made on it', () => {
    const k = heldOvernight()
    price(k, BTC, '5080000')
    fill(k, k.userId, BTC, 'sell', CENTI, '5080000')
    const o = view(k)
    expect(o.holdings.find((h) => h.instrumentId === BTC)).toBeUndefined()
    // 0.01 x (50,80,000 - 50,00,000) = 800.00, realised
    expect(o.dayChange).toMatchObject({ amount: 80_000, why: null, held: 0, soldInFull: 80_000, counted: 1, complete: true, leftOut: [] })
    // the next day nothing of it is left: nothing is held, so there is no total at all
    k.clock.set(ist('2026-11-19T10:30:00'))
    expect('dayChange' in view(k)).toBe(false)
  })

  it('no earlier price on record: null with the reason, never a zero; the total says what it leaves out', () => {
    const k = makeKit({ start: TUE_15 })
    fill(k, k.userId, BTC, 'buy', CENTI, '5000000') // held since yesterday, but the store recorded no price then
    k.clock.set(WED_1030)
    price(k, BTC, '5100000')
    expect(line(k, BTC)).toEqual({ amount: null, why: 'no earlier price on record', currency: 'INR', basis: null, bought: 0, sold: 0 })
    const o = view(k)
    expect(o.dayChange).toMatchObject({ amount: null, complete: false, counted: 0, held: 0 })
    expect(o.dayChange!.why).not.toBeNull()
    expect(o.dayChange!.leftOut).toEqual([{ instrumentId: BTC, name: k.inst(BTC).name, why: 'no earlier price on record' }])
  })

  it('no price now: null with the reason', () => {
    const k = makeKit({ start: TUE_15 })
    fill(k, k.userId, BTC, 'buy', CENTI, '5000000')
    k.clock.set(WED_1030)
    expect(line(k, BTC)).toMatchObject({ amount: null, why: 'no price received yet', basis: null })
  })

  it('a price recorded exactly when the day began belongs to today, not to the day before', () => {
    const k = makeKit({ start: TUE_15 })
    fill(k, k.userId, BTC, 'buy', CENTI, '5000000')
    k.clock.set(WED_START); price(k, BTC, '5010000')
    k.clock.set(WED_1030); price(k, BTC, '5100000')
    expect(line(k, BTC)).toMatchObject({ amount: null, why: 'no earlier price on record' })
    // one millisecond earlier it is the earlier price
    const k2 = makeKit({ start: TUE_15 })
    fill(k2, k2.userId, BTC, 'buy', CENTI, '5000000')
    k2.clock.set(WED_START - 1); price(k2, BTC, '5010000')
    k2.clock.set(WED_1030); price(k2, BTC, '5100000')
    expect(line(k2, BTC)).toMatchObject({ amount: 90_000, basis: { price: '5010000', at: WED_START - 1 } })
  })

  it('a change today that is not a purchase or a sale at a price: null with the reason, not a guess', () => {
    const k = heldOvernight()
    price(k, BTC, '5100000')
    const inst = k.inst(BTC)
    post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'adjustment', ref: 'adj:1', memo: 'units with no price (test)', lines: [{ account: `pos:${BTC}`, amount: CENTI }, { account: `trade:${inst.base_asset}`, amount: -CENTI }] })
    expect(line(k, BTC)).toMatchObject({ amount: null, why: 'a change today that is not a purchase or a sale at a price' })
  })
})

describe('a fund: measured from the NAV of the NAV day before the one in force', () => {
  it('units held at the earlier NAV day times the change of NAV; a purchase at the NAV in force adds nothing; the rule follows the NAV day, not the clock', () => {
    const k = makeKit({ start: ist('2026-11-17T22:30:00') })
    k.nav(FUND, '2026-11-16', '178.0000')
    k.nav(FUND, '2026-11-17', '178.6000')
    fill(k, k.userId, FUND, 'buy', 139_970n, '178.6000', { navDate: '2026-11-17' }) // 139.970 units at the NAV of 17 Nov
    // bought at the NAV in force: no gain, though a NAV of the day before is on record
    expect(line(k, FUND)).toMatchObject({ amount: 0, why: null, bought: 1, basis: { rule: 'nav-of-the-day-before', price: '178.0000', navDate: '2026-11-16', at: ist('2026-11-16T00:00:00') } })
    k.clock.set(ist('2026-11-18T22:30:00')); k.nav(FUND, '2026-11-18', '180.0000')
    // 139.970 x (180 - 178.6) = 195.958, to the nearest minor unit: 195.96 (the figure performance.test.ts has for the same units and NAVs)
    const d = line(k, FUND)
    expect(d).toEqual({ amount: 19_596, why: null, currency: 'INR', basis: { rule: 'nav-of-the-day-before', price: '178.6000', at: ist('2026-11-17T00:00:00'), navDate: '2026-11-17' }, bought: 0, sold: 0 })
    // the next morning, and over a weekend, the NAV in force is still that of 18 Nov: the same figure from the same NAV day
    k.clock.set(ist('2026-11-19T10:30:00'))
    expect(line(k, FUND)).toEqual(d)
    k.clock.set(ist('2026-11-22T10:30:00'))
    expect(line(k, FUND)).toEqual(d)
    // a purchase allotted at the NAV in force adds units and no change
    fill(k, k.userId, FUND, 'buy', 50_000n, '180.0000', { navDate: '2026-11-18' })
    expect(line(k, FUND)).toMatchObject({ amount: 19_596, bought: 1 })
    // Monday's NAV: the earlier NAV day is the last one published before it (Wednesday's here), and every unit was held then
    k.clock.set(ist('2026-11-23T22:30:00')); k.nav(FUND, '2026-11-23', '181.0000')
    // 189.970 x (181 - 180) = 189.97
    expect(line(k, FUND)).toMatchObject({ amount: 18_997, bought: 0, sold: 0, basis: { price: '180.0000', navDate: '2026-11-18' } })
  })

  it('a redemption at the NAV in force: the units redeemed carry the change up to their own NAV', () => {
    const k = makeKit({ start: ist('2026-11-17T22:30:00') })
    k.nav(FUND, '2026-11-17', '178.6000')
    fill(k, k.userId, FUND, 'buy', 100_000n, '178.6000', { navDate: '2026-11-17' })
    k.clock.set(ist('2026-11-18T22:30:00')); k.nav(FUND, '2026-11-18', '180.0000')
    fill(k, k.userId, FUND, 'sell', 40_000n, '180.0000', { navDate: '2026-11-18' })
    // 60 x 1.4 + 40 x 1.4 = 140.00
    expect(line(k, FUND)).toMatchObject({ amount: 14_000, sold: 1 })
  })

  it('only one NAV on record: null with the reason', () => {
    const k = makeKit({ start: ist('2026-11-17T22:30:00') })
    k.nav(FUND, '2026-11-17', '178.6000')
    fill(k, k.userId, FUND, 'buy', 100_000n, '178.6000', { navDate: '2026-11-17' })
    expect(line(k, FUND)).toMatchObject({ amount: null, why: 'no earlier price on record', basis: null })
  })

  it('through the paper fund house: a purchase is no gain on the day its units arrive, and the next NAV moves it by units times the change', async () => {
    const k = makeKit() // Wednesday 18 Nov, 10:30 in India
    k.nav(FUND, '2026-11-17', '178.8713')
    k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-mf', economicId: 'day-b1', params: { instrumentId: FUND, type: 'nav', purpose: 'manual', side: 'buy', amount: '2500000' } as OrderParams })
    await settle(k)
    k.clock.advance(12 * 3600_000); k.nav(FUND, '2026-11-18', '178.6000'); await settle(k)
    const h = withHome(k.db, k.userId, () => holdings(k.db, k.market, k.userId, k.clock.now())).find((x) => x.instrumentId === FUND)!
    expect(h.qtyAtomsText).toBe('139970') // allotted at the NAV of 18 Nov
    expect(line(k, FUND)).toMatchObject({ amount: 0, why: null, bought: 1, basis: { navDate: '2026-11-17', price: '178.8713' } })
    k.clock.advance(24 * 3600_000); k.nav(FUND, '2026-11-19', '181.2500')
    // 139.970 x (181.25 - 178.6) = 370.9205
    expect(line(k, FUND)).toMatchObject({ amount: 37_092, bought: 0, basis: { navDate: '2026-11-18', price: '178.6000' } })
  })
})

describe('through the paper exchange: a market purchase today', () => {
  it('is measured from its own fill price to what buyers offer now', async () => {
    const k = makeKit({ start: TUE_15 })
    k.btc(6_500_000); k.market.flush() // yesterday's prices on record
    k.clock.set(WED_1030)
    k.btc(6_500_000)
    k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: 'day-c1', params: { instrumentId: BTC, type: 'market', purpose: 'manual', maxSlippageBps: 100, side: 'buy', qty: '100000' } as OrderParams })
    await settle(k)
    k.btc(6_600_000)
    const f = k.db.get<{ price: string; qty: number }>('SELECT price, qty FROM pv_fills WHERE instrument_id = ?', BTC)!
    expect(f.qty).toBe(100_000)
    // 0.001 x (what buyers offer now, 65,99,500, less the fill's own price), to the nearest minor unit
    const exact = 100_000n * (parsePrice('6599500') - parsePrice(f.price))
    const d = line(k, BTC)
    expect(d).toMatchObject({ why: null, bought: 1, sold: 0 })
    expect(exact > 0n).toBe(true)
    expect(d.amount).toBe(Number((exact + 5n * 10n ** 15n) / 10n ** 16n))
  })
})

describe('home currency and households', () => {
  it('a US-dollar household holding a US share: the figure is in its own cents', () => {
    const k = makeKit({ start: TUE_15, profile: { homeCurrency: 'USD' } })
    const share = 10n ** BigInt(k.inst(SPY).baseScale)
    expect(k.inst(SPY).quote_asset).toBe('USD')
    price(k, SPY, '500.00')
    fill(k, k.userId, SPY, 'buy', 10n * share, '500.00')
    k.clock.set(WED_1030)
    price(k, SPY, '505.25')
    // 10 x (505.25 - 500.00) = 52.50
    expect(line(k, SPY)).toEqual({ amount: 5_250, why: null, currency: 'USD', basis: { rule: 'last-price-before-today', price: '500.00', at: TUE_15, navDate: null }, bought: 0, sold: 0 })
    expect(view(k).dayChange).toMatchObject({ amount: 5_250, currency: 'USD', complete: true })
  })

  it('a rupee household holding a US share: null, priced in another currency, and the total says it is left out', () => {
    const k = makeKit({ start: TUE_15 })
    const share = 10n ** BigInt(k.inst(SPY).baseScale)
    price(k, SPY, '500.00'); price(k, BTC, '5000000')
    fill(k, k.userId, SPY, 'buy', 10n * share, '500.00', { unitsOnly: true })
    fill(k, k.userId, BTC, 'buy', CENTI, '5000000')
    k.clock.set(WED_1030)
    price(k, SPY, '505.25'); price(k, BTC, '5100000')
    expect(line(k, SPY)).toEqual({ amount: null, why: 'priced in another currency', currency: 'INR', basis: null, bought: 0, sold: 0 })
    const o = view(k)
    expect(o.dayChange).toMatchObject({ amount: 100_000, held: 100_000, counted: 1, complete: false })
    expect(o.dayChange!.leftOut).toEqual([{ instrumentId: SPY, name: k.inst(SPY).name, why: 'priced in another currency' }])
  })

  it('a share on the China and Hong Kong desk is not a line here: the total names it as left out, priced in another currency', () => {
    const k = heldOvernight()
    price(k, BTC, '5100000')
    const l = LISTINGS[0]!, asset = cnhkAssetId(l)
    ensureAccount(k.db, k.userId, `pos:${l.instrumentId}`, 'asset', asset, l.name, true)
    ensureAccount(k.db, k.userId, `trade:${asset}`, 'trading', asset, 'Units exchanged (test)')
    post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'cnhk-fill', ref: 'cnhk:day:1', memo: 'a desk purchase (test)', lines: [{ account: `pos:${l.instrumentId}`, amount: 100n }, { account: `trade:${asset}`, amount: -100n }] })
    const o = view(k)
    expect(o.holdings.map((h) => h.instrumentId)).toEqual([BTC])
    expect(o.dayChange).toMatchObject({ amount: 100_000, held: 100_000, counted: 1, complete: false })
    expect(o.dayChange!.leftOut).toEqual([{ instrumentId: l.instrumentId, name: l.name, why: 'priced in another currency' }])
  })

  it('two households in one run: each sees its own figure and nothing of the other\'s', () => {
    const k = heldOvernight() // the first household: 0.01 BTC held overnight
    const other = 'usr_other'
    k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', other, 'other', 'Other Owner', 'x', k.clock.now())
    openHousehold(k.db, other, DEFAULT_OPENING, {}, k.clock.now())
    price(k, BTC, '5050000')
    fill(k, other, BTC, 'buy', 5n * CENTI, '5050000') // the second household buys today
    k.clock.advance(60_000); price(k, BTC, '5100000')
    expect(line(k, BTC, k.userId)).toMatchObject({ amount: 100_000, bought: 0 }) // 0.01 x 1,00,000
    expect(line(k, BTC, other)).toMatchObject({ amount: 250_000, bought: 1 }) // 0.05 x 50,000
    expect(view(k, k.userId).dayChange!.amount).toBe(100_000)
    expect(view(k, other).dayChange!.amount).toBe(250_000)
    // a third household with nothing: no figure, and no other household's
    const third = 'usr_third'
    k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', third, 'third', 'Third Owner', 'x', k.clock.now())
    openHousehold(k.db, third, DEFAULT_OPENING, {}, k.clock.now())
    expect(view(k, third).dayChange).toBeUndefined()
    expect(view(k, third).holdings).toEqual([])
  })

  it('a household in another time zone: its own day decides which price is the earlier one', () => {
    // 17 Nov 15:00 in India is 17 Nov 04:30 in New York; 18 Nov 10:30 in India is 18 Nov 00:00 in New York
    const k = makeKit({ start: TUE_15, profile: { timeZone: 'America/New_York' } })
    price(k, BTC, '5000000')
    fill(k, k.userId, BTC, 'buy', CENTI, '5000000')
    k.clock.set(ist('2026-11-18T10:00:00')); price(k, BTC, '5060000') // 23:30 on 17 Nov in New York: still the day before
    k.clock.set(ist('2026-11-18T11:00:00')); price(k, BTC, '5100000') // 00:30 on 18 Nov in New York
    expect(line(k, BTC)).toMatchObject({ amount: 40_000, basis: { price: '5060000', at: ist('2026-11-18T10:00:00') } })
  })
})

describe('the price boundary: a price this installation may not use is not read', () => {
  it('an earlier price from a denied provider is passed over for the last one it may use; with none, null', () => {
    const k = makeKit({ start: ist('2026-11-17T13:00:00') }) // bought before both stored prices
    fill(k, k.userId, BTC, 'buy', CENTI, '5000000')
    const row = (at: number, p: string, provider: string) => k.db.run('INSERT INTO quote_history (instrument_id, price_type, price, source_ts, recv_ts, provider) VALUES (?, ?, ?, ?, ?, ?)', BTC, 'bid', p, at, at, provider)
    row(ist('2026-11-17T14:00:00'), '4900000', 'binance')
    row(ist('2026-11-17T15:00:00'), '5000000', 'coindcx')
    k.clock.set(WED_1030)
    const now = (m: Market) => m.update({ instrumentId: BTC, type: 'bid', price: '5100000', sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'binance' })
    const open = new Market(k.db, k.clock, { denied: new Set<string>() }), shut = new Market(k.db, k.clock, { denied: new Set(['coindcx']) }), none = new Market(k.db, k.clock, { denied: new Set(['coindcx', 'binance']) })
    now(open); now(shut); now(none)
    expect(line(k, BTC, k.userId, open)).toMatchObject({ amount: 100_000, basis: { price: '5000000', at: ist('2026-11-17T15:00:00') } })
    expect(line(k, BTC, k.userId, shut)).toMatchObject({ amount: 200_000, basis: { price: '4900000', at: ist('2026-11-17T14:00:00') } })
    expect(line(k, BTC, k.userId, none)).toMatchObject({ amount: null, basis: null })
  })
})

describe('a purchase made after the last price on record and before today: its own price is the earlier price', () => {
  /** 1 BTC in atoms. */
  const ONE = 100_000_000n
  const at13 = ist('2026-11-17T13:00:00'), at14 = ist('2026-11-17T14:00:00')

  it('bought yesterday at 15:00 at 100, the last recorded price before midnight 14:00 at 98, today 101: units x (101 - 100), never units x (101 - 98)', () => {
    const k = makeKit({ start: at14 })
    price(k, BTC, '98')
    k.clock.set(TUE_15); fill(k, k.userId, BTC, 'buy', ONE, '100')
    k.clock.set(WED_1030); price(k, BTC, '101')
    const d = line(k, BTC)
    expect(d).toEqual({ amount: 100, why: null, currency: 'INR', basis: { rule: 'last-purchase-before-today', price: '100', at: TUE_15, navDate: null }, bought: 0, sold: 0 })
    expect(d.amount).not.toBe(300)
    expect(view(k).dayChange).toMatchObject({ amount: 100, complete: true, basisFrom: TUE_15, basisTo: TUE_15 })
  })

  it('units held from before that purchase are measured from its price too: no unit shows movement from before the last purchase', () => {
    const k = makeKit({ start: at13 })
    fill(k, k.userId, BTC, 'buy', 2n * ONE, '97')
    k.clock.set(at14); price(k, BTC, '98')
    k.clock.set(TUE_15); fill(k, k.userId, BTC, 'buy', ONE, '100')
    k.clock.set(WED_1030); price(k, BTC, '101')
    // 3 x (101 - 100); not 2 x (101 - 98) + 1 x (101 - 100), and not 3 x (101 - 98)
    expect(line(k, BTC)).toMatchObject({ amount: 300, basis: { rule: 'last-purchase-before-today', price: '100', at: TUE_15 } })
  })

  it('two purchases after the last recorded price: the later one is the earlier price', () => {
    const k = makeKit({ start: at14 })
    price(k, BTC, '98')
    k.clock.set(ist('2026-11-17T14:30:00')); fill(k, k.userId, BTC, 'buy', ONE, '99')
    k.clock.set(TUE_15); fill(k, k.userId, BTC, 'buy', ONE, '100')
    k.clock.set(WED_1030); price(k, BTC, '101')
    expect(line(k, BTC)).toMatchObject({ amount: 200, basis: { rule: 'last-purchase-before-today', price: '100', at: TUE_15 } }) // 2 x (101 - 100)
  })

  it('a purchase before the last recorded price changes nothing: the recorded price is the earlier one', () => {
    const k = makeKit({ start: at13 })
    fill(k, k.userId, BTC, 'buy', ONE, '97')
    k.clock.set(at14); price(k, BTC, '98')
    k.clock.set(WED_1030); price(k, BTC, '101')
    expect(line(k, BTC)).toMatchObject({ amount: 300, basis: { rule: 'last-price-before-today', price: '98', at: at14 } }) // 1 x (101 - 98)
  })

  it('a sale after the last recorded price does not move it, and is not one of today\'s; today\'s trades are still counted at their own prices', () => {
    const k = makeKit({ start: at13 })
    fill(k, k.userId, BTC, 'buy', 3n * ONE, '97')
    k.clock.set(at14); price(k, BTC, '98')
    k.clock.set(TUE_15); fill(k, k.userId, BTC, 'sell', ONE, '99')
    k.clock.set(WED_1030); price(k, BTC, '101')
    expect(line(k, BTC)).toMatchObject({ amount: 600, bought: 0, sold: 0, basis: { rule: 'last-price-before-today', price: '98', at: at14 } }) // 2 x (101 - 98)
    fill(k, k.userId, BTC, 'buy', ONE, '101')
    expect(line(k, BTC)).toMatchObject({ amount: 600, bought: 1, sold: 0 })
  })

  it('bought after the last recorded price, added to and partly sold today: every unit from the purchase price or its own', () => {
    const k = makeKit({ start: at14 })
    price(k, BTC, '98')
    k.clock.set(TUE_15); fill(k, k.userId, BTC, 'buy', 2n * ONE, '100')
    k.clock.set(WED_1030); price(k, BTC, '102')
    fill(k, k.userId, BTC, 'buy', ONE, '102')
    k.clock.advance(60_000); price(k, BTC, '103')
    fill(k, k.userId, BTC, 'sell', ONE, '103')
    k.clock.advance(60_000); price(k, BTC, '104')
    // units now 2 at 104, less 2 then at 100, less 1 bought at 102, plus 1 sold at 103: 208 - 200 - 102 + 103 = 9
    expect(line(k, BTC)).toMatchObject({ amount: 900, bought: 1, sold: 1, basis: { rule: 'last-purchase-before-today', price: '100', at: TUE_15 } })
  })

  it('such a purchase whose own price cannot be read: null with the reason, never the older price', () => {
    const k = makeKit({ start: at13 })
    fill(k, k.userId, BTC, 'buy', ONE, '97')
    k.clock.set(at14); price(k, BTC, '98')
    k.clock.set(TUE_15)
    post(k.db, { userId: k.userId, ts: TUE_15, kind: 'buy', ref: 'fill:no-price', memo: 'a purchase with no price (test)', lines: [{ account: `pos:${BTC}`, amount: ONE }, { account: `trade:${k.inst(BTC).base_asset}`, amount: -ONE }] })
    k.clock.set(WED_1030); price(k, BTC, '101')
    expect(line(k, BTC)).toEqual({ amount: null, why: 'no price on record after your last purchase', currency: 'INR', basis: null, bought: 0, sold: 0 })
  })
})

describe('were the whole addition to fail', () => {
  it('the view returns every figure it did before, without it', () => {
    const k = heldOvernight()
    price(k, BTC, '5100000')
    const before = view(k)
    expect(before.dayChange!.amount).toBe(100_000)
    // a time zone the household's record should never hold: the day cannot be told, so nothing of today's change can
    k.db.run(`UPDATE users SET profile_json = json_set(profile_json, '$.timeZone', 'Not/A_Zone') WHERE id = ?`, k.userId)
    const after = view(k)
    expect('dayChange' in after).toBe(false)
    expect(after.holdings.every((h) => !('dayChange' in h))).toBe(true)
    const { dayChange: _d, holdings: hb, ...rest } = before
    expect(after).toEqual({ ...rest, holdings: hb.map(({ dayChange: _x, ...h }) => h) })
  })
})

describe('a record that cannot be read', () => {
  it('gives that holding no figure, with the reason; every other figure of the view is as it was', () => {
    const k = heldOvernight()
    k.nav(FUND, '2026-11-16', '178.0000'); k.nav(FUND, '2026-11-17', '178.6000')
    fill(k, k.userId, FUND, 'buy', 100_000n, '178.6000', { navDate: '2026-11-17' })
    price(k, BTC, '5100000')
    const before = view(k)
    expect(before.dayChange).toMatchObject({ amount: 100_000, counted: 2, complete: true })
    const bad = WED_START - 1000
    k.db.run('INSERT INTO quote_history (instrument_id, price_type, price, source_ts, recv_ts, provider) VALUES (?, ?, ?, ?, ?, ?)', BTC, 'bid', 'not-a-price', bad, bad, 'test')
    const after = view(k)
    expect(after.holdings.find((h) => h.instrumentId === BTC)!.dayChange).toEqual({ amount: null, why: 'could not be worked out from its record', currency: 'INR', basis: null, bought: 0, sold: 0 })
    expect(after.holdings.find((h) => h.instrumentId === FUND)!.dayChange).toMatchObject({ amount: 0, why: null })
    expect(after.dayChange).toMatchObject({ amount: 0, counted: 1, complete: false, leftOut: [{ instrumentId: BTC, name: k.inst(BTC).name, why: 'could not be worked out from its record' }] })
    const { dayChange: _a, holdings: ha, ...restAfter } = after, { dayChange: _b, holdings: hb, ...restBefore } = before
    expect(restAfter).toEqual(restBefore)
    expect(ha.map(({ dayChange: _d, ...h }) => h)).toEqual(hb.map(({ dayChange: _d, ...h }) => h))
  })

  it('a holding sold in full on an earlier day is not looked at again: it is in nothing and left out of nothing', () => {
    const k = heldOvernight(2n * CENTI)
    price(k, BTC, '5080000')
    fill(k, k.userId, BTC, 'sell', 2n * CENTI, '5080000')
    k.nav(FUND, '2026-11-16', '178.0000'); k.nav(FUND, '2026-11-17', '178.6000')
    fill(k, k.userId, FUND, 'buy', 100_000n, '178.6000', { navDate: '2026-11-17' })
    expect(view(k).dayChange).toMatchObject({ amount: 160_000, held: 0, soldInFull: 160_000, counted: 2, complete: true }) // 0.02 x 80,000, realised today
    k.clock.set(ist('2026-11-19T10:30:00'))
    expect(view(k).dayChange).toMatchObject({ amount: 0, held: 0, soldInFull: 0, counted: 1, complete: true, leftOut: [] })
  })
})

describe('a public installation', () => {
  const PUBLIC = 'https://qed.example.test'
  it('reads a stored earlier price only from a provider it may use, as the price chart does', () => {
    const k = heldOvernight() // bought yesterday at 15:00; 50,00,000 recorded then under the kit's provider id, which the register does not know
    const row = (at: number, p: string, provider: string) => k.db.run('INSERT INTO quote_history (instrument_id, price_type, price, source_ts, recv_ts, provider) VALUES (?, ?, ?, ?, ?, ?)', BTC, 'bid', p, at, at, provider)
    const at16 = ist('2026-11-17T16:00:00'), at17 = ist('2026-11-17T17:00:00')
    row(at16, '4900000', 'synthetic-markets'); row(at17, '5020000', 'test')
    price(k, BTC, '5100000')
    expect(line(k, BTC)).toMatchObject({ amount: 80_000, basis: { rule: 'last-price-before-today', price: '5020000', at: at17 } }) // the owner's own local review reads every row
    process.env.QED_PUBLIC_ORIGIN = PUBLIC
    try {
      expect(line(k, BTC)).toMatchObject({ amount: 200_000, basis: { rule: 'last-price-before-today', price: '4900000', at: at16 } }) // 0.01 x (51,00,000 - 49,00,000)
      k.db.run(`DELETE FROM quote_history WHERE provider = 'synthetic-markets'`)
      expect(line(k, BTC)).toMatchObject({ amount: null, why: 'no earlier price on record', basis: null })
    } finally { delete process.env.QED_PUBLIC_ORIGIN }
  })

  it('a holding with a fill priced by a source it may not display has no figure, with the reason the holding already carries, and the total leaves it out', async () => {
    const k = makeKit({ start: TUE_15 })
    k.btc(6_500_000); k.market.flush()
    k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: 'day-p1', params: { instrumentId: BTC, type: 'market', purpose: 'manual', maxSlippageBps: 100, side: 'buy', qty: '100000' } as OrderParams })
    await settle(k)
    k.clock.set(WED_1030); k.btc(6_600_000)
    expect(line(k, BTC)).toMatchObject({ amount: 10_000, why: null }) // local review: 0.001 x (65,99,500 - 64,99,500)
    process.env.QED_PUBLIC_ORIGIN = PUBLIC
    try {
      expect(view(k).holdings.find((h) => h.instrumentId === BTC)!.costHidden).toBe(PRICED_BY_DENIED)
      expect(line(k, BTC)).toEqual({ amount: null, why: PRICED_BY_DENIED, currency: 'INR', basis: null, bought: 0, sold: 0 })
      expect(view(k).dayChange).toMatchObject({ amount: null, counted: 0, complete: false, leftOut: [{ instrumentId: BTC, name: k.inst(BTC).name, why: PRICED_BY_DENIED }] })
    } finally { delete process.env.QED_PUBLIC_ORIGIN }
  })
})

describe('additive only: nothing the view already said has changed', () => {
  it('every holding is as holdings() makes it, with one more field; the overview keeps every field it had', () => {
    const k = heldOvernight()
    k.nav(FUND, '2026-11-16', '178.0000'); k.nav(FUND, '2026-11-17', '178.6000')
    fill(k, k.userId, FUND, 'buy', 100_000n, '178.6000', { navDate: '2026-11-17' })
    price(k, BTC, '5100000')
    const o = view(k)
    const plain = withHome(k.db, k.userId, () => holdings(k.db, k.market, k.userId, k.clock.now()))
    expect(o.holdings.map(({ dayChange: _d, ...rest }) => rest)).toEqual(plain)
    expect(plain.every((h) => !('dayChange' in h))).toBe(true)
    for (const key of ['asOf', 'bank', 'bankAvailable', 'bankHeld', 'deposits', 'setAside', 'holdingsValue', 'inTransit', 'paymentsInProgress', 'card', 'loans', 'taxCredit', 'taxCollected', 'foreign', 'netWorth', 'freeToUse', 'liquidity', 'worst', 'holdings', 'upcoming']) expect(o).toHaveProperty(key)
    // the total is the sum of the lines shown
    expect(o.dayChange!.held).toBe(o.holdings.reduce((s, h) => s + (h.dayChange!.amount ?? 0), 0))
    expect(o.dayChange!.amount).toBe(100_000 + 0)
    expect(o.dayChange).toMatchObject({ counted: 2, complete: true, basisFrom: ist('2026-11-16T00:00:00'), basisTo: TUE_15 })
  })
})
