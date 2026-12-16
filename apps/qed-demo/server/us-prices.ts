/**
 * Observed US prices, from one provider, only when the owner has both added a key and said the provider permits showing its data here
 * (R14). Without both, nothing here runs, the US desk is priced by the synthetic feed (securities.ts), every screen says "Synthetic",
 * and asking for observed prices is refused plainly (observedUsPrices). Presentation mode is always synthetic.
 *
 * Two gates, because Finnhub's terms (finnhub.io/terms-of-service, read 26 Nov 2026) make every plan personal use unless stated
 * otherwise and forbid redistributing its data to a third party without its written approval, and QED's public preview shows prices
 * to third parties: `QED_FINNHUB_KEY` (the key) and `QED_FINNHUB_DISPLAY=approved` (the owner has Finnhub's written approval, or a
 * plan that permits public display). The key alone leaves prices synthetic. On a public address there is a third gate, the rule the
 * store itself asks (deployment.ts providerAllowedHere): Finnhub's written permission recorded as QED_PROVIDER_PERMISSION_FINNHUB=approved.
 * Without it the store would drop Finnhub's price, so Finnhub is never the provider, never asked, and nothing made from its data is kept.
 *
 * What it is. Finnhub's /quote returns the last price (`c`) and, undocumented, a time (`t`, seconds). It carries no bid or ask, so the
 * desk shows the one figure on both sides and labels it "Observed (finnhub)". `t` is used only when present and plausible (not in the
 * future, within 7 days); otherwise the source time is unknown and the price is never Live, never decides and never fills. Whether the
 * figure is real-time or delayed depends on the owner's plan: NOT VERIFIED. The key is read from the environment, sent in the
 * `X-Finnhub-Token` header (the documented method, never the URL), and never stored, logged, put in an error or shown.
 *
 * NOT VERIFIED against the live service: this endpoint was never called from QED (there is no key here). Tests use a fake `fetch`.
 * Polling is sparse (the six names at most every 15 s, 24 calls a minute against a self-imposed budget of 30, the plan's 60, and
 * Finnhub's 30 a second); a 429 backs off (Retry-After, else doubling from 1 minute to 10). A websocket is a later option; Finnhub
 * advises against constant REST polling.
 *
 * Every price is classified (usPriceState): Live (source time within 15 s, exchange open), Delayed (older, exchange open: shown with
 * its age), Last close (exchange shut: shown with its New York time; no market orders), Stale (the feed stopped), Unavailable (a key
 * is set but the feed is failing: never replaced by synthetic prices) or Synthetic (no observed feed). The kernel refuses an order on
 * anything but Live, or Synthetic when the desk is synthetic.
 */
import { egressFetch } from './egress.ts'
import { zonedParts } from '../shared/zone.ts'
import { audit, type Db } from './core.ts'
import { OBSERVED_US_PROVIDER, type Market, type Provider } from './market.ts'
import { NYSE_EARLY_CLOSE, US_ZONE, usSession, usWhen } from './us-equities.ts'
import { US_CURATED_IDS } from './registry.ts'
import { instruments } from './registry.ts'
import { attributionOf } from '../shared/price-rights.ts'
import { boundaryContextFrom, permissionVar, providerAllowedHere } from './deployment.ts'

export const FINNHUB = OBSERVED_US_PROVIDER
export const NO_PERMISSION_REASON = 'A Finnhub key is set, but observed US prices need Finnhub\'s permission to be shown here (its terms allow personal use and forbid showing its data to others without written approval). Until the owner has that approval and sets QED_FINNHUB_DISPLAY=approved, US prices stay synthetic and are labelled so.'
export const FINNHUB_URL = 'https://finnhub.io/api/v1/quote'
export const NO_KEY_REASON = 'Observed US prices need a Finnhub key, which the owner adds as QED_FINNHUB_KEY in the server\'s environment. None is set, so US prices stay synthetic and are labelled so.'
/**
 * The third gate (R15 PUBFIX, RISK-046): the one rule every fetch, store, read and show asks (deployment.ts providerAllowedHere, which is Market.allows). On a public
 * address Finnhub passes it only with its written permission recorded for this installation; without it the store drops Finnhub's price, so nothing may ask Finnhub
 * for one or keep anything made from it (the guard's baseline included). On the owner's own local review the rule allows it, as before.
 */
