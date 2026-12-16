/**
 * The China and Hong Kong desk's views for the interface (R15): what Grow's China and Hong Kong section reads and posts. Everything
 * here is a thin reading of server/cn-hk-desk.ts; no figure is worked out in the browser. Bigints cross the wire as decimal text.
 *
 * SEAM (data rights by deployment): `quotes` returns the boundary envelope of each price (provider, licence, source, source time,
 * receipt time, coverage, freshness); the US lane's enforcement at the price boundary wraps `deskFeed()`.
 */
import { CnhkDesk, deskClosedWhy, deskOpenTo, type OrderTermsIn, QUOTA_MINOR } from './cn-hk-desk.ts'
import { convertMinor, money, moneyText } from '../shared/currency.ts'
import { CNHK_PROVIDER, type PriceFeed, priceState, quoteEnvelope, SyntheticFeed, SYNTHETIC_WORDS } from './cn-hk-prices.ts'
import { boundaryContextFrom, providerMay } from './deployment.ts'
import { cnhkReturns } from './cn-hk-returns.ts'
import { CNHK_NOT_IN_STATEMENT, cnhkHoldings, setHoldingsFeed } from './cn-hk-holdings.ts'
import { householdHome } from './home-currency.ts'
import type { Ctx } from './types.ts'
import { addDays, CALENDAR_NOTE, COVER, sessionAt, setTestCalendarFixture, ZONE } from '../shared/cnhk/calendar.ts'
import { BOARD_NAMES, CONNECT_LIST_DATE, CONNECT_LIST_SOURCE, LISTINGS, listingByInstrument, ROUTES, type RouteId, routeAccess, settlementCurrency, type TradeCurrency } from '../shared/cnhk/identity.ts'
import { dailyLimits, fmtPx, lotRule, tickAt } from '../shared/cnhk/market-rules.ts'
import { CONFIG, NOT_MODELLED, RULES, RULES_AS_OF } from '../shared/cnhk/rules.ts'
import { COMMISSION } from '../shared/cnhk/costs.ts'
import { rateUnusable, referenceRates } from './fx-rates.ts'
import type { Currency } from '../shared/currency.ts'
import { providerRecord, type PriceUse } from '../shared/price-rights.ts'
import { zonedParts } from '../shared/zone.ts'

/**
 * Data rights by deployment (the US lane's server/deployment.ts), applied at the one place prices enter the desk: a quote whose provider
 * this deployment may not display, store or derive from is not given to the desk at all, so nothing is shown, sized or filled on it.
 * The synthetic provider's rights are `none` (nothing to infringe), so it is allowed everywhere; the gate is what stops a licensed
 * provider's price if one is ever registered for these markets.
 */
export function gateFeed(inner: PriceFeed, may: (provider: string, use: PriceUse) => boolean): PriceFeed {
  return { held: (id) => inner.held(id), quote: (id, now) => { const q = inner.quote(id, now); return q && (['display', 'storage', 'derived'] as PriceUse[]).every((u) => may(q.provider, u)) ? q : null } }
}
const base = new SyntheticFeed({ frozen: process.env.QED_TEST_STACK === '1' && process.env.QED_TEST_CNHK_FREEZE === '1' })
const feed = gateFeed(base, (provider, use) => providerMay(boundaryContextFrom(process.env), provider, use).allowed)
/** The one synthetic feed of this process (its holds and pauses live here). */
export const deskFeed = (): SyntheticFeed => base
setHoldingsFeed(feed)
if (process.env.QED_TEST_STACK === '1' && process.env.QED_TEST_CNHK_CALENDAR_OPEN === '1') setTestCalendarFixture(true)
const desks = new WeakMap<object, CnhkDesk>()
/** The desk for a context, created on first use over the context's database, clock and market. */
export function cnhkDesk(ctx: Ctx): CnhkDesk {
  let d = desks.get(ctx.db)
  if (!d) { d = new CnhkDesk(ctx.db, ctx.clock, ctx.market, feed); desks.set(ctx.db, d) }
  return d
}
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x))) as T

const ROUTE_FOR: Record<string, RouteId[]> = { XSHG: ['northbound-shanghai'], XSHE: ['northbound-shenzhen'], XHKG: ['hk-direct'] }

