/**
 * Prices for the China and Hong Kong paper desk. Every price here is SYNTHETIC: generated on this installation from a seeded,
 * stateless function of the listing and the time, registered at the provider boundary (shared/price-rights.ts, id
 * `synthetic-cnhk`, licence "none; synthetic"). No price, reference rate or list value from HKEX, SSE, SZSE, CFETS or any vendor
 * is fetched, stored or shown. A quote carries its source time, receipt time, coverage and freshness.
 *
 * SEAM (price boundary by deployment, US lane): the desk reads prices only through a `PriceFeed`. The engine's boundary
 * (`envelope()` in price-boundary.ts, and the deployment enforcement the US lane is adding) wraps `quoteEnvelope()` below; it
 * does not read the quotes tables, so server/price-boundary-scan.test.ts is unaffected.
 */
import { zonedInstant, zonedParts } from '../shared/zone.ts'
import { dayInfo, addDays, ZONE, type Market } from '../shared/cnhk/calendar.ts'
import { isMainland, type Listing, listingById, LISTINGS } from '../shared/cnhk/identity.ts'
import { dailyLimits, fmtPx, parsePx, tickAt } from '../shared/cnhk/market-rules.ts'
import { providerRecord } from '../shared/price-rights.ts'

export const CNHK_PROVIDER = 'synthetic-cnhk'
export const MAX_QUOTE_AGE_MS = 15_000
export const SYNTHETIC_WORDS = 'Synthetic prices generated on this QED installation, not exchange data. They are not Shanghai, Shenzhen or Hong Kong market prices.'
export interface CnhkQuote {
  listingId: string
  bid: bigint; ask: bigint; last: bigint; prevClose: bigint
  /** Displayed size at the touch, in shares or units. */
  bidSize: bigint; askSize: bigint
  provider: string
  sourceTs: number; recvTs: number
}
export interface PriceFeed {
  quote(listingId: string, now: number): CnhkQuote | null
  /** True while a plausibility guard is holding this listing's prices for checking. */
  held(listingId: string): boolean
}

/** FNV-1a: a small deterministic mixing function for the synthetic series. Not a security primitive. */
const hash = (s: string): number => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 } return h >>> 0 }
const unit = (s: string): number => hash(s) / 0xffffffff * 2 - 1 // -1..1
const BUCKET_MS = 15_000

/** The synthetic level of a listing at an instant, in P4, on its tick: 4% slow swing plus 0.4% noise per 15-second bucket. */
export function syntheticLevel(l: Listing, at: number): bigint {
  const start = parsePx(l.synthetic.start)!
  const b = Math.floor(at / BUCKET_MS)
  const swing = Math.sin((2 * Math.PI * (at / 86_400_000)) / (1.7 + (hash(l.id) % 7) / 10))
  const f = 1 + 0.04 * swing + 0.004 * unit(`${l.id}:${b}`)
  const raw = BigInt(Math.round(Number(start) * f))
  const t = tickAt(l, raw).tick ?? 1n
  return (raw / t) * t
}
const marketOf = (l: Listing): Market => (isMainland(l) ? 'mainland' : 'hk')
/** The previous trading day's close of the synthetic series: its level at the close of the last day the listing's market was open before `date`. */
export function syntheticPrevClose(l: Listing, date: string): bigint {
  let d = addDays(date, -1)
  for (let k = 0; k < 14; k++, d = addDays(d, -1)) {
    const w = new Date(`${d}T00:00:00Z`).getUTCDay()
    if (w === 0 || w === 6) continue
    const di = dayInfo(d, marketOf(l))
    if (di.why === 'holiday') continue
    return syntheticLevel(l, zonedInstant(d, isMainland(l) ? '15:00' : '16:00', ZONE))
  }
  return parsePx(l.synthetic.prevClose)!
}