const NOT_ALLOWED_HERE = `this is a public installation and Finnhub's written permission for it is not recorded (${permissionVar(FINNHUB)}=approved), so Finnhub is not asked and nothing of its data is stored or shown`
export const NOT_ALLOWED_HERE_REASON = `A Finnhub key and QED_FINNHUB_DISPLAY=approved are set, but ${NOT_ALLOWED_HERE}. US prices stay synthetic and are labelled so.`

/** Refuses plainly when no key is set; otherwise says which provider will be used. Presentation mode never uses it. */
export function observedUsPrices(env: Record<string, string | undefined>, presentation: boolean): { on: false; reason: string } | { on: true; key: string } {
  const shut = shutGate(env, presentation)
  return shut ? { on: false, reason: { presentation: 'Presentation mode uses synthetic prices only.', key: NO_KEY_REASON, display: NO_PERMISSION_REASON, rule: NOT_ALLOWED_HERE_REASON }[shut] } : { on: true, key: (env.QED_FINNHUB_KEY ?? '').trim() }
}
/** The gates in the order they are asked, and which one is shut (null: observed prices are on). The last is the rule: where the store would drop its price, Finnhub is never the provider. */
function shutGate(env: Record<string, string | undefined>, presentation: boolean): 'presentation' | 'key' | 'display' | 'rule' | null {
  if (presentation) return 'presentation'
  if (!(env.QED_FINNHUB_KEY ?? '').trim()) return 'key'
  if ((env.QED_FINNHUB_DISPLAY ?? '').trim() !== 'approved') return 'display'
  return providerAllowedHere(boundaryContextFrom(env), FINNHUB) ? null : 'rule'
}
/**
 * The same gates when Finnhub is named outright (QED_US_PRICE_PROVIDER=finnhub). The desk then shows no price at all, so the reason is one plain sentence of its own,
 * read after the label "Unavailable" (the review's PF-3: the sentences above were glued on after "…, but", capital and all, and ended "US prices stay synthetic").
 */
const NAMED_AND_SHUT = {
  presentation: 'QED_US_PRICE_PROVIDER names Finnhub, but presentation mode uses synthetic prices only.',
  key: 'QED_US_PRICE_PROVIDER names Finnhub, but no Finnhub key is set (the owner adds one as QED_FINNHUB_KEY in the server\'s environment), so no US price is shown.',
  display: 'QED_US_PRICE_PROVIDER names Finnhub, but the owner has not said that Finnhub permits showing its data here (QED_FINNHUB_DISPLAY=approved), so no US price is shown.',
  rule: `QED_US_PRICE_PROVIDER names Finnhub, but this is a public installation and Finnhub's written permission for it is not recorded (${permissionVar(FINNHUB)}=approved), so Finnhub is not asked and no US price is shown.`,
} as const

export type UsPriceChoice = { kind: 'finnhub'; key: string } | { kind: 'synthetic' } | { kind: 'unavailable'; reason: string }
/**
 * Which US price provider is on, from the environment, read at boot (no rebuild). QED_US_PRICE_PROVIDER=finnhub|synthetic. Unset:
 * finnhub when the key and the display flag are both set, synthetic otherwise. Named finnhub without its key or flag, or any
 * other value: Unavailable with a plain reason, never synthetic in disguise. Presentation mode is always synthetic.
 */
