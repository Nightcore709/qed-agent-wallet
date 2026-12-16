/**
 * Lots, ticks, price limits, order types and the order-admission checks of the China and Hong Kong paper desk. Pure and in
 * integers: a price is a bigint in ten-thousandths (P4), a quantity is a bigint count. Every rule is a row in rules.ts with its
 * status; a rule that is not Verified is applied through CONFIG and shown NOT VERIFIED.
 */
import { CONFIG } from './rules.ts'
import { isMainland, type Listing, type Refusal, type RouteId, routeAccess, type InvestorKind } from './identity.ts'
import { type OrderType, type SessionState } from './calendar.ts'

export const P4 = 10_000n
/** "123.4500" or "0.001" to ten-thousandths; null when it is not a plain decimal with at most four places, or is not positive. */
export function parsePx(text: unknown): bigint | null {
  if (typeof text !== 'string' || !/^\d{1,7}(\.\d{1,4})?$/.test(text.trim())) return null
  const [i, f = ''] = text.trim().split('.')
  const v = BigInt(i!) * P4 + BigInt(f.padEnd(4, '0'))
  return v > 0n ? v : null
}
export function fmtPx(p: bigint, places = 2): string {
  const whole = p / P4, frac = (p % P4).toString().padStart(4, '0')
  let f = frac.replace(/0+$/, '')
  if (f.length < places) f = f.padEnd(places, '0')
  return f ? `${whole}.${f}` : `${whole}`
}
const roundDiv = (n: bigint, d: bigint): bigint => (2n * n + d) / (2n * d) // half up, n and d positive
const floorTo = (v: bigint, t: bigint): bigint => (v / t) * t
const ceilTo = (v: bigint, t: bigint): bigint => ((v + t - 1n) / t) * t

// ---------------------------------------------------------------------------------------------- ticks
export interface Tick { tick: bigint | null; status: 'Verified' | 'Hypothesis'; words: string }
const p4 = (s: string): bigint => parsePx(s)!
/** Hong Kong spread table: [from, to) in HKD, with the tick, and whether each value is Verified (rules rows 124-127). */
const HK_BANDS: readonly { from: bigint; to: bigint; tick: string; verified: boolean }[] = [
  { from: p4('0.01'), to: p4('0.25'), tick: '0.001', verified: false }, { from: p4('0.25'), to: p4('0.50'), tick: '0.005', verified: false },
  { from: p4('0.50'), to: p4('10'), tick: '0.005', verified: false /* second phase: live status is a Hypothesis */ },
  { from: p4('10'), to: p4('20'), tick: '0.01', verified: true }, { from: p4('20'), to: p4('50'), tick: '0.02', verified: true },
  { from: p4('50'), to: p4('100'), tick: '0.05', verified: false }, { from: p4('100'), to: p4('200'), tick: '0.1', verified: false },
  { from: p4('200'), to: p4('500'), tick: '0.2', verified: false }, { from: p4('500'), to: p4('1000'), tick: '0.5', verified: false },
  { from: p4('1000'), to: p4('2000'), tick: '1', verified: false }, { from: p4('2000'), to: p4('5000'), tick: '2', verified: false },
  { from: p4('5000'), to: p4('9995.0001'), tick: '5', verified: false },
]
/** The price step at a price, with its status. Null tick: not modelled (the second-phase band while the phase is not live, or a price outside the table). */
export function tickAt(listing: Listing, px: bigint): Tick {
  if (isMainland(listing)) {
    const etf = listing.kind === 'etf'
    return { tick: etf ? p4('0.001') : p4('0.01'), status: 'Verified', words: etf ? 'ETFs move in steps of 0.001' : 'Shares move in steps of 0.01' }
  }
  const b = HK_BANDS.find((x) => px >= x.from && px < x.to)
  if (!b) return { tick: null, status: 'Hypothesis', words: 'Not modelled: that price is outside Hong Kong\'s spread table' }
  if (b.from === p4('0.50') && !CONFIG.hkPhase2Live) return { tick: null, status: 'Hypothesis', words: 'Not modelled: the second phase of the spread reduction is not known to be live' }
  // the status travels as `status`, never inside the words a person reads while typing a price; the rule's row says NOT VERIFIED under How this market works
  const etp = listing.kind === 'etf' && CONFIG.hkEtpUsesEquityTable
  return { tick: p4(b.tick), status: b.verified && !etp ? 'Verified' : 'Hypothesis', words: `HKD ${fmtPx(b.from)} to ${fmtPx(b.to)}: steps of ${b.tick}` }
}
export const onTick = (listing: Listing, px: bigint): boolean => { const t = tickAt(listing, px).tick; return t !== null && px % t === 0n }