export class SyntheticFeed implements PriceFeed {
  /** Test stacks only (QED_TEST_STACK=1 and QED_TEST_CNHK_FREEZE=1): every price is the starting level, so a journey's figures are exact. Never in production. */
  private readonly frozen: boolean
  constructor(opts: { frozen?: boolean } = {}) { this.frozen = opts.frozen === true }
  private readonly heldIds = new Set<string>()
  /** Listings whose synthetic series has stopped publishing (a test or the owner's pause). */
  private readonly paused = new Set<string>()
  hold(listingId: string): void { this.heldIds.add(listingId) }
  release(listingId: string): void { this.heldIds.delete(listingId) }
  pause(listingId: string): void { this.paused.add(listingId) }
  resume(listingId: string): void { this.paused.delete(listingId) }
  held(listingId: string): boolean { return this.heldIds.has(listingId) }
  quote(listingId: string, now: number): CnhkQuote | null {
    const l = listingById(listingId)
    if (!l || this.paused.has(listingId)) return null
    const last = this.frozen ? parsePx(l.synthetic.start)! : syntheticLevel(l, now)
    const t = tickAt(l, last).tick ?? 1n
    const b = Math.floor(now / BUCKET_MS)
    const lot = isMainland(l) ? 100n : BigInt(l.lot!)
    const size = lot * BigInt(2 + (hash(`${l.id}:${b}:s`) % 9)) // 2 to 10 lots at the touch
    return { listingId, last, bid: last - t, ask: last + t, bidSize: size, askSize: size, prevClose: this.frozen ? parsePx(l.synthetic.prevClose)! : syntheticPrevClose(l, zonedParts(now, ZONE).date), provider: CNHK_PROVIDER, sourceTs: b * BUCKET_MS, recvTs: now }
  }
}

export type PriceCode = 'ok' | 'no-price' | 'stale-price' | 'price-held' | 'price-limit'
export interface PriceState { usable: boolean; code: PriceCode; label: 'Synthetic' | 'Unavailable' | 'Stale' | 'Held for checking' | 'Outside the daily limit'; text: string; ageMs: number | null }
/**
 * Whether a price may be filled on right now: present, not held for checking, not older than 15 seconds, and (mainland) inside the
 * daily limit of the previous close. Read again at every fill, not only when an order is decided.
 */
export function priceState(l: Listing, q: CnhkQuote | null, held: boolean, now: number): PriceState {
  if (!q) return { usable: false, code: 'no-price', label: 'Unavailable', text: `No price is available for ${l.code} now.`, ageMs: null }
  const age = now - q.recvTs
  if (held) return { usable: false, code: 'price-held', label: 'Held for checking', text: `Prices for ${l.code} are held for checking, so nothing fills on them until they are cleared.`, ageMs: age }
  if (age > MAX_QUOTE_AGE_MS) return { usable: false, code: 'stale-price', label: 'Stale', text: `The latest price for ${l.code} is ${Math.round(age / 1000)} seconds old; a fill needs one no older than 15.`, ageMs: age }
  if (isMainland(l)) {
    const lim = dailyLimits(l, q.prevClose)
    if (q.last > lim.high || q.last < lim.low || q.bid < lim.low || q.ask > lim.high) return { usable: false, code: 'price-limit', label: 'Outside the daily limit', text: `The price (${fmtPx(q.last)}) is outside today's limits of ${fmtPx(lim.low)} to ${fmtPx(lim.high)}, so it cannot be a traded price.`, ageMs: age }
  }
  return { usable: true, code: 'ok', label: 'Synthetic', text: `${SYNTHETIC_WORDS} Received ${Math.max(0, Math.round(age / 1000))} seconds ago.`, ageMs: age }
}

/** The boundary's record of a quote: provider, licence, source, source time, receipt time, coverage, freshness (the shape the envelope carries). */
export function quoteEnvelope(q: CnhkQuote, now: number): { provider: string; known: boolean; licence: string | null; source: string | null; coverage: string | null; sourceTs: number; recvTs: number; synthetic: boolean; freshness: { ageMs: number; stale: boolean; usableForExecution: boolean; label: string } } {
  const r = providerRecord(q.provider)
  const age = now - q.recvTs
  return { provider: q.provider, known: r !== null, licence: r?.licence ?? null, source: r?.sourceUrl ?? null, coverage: r?.coverage ?? null, sourceTs: q.sourceTs, recvTs: q.recvTs, synthetic: r?.class === 'synthetic', freshness: { ageMs: age, stale: age > MAX_QUOTE_AGE_MS, usableForExecution: age <= MAX_QUOTE_AGE_MS, label: age > MAX_QUOTE_AGE_MS ? 'Stale' : 'Synthetic' } }
}
export const allListingIds = (): string[] => LISTINGS.map((l) => l.id)
