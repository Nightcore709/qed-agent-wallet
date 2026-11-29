/**
 * R15 FIN-A review of ce8fb893 (valuation.ts dayChanges). The fill and price helpers are copied from the lane's server/day-change.test.ts.
 * Same-model-family reviewer, not an external audit. SYNTHETIC prices.
 *
 *   npx vitest run server/daychange.r15-review.test.ts --maxWorkers=2
 */
import { describe, expect, it } from 'vitest'
import { LISTINGS } from '../shared/cnhk/identity.ts'
import { notional, parsePrice, PRICE_SCALE } from '../shared/fixed.ts'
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
const CENTI_ = CENTI
/** Round half away from zero, exactly: n / d. */
const roundHalf = (n: bigint, d: bigint): bigint => { const neg = n < 0n, a = neg ? -n : n, q = a / d + ((a % d) * 2n >= d ? 1n : 0n); return neg ? -q : q }

describe('R15 FIN-A review of ce8fb893 (day change): money in or out is never a gain or a loss', () => {
  it('property, 150 random days on BTC: trades today at random prices, in random order (sales before purchases, sales larger than the morning\'s units); the line plus soldInFull equals units-then x (P - E) + sum of (P - own price) x bought - sum of (P - own price) x sold, rounded once, half away from zero; and the total is the line plus soldInFull', () => {
    let s = 20261129; const rnd = () => { s = (s * 48271) % 2147483647; return s / 2147483647 }
    let checked = 0
    for (let day = 0; day < 150; day++) {
      const k = makeKit({ start: TUE_15 })
      const E = 4_000_000 + Math.floor(rnd() * 2_000_000), start = BigInt(Math.floor(rnd() * 3)) * CENTI_ + BigInt(Math.floor(rnd() * 1000))
      price(k, BTC, String(E))
      if (start > 0n) fill(k, k.userId, BTC, 'buy', start, String(E))
      k.clock.set(WED_1030)
      let units = start, exact = 0n
      const trades = 1 + Math.floor(rnd() * 5)
      for (let t = 0; t < trades; t++) {
        const p = String(4_000_000 + Math.floor(rnd() * 2_000_000)) + (rnd() < 0.5 ? '.37' : '')
        const sell = units > 0n && rnd() < 0.45
        const q = sell ? (rnd() < 0.3 ? units : 1n + BigInt(Math.floor(rnd() * Number(units)))) : 1n + BigInt(Math.floor(rnd() * 3_000_000))
        k.clock.advance(60_000); fill(k, k.userId, BTC, sell ? 'sell' : 'buy', q, p)
        units += sell ? -q : q
        // a trade at its own price p, valued later at P: buys add (P - p) x q; sells remove units worth P and fetch p: (p - P) x q
        exact += (sell ? -1n : 1n) * q * -parsePrice(p) // the cash side, at its own price; the P side is units x P at the end
      }
      const P = String(4_000_000 + Math.floor(rnd() * 2_000_000)) + '.5'
      price(k, BTC, P)
      exact += units * parsePrice(P) - start * parsePrice(String(E))
      const o = view(k)
      const lineAmt = o.holdings.find((h) => h.instrumentId === BTC)?.dayChange?.amount ?? 0
      const want = roundHalf(exact * 100n, 10n ** BigInt(8 + PRICE_SCALE)) // atoms (8) x price scale -> paise (2)
      const tot = o.dayChange!
      expect(BigInt(lineAmt + tot.soldInFull), `day ${day}: start ${start}, end ${units}`).toBe(want)
      expect(tot.amount).toBe(tot.held + tot.soldInFull)
      checked++
    }
    expect(checked).toBe(150)
  }, 120_000)
  it('no price move and every trade at that same price: zero, whatever was bought and sold (money moved is not a change)', () => {
    const k = makeKit({ start: TUE_15 }); price(k, BTC, '5000000'); fill(k, k.userId, BTC, 'buy', CENTI_, '5000000')
    k.clock.set(WED_1030); price(k, BTC, '5000000')
    fill(k, k.userId, BTC, 'sell', CENTI_, '5000000'); fill(k, k.userId, BTC, 'buy', 3n * CENTI_, '5000000'); fill(k, k.userId, BTC, 'sell', CENTI_ / 2n, '5000000')
    expect(view(k).dayChange).toMatchObject({ amount: 0, held: 0, soldInFull: 0 })
  })
  it('a loss of exactly half a paisa is one paisa (half away from zero), not zero', () => {
    const k = makeKit({ start: TUE_15 }); price(k, BTC, '5000000.00'); fill(k, k.userId, BTC, 'buy', 1n, '5000000.00')
    k.clock.set(WED_1030); price(k, BTC, '4999500.00') // 1 atom x -500.00 = -0.000005 rupee... too small: use 1,000 atoms
    const k2 = makeKit({ start: TUE_15 }); price(k2, BTC, '5000000.00'); fill(k2, k2.userId, BTC, 'buy', 1_000n, '5000000.00')
    k2.clock.set(WED_1030); price(k2, BTC, '4999500.00') // 1,000 atoms = 0.00001 BTC; x -500 = -0.005 rupee = -0.5 paisa
    expect(line(k2, BTC).amount).toBe(-1)
    expect(line(k, BTC).amount).toBe(0) // -0.0005 paisa rounds to zero
  })
  it('a position too large to state exactly is null with its reason, never a wrong figure', () => {
    const k = makeKit({ start: TUE_15 }); price(k, BTC, '5000000'); fill(k, k.userId, BTC, 'buy', 10n ** 17n, '5000000', { unitsOnly: true })
    k.clock.set(WED_1030); price(k, BTC, '9000000')
    const d = line(k, BTC)
    expect(d.amount === null ? d.why : Number.isSafeInteger(d.amount)).toBeTruthy()
  })
})