// ---------------------------------------------------------------------------------------------- limits
export function limitPct(listing: Listing): { pct: bigint; status: 'Verified' | 'Hypothesis' } {
  if (!isMainland(listing)) return { pct: 0n, status: 'Verified' }
  if (listing.board === 'sse-star' || listing.board === 'szse-chinext') return { pct: 20n, status: 'Verified' }
  if (listing.riskWarning) return { pct: BigInt(CONFIG.riskWarningLimitPct), status: 'Hypothesis' }
  return { pct: 10n, status: 'Verified' }
}
/** The daily price limits of a mainland listing against the previous close, rounded to the nearest tick, half up (NOT VERIFIED). */
export function dailyLimits(listing: Listing, prevClose: bigint): { low: bigint; high: bigint; pct: bigint; status: 'Verified' | 'Hypothesis' } {
  const { pct, status } = limitPct(listing)
  const t = tickAt(listing, prevClose).tick!
  const hi = roundDiv(prevClose * (100n + pct), 100n * t) * t
  const lo = roundDiv(prevClose * (100n - pct), 100n * t) * t
  return { low: lo, high: hi, pct, status }
}
/** The continuous-auction band (mainland): [lowest sell, highest buy] around the benchmark, or null where no band is modelled. Rounded against the order. */
export function dynamicBand(listing: Listing, route: RouteId, bench: bigint): { sellMin: bigint; buyMax: bigint } | null {
  if (!isMainland(listing) || route === 'hk-direct') return null
  const t = tickAt(listing, bench).tick!
  if (listing.board === 'sse-main') {
    const up = bench * 102n / 100n, dn = (bench * 98n + 99n) / 100n
    return { buyMax: floorTo(up > bench + 10n * t ? up : bench + 10n * t, t), sellMin: ceilTo(dn < bench - 10n * t ? dn : bench - 10n * t, t) }
  }
  if (listing.board === 'sse-star') return { buyMax: floorTo(bench * 102n / 100n, t), sellMin: ceilTo((bench * 98n + 99n) / 100n, t) }
  if (listing.board === 'szse-main') {
    const w = bench * 2n / 100n > 10n * t ? bench * 2n / 100n : 10n * t
    return { buyMax: floorTo(bench + w, t), sellMin: ceilTo(bench - w, t) }
  }
  return null // ChiNext, ETFs, B-shares: no band in the file
}

// ---------------------------------------------------------------------------------------------- lots
export interface LotRule { lot: bigint; minBuy: bigint; step: bigint; max: bigint; oddSell: 'remainder' | 'whole-holding' | 'not-modelled'; words: string }
export function lotRule(listing: Listing): LotRule {
  if (!isMainland(listing)) {
    const lot = BigInt(listing.lot!)
    return { lot, minBuy: lot, step: lot, max: 3000n * lot, oddSell: 'not-modelled', words: `Board lot ${lot}: orders in whole lots, at most 3,000 lots. Odd lots are not modelled.` }
  }
  if (listing.board === 'sse-star') return { lot: 1n, minBuy: 200n, step: 1n, max: 100_000n, oddSell: 'whole-holding', words: 'At least 200 shares, then steps of 1; at most 100,000 per order. Fewer than 200 can be sold only if it clears the holding.' }
  const max = listing.board === 'szse-chinext' ? 300_000n : 1_000_000n
  return { lot: 100n, minBuy: 100n, step: 100n, max, oddSell: listing.kind === 'etf' ? 'whole-holding' : 'remainder', words: `Buy in multiples of 100; at most ${max.toLocaleString('en-US')} per order. An odd lot can only be sold${listing.kind === 'etf' ? ', and only when the order sells every unit held' : ', its remainder in one order'}.` }
}