/** Everything the screen needs in one read: listings with their routes, prices, sessions, cash, positions, orders and the rules. */
export function cnhkView(ctx: Ctx, userId: string): Record<string, unknown> {
  const desk = cnhkDesk(ctx)
  const now = ctx.clock.now()
  const date = zonedParts(now, ZONE).date
  const listings = LISTINGS.map((base) => {
    const { listing: l, listDate } = desk.effective(base, date)
    const q = feed.quote(l.id, now)
    const ps = priceState(l, q, feed.held(l.id), now)
    const routes = [...ROUTE_FOR[l.mic]!, ...(l.mic === 'XHKG' ? [] : ['cn-domestic' as RouteId])].map((rid) => {
      const buy = routeAccess(l, rid, 'buy', 'individual', listDate), sell = routeAccess(l, rid, 'sell', 'individual', listDate)
      return { route: rid, label: ROUTES[rid].label, currency: rid === 'cn-domestic' ? 'CNY' : settlementCurrency(l, rid), buy: buy.ok ? { ok: true } : { ok: false, code: buy.refusal.code, text: buy.refusal.text }, sell: sell.ok ? { ok: true } : { ok: false, code: sell.refusal.code, text: sell.refusal.text } }
    })
    const lim = q && l.mic !== 'XHKG' ? dailyLimits(l, q.prevClose) : null
    const primary = ROUTE_FOR[l.mic]![0]!
    return {
      id: l.id, securityId: l.securityId, instrumentId: l.instrumentId, mic: l.mic, board: l.board, boardName: BOARD_NAMES[l.board],
      open: deskOpenTo(householdHome(ctx.db, userId), settlementCurrency(l, primary)), closedWhy: deskOpenTo(householdHome(ctx.db, userId), settlementCurrency(l, primary)) ? null : deskClosedWhy(householdHome(ctx.db, userId), settlementCurrency(l, primary)), code: l.code, name: l.name, kind: l.kind, currency: l.currency, counter: l.counter ?? null, siblingOf: l.siblingOf ?? null,
      connect: l.mic === 'XHKG' ? null : { status: l.connect, listDate, source: CONNECT_LIST_SOURCE },
      lot: lotRule(l).words, tick: q ? tickAt(l, q.last).words : null, limits: lim ? { low: fmtPx(lim.low), high: fmtPx(lim.high), pct: String(lim.pct), status: lim.status } : null,
      quote: q ? { bid: fmtPx(q.bid), ask: fmtPx(q.ask), last: fmtPx(q.last), prevClose: fmtPx(q.prevClose), sourceTs: q.sourceTs, recvTs: q.recvTs, envelope: quoteEnvelope(q, now) } : null,
      price: { usable: ps.usable, label: ps.label, text: ps.text, ageMs: ps.ageMs },
      routes, primaryRoute: primary, settlementCurrency: settlementCurrency(l, primary),
      // SEAM (the engine's `maxOrder`, capacity.ts, knows no China or Hong Kong instrument): the desk's own answer, by money, quota and cap
      maxBuy: ROUTE_FOR[l.mic]![0]! && routeAccess(l, primary, 'buy', 'individual', listDate).ok ? (() => { const m = desk.maxBuy(userId, { route: primary, listingId: l.id }); return { qty: String(m.qty), limitedBy: m.limitedBy } })() : null,
      holding: (() => { const s = desk.sellable(userId, l, primary, date); return { held: String(s.held), sellable: String(s.sellable), locked: String(s.locked), setAside: String(s.setAside) } })(),
    }
  })
  const sessions = (['northbound-shanghai', 'northbound-shenzhen', 'hk-direct'] as RouteId[]).map((r) => {
    const s = sessionAt(r, now)
    return { route: r, label: ROUTES[r].label, open: s.code === 'open' && !!s.phase, phase: s.phase ? { id: s.phase.id, label: s.phase.label, enter: s.phase.enter, cancel: s.phase.cancel, fills: s.phase.fills, note: s.phase.note, status: s.phase.status } : null, closedWhy: s.closedWhy, code: s.code, nextOpenAt: s.nextOpenAt }
  })
  const cash = (['CNH', 'HKD'] as TradeCurrency[]).map((c) => desk.cash(userId, c))
  const orders = ctx.db.all<{ client_ref: string }>(`SELECT client_ref FROM pv_orders WHERE venue = 'paper-cnhk' AND user_id = ? AND LOWER(client_ref) NOT LIKE LOWER('fixture:%') ORDER BY created_at DESC, rowid DESC LIMIT 30`, userId).map((r) => desk.record(userId, r.client_ref))
  const rec = providerRecord(CNHK_PROVIDER)!
  return plain({
    now, asOf: RULES_AS_OF, zone: ZONE, home: householdHome(ctx.db, userId), words: SYNTHETIC_WORDS,
    provider: { id: rec.id, name: rec.name, licence: rec.licence, coverage: rec.coverage, cadence: rec.cadence, class: rec.class },
    listings, sessions, cash, orders,
    holdings: cnhkHoldings(ctx.db, userId, now).map((h) => {
      // home money by the one rate rule: a usable reference (HKD's, the HKMA cross) values it; CNH's is synthetic, so it is listed as held and not counted
      const home = householdHome(ctx.db, userId)
      const r = referenceRates(ctx.market, now).get(h.currency as Exclude<Currency, 'INR'>)
      // R17 DF-9: a holding in the household's own currency has no rate to convert by: its worth is its own, and the page never claims a
      // missing rate "from HKD into HKD". R17 EXCHANGE (ADR-5 A2's net-position bullet; the lead's finding 3): the net position adds it at
      // that worth (valuation.ts foreignInNet), so the page gives that figure and no longer says it is left out
      const own = h.currency === home
      const bad = own ? null : home !== 'INR' ? `no reference rate from ${h.currency} into ${home} is recorded` : rateUnusable(r, h.currency as Currency, now)
      // R17: the one conversion (shared/currency.ts convertMinor) with the rounding NAMED: down, for what something is worth (the bare division it replaces cut toward zero, the same for a value that is never negative)
      const homeValue = h.nativeValue === null ? null : own ? h.nativeValue : bad || !r ? null : convertMinor(h.nativeValue, h.currency, home, r, 'floor')
      return { code: h.listing.code, name: h.listing.name, currency: h.currency, qty: String(h.qty), nativeValue: h.nativeValue === null ? null : String(h.nativeValue), homeValue: homeValue === null ? null : String(homeValue), homeCurrency: home,
        why: h.nativeValue === null ? h.why : own ? null : bad ? `Held and not counted in your net position: ${bad}. ${h.currency} money is left out for the same reason. Your worst case counts it as zero either way.` : null }
    }),
    notInStatement: CNHK_NOT_IN_STATEMENT,
    returns: Object.fromEntries((['CNH', 'HKD'] as TradeCurrency[]).map((c) => [c, cnhkReturns(desk, ctx.db, ctx.market, userId, now, c)])),
    quota: { perConnect: QUOTA_MINOR.toString(), shanghai: desk.quotaLeft('northbound-shanghai', date).toString(), shenzhen: desk.quotaLeft('northbound-shenzhen', date).toString(), words: 'Synthetic: a daily RMB 52 billion per Connect on a net-buy basis; the remaining figure here is generated, not read.' },
    rules: RULES.map((r) => ({ id: r.id, area: r.area, text: r.text, status: r.status, source: r.source })), notModelled: NOT_MODELLED, calendar: CALENDAR_NOTE, calendarEnds: COVER.to, calendarNear: date > addDays(COVER.to, -21),
    config: { hkExtendedMorning: CONFIG.hkExtendedMorning, hkPhase2Live: CONFIG.hkPhase2Live, riskWarningLimitPct: CONFIG.riskWarningLimitPct },
    commission: COMMISSION.words, connectList: { date: CONNECT_LIST_DATE, source: CONNECT_LIST_SOURCE },
    refusals: { domestic: ROUTES['cn-domestic'].refusal },
  }) as Record<string, unknown>
}