export function resolveUsPriceProvider(env: Record<string, string | undefined>, presentation: boolean): UsPriceChoice {
  if (presentation) return { kind: 'synthetic' }
  const named = (env.QED_US_PRICE_PROVIDER ?? '').trim().toLowerCase()
  const obs = observedUsPrices(env, false)
  if (named === '') return obs.on ? { kind: 'finnhub', key: obs.key } : { kind: 'synthetic' }
  if (named === 'synthetic') return { kind: 'synthetic' }
  if (named === 'finnhub') return obs.on ? { kind: 'finnhub', key: obs.key } : { kind: 'unavailable', reason: NAMED_AND_SHUT[shutGate(env, false) ?? 'key'] }
  return { kind: 'unavailable', reason: `QED_US_PRICE_PROVIDER is set to "${named.slice(0, 24)}", which QED does not know. Use finnhub or synthetic.` }
}
/** The one interface a US price source has: it starts, stops, and says whether it replaces the synthetic feed for US names. */
export interface UsPriceAdapter extends Provider { readonly id: 'finnhub' | 'synthetic' | 'unavailable'; readonly observedUs: boolean }
class UnavailableAdapter implements UsPriceAdapter {
  readonly id = 'unavailable' as const; readonly observedUs = true; readonly name = FINNHUB
  private readonly market: Market; private readonly reason: string
  constructor(market: Market, reason: string) { this.market = market; this.reason = reason }
  start(): void { this.market.status(FINNHUB, 'down', { error: this.reason }) }
  stop(): void { /* nothing runs */ }
}
class SyntheticAdapter implements UsPriceAdapter { readonly id = 'synthetic' as const; readonly observedUs = false; readonly name = 'synthetic-markets'; start(): void {} stop(): void {} }
/** Chooses the adapter and, first, deletes Finnhub's stored data unless it is the enabled one (its guard baselines are kept only then). */
export function usPriceAdapter(market: Market, env: Record<string, string | undefined>, presentation: boolean): UsPriceAdapter {
  let c = resolveUsPriceProvider(env, presentation)
  // the store has the last word (a store built under another environment, or with a deny set of its own): a provider whose price it would drop is never the adapter
  if (c.kind === 'finnhub' && !market.allows(FINNHUB)) c = { kind: 'unavailable', reason: `Observed US prices are off: ${NOT_ALLOWED_HERE}.` }
  purgeFinnhubData(market.db, { keepGuard: c.kind === 'finnhub' })
  return c.kind === 'finnhub' ? new FinnhubProvider(market, c.key) : c.kind === 'unavailable' ? new UnavailableAdapter(market, c.reason) : new SyntheticAdapter()
}

/** The most a quote's own time may trail the clock and still be Live: the 15 seconds the signed sheet states (us-order.ts). */
export const MAX_QUOTE_AGE_MS = 15_000
/** How long one request may take before it is given up. */
export const FETCH_TIMEOUT_MS = 10_000
/** The slowest the six names are asked for, and the most calls in any minute (the free plan allows 60). */
export const MIN_POLL_MS = 15_000
export const CALLS_PER_MINUTE = 30
const BACKOFF_FIRST_MS = 60_000, BACKOFF_MAX_MS = 600_000
const WEEK_MS = 7 * 86_400_000

type Res = { ok: boolean; status: number; json(): Promise<unknown>; headers?: { get(name: string): string | null } }
type Fetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<Res>

/** Finnhub's quote time (seconds) as milliseconds, or null when it is absent or implausible: not in the future, within the last 7 days. */
export function plausibleQuoteTime(t: unknown, now: number): number | null {
  if (typeof t !== 'number' || !Number.isFinite(t) || t <= 0) return null
  const ms = t * 1000
  return ms <= now && now - ms <= WEEK_MS ? ms : null
}

/**
 * Corporate-action guard, failing closed. The last observed price and New York date of each name is one row of `meta`
 * (`us.guard:<id>`), so a restart does not reset it (it is deleted with the Finnhub data, purgeFinnhubData). A new price more than
 * 35% from it across a session boundary (a different New York day) is held for checking: it never decides or fills, and every
 * screen says so, so a real split cannot quietly show as a 90% loss. A held name stays held until a team member clears it as a
 * confirmed data error (clearHold, scripts/us-clear-hold.ts). Applying a real split to holdings is not built: such a name stays paused.
 */