// ---------------------------------------------------------------------------------------------- admission
export interface OrderTerms { side: 'buy' | 'sell'; type: string; qty: bigint; limit: bigint | null }
export interface AdmitInput {
  listing: Listing; route: RouteId; terms: OrderTerms; session: SessionState
  /** Whole-listing quantity held (for the odd-lot rule). */
  holding: bigint; prevClose: bigint; last: bigint; investor?: InvestorKind; listDate?: string
}
export type Admit = { ok: true; notes: string[] } | { ok: false; refusal: Refusal }
const no = (code: Refusal['code'], text: string): Admit => ({ ok: false, refusal: { code, text } })
const NOT_MODELLED_TYPES = new Set(['enhanced-limit', 'special-limit', 'all-or-nothing', 'market'])

/** The terms checks, in the model's order. Stateful checks (quota, T+1, cash, holdings) are the desk's; they are checked again at every fill. */
export function admit(i: AdmitInput): Admit {
  const { listing, route, terms, session } = i
  const acc = routeAccess(listing, route, terms.side, i.investor ?? 'individual', i.listDate)
  if (!acc.ok) return { ok: false, refusal: acc.refusal }
  if (terms.qty <= 0n) return no('invalid', 'Enter a whole number of shares or units.')
  if (session.code === 'calendar-ends') return no('calendar-ends', `${session.closedWhy ?? ''} The calendar QED holds ends on 31 Dec 2026, so an order dated into 2027 is refused rather than treated as open.`.trim())
  if (session.code === 'not-modelled') return no('not-modelled', session.closedWhy ?? 'Not modelled for this date.')
  if (session.code === 'market-closed' || !session.phase) return no('market-closed', session.closedWhy ?? 'The market is closed.')
  const ph = session.phase
  if (!ph.enter && ph.id === 'lunch') return no('market-closed', `${ph.label}: ${ph.note}`)
  if (!ph.enter) return no('phase-no-entry', `${ph.label} (${ph.note}) No order can be entered now.${ph.id === 'cas' || ph.id === 'cas-half' ? ' The closing auction session is not modelled.' : ''}`)
  if (NOT_MODELLED_TYPES.has(terms.type)) return no('not-modelled', `${terms.type === 'market' ? 'A market order' : `An order of type "${terms.type}"`} is not modelled for this route: ${route === 'hk-direct' ? 'the paper desk models limit, at-auction and at-auction limit orders in Hong Kong' : 'Northbound takes limit orders with a specified price only'}.`)
  if (!ph.types.includes(terms.type as OrderType)) {
    return no('order-type', route === 'hk-direct'
      ? (ph.types.length ? `In ${ph.label.toLowerCase()} only ${ph.types.join(' and ')} orders are taken.` : 'No order type is taken now.')
      : 'Northbound takes limit orders with a specified price only.')
  }
  const needsPrice = terms.type !== 'at-auction'
  if (needsPrice && terms.limit === null) return no('invalid', 'This order type needs a limit price.')
  if (!needsPrice && terms.limit !== null) return no('invalid', 'An at-auction order has no price.')
  // lots
  const r = lotRule(listing)
  if (terms.qty > r.max) return no('over-max-quantity', `${terms.qty.toLocaleString('en-US')} is above the most one order may carry (${r.max.toLocaleString('en-US')}).`)
  if (terms.side === 'buy') {
    if (terms.qty < r.minBuy) return no('below-minimum', `The smallest buy is ${r.minBuy.toLocaleString('en-US')}.`)
    if ((terms.qty - r.minBuy) % r.step !== 0n && r.step !== 1n) return no(isMainland(listing) ? 'odd-lot-buy' : 'not-modelled', isMainland(listing) ? `A buy must be in multiples of ${r.lot}. An odd lot can only be sold.` : `Not modelled: Hong Kong odd lots go through a separate odd-lot operation. Order whole lots of ${r.lot}.`)
  } else if (r.oddSell === 'not-modelled') {
    if (terms.qty % r.lot !== 0n) return no('not-modelled', `Not modelled: Hong Kong odd lots go through a separate odd-lot operation. Sell whole lots of ${r.lot}.`)
  } else if (listing.board === 'sse-star') {
    if (terms.qty < 200n && terms.qty !== i.holding) return no('odd-lot', 'Fewer than 200 shares can be sold only if the order clears the whole holding.')
  } else if (terms.qty % r.lot !== 0n) {
    if (r.oddSell === 'whole-holding' ? terms.qty !== i.holding : terms.qty % r.lot !== i.holding % r.lot) return no('odd-lot', r.oddSell === 'whole-holding' ? 'Under a whole lot, an ETF can be sold only if the order sells every unit held.' : `An odd lot is sold as the whole remainder in one order: you hold ${i.holding % r.lot} beyond whole lots of ${r.lot}.`)
  }
  const notes: string[] = []
  if (terms.limit !== null) {
    const t = tickAt(listing, terms.limit)
    if (t.tick === null) return no('not-modelled', t.words)
    if (terms.limit % t.tick !== 0n) return no('off-tick', `${fmtPx(terms.limit, 2)} is not a price step. ${t.words}. Try ${fmtPx(floorTo(terms.limit, t.tick), 3)} or ${fmtPx(ceilTo(terms.limit, t.tick), 3)}.`)
    if (t.status === 'Hypothesis') notes.push(`The price step is QED's reading: ${t.words}.`)
    if (isMainland(listing)) {
      const lim = dailyLimits(listing, i.prevClose)
      if (terms.limit > lim.high || terms.limit < lim.low) return no('price-limit', `${fmtPx(terms.limit, 2)} is outside today's limits of ${fmtPx(lim.low, 2)} to ${fmtPx(lim.high, 2)} (${lim.pct}% of the previous close ${fmtPx(i.prevClose, 2)}${lim.status === 'Hypothesis' ? '; this limit is QED\'s reading' : ''}).`)
      if (ph.fills) {
        const band = dynamicBand(listing, route, i.last)
        if (band && (terms.side === 'buy' ? terms.limit > band.buyMax : terms.limit < band.sellMin)) return no('price-band', `${fmtPx(terms.limit, 2)} is outside the band around the last price ${fmtPx(i.last, 2)} in continuous trading: ${terms.side === 'buy' ? `a buy may not be above ${fmtPx(band.buyMax, 2)}` : `a sale may not be below ${fmtPx(band.sellMin, 2)}`}.`)
      }
    } else {
      if (terms.limit >= 5n * i.last || terms.limit * 5n <= i.last) return no('price-limit', `${fmtPx(terms.limit, 2)} is 5 times or more away from the nominal price ${fmtPx(i.last, 2)}, which Hong Kong refuses.`)
      if (ph.id === 'pre-open-input') {
        const pt = tickAt(listing, i.prevClose).tick ?? t.tick
        const pctBp = listing.kind === 'etf' ? 350n : 500n
        const a = 24n * pt, b = i.prevClose * pctBp / 10_000n, band = a < b ? a : b
        if (terms.limit > i.prevClose + band || terms.limit < i.prevClose - band) return no('price-limit', `The first order of the day must be within ${fmtPx(band, 3)} of the previous close ${fmtPx(i.prevClose, 2)} (the lower of 24 spreads or ${listing.kind === 'etf' ? '3.5' : '5'}%).`)
      }
    }
  }
  return { ok: true, notes }
}
/** True when an order resting at `limit` may fill at the touch `px`: a buy at or below its limit, a sale at or above. */
export const marketable = (side: 'buy' | 'sell', limit: bigint | null, px: bigint): boolean => limit === null || (side === 'buy' ? px <= limit : px >= limit)
export { ceilTo, floorTo }