/** True for an instrument id that belongs to this desk (`xcn:` or `xhk:`): capacity.ts hands these to `cnhkCapacity`. */
export const isCnhkInstrument = (id: string): boolean => listingByInstrument(id) !== undefined

const BINDING_WORDS: Record<string, string> = {
  'insufficient-buying-power': 'only your settled balance in the settlement currency limits it',
  'quota-exhausted': 'the rest of the day\'s Northbound quota limits it',
  'over-cap': 'QED\'s cap for one paper order limits it',
  floor: 'your floor limits it',
  reserve: 'what your bank account must keep for what is due limits it',
  'over-max-quantity': 'the most one order may carry limits it',
}
/**
 * GET /api/capacity for a China or Hong Kong instrument: the largest order the desk's own check (`blockerAt`, the one that runs at
 * placement and at every fill) accepts now, in whole lots, with a plain sentence for what binds. A buy is searched by whole lots,
 * so the figure is exact; a sale is what is free to sell (the T+1 rule applied), whole lots in Hong Kong.
 */
export function cnhkCapacity(ctx: Ctx, userId: string, instrumentId: string, side: 'buy' | 'sell', now: number): Record<string, unknown> {
  const desk = cnhkDesk(ctx)
  const l = listingByInstrument(instrumentId)!
  const route = ROUTE_FOR[l.mic]![0]!
  const c = settlementCurrency(l, route)
  const date = zonedParts(now, ZONE).date
  const unit = l.kind === 'etf' ? 'units' : 'shares'
  const base = { instrumentId, side, currency: c, homeMax: null, homeText: null }
  const q = feed.quote(l.id, now)
  if (side === 'sell') {
    const sl = desk.sellable(userId, l, route, date)
    const step = l.mic === 'XHKG' ? BigInt(l.lot!) : 1n
    const max = (sl.sellable / step) * step
    const why = max === 0n ? (sl.locked > 0n ? `${sl.locked} bought today cannot be sold today (T+1).` : 'Nothing is held to sell.') : null
    return plain({ ...base, max: String(max), text: max === 0n ? `Nothing can be sold now: ${why}` : `You can sell up to ${max} ${unit} now.`, binding: why ? { check: sl.locked > 0n ? 't-plus-1' : 'insufficient-sellable', detail: why } : null, why })
  }
  if (!q) return plain({ ...base, max: '0', text: `Nothing can be put into ${l.name} now: no price is available.`, binding: { check: 'no-price', detail: 'No price is available.' }, why: 'No price is available.' })
  const lot = l.mic === 'XHKG' ? BigInt(l.lot!) : 100n
  const lotsOk = (lots: bigint): ReturnType<CnhkDesk['blockerAt']> => desk.blockerAt(userId, { route, listingId: l.id, side: 'buy', type: 'limit', qty: String(lots * lot), limitPrice: fmtPx(q.ask, 4), currency: c, tif: 'day' }, now, { stage: 'place' })
  const first = lotsOk(1n)
  if (first) return plain({ ...base, max: '0', text: `Nothing can be put into ${l.name} now: ${first.text}`, binding: { check: first.code, detail: first.text }, why: first.text })
  let lo = 1n, hi = 2n
  while (!lotsOk(hi) && hi < 1_000_000n) { lo = hi; hi *= 2n }
  while (hi - lo > 1n) { const m = (lo + hi) / 2n; if (!lotsOk(m)) lo = m; else hi = m }
  const next = lotsOk(lo + 1n)
  const qty = lo * lot
  const gross = (qty * q.ask + 99n) / 100n
  return plain({ ...base, max: String(gross), qty: String(qty), text: `You can buy up to ${qty.toLocaleString('en-US')} ${unit} of ${l.name} (${moneyText(money(c, gross), { locale: 'en-US' })}, whole lots of ${lot}) now${next ? `: ${BINDING_WORDS[next.code] ?? 'a rule of the market limits it'}` : ''}.`, binding: next ? { check: next.code, detail: BINDING_WORDS[next.code] ?? next.text } : null, why: null })
}