export const SPLIT_GUARD = 0.35
export interface GuardRow { price: number; date: string; held: boolean; pct: number | null }
const GUARD_PREFIX = 'us.guard:'
const readGuard = (db: Db, id: string): GuardRow | undefined => {
  const r = db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', GUARD_PREFIX + id)
  if (!r) return undefined
  try { return JSON.parse(r.value) as GuardRow } catch { return undefined }
}
const writeGuard = (db: Db, id: string, g: GuardRow): void => { db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', GUARD_PREFIX + id, JSON.stringify(g)) }
export const isHeldForChecking = (m: Market, id: string): boolean => readGuard(m.db, id)?.held === true
const tickerOf = (id: string): string => id.replace(/^xus:/, '')
export const heldText = (id: string, pct: number | null): string => `Prices for ${tickerOf(id)} are held for checking: the latest is ${pct === null ? 'far' : `${Math.round(pct)}%`} from the last price seen, which may be a split or a data error. Orders in ${tickerOf(id)} are paused until this is resolved.`
/** Clears a hold only as a confirmed data error, with a written reason in the audit log. A real split is not handled: it stays held. */
export function clearHold(db: Db, id: string, reason: string, actor: string, now: number): void {
  const g = readGuard(db, id)
  if (!g?.held) throw new Error(`${id} is not held for checking`)
  if (reason.trim().length < 10) throw new Error('A reason of at least 10 characters is needed to clear a hold')
  db.tx(() => {
    db.run('DELETE FROM meta WHERE key = ?', GUARD_PREFIX + id)
    audit(db, now, null, actor, 'us.guard.cleared', id, { as: 'confirmed data error', reason: reason.trim(), pct: g.pct, lastSeen: g.price, lastSeenDate: g.date })
  })
}
/** Deletes every stored Finnhub price and the guard's baselines (and, as US history cannot be told apart by source, the US history). */
export function purgeFinnhubData(db: Db, opts: { keepGuard?: boolean } = {}): void {
  db.tx(() => {
    db.run('DELETE FROM quotes WHERE provider = ?', FINNHUB)
    db.run("DELETE FROM quote_history WHERE LOWER(instrument_id) LIKE LOWER('xus:%')")
    if (!opts.keepGuard) { db.run('DELETE FROM meta WHERE LOWER(key) LIKE LOWER(?)', GUARD_PREFIX + '%'); db.run('DELETE FROM provider_status WHERE provider = ?', FINNHUB) }
  })
}

export class FinnhubProvider implements UsPriceAdapter {
  name = FINNHUB
  readonly id = 'finnhub' as const
  readonly observedUs = true
  private timer: NodeJS.Timeout | null = null
  private readonly market: Market
  private readonly key: string
  private readonly doFetch: Fetch
  private readonly everyMs: number
  private readonly needed: () => boolean
  private calls: number[] = []
  private backoffUntil = 0
  private backoffMs = 0
  constructor(market: Market, key: string, opts: { fetch?: Fetch; everyMs?: number; needed?: () => boolean } = {}) {
    if (!key.trim()) throw new Error(NO_KEY_REASON)
    this.market = market; this.key = key.trim(); this.doFetch = opts.fetch ?? ((u, init) => egressFetch('finnhub', u, init)); this.everyMs = Math.max(MIN_POLL_MS, opts.everyMs ?? MIN_POLL_MS)
    this.needed = opts.needed ?? (() => true)
  }
  /**
   * One pass over the curated US list. A price that cannot be read is skipped; the provider says degraded (never with the key or a URL
   * in its message) and the prices show Unavailable. A 429 stops all calls until the backoff ends. Returns how many prices were stored.
   */
  async poll(): Promise<number> {
    // the second guard (RISK-046): however this poller came to be built, where the store's rule denies Finnhub nothing is requested and no baseline is written
    if (!this.market.allows(FINNHUB)) { this.market.status(FINNHUB, 'down', { error: `Observed US prices are off: ${NOT_ALLOWED_HERE}.` }); return 0 }
    const now = this.market.clock.now()
    if (!this.needed() || now < this.backoffUntil) return 0
    let got = 0, failed = 0, limited = false
    for (const i of instruments(this.market.db).filter((x) => US_CURATED_IDS.has(x.id))) {
      this.calls = this.calls.filter((c) => now - c < 60_000)
      if (this.calls.length >= CALLS_PER_MINUTE) { failed++; continue } // over our own budget: not asked
      this.calls.push(now)
      try {
        const r = await this.doFetch(`${FINNHUB_URL}?symbol=${encodeURIComponent(i.symbol)}`, { headers: { 'X-Finnhub-Token': this.key }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
        if (r.status === 429) {
          limited = true
          const wait = Number(r.headers?.get('retry-after'))
          this.backoffMs = Math.min(BACKOFF_MAX_MS, Math.max(Number.isFinite(wait) && wait > 0 ? wait * 1000 : 0, this.backoffMs ? this.backoffMs * 2 : BACKOFF_FIRST_MS))
          this.backoffUntil = now + this.backoffMs
          break
        }
        if (!r.ok) { failed++; continue }
        const q = (await r.json()) as { c?: unknown; t?: unknown }
        const price = typeof q.c === 'number' && Number.isFinite(q.c) && q.c > 0 ? q.c : null
        if (price === null) { failed++; continue }
        // The quote's own time is the source time; with none that is plausible it is null, and the price is never Live.
        const sourceTs = plausibleQuoteTime(q.t, now)
        const prev = readGuard(this.market.db, i.id), date = zonedParts(now, US_ZONE).date
        if (prev && !prev.held && prev.date !== date && Math.abs(price / prev.price - 1) > SPLIT_GUARD) writeGuard(this.market.db, i.id, { ...prev, held: true, pct: Math.abs(price / prev.price - 1) * 100 })
        else if (!prev?.held) writeGuard(this.market.db, i.id, { price, date, held: false, pct: null })
        for (const type of ['bid', 'ask', 'last'] as const) this.market.update({ instrumentId: i.id, type, price: price.toFixed(2), size: null, sourceTs, precision: 's', recvTs: now, provider: FINNHUB })
        got++
      } catch { failed++ }
    }
    if (got > 0) this.backoffMs = 0
    // only the latest quote of each current name is kept: anything else of Finnhub's is removed
    this.market.db.run(`DELETE FROM quotes WHERE provider = ? AND instrument_id NOT IN (${[...US_CURATED_IDS].map(() => '?').join(',')})`, FINNHUB, ...US_CURATED_IDS)
    if (limited) this.market.status(FINNHUB, 'degraded', { error: `the provider's rate limit was reached; not asking again for ${Math.round(this.backoffMs / 1000)} seconds` })
    else if (got === 0) this.market.status(FINNHUB, 'degraded', { error: 'no US price could be read (the key may be wrong, or the service unreachable)' })
    else this.market.status(FINNHUB, 'live', { messages: got, extra: { failed, note: 'Observed last-trade prices; no bid or ask' } })
    return got
  }
  start(): void { void this.poll(); this.timer = setInterval(() => void this.poll(), this.everyMs) }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; this.market.status(FINNHUB, 'idle') }
}

export interface Attribution { text: string; url: string }
export const ATTRIBUTION: Attribution = attributionOf('finnhub')!
export type UsPriceLabel = 'Live' | 'Delayed' | 'Last close' | 'Stale' | 'Unavailable' | 'Held for checking' | 'Synthetic'
export interface UsPriceState {
  label: UsPriceLabel; source: string; sourceTs: number | null; ageMs: number | null; exchange: string
  /** Live, or Synthetic when no observed feed is on: the only states an order may rely on. */
  usable: boolean; text: string
  /** Shown beside every observed price and every value derived from one (Finnhub's terms); null for synthetic prices. */
  attribution: Attribution | null
}
/** The exchange's state in words: open, closed, a holiday (named), or an early close. */
export function usExchangeWords(now: number): string {
  const s = usSession(now)
  const early = NYSE_EARLY_CLOSE[zonedParts(now, US_ZONE).date]
  if (s.open) return early ? `open (early close at ${early})` : 'open'
  return s.holiday ? `closed for ${s.holiday}` : s.why === 'calendar' ? 'closed (beyond the calendar QED holds)' : 'closed'
}
/** Classifies the US price of one instrument, from the tick, the feed's own status, and the exchange state. */
export function usPriceState(market: Market, instrumentId: string, now: number): UsPriceState {
  const t = market.get(instrumentId, 'bid')
  const feed = market.db.get<{ state: string; last_error: string | null }>('SELECT state, last_error FROM provider_status WHERE provider = ?', FINNHUB)
  const exchange = usExchangeWords(now)
  const base = { exchange, source: t?.provider ?? (feed ? FINNHUB : 'synthetic-markets'), attribution: t?.provider === FINNHUB ? ATTRIBUTION : null }
  if (feed && (!t || t.provider !== FINNHUB)) return { ...base, label: 'Unavailable', sourceTs: null, ageMs: null, usable: false, text: feed.state === 'down' && feed.last_error ? feed.last_error : 'Unavailable: the observed price feed is on but has given no price. QED does not substitute synthetic prices.' } // a recorded reason is a sentence of its own: the label is said once, by whoever prints it (PF-3)
  if (!t || t.provider !== FINNHUB) {
    const ageMs = t ? Math.max(0, now - t.recvTs) : null
    // a synthetic price the generator has stopped publishing is Stale, like any other: the kernel's own freshness check (price-fresh) refuses it too, so the sheet says so first
    if (t && ageMs! > MAX_QUOTE_AGE_MS) return { ...base, label: 'Stale', sourceTs: t.sourceTs, ageMs, usable: false, text: `Stale: the synthetic feed has not published since ${usWhen(t.recvTs)}, ${ageMs! < 120_000 ? `${Math.round(ageMs! / 1000)} s` : `${Math.round(ageMs! / 60_000)} min`} ago. Nothing is placed on a price this old.` }
    return { ...base, label: 'Synthetic', sourceTs: t?.sourceTs ?? null, ageMs, usable: !!t, text: 'Synthetic: generated on this QED installation, not market data.' }
  }
  const sourceTs = t.sourceTs, ageMs = sourceTs === null ? null : Math.max(0, now - sourceTs)
  if (isHeldForChecking(market, instrumentId)) return { ...base, label: 'Held for checking', sourceTs, ageMs, usable: false, text: heldText(instrumentId, readGuard(market.db, instrumentId)?.pct ?? null) }
  const at = sourceTs === null ? null : usWhen(sourceTs)
  // a Finnhub quote with no feed status row (a restored or hand-edited database) fails closed too: the read never throws, and the price never decides
  if (!feed || feed.state === 'degraded' || feed.state === 'down') return { ...base, label: 'Unavailable', sourceTs, ageMs, usable: false, text: 'Unavailable: the observed price feed is failing or its status is not recorded. QED does not substitute synthetic prices.' }
  if (now - t.recvTs > 4 * MIN_POLL_MS) return { ...base, label: 'Stale', sourceTs, ageMs, usable: false, text: `Stale: the feed has not answered since ${usWhen(t.recvTs)}.` }
  if (sourceTs === null) return { ...base, label: 'Delayed', sourceTs, ageMs, usable: false, text: 'Source time unknown: the provider gave no usable time, so this price is never treated as live.' }
  const open = usSession(now).open
  if (!open) return { ...base, label: 'Last close', sourceTs, ageMs, usable: false, text: `Last close: the exchange is shut; the last trade was at ${at}.` }
  if (ageMs! <= MAX_QUOTE_AGE_MS) return { ...base, label: 'Live', sourceTs, ageMs, usable: true, text: `Live: the last trade was at ${at}, ${Math.round(ageMs! / 1000)} s ago.` }
  return { ...base, label: 'Delayed', sourceTs, ageMs, usable: false, text: `Delayed by ${ageMs! < 120_000 ? `${Math.round(ageMs! / 1000)} s` : `${Math.round(ageMs! / 60_000)} min`}: the last trade was at ${at}. It is shown, never used to place or decide an order.` }
}