export const cnhkSheet = (ctx: Ctx, userId: string, body: Record<string, unknown>): Record<string, unknown> => {
  const raw: OrderTermsIn = { route: String(body.route ?? ''), listingId: String(body.listingId ?? ''), side: String(body.side ?? ''), type: String(body.type ?? 'limit'), qty: String(body.qty ?? ''), limitPrice: typeof body.limitPrice === 'string' ? body.limitPrice : null }
  const s = cnhkDesk(ctx).prepare(userId, raw, true, { acknowledgeFloor: body.acknowledgeFloor === true, acknowledgeReserve: body.acknowledgeReserve === true })
  return plain({ ...s, approval: s.approval ? { approvalId: s.approval.id, docHash: s.approval.docHash, expiresAt: s.approval.expiresAt, requiresStepUp: true } : null, document: s.approval?.document ?? '' }) as Record<string, unknown>
}
export function cnhkPlace(ctx: Ctx, userId: string, approvalId: string): Record<string, unknown> {
  const desk = cnhkDesk(ctx)
  const o = desk.place(userId, approvalId)
  return plain({ order: desk.record(userId, o.clientRef) }) as Record<string, unknown>
}
export function cnhkCancel(ctx: Ctx, userId: string, clientRef: string): Record<string, unknown> {
  const desk = cnhkDesk(ctx)
  desk.cancelOrder(userId, clientRef)
  return plain({ order: desk.record(userId, clientRef) }) as Record<string, unknown>
}
