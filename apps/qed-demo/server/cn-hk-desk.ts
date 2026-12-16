/**
 * The paper desk for Chinese shares and ETFs through Stock Connect Northbound, and for Hong Kong listings (R15, lane CNHK).
 * Paper only: no exchange, broker or bank is contacted; every price is synthetic (cn-hk-prices.ts). The rules are in
 * shared/cnhk/ (rules.ts carries each rule's source and status); this file is the venue and its accounting.
 *
 * How an order moves. `prepare` builds the sheet (every figure the owner is shown) and, when it can be approved, opens an approval
 * over its exact terms (route, listing, side, quantity, limit price, currency, time in force, every cost line): the owner's
 * passkey confirms it as for any other approval (server/approvals.ts). `place` consumes that approval and rests a DAY order with
 * the money (a buy) or the shares (a sale) set aside. `tick` works resting orders. The same conditions are checked at placement
 * and at every fill, by the same function (`blockerAt`): a resting order fills only when every one holds at that moment, else it
 * stays resting with the reason recorded and shown, until its day expiry or a cancel. It is never filled on a stale check.
 *
 * Money. A buy is paid from the settled balance in the route's settlement currency (CNH for Northbound and for the RMB counter,
 * HKD for the Hong Kong dollar counters); a rupee household first converts at the paper FX desk (server/fx.ts). A balance confers
 * no market access: the route and the listing's eligibility do. A sale's proceeds wait in `recv:<CUR>` until cash settlement
 * (Northbound T+1, Hong Kong T+2) and are neither buying power nor withdrawable until then.
 *
 * SEAMS for the US lane's shared-engine work, marked `SEAM`:
 *   1. the most that can go into this instrument now (`maxBuy`): this file has a desk-local function the engine's can replace;
 *   2. returns in an instrument's own currency: `fills()` and `lots()` give the inputs (cost basis in settlement currency);
 *   3. data rights by deployment at the price boundary: `PriceFeed` (cn-hk-prices.ts) is the only way prices enter.
 * Not integrated (listed in docs/CN-HK-R15.md): the action engine (policy.decide, execute.ts) and `buildOrder`; the desk is
 * outside it, as the FX desk is, and re-applies the household's floor and pause itself with the engine's own functions.
 */
import { assertDoorOpen } from './door.ts'
import { AppError, audit, type Clock, type Db, j, newId, parse, refused } from './core.ts'
import { readApprovalDocument, tryReadApprovalDocument } from './document-versions.ts'
import { consumeApproval, getApproval } from './approvals.ts'
import { approvalProof } from './approval-proof.ts'
import { available, balance, ensureAccount, heldAmount, placeHold, post, releaseHold } from './ledger.ts'
import { ensureCurrencyAccounts } from './fx.ts'
import { noRateReason, rateUnusable, referenceRates } from './fx-rates.ts'
import { countedValue } from './foreign-worst.ts'
import { householdHome } from './home-currency.ts'
import { modeWords, storeMode } from './mode.ts'
import type { Market } from './market.ts'
import { cnhkAssetId } from './registry.ts'
import { getProfile } from './household.ts'
import { dateText, hardshipText, staysLiquid } from './liquidity.ts'
import { dueLater, worstCase } from './valuation.ts'
import { floorAtFill, floorLaterVerdict, type FloorSeen, floorSeenOf } from './policy.ts'
import { homeMoneyExact, homeMoneyMinor } from '../shared/home-money.ts'
import { OrderVenue, TERMINAL_ORDER, venueHolding, type VenueFill, type VenueOrder } from './venues.ts'
import { type CnhkQuote, type PriceFeed, priceState, SYNTHETIC_WORDS } from './cn-hk-prices.ts'
import { CONNECT_LIST_DATE, type ConnectStatus, isMainland, type Listing, listingById, type Refusal, type RefusalCode, ROUTES, type RouteId, routeAccess, settlementCurrency, type TradeCurrency } from '../shared/cnhk/identity.ts'
import { addDays, dayEnd, sellableFrom, type SessionState, sessionAt, settlementDates, ZONE } from '../shared/cnhk/calendar.ts'
import { admit, fmtPx, lotRule, marketable, parsePx } from '../shared/cnhk/market-rules.ts'
import { COMMISSION, type CostLine, costsFor } from '../shared/cnhk/costs.ts'
import { CONFIG, NOT_MODELLED, notVerified } from '../shared/cnhk/rules.ts'
import { convertMinor, money, moneyText, type Currency } from '../shared/currency.ts'
import { canonical } from '../shared/sha256.ts'
import { zonedInstant, zonedParts } from '../shared/zone.ts'
import { assertNoOutgoingStop } from './statement-recon.ts'

export const CNHK_VENUE = 'paper-cnhk'
/** The Northbound daily quota: RMB 52 billion per Connect, on a net-buy basis (Verified, HKEX S10). In fen/cents. */
export const QUOTA_MINOR = 5_200_000_000_000n

export interface OrderTermsIn { route: string; listingId: string; side: string; type: string; qty: string; limitPrice?: string | null }
export interface Terms { route: RouteId; listingId: string; side: 'buy' | 'sell'; type: string; qty: string; limitPrice: string | null; currency: TradeCurrency; tif: 'day' }
export interface SheetLine { label: string; value: string; basis: 'exact' | 'rule' | 'reference' | 'estimate'; note?: string }
export interface Sheet {
  terms: Terms | null
  routeLabel: string | null
  refusal: Refusal | null
  lines: SheetLine[]
  warnings: string[]
  costs: CostLine[]
  /** NOT VERIFIED rules this order touches, named so the screen can say so. */
  notVerified: string[]
  summary: string
  approval: { id: string; docHash: string; expiresAt: number; document: string } | null
  sizeHome: string | null
}
const cur = (c: Currency, minor: bigint): string => moneyText(money(c, minor), { locale: 'en-US' })
const refuse = (code: RefusalCode, text: string): Refusal => ({ code, text })
const grossMinor = (qty: bigint, px: bigint, side: 'buy' | 'sell'): bigint => {
  const n = qty * px
  return side === 'buy' ? (n + 99n) / 100n : n / 100n // price has four places, minor units two: rounded against the customer
}
const reasonOf = (c: RefusalCode): string => c

type Blocker = (Refusal & { transient: boolean }) | null

export class CnhkDesk extends OrderVenue {
  name = CNHK_VENUE
  /** Test hook: throws after a fill is recorded and before it is booked, to prove a restart books it once. */
  crashBetweenFillAndBooking = false
  readonly market: Market
  readonly feed: PriceFeed
  constructor(db: Db, clock: Clock, market: Market, feed: PriceFeed) { super(db, clock); this.market = market; this.feed = feed }

  // ------------------------------------------------------------------------------------------------ lists and quota (state)
  /** The Stock Connect list in force on `date`: the shipped one (27 Nov 2026) unless a later list was applied. */
  connectList(date: string): { date: string; status: (code: string) => ConnectStatus | null } {
    const row = this.db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', 'cnhk.connect.list')
    const lists = parse<{ date: string; statuses: Record<string, ConnectStatus> }[]>(row?.value, []).filter((l) => l.date <= date).sort((a, b) => a.date.localeCompare(b.date))
    const last = lists[lists.length - 1]
    return { date: last?.date ?? CONNECT_LIST_DATE, status: (code) => (last && Object.hasOwn(last.statuses, code) ? last.statuses[code]! : null) }
  }
  /** Re-read a new Stock Connect list (HKEX publishes changes monthly): a listing's status from `date` on. Appended, never rewritten. */
  applyConnectList(date: string, statuses: Record<string, ConnectStatus>): void {
    const row = this.db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', 'cnhk.connect.list')
    const lists = parse<unknown[]>(row?.value, [])
    lists.push({ date, statuses })
    this.db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', 'cnhk.connect.list', j(lists))
    audit(this.db, this.clock.now(), null, 'desk', 'cnhk.connect-list', 'cnhk.connect.list', { date, statuses })
  }
  /** The listing as the list in force on `date` has it. */
  effective(listing: Listing, date: string): { listing: Listing; listDate: string } {
    const l = this.connectList(date)
    return { listing: { ...listing, connect: l.status(listing.code) ?? listing.connect }, listDate: l.date }
  }
  /** The synthetic usage of a Connect's quota by the rest of the market, for a date, in minor units (default 0). A test or the owner's demo sets it. */
  setOtherQuotaUse(connect: 'shanghai' | 'shenzhen', date: string, minor: bigint): void {
    this.db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', `cnhk.quota.other:${connect}:${date}`, minor.toString())
  }
  /** What is left of the day's Northbound quota: RMB 52 billion less the net buys of every paper order today and the synthetic usage of others. */
  quotaLeft(route: RouteId, date: string): bigint {
    const connect = route === 'northbound-shanghai' ? 'shanghai' : 'shenzhen'
    const mic = connect === 'shanghai' ? 'xcn:6%' : 'xcn:%'
    const other = BigInt(this.db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', `cnhk.quota.other:${connect}:${date}`)?.value ?? '0')
    const rows = this.db.all<{ side: string; instrument_id: string; amount: number }>(`SELECT f.side, f.instrument_id, f.amount FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.venue = ? AND f.effective_date = ? AND LOWER(f.instrument_id) LIKE LOWER('xcn:%')`, this.name, date)
    void mic
    let net = 0n
    for (const r of rows) {
      const l = LISTING_BY_INSTRUMENT(r.instrument_id)
      if (!l || (l.mic === 'XSHG') !== (connect === 'shanghai')) continue
      net += r.side === 'buy' ? BigInt(r.amount) : -BigInt(r.amount)
    }
    const left = QUOTA_MINOR - other - (net > 0n ? net : 0n)
    return left < 0n ? 0n : left
  }

  // ------------------------------------------------------------------------------------------------ positions and money
  /** The account that pays for an order and receives a sale's cash: the household's bank account when its home currency IS the settlement currency (as a US-dollar household pays US shares from its bank), else its balance in that currency. */
  cashCode(userId: string, c: TradeCurrency): string { return householdHome(this.db, userId) === c ? 'bank' : `bank:${c}` }
  private ensureAccounts(userId: string, l: Listing, c: TradeCurrency): void {
    ensureCurrencyAccounts(this.db, userId, c as Exclude<Currency, 'INR'>)
    const asset = cnhkAssetId(l)
    ensureAccount(this.db, userId, `pos:${l.instrumentId}`, 'asset', asset, `${l.name} (paper)`, true, { instrumentId: l.instrumentId })
    ensureAccount(this.db, userId, `trade:${asset}`, 'trading', asset, `${l.code} exchanged for ${c}`, false)
    ensureAccount(this.db, userId, `trade:${c}`, 'trading', c, `${c} exchanged for China and Hong Kong shares`, false)
    ensureAccount(this.db, userId, `exp:fees:${c}`, 'expense', c, `Fees, levies and taxes paid in ${c}`, false)
    ensureAccount(this.db, userId, `recv:${c}`, 'asset', c, `${c} from a sale, on their way`, true)
  }
  /** FIFO lots still held, oldest first, from the venue's own fills (never from the rupee `lots` table, which rupee statements read). */
  lots(userId: string, listing: Listing): { qty: bigint; date: string; cost: bigint }[] {
    const rows = this.db.all<{ side: string; qty: number; amount: number; fee: number; tax: number; effective_date: string }>(`SELECT side, qty, amount, fee, tax, effective_date FROM pv_fills WHERE user_id = ? AND instrument_id = ? ORDER BY ts, rowid`, userId, listing.instrumentId)
    const lots: { qty: bigint; date: string; cost: bigint }[] = []
    for (const r of rows) {
      const q = BigInt(r.qty)
      if (r.side === 'buy') { lots.push({ qty: q, date: r.effective_date, cost: BigInt(r.amount) + BigInt(r.fee) + BigInt(r.tax) }); continue }
      let left = q
      while (left > 0n && lots.length) {
        const f = lots[0]!
        const take = f.qty < left ? f.qty : left
        f.cost -= (f.cost * take) / f.qty
        f.qty -= take; left -= take
        if (f.qty === 0n) lots.shift()
      }
    }
    return lots
  }
  fills(userId: string, listing?: Listing): { id: string; orderId: string; instrumentId: string; side: string; qty: bigint; price: string; amount: bigint; fee: bigint; tax: bigint; date: string; ts: number }[] {
    const rows = this.db.all<Record<string, unknown>>(`SELECT f.* FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.venue = ? AND f.user_id = ? ${listing ? 'AND f.instrument_id = ?' : ''} ORDER BY f.ts, f.rowid`, ...(listing ? [this.name, userId, listing.instrumentId] : [this.name, userId]))
    return rows.map((r) => ({ id: String(r.id), orderId: String(r.order_id), instrumentId: String(r.instrument_id), side: String(r.side), qty: BigInt(r.qty as number), price: String(r.price), amount: BigInt(r.amount as number), fee: BigInt(r.fee as number), tax: BigInt(r.tax as number), date: String(r.effective_date), ts: Number(r.ts) }))
  }
  held(userId: string, l: Listing): bigint { return this.db.get('SELECT 1 FROM accounts WHERE user_id = ? AND code = ?', userId, `pos:${l.instrumentId}`) ? balance(this.db, userId, `pos:${l.instrumentId}`) : 0n }
  /** What can be sold now: held, less what is still under the T+1 resale rule (A-shares), less what open sells already set aside. */
  sellable(userId: string, l: Listing, route: RouteId, today: string): { held: bigint; locked: bigint; setAside: bigint; sellable: bigint } {
    const code = `pos:${l.instrumentId}`
    const held = this.held(userId, l)
    const setAside = this.db.get('SELECT 1 FROM accounts WHERE user_id = ? AND code = ?', userId, code) ? heldAmount(this.db, userId, code) : 0n
    let locked = 0n
    for (const lot of this.lots(userId, l)) { const from = sellableFrom(lot.date, route); if (from === null || from > today) locked += lot.qty }
    const free = held - locked - setAside
    return { held, locked, setAside, sellable: free < 0n ? 0n : free }
  }
  /** The five cash figures for one currency, and what each means on this route (the statement the screen shows). */
  cash(userId: string, c: TradeCurrency): { currency: TradeCurrency; settled: bigint; setAside: bigint; buyingPower: bigint; unsettled: bigint; withdrawable: bigint; statement: Record<string, string> } {
    const has = (code: string): boolean => !!this.db.get('SELECT 1 FROM accounts WHERE user_id = ? AND code = ?', userId, code)
    const bk = this.cashCode(userId, c)
    const settled = has(bk) ? balance(this.db, userId, bk) : 0n
    const setAside = has(bk) ? heldAmount(this.db, userId, bk) : 0n
    const bp = settled - setAside
    const unsettled = has(`recv:${c}`) ? balance(this.db, userId, `recv:${c}`) : 0n
    return {
      currency: c, settled, setAside, buyingPower: bp < 0n ? 0n : bp, unsettled, withdrawable: bp < 0n ? 0n : bp,
      statement: {
        settled: `Money in your ${c} balance that has reached it: it includes what is set aside for resting orders.`,
        setAside: 'Held for orders still resting. It returns to buying power when the order fills (and is spent), expires or is cancelled.',
        buyingPower: 'Settled and not set aside: the most a new buy can use now. A sale\'s proceeds are not buying power until they settle (a cash account: QED\'s choice, not a rule).',
        unsettled: `Proceeds of sales waiting for cash settlement: Northbound cash arrives the next day both markets are open (T+1), Hong Kong on T+2. Not buying power and not withdrawable until then.`,
        withdrawable: 'What you can change back or send out now: the same as buying power. Unsettled proceeds cannot be withdrawn.',
      },
    }
  }

  // ------------------------------------------------------------------------------------------------ the one check
  private quoteOf(l: Listing, now: number): { q: CnhkQuote | null; ps: ReturnType<typeof priceState> } {
    const q = this.feed.quote(l.id, now)
    return { q, ps: priceState(l, q, this.feed.held(l.id), now) }
  }
  /** Size in the household's home currency (paise for a rupee household), rounded up; null with no usable rate. */
  homeSize(userId: string, minor: bigint, c: TradeCurrency, now: number): { size: bigint | null; why: string | null } {
    const home = householdHome(this.db, userId)
    if (home === c) return { size: minor, why: null }
    if (!deskSizesIn(c, home)) return { size: null, why: DESK_SIZING_WORDS(c, home) } // the one place that says whom the desk can size an order for (server/parts-table.ts); its words as they were
    const r = referenceRates(this.market, now).get(c as Exclude<Currency, 'INR'>)
    if (!r) return { size: null, why: noRateReason(c as Currency) ?? `There is no reference rate for ${c}.` }
    // the one rate rule (fx-rates.ts rateProblem): sizing in rupees may use a labelled synthetic rate (as AED and SGD are), never a missing, mismatched, later or lapsed one
    const bad = rateUnusable(r, c as Currency, now, { synthetic: 'allow' })
    if (bad) return { size: null, why: `There is no usable reference rate for ${c}: ${bad}.` }
    // R17: the one conversion (shared/currency.ts convertMinor), which takes both currencies' decimal places itself; UP, because a size is held against limits
    return { size: convertMinor(minor, c, home, r, 'ceil'), why: null }
  }
  /**
   * Every condition under which an order may be placed or filled, in the model's order, read now: eligibility on the list in force
   * today, the session and its phase, the price's state, the limit price, quota, T+1, money set aside, rate, cap, floor, pause and
   * the approval. `stage` 'place' also needs the market to take entry; 'fill' needs a phase that matches orders. Returns the first
   * blocker, or null. Transient blockers keep a resting order resting; the others end a placement.
   */
  blockerAt(userId: string, t: Terms, now: number, o: { stage: 'place' | 'fill'; remaining?: bigint; approvalId?: string | null; docHash?: string | null; acknowledgedFloor?: boolean; acknowledgedLaterDues?: boolean; holdRef?: string | null; orderId?: string; floorThen?: unknown; acknowledgedReserve?: boolean; setAside?: bigint }): Blocker {
    const base = listingById(t.listingId)
    if (!base) return { ...refuse('invalid', 'That listing is not one this desk knows.'), transient: false }
    const date = zonedParts(now, ZONE).date
    const { listing, listDate } = this.effective(base, date)
    const qty = o.remaining ?? BigInt(t.qty)
    const px = t.limitPrice === null ? null : parsePx(t.limitPrice)
    const c = settlementCurrency(listing, t.route)
    const fail = (r: Refusal, transient = true): Blocker => ({ ...r, transient })
    // approval still in force (a placed order's authority is the owner's passkey over exact terms; it is not revoked or lapsed)
    if (o.stage === 'fill') {
      const why = this.approvalProblem(userId, o.approvalId ?? null, o.docHash ?? null, t, now)
      if (why) return fail(refuse('approval-lapsed', why))
    }
    const homeNow = householdHome(this.db, userId)
    if (!deskOpenTo(homeNow, c)) return fail(refuse('home-currency', deskClosedWhy(homeNow, c)), false)
    const user = this.db.get<{ stop_at: number | null }>('SELECT stop_at FROM users WHERE id = ?', userId)
    if (user?.stop_at != null) return fail(refuse('household-paused', 'You stopped all autonomous activity, so no order is placed or filled until you resume.'))
    // eligibility on the list of this day, then the session
    const acc = routeAccess(listing, t.route, t.side, 'individual', listDate)
    if (!acc.ok) return fail(acc.refusal, o.stage === 'fill')
    const sess: SessionState = sessionAt(t.route, now)
    const { q, ps } = this.quoteOf(listing, now)
    if (!ps.usable) return fail(refuse(ps.code === 'ok' ? 'no-price' : (ps.code as RefusalCode), ps.text))
    if (o.stage === 'fill') {
      if (sess.code !== 'open' || !sess.phase) return fail(refuse(sess.code === 'calendar-ends' ? 'calendar-ends' : sess.code === 'not-modelled' ? 'not-modelled' : 'market-closed', sess.closedWhy ?? 'The market is closed.'))
      if (!sess.phase.fills) return fail(refuse('market-closed', `${sess.phase.label}: nothing matches in this phase; the order waits for continuous trading.`))
    }
    const hold = isMainland(listing) ? this.sellable(userId, listing, t.route, date) : this.sellable(userId, listing, t.route, date)
    const adm = admit({ listing, route: t.route, terms: { side: t.side, type: t.type, qty, limit: px }, session: sess, holding: hold.held, prevClose: q!.prevClose, last: q!.last, listDate })
    if (!adm.ok) {
      // a fill is also refused when the limit has since left the band, the phase no longer takes it, etc.
      return fail(adm.refusal, o.stage === 'fill')
    }
    const touch = t.side === 'buy' ? q!.ask : q!.bid
    if (o.stage === 'fill' && !marketable(t.side, px, touch)) return fail(refuse('price-limit', `Waiting for the price to reach your limit of ${t.limitPrice}: ${t.side === 'buy' ? 'sellers ask' : 'buyers offer'} ${fmtPx(touch)}.`))
    const sd = settlementDates(date, t.route)
    if (sd.cashDate === null && t.side === 'sell' || t.route === 'hk-direct' && sd.cashDate === null) return fail(refuse('calendar-ends', 'The settlement date of this trade falls outside the calendar QED holds (it ends on 31 Dec 2026), so the order is refused rather than given a date.'), false)
    if (t.side === 'sell') {
      // T+1 resale and what is free: a sale uses only what the resale rule releases and what other open sales have not set aside
      const own = o.holdRef ? this.heldFor(userId, listing, o.holdRef) : 0n
      const free = hold.held - hold.locked - (hold.setAside - own)
      if (qty > free) return fail(hold.held - (hold.setAside - own) >= qty && hold.locked > 0n && t.route !== 'hk-direct'
        ? refuse('t-plus-1', `Shares bought today cannot be sold today: A-shares settle T+1, so ${hold.locked.toLocaleString('en-US')} of your ${hold.held.toLocaleString('en-US')} can be sold from the next day both markets are open.`)
        : refuse('insufficient-sellable', `You can sell ${free.toLocaleString('en-US')} now; this order is for ${qty.toLocaleString('en-US')}.`), o.stage === 'fill')
      return null
    }
    // a buy: quota, rate, cap, money set aside, floor
    const ref = o.stage === 'fill' ? touch : (px !== null && px < q!.ask ? px : q!.ask)
    const gross = grossMinor(qty, ref, 'buy')
    if (t.route !== 'hk-direct' && CONFIG.quotaRefusesBuy && gross > this.quotaLeft(t.route, date)) return fail(refuse('quota-exhausted', `The ${t.route === 'northbound-shanghai' ? 'Shanghai' : 'Shenzhen'} Connect daily quota (synthetic remaining ${cur('CNH', this.quotaLeft(t.route, date))}) cannot cover a buy of ${cur(c, gross)}. A sale or a cancellation is never refused for quota.`))
    const rate = this.homeSize(userId, gross, c, now)
    if (rate.size === null) return fail(refuse(rate.why && /reference rate|No reference/.test(rate.why) ? 'no-fx' : 'home-currency', `This cannot be sized or funded: ${rate.why}`), o.stage === 'fill')
    if (gross > CONFIG.orderCapMinor) return fail(refuse('over-cap', `${cur(c, gross)} is above QED's cap of ${cur(c, CONFIG.orderCapMinor)} for one paper order.`), o.stage === 'fill')
    const need = gross + costsFor(listing, t.route, 'buy', gross, c).total
    const bk = this.cashCode(userId, c)
    const has = this.db.get('SELECT 1 FROM accounts WHERE user_id = ? AND code = ?', userId, bk)
    const own = o.holdRef && has ? this.heldFor(userId, listing, o.holdRef, bk) : 0n
    const avail = (has ? available(this.db, userId, bk) : 0n) + own
    if (avail < need) return fail(refuse('insufficient-buying-power', `This needs ${cur(c, need)} and your settled ${c} balance has ${cur(c, avail)} free. ${householdHome(this.db, userId) === 'INR' ? `Change rupees into ${c} at the paper FX desk first (Money); holding ${c} alone gives no market access, but it is what an order is paid from.` : ''}`.trim()), o.stage === 'fill')
    // the floor (D-236): at a fill, the engine's own check (policy.ts floorAtFill), on the worst case that already counts this order's
    // remaining reservation as filled at its worst; at placement, the engine's rule for a buy, with the worst case every resting order
    // is counted in (valuation.ts waitingOrders). Money in the home currency, through the formatter.
    // R17 (P5, finding E2): a buy the household's own bank account pays for (its home currency is the settlement currency) is held to what
    // must stay in that account for what is due, by the engine's own function (liquidity.ts staysLiquid), as an order through the engine
    // is. Until R17 the desk asked only whether the money was there, so it could spend what a bill or an instalment needed. At placement
    // the amount is what the order sets aside; at a fill it is this order's own money, counted back and then spent (the engine's rule at
    // a fill, policy.ts fillBlocker). A buy paid from a balance in another currency takes nothing from the bank account: nothing to hold.
    const reserve = (): Blocker => {
      if (bk !== 'bank' || o.acknowledgedReserve) return null
      const l = this.reserveAt(userId, o.stage === 'fill' ? own : (o.setAside ?? this.maxCostOf(listing, t, q!)), now, o.stage === 'fill')
      if (l.ok) return null
      return fail(refuse('reserve', o.stage === 'fill'
        ? `Not filled now: ${l.detail} It keeps resting and fills when that is no longer so, or ends at the close of its day.`
        : `${l.detail} This buy would take money your bank account must keep for what is due. You were not shown and did not accept that.`), o.stage === 'fill')
    }
    if (o.stage === 'fill' && o.holdRef) {
      // R15-FA-35: the figures this order was decided on (kept at placement), so the refusal says what changed since: the price in the listing's own currency, the worst case in the household's home currency
      const then = floorSeenOf({ floor: o.floorThen })
      const why = floorAtFill(this.db, this.market, userId, now, { holdRef: o.holdRef, mustBeValid: false, acknowledgedBelowFloor: o.acknowledgedFloor === true,
        ...(then ? { since: { then, name: listing.name, priceNow: fmtPx(q!.ask, 2), priceText: (p: string) => `${p} ${c}` } } : {}) })
      if (why) return fail(refuse('floor', why), true)
      // R17 (P8): the same with what falls due after the worst case's 30 days counted (the engine's own verdict at a fill). R17 FIX-CLAIMS:
      // waived by its own acknowledgement or by the floor's (one who knowingly went below the floor on the worst case itself accepted this
      // figure too, policy.ts acknowledgedLaterDues); the check above reads the floor's alone, so accepting this one never waives that one
      const why2 = floorLaterVerdict(this.db, this.market, userId, now, { lowers: 0n, acknowledged: o.acknowledgedFloor === true || o.acknowledgedLaterDues === true })
      if (why2) return fail(refuse('floor', why2), true)
      return reserve()
    }
    // R17 FIX-CNHK (SPECS-M fault 2): before the order rests, the floor is decided by the fill's own rule, so an order approved here can
    // fill at the same clock (floorBeforePlacing). Until then this counted the cost at the ask, less than the money set aside that the
    // fill counts, and asked nothing at all when that money counts for nothing (CNH's synthetic rate): a rupee household below its
    // floor was approved a Northbound buy that then rested unfilled with its money set aside.
    if (!o.acknowledgedFloor) {
      const f = this.floorBeforePlacing(userId, listing, t, q!, now, o.setAside)
      const by = f.counted > 0n ? `would take it to` : `leaves it at`
      if (f.after < f.line) return fail(refuse('floor', f.before >= f.line
        ? `This buy would take your worst case (${homeMoneyMinor(f.before)}) below your floor (${homeMoneyMinor(f.line)}) once ${c} that counts toward it is spent. You were not shown and did not accept going below your floor.`
        : `Your worst case (${homeMoneyMinor(f.before)}) is below your floor (${homeMoneyMinor(f.line)}) already, and this buy ${by} ${homeMoneyMinor(f.after)}${f.counted > 0n ? '' : `: ${c} counts for nothing toward it`}. You were not shown and did not accept buying below your floor.`), o.stage === 'fill')
      // R17 (P8): the floor once more, with what is on record to fall due after the worst case's 30 days counted (valuation.ts dueLater);
      // R17 FIX-CLAIMS: waived by its own acknowledgement, which never waives the check above
      if (!o.acknowledgedLaterDues && f.later > 0n && f.after - f.later < f.line) return fail(refuse('floor', f.before - f.later >= f.line
        ? `Counting the ${homeMoneyMinor(f.later)} on record that falls due after the next 30 days, this buy would take your worst case (${homeMoneyMinor(f.before - f.later)}) below your floor (${homeMoneyMinor(f.line)}) once ${c} that counts toward it is spent. You were not shown and did not accept going below your floor.`
        : `Counting the ${homeMoneyMinor(f.later)} on record that falls due after the next 30 days, your worst case (${homeMoneyMinor(f.before - f.later)}) is below your floor (${homeMoneyMinor(f.line)}) already, and this buy ${by} ${homeMoneyMinor(f.after - f.later)}${f.counted > 0n ? '' : `: ${c} counts for nothing toward it`}. You were not shown and did not accept buying below your floor.`), o.stage === 'fill')
    }
    return reserve()
  }
  /**
   * R17 FIX-CNHK (SPECS-M fault 2): the floor's figures for a buy before it rests, by the rule its every fill is decided on (policy.ts
   * floorAtFill and floorLaterVerdict, on the worst case that counts a resting order as filled at what is set aside for it, valuation.ts
   * waitingOrders). The money this order will set aside (the signed sum at placement, the most it can cost on the sheet) is counted as
   * that worst case will count it: in full in the household's own currency, otherwise at its counted value (foreign-worst.ts
   * countedValue: nothing where the rate is synthetic or the home is not the rupee). So `after` is the figure the fill gate reads at the
   * same clock, and both checks hold whether or not this buy lowers it: an order approved here can fill. The sheet's checks, its
   * warnings (acceptedWarnings) and placement all read this one function.
   */
  private floorBeforePlacing(userId: string, listing: Listing, t: Terms, q: CnhkQuote, now: number, setAside?: bigint): { before: bigint; after: bigint; later: bigint; line: bigint; counted: bigint } {
    const c = settlementCurrency(listing, t.route), home = householdHome(this.db, userId)
    const w = worstCase(this.db, this.market, userId, now, undefined, getProfile(this.db, userId))
    const held = setAside ?? this.maxCostOf(listing, t, q)
    const counted = home === c ? held : countedValue(referenceRates(this.market, now), c as Exclude<Currency, 'INR'>, held, now, home).counted
    return { before: BigInt(w.gHat), after: BigInt(w.gHat) - counted, later: BigInt(dueLater(this.db, userId, now).total), line: BigInt(w.line), counted }
  }
  /** R17 (P5): the bank's reserve for a bank-paid buy of `amount`: at placement the money to be set aside; at a fill this order's own, counted back and then spent. */
  private reserveAt(userId: string, amount: bigint, now: number, atFill: boolean): ReturnType<typeof staysLiquid> {
    return staysLiquid(this.db, userId, now, Number(amount), atFill ? { addBack: Number(amount) } : {})
  }
  /**
   * R17 (P5, P8): what the owner is told on the sheet when they ask to go ahead knowing it, in the payment sheet's words (owner.ts
   * previewAction): what must stay in the bank, and the floor on each of its two figures. Only what is in fact so at this moment is said,
   * and only what is said here is recorded as accepted in the document that is signed: each acknowledgement apart, as the engine's sheet
   * records them (R17 FIX-CLAIMS: `floor` is the worst case itself, `later` the worst case less what falls due later; until then either
   * one was recorded as the floor's).
   */
  private acceptedWarnings(userId: string, listing: Listing, t: Terms, q: CnhkQuote, now: number, asked: { floor: boolean; reserve: boolean }): { reserve: string | null; floor: string | null; later: string | null } {
    const out: { reserve: string | null; floor: string | null; later: string | null } = { reserve: null, floor: null, later: null }
    if (t.side !== 'buy') return out
    const c = settlementCurrency(listing, t.route)
    if (asked.reserve && this.cashCode(userId, c) === 'bank') {
      const l = this.reserveAt(userId, this.maxCostOf(listing, t, q), now, false)
      const b = l.before.binding, a = l.before.assumptions
      if (!l.ok) out.reserve = `This leaves ${homeMoneyExact(l.leftAfter)} in your bank account, and ${homeMoneyExact(l.needAfter)} is needed for what is due${b ? ` by ${dateText(b.date)}` : ''}${a.lateDays > 0 || a.lostSalaries > 0 ? `, allowing for ${hardshipText(a)}` : ''}. You may do it yourself; QED's instructions may not.`
    }
    if (asked.floor) {
      // R17 FIX-CNHK: the figures blockerAt decides on (floorBeforePlacing), so what is said and signed is what placement and the fill read
      const f = this.floorBeforePlacing(userId, listing, t, q, now)
      const takes = f.counted > 0n ? 'this takes your worst case to' : 'this leaves your worst case at'
      if (f.after < f.line) out.floor = `${takes[0]!.toUpperCase()}${takes.slice(1)} ${homeMoneyExact(f.after)}, below your floor of ${homeMoneyExact(f.line)}. You may do it yourself; QED's instructions may not.`
      if (f.later > 0n && f.after - f.later < f.line) out.later = `With the ${homeMoneyExact(f.later)} on record that falls due after the next 30 days counted, ${takes} ${homeMoneyExact(f.after - f.later)}, below your floor of ${homeMoneyExact(f.line)}. You may do it yourself; QED's instructions may not.`
    }
    return out
  }
  /**
   * Why the approval this order stands on does not authorise it now, or null. The proof is the engine's (approval-proof.ts: the stored
   * passkey assertion verifies over this approval's id and document hash, whatever a column says); the order carried out must be what
   * the signed document states, and the time it stands must not have passed.
   */
  approvalProblem(userId: string, approvalId: string | null, docHash: string | null, t: Terms, now: number): string | null {
    const ap = approvalId ? getApproval(this.db, userId, approvalId) : undefined
    if (!ap || ap.purpose !== 'cnhk-order') return 'The approval this order stands on is missing, so it cannot fill. Cancel it, or place it again and approve it.'
    if (!ap.consumed_at || ap.cancelled_at || ap.doc_hash !== docHash) return 'The approval this order stands on is no longer in force (withdrawn or changed), so it cannot fill. Cancel it, or place it again and approve it.'
    const proof = approvalProof(this.db, ap)
    if (!proof.ok) return `${proof.detail} The order stays resting and does not fill.`
    const read = tryReadApprovalDocument<{ terms?: Terms; standsUntil?: number }>(ap) // R17 DOCV: integrity, purpose, version
    if ('problem' in read) return `${read.problem} The order stays resting and does not fill.`
    const doc = read.doc
    if (!doc.terms || canonical(doc.terms) !== canonical(t)) return 'What this order would carry out is not what the signed terms state, so it does not fill.'
    if (typeof doc.standsUntil === 'number' && now >= doc.standsUntil) return 'The time the signed terms say the order stands has passed.'
    return null
  }
  /** Whether one fill is inside the signed terms: price at the limit or better, total quantity, and the most the order may cost with every charge. */
  private fillOutsideSigned(o: VenueOrder, price: bigint, want: bigint, cost: bigint): string | null {
    const ap = getApproval(this.db, o.userId, String(o.meta.approvalId))
    const read = ap ? tryReadApprovalDocument<{ terms?: Terms; maxCostMinor?: string }>(ap) : null
    if (!read || 'problem' in read) return 'The signed terms of this order cannot be read by this version of QED, so the fill is not made.'
    const doc = read.doc
    const t = doc.terms
    if (!t || t.listingId !== (o.meta.terms as Terms).listingId || t.side !== o.side) return 'This fill is not for the listing and side the owner signed.'
    if (!marketable(t.side, t.limitPrice === null ? null : parsePx(t.limitPrice), price)) return `A fill at ${fmtPx(price)} is outside the limit price the owner signed (${t.limitPrice}).`
    if (o.filledQty + want > BigInt(t.qty)) return 'This fill would go beyond the quantity the owner signed.'
    const spent = o.fills.reduce((a, f) => a + (o.side === 'buy' ? f.amount + f.fee + f.tax : f.fee + f.tax), 0n)
    const max = BigInt(doc.maxCostMinor ?? '0')
    if (spent + cost > max) return `This fill would take the order beyond the most it may cost with every charge, ${cur(t.currency, max)}, which the owner signed.`
    return null
  }
  /** What an order's earlier fills have already been charged, line by line, and the value they filled (from their snapshots). */
  private chargedBefore(o: VenueOrder): { gross: bigint; paid: Map<string, bigint> } {
    const paid = new Map<string, bigint>()
    let gross = 0n
    for (const f of o.fills) {
      gross += f.amount
      const body = parse<{ costs?: { id: string; amount: string }[] }>(f.snapshotId ? this.db.get<{ body_json: string }>('SELECT body_json FROM snapshots WHERE id = ?', f.snapshotId)?.body_json : null, {})
      for (const l of body.costs ?? []) paid.set(l.id, (paid.get(l.id) ?? 0n) + BigInt(l.amount))
    }
    return { gross, paid }
  }
  /** One minor unit for every whole lot the order could fill in, for the rounding of each part fill's value up to the minor unit. */
  roundingAllowance(listing: Listing, t: Terms): bigint { const step = lotRule(listing).step; return BigInt(t.qty) / (step > 0n ? step : 1n) + 1n }
  /** The most an order can cost with every charge, in the settlement currency: the sum set aside for a buy, the charges for a sale. */
  maxCostOf(listing: Listing, t: Terms, q: CnhkQuote): bigint {
    const px = t.limitPrice === null ? null : parsePx(t.limitPrice)
    const holdPx = px ?? (q.ask + (q.prevClose * 5n) / 100n)
    const gross = grossMinor(BigInt(t.qty), holdPx, t.side)
    const c = costsFor(listing, t.route, t.side, gross, t.currency).total
    return (t.side === 'buy' ? gross + c : c) + this.roundingAllowance(listing, t)
  }
  private heldFor(userId: string, l: Listing, ref: string, code?: string): bigint {
    const h = this.db.get<{ t: string }>('SELECT amount_text t FROM holds WHERE user_id = ? AND ref = ? AND released_at IS NULL', userId, ref)
    void l; void code
    return h ? BigInt(h.t) : 0n
  }

  // ------------------------------------------------------------------------------------------------ the sheet and the approval
  private parseTerms(raw: OrderTermsIn): Terms | Refusal {
    if (!Object.hasOwn(ROUTES, raw.route)) return refuse('invalid', 'Choose an access route.')
    const l = listingById(raw.listingId)
    if (!l) return refuse('invalid', 'Choose a listing.')
    if (raw.side !== 'buy' && raw.side !== 'sell') return refuse('invalid', 'Choose buy or sell.')
    if (typeof raw.qty !== 'string' || !/^\d{1,9}$/.test(raw.qty) || BigInt(raw.qty) <= 0n) return refuse('invalid', 'Enter a whole number of shares or units.')
    let limit: string | null = null
    if (raw.limitPrice !== undefined && raw.limitPrice !== null && raw.limitPrice !== '') { const p = parsePx(raw.limitPrice); if (p === null) return refuse('invalid', 'Enter the price with at most four decimal places.'); limit = raw.limitPrice.trim() }
    const route = raw.route as RouteId
    return { route, listingId: l.id, side: raw.side, type: String(raw.type || 'limit'), qty: String(BigInt(raw.qty)), limitPrice: limit, currency: settlementCurrency(l, route), tif: 'day' }
  }
  /**
   * The sheet for an order, with every figure; `withApproval` opens the approval over its exact terms when nothing blocks it.
   * Nothing here writes an order. An order that is blocked is shown with the reason and is not approvable.
   */
  prepare(userId: string, raw: OrderTermsIn, withApproval = true, opts: { acknowledgeFloor?: boolean; acknowledgeReserve?: boolean } = {}): Sheet {
    const now = this.clock.now()
    const t = this.parseTerms(raw)
    const empty = (r: Refusal): Sheet => ({ terms: null, routeLabel: null, refusal: r, lines: [], warnings: [], costs: [], notVerified: [], summary: 'Not an order QED can show', approval: null, sizeHome: null })
    if ('code' in t) return empty(t)
    const base = listingById(t.listingId)!
    const date = zonedParts(now, ZONE).date
    const { listing, listDate } = this.effective(base, date)
    this.ensureAccounts(userId, listing, t.currency)
    const route = ROUTES[t.route]
    // R17 (P5): asked once (the sheet, placement and the fill are blockerAt's three places), with what the owner asked to go ahead
    // knowing: the floor, and what must stay in the bank. What the sheet then says of them, and the signed document records as accepted, is
    // only what is in fact so at this moment (acceptedWarnings): an acknowledgement asked for and not needed is neither said nor recorded.
    const blocker = this.blockerAt(userId, t, now, { stage: 'place', acknowledgedFloor: opts.acknowledgeFloor === true, acknowledgedReserve: opts.acknowledgeReserve === true })
    const { q, ps } = this.quoteOf(listing, now)
    const accepted = q ? this.acceptedWarnings(userId, listing, t, q, now, { floor: opts.acknowledgeFloor === true, reserve: opts.acknowledgeReserve === true }) : { reserve: null, floor: null, later: null }
    const lines: SheetLine[] = [], warnings: string[] = [], nv: string[] = []
    const qty = BigInt(t.qty), px = t.limitPrice === null ? null : parsePx(t.limitPrice)
    const unit = listing.kind === 'etf' ? 'units' : 'shares'
    lines.push({ label: 'Placed with', value: 'a paper desk, on paper', basis: 'rule', note: `${modeWords(storeMode(this.db)) ? `${modeWords(storeMode(this.db))}: no` : 'No'} exchange, broker or bank is contacted.` })
    lines.push({ label: 'Route', value: route.label, basis: 'exact', note: `${t.route === 'hk-direct' ? 'Direct on the Hong Kong exchange' : 'Stock Connect Northbound: a Hong Kong investor reaching a mainland listing'}. The same share by another route is a different order with different rules.` })
    lines.push({ label: 'Listing', value: `${listing.code} ${listing.name}`, basis: 'exact', note: `${listing.mic}, ${listing.board}${listing.counter ? `, ${listing.counter === 'rmb' ? 'RMB' : 'HKD'} counter` : ''}; security ${listing.securityId}; ISIN not recorded` })
    lines.push({ label: 'Settles in', value: t.currency, basis: 'exact', note: t.currency === 'CNH' ? 'CNH is the offshore renminbi: a market convention, not an ISO 4217 code, and never added to or converted with CNY.' : 'Hong Kong dollars' })
    if (listing.mic !== 'XHKG') lines.push({ label: 'Eligibility', value: listing.connect === 'buy-and-sell' ? 'Buy and sell' : listing.connect === 'sell-only' ? 'Sell only' : 'Not on the list', basis: 'rule', note: `On the Stock Connect list updated ${listDate} (read from HKEX's lists, 28 Nov 2026). A status is as of that date.` })
    lines.push({ label: 'Side and quantity', value: `${t.side === 'buy' ? 'Buy' : 'Sell'} ${BigInt(t.qty).toLocaleString('en-US')} ${unit}`, basis: 'exact', note: lotRule(listing).words })
    lines.push({ label: 'Order type', value: t.type === 'limit' ? 'Limit order' : t.type, basis: 'exact', note: t.route === 'hk-direct' ? 'Hong Kong: limit, at-auction and at-auction limit are modelled.' : 'Northbound takes limit orders with a specified price only.' })
    lines.push({ label: 'Limit price', value: px === null ? 'none (at the auction price)' : `${fmtPx(px, 2)} ${t.currency}`, basis: 'exact' })
    lines.push({ label: 'Time in force', value: 'Day order', basis: 'rule', note: `It ends at the close of today's session (${t.route === 'hk-direct' ? '16:00' : '15:00'} Hong Kong time) if it has not filled.` })
    if (q) lines.push({ label: 'Buyers offer / sellers ask', value: `${fmtPx(q.bid)} / ${fmtPx(q.ask)} ${t.currency}`, basis: 'estimate', note: `Last ${fmtPx(q.last)}, previous close ${fmtPx(q.prevClose)}. ${SYNTHETIC_WORDS}` })
    lines.push({ label: 'Price status', value: ps.label, basis: ps.usable ? 'reference' : 'estimate', note: ps.text })
    const sess = sessionAt(t.route, now)
    lines.push({ label: 'Market now', value: sess.phase ? sess.phase.label : 'Closed', basis: 'rule', note: sess.phase ? sess.phase.note : sess.closedWhy ?? undefined })
    // costs, on the estimated value
    let costs: CostLine[] = []
    let sizeHome: string | null = null
    if (q && (px !== null || t.type === 'at-auction')) {
      const ref = t.side === 'buy' ? (px !== null && px < q.ask ? px : q.ask) : (px !== null && px > q.bid ? px : q.bid)
      const gross = grossMinor(qty, ref, t.side)
      const c = costsFor(listing, t.route, t.side, gross, t.currency)
      costs = c.lines
      lines.push({ label: t.side === 'buy' ? 'Paid for it' : 'Received for it', value: cur(t.currency, gross), basis: 'estimate', note: `${qty.toLocaleString('en-US')} at ${fmtPx(ref, 2)}; rounded against you to the smallest unit` })
      for (const l of c.lines) lines.push({ label: l.label, value: cur(t.currency, l.amount), basis: l.status === 'Verified' ? 'rule' : 'estimate', note: `${l.rate}; ${l.rounding}; ${l.source}; ${l.status === 'Verified' ? 'Verified' : l.status === 'Modelled' ? 'modelled by the paper desk' : l.status === 'Hypothesis' ? 'QED\'s reading' : l.status === 'Conflict' ? 'sources differ' : l.status}${l.id === 'desk.commission' ? `. ${COMMISSION.words}` : ''}` })
      if (c.lines.some((l) => l.status === 'Conflict')) nv.push('The exchange handling fee for an ETF (sources conflict)')
      const net = t.side === 'buy' ? gross + c.total : gross - c.total
      lines.push({ label: t.side === 'buy' ? 'Leaves your balance' : 'Reaches your balance', value: cur(t.currency, net), basis: 'estimate', note: t.side === 'buy' ? `From your settled ${t.currency} balance, at the fill` : 'Waits as unsettled proceeds until cash settlement' })
      const sd = settlementDates(date, t.route)
      lines.push({ label: 'Settlement', value: `Securities ${sd.securitiesDate || 'date outside the calendar'}; cash ${sd.cashDate ?? 'date outside the calendar'}`, basis: 'rule', note: `${sd.securitiesRule}; ${sd.cashRule}. ${t.route === 'hk-direct' ? 'Shares may be sold the same day.' : 'Shares bought today cannot be sold today (T+1).'}` })
      const hs = this.homeSize(userId, gross, t.currency, now)
      sizeHome = hs.size === null ? null : hs.size.toString()
      if (hs.size !== null && householdHome(this.db, userId) === 'INR') lines.push({ label: 'In rupees, about', value: moneyText(money('INR', hs.size)), basis: 'reference', note: `At the ${t.currency} reference rate ${referenceRates(this.market, now).get(t.currency as Exclude<Currency, 'INR'>)?.label ?? ''}: a reference, not a price anyone can trade at` }) // rupee-ok: a line shown only to a rupee household
      if (t.route !== 'hk-direct' && t.side === 'buy') lines.push({ label: 'Daily quota left', value: cur('CNH', this.quotaLeft(t.route, date)), basis: 'estimate', note: 'Synthetic: no real quota figure was read. A sale or a cancellation is never refused for quota.' })
    }
    if (q && (px !== null || t.type === 'at-auction')) {
      const mc = this.maxCostOf(listing, t, q)
      lines.push({ label: t.side === 'buy' ? 'Set aside for this order' : 'Most this order can cost', value: t.side === 'buy' ? cur(t.currency, mc) : `${cur(t.currency, mc)} in charges (${qty.toLocaleString('en-US')} ${unit} set aside)`, basis: 'rule',
        note: `The most the order could cost at your limit price with every charge, plus a rounding allowance of ${cur(t.currency, this.roundingAllowance(listing, t))} for part fills. It can be more than the order will cost, because it fills at the price shown then, which may be better. You cannot use it while the order rests; what is not spent comes back exactly when the order ends (filled, cancelled or expired). This is the most you signed for: no fill goes beyond it.` })
    }
    const cash = this.cash(userId, t.currency)
    lines.push({ label: `Your ${t.currency} buying power`, value: cur(t.currency, cash.buyingPower), basis: 'exact', note: cash.statement.buyingPower })
    if (t.side === 'sell') { const s = this.sellable(userId, listing, t.route, date); lines.push({ label: 'You can sell now', value: `${s.sellable.toLocaleString('en-US')} of ${s.held.toLocaleString('en-US')} held`, basis: 'exact', note: s.locked > 0n ? `${s.locked.toLocaleString('en-US')} bought today are under the T+1 resale rule` : undefined }) }
    for (const r of notVerified()) if ((t.route === 'hk-direct') === r.id.startsWith('hk.')) nv.push(r.text.split('.')[0]!)
    warnings.push('A fill cannot be undone. This is a simulated fill: nothing is sent to an exchange or a broker. An order is matched only in continuous trading, at the best price on offer then (the lowest ask for a buy, the highest bid for a sale), a price generated on this QED installation. Orders in an auction are held, not matched.')
    if (!blocker && t.side === 'buy') warnings.push(`${t.currency} that counts toward your floor is spent by this buy; shares here count as zero toward it.`)
    // R17 (P5, P8): what the owner asked to go ahead knowing, with its figures, first on the sheet
    const knowing = blocker ? [] : [accepted.reserve, accepted.floor, accepted.later].filter((w): w is string => w !== null)
    warnings.unshift(...knowing)
    const summary = `${t.side === 'buy' ? 'Buy' : 'Sell'} ${BigInt(t.qty).toLocaleString('en-US')} ${unit} of ${listing.name} (${listing.code}), ${route.label}${px !== null ? `, limit ${fmtPx(px, 2)} ${t.currency}` : ''}`
    let approval: Sheet['approval'] = null
    const refusal: Refusal | null = blocker ? { code: blocker.code, text: blocker.text } : null
    if (!refusal && withApproval) {
      const ap = createDeskApproval(this.db, userId, `cnhk-order:${newId('cho', now)}`, canonical({ kind: 'cnhk-order', terms: t, routeLabel: route.label, listDate, lines: lines.map((l) => [l.label, l.value]), costs: costs.map((c) => [c.id, c.amount.toString()]), acknowledged: { belowFloor: accepted.floor !== null, ...(accepted.later !== null ? { belowFloorWithLaterDues: true } : {}), ...(accepted.reserve ? { intoReserve: true } : {}) }, ...(knowing.length ? { warnings: knowing } : {}), synthetic: true, maxCostMinor: this.maxCostOf(listing, t, q!).toString(), standsUntil: dayEnd(t.route, date), currency: t.currency }), sizeHome === null ? 0 : Number(sizeHome), now)
      approval = { id: ap.id, docHash: ap.doc_hash, expiresAt: ap.expires_at, document: ap.document }
    }
    return { terms: t, routeLabel: route.label, refusal, lines, warnings, costs, notVerified: [...new Set(nv)], summary, approval, sizeHome }
  }

  // ------------------------------------------------------------------------------------------------ placing, cancelling, working
  /** Place the order the owner approved. Idempotent on the approval: the same approval returns the same order. */
  place(userId: string, approvalId: string): VenueOrder {
    assertDoorOpen(this.db, 'buy') // R17 (R4-3): refused at the door in a store whose mode takes no outside value, before an approval is used or an order written
    const clientRef = `cnhk-${approvalId}`
    const have = this.get(clientRef)
    if (have) { if (have.userId !== userId) throw new AppError(404, 'not_found', 'That order was not found.'); return have }
    const ap = getApproval(this.db, userId, approvalId)
    if (!ap || ap.purpose !== 'cnhk-order') throw new AppError(404, 'not_found', 'That approval was not found.')
    const proven = approvalProof(this.db, ap) // before anything in the document is read or believed
    if (!proven.ok) throw refused('approval_unproven', proven.detail)
    const doc = readApprovalDocument<{ terms?: Terms; acknowledged?: { belowFloor?: boolean; belowFloorWithLaterDues?: boolean; intoReserve?: boolean }; maxCostMinor?: string; standsUntil?: number }>(ap).doc // R17 DOCV
    // R17 FIX-CLAIMS: each acknowledgement as signed, carried apart on the resting order. A document signed before this change holds only
    // `belowFloor`, written then for either floor warning; it waives both checks, as it did (the later one reads belowFloor too)
    const laterDues = doc.acknowledged?.belowFloorWithLaterDues === true
    const t = doc.terms
    if (!t) throw refused('approval_mismatch', 'That approval is not for a China and Hong Kong order.')
    const now = this.clock.now()
    if (t.side === 'buy') assertNoOutgoingStop(this.db, 'paper-cnhk', 'cnhk-fill', 'buy', now) // R17 LEDGER (ADR-2 decision 9): a sale is never stopped
    return this.db.tx(() => {
      const again = this.get(clientRef)
      if (again) return again
      const listing = listingById(t.listingId)!
      this.ensureAccounts(userId, listing, t.currency)
      const signedSum = /^\d+$/.test(doc.maxCostMinor ?? '') ? BigInt(doc.maxCostMinor!) : undefined
      const b = this.blockerAt(userId, t, now, { stage: 'place', acknowledgedFloor: doc.acknowledged?.belowFloor === true, acknowledgedLaterDues: laterDues, acknowledgedReserve: doc.acknowledged?.intoReserve === true, ...(t.side === 'buy' && signedSum !== undefined ? { setAside: signedSum } : {}) })
      if (b) throw refused(b.code, b.text)
      if (typeof doc.standsUntil !== 'number' || doc.standsUntil <= now) throw refused('approval-lapsed', 'The time the signed terms say the order stands has passed.')
      consumeApproval(this.db, userId, approvalId, ap.subject, ap.doc_hash, now) // refused unless a passkey assertion over exactly these terms verifies (approval-proof.ts)
      const date = zonedParts(now, ZONE).date
      const qty = BigInt(t.qty)
      const px = t.limitPrice === null ? null : parsePx(t.limitPrice)
      const wBefore = worstCase(this.db, this.market, userId, now, undefined, getProfile(this.db, userId))
      const o = this.insert({ clientRef, userId, instrumentId: listing.instrumentId, side: t.side, type: t.type === 'at-auction' ? 'market' : 'limit', qty, ...(t.limitPrice ? { limitPrice: t.limitPrice } : {}) }, 'new', null,
        { terms: t, tif: 'day', expiresAt: doc.standsUntil ?? dayEnd(t.route, date), approvalId, docHash: ap.doc_hash, acknowledgedFloor: doc.acknowledged?.belowFloor === true, ...(laterDues ? { acknowledgedLaterDues: true } : {}), ...(doc.acknowledged?.intoReserve === true ? { acknowledgedReserve: true } : {}), placedHk: `${date} ${zonedParts(now, ZONE).hm}` }, qty, now)
      const ref = `cnhk:${o.id}`
      if (t.side === 'buy') {
        const need = BigInt(doc.maxCostMinor ?? '0') // the most the owner signed for, with every charge
        if (need <= 0n) throw refused('invalid', 'The signed terms do not state the most the order may cost.')
        placeHold(this.db, userId, this.cashCode(userId, t.currency), need, `China and Hong Kong order ${o.id}`, ref, now)
      } else placeHold(this.db, userId, `pos:${listing.instrumentId}`, qty, `China and Hong Kong order ${o.id}`, ref, now)
      // the figures this order was decided on (D-243 (b), R15-FA-35): the price in the listing's own currency, the worst case in the household's home currency before this order and with it counted as filled
      const wAfter = worstCase(this.db, this.market, userId, now, undefined, getProfile(this.db, userId))
      const seen: FloorSeen = { at: now, price: fmtPx(this.feed.quote(listing.id, now)!.ask, 2), worst: String(BigInt(wBefore.gHat)), line: String(BigInt(wBefore.line)), bank: String(BigInt(wBefore.cash)), after: String(BigInt(wAfter.gHat)) }
      this.db.run('UPDATE pv_orders SET meta_json = ? WHERE id = ?', j({ ...(this.get(clientRef)!.meta), floor: seen }), o.id)
      audit(this.db, now, userId, 'owner', 'cnhk.order.placed', o.id, { route: t.route, listing: listing.id, side: t.side, qty: t.qty, limit: t.limitPrice, approvalId })
      return this.get(clientRef)!
    })
  }
  /** Cancel an open order; refused inside the windows where a cancellation is not taken (Northbound 09:20-09:25 and 14:57-15:00). */
  cancelOrder(userId: string, clientRef: string): VenueOrder {
    const o = this.get(clientRef)
    if (!o || o.userId !== userId) throw new AppError(404, 'not_found', 'That order was not found.')
    if (TERMINAL_ORDER.has(o.state)) return o
    const t = o.meta.terms as Terms
    const sess = sessionAt(t.route, this.clock.now())
    if (sess.phase && !sess.phase.cancel) throw refused('cancel-window-closed', `A cancellation is not taken now (${sess.phase.label}). ${sess.phase.note} The order stays as it is.`)
    this.cancel(clientRef)
    this.freeHolds()
    return this.get(clientRef)!
  }
  private note(o: VenueOrder, code: string, text: string, now: number): void {
    if (o.meta.lastCode === code && o.meta.lastNote === text) return
    this.db.run('UPDATE pv_orders SET meta_json = ?, updated_at = ? WHERE id = ?', j({ ...o.meta, lastCode: code, lastNote: text, lastNoteAt: now }), now, o.id)
  }
  /** Release the money or shares set aside for orders that have ended. Idempotent; also the catch-up after a restart. */
  private freeHolds(): void {
    const now = this.clock.now()
    for (const h of this.db.all<{ user_id: string; ref: string }>(`SELECT user_id, ref FROM holds WHERE LOWER(ref) LIKE LOWER('cnhk:%') AND released_at IS NULL`)) {
      const id = h.ref.slice(5)
      const st = this.db.get<{ state: string }>('SELECT state FROM pv_orders WHERE id = ?', id)?.state
      if (st && TERMINAL_ORDER.has(st as never)) withHome(this.db, h.user_id, () => releaseHold(this.db, h.user_id, h.ref, now))
    }
  }
  /** Work every open order: expire what has come to its day end, book fills not yet booked, fill what may fill, settle cash that is due. */
  async tick(): Promise<void> {
    this.expireDue()
    this.bookPending()
    for (const row of this.db.all<{ client_ref: string }>(`SELECT client_ref FROM pv_orders WHERE venue = ? AND state IN ('new', 'accepted') ORDER BY created_at, id`, this.name)) {
      const o = this.get(row.client_ref)!
      // D-265: an order is worked in its OWN household's context, whoever started the tick (a request, the timer, the engine)
      withHome(this.db, o.userId, () => { try { this.work(o) } catch (e) { if (e instanceof CrashHook) throw e; this.note(o, 'error', `Not evaluated: ${e instanceof Error ? e.message : String(e)}`, this.clock.now()) } })
    }
    this.bookPending()
    this.settleCash()
    this.freeHolds()
  }
  private work(o: VenueOrder): void {
    const now = this.clock.now()
    if (typeof o.meta.expiresAt === 'number' && now >= o.meta.expiresAt) { this.expire(o.clientRef, now); return }
    const t = o.meta.terms as Terms
    const remaining = o.qty! - o.filledQty
    const b = this.blockerAt(o.userId, t, now, { stage: 'fill', remaining, approvalId: o.meta.approvalId as string, docHash: o.meta.docHash as string, acknowledgedFloor: o.meta.acknowledgedFloor === true, acknowledgedLaterDues: o.meta.acknowledgedLaterDues === true, acknowledgedReserve: o.meta.acknowledgedReserve === true, holdRef: `cnhk:${o.id}`, floorThen: o.meta.floor })
    if (b) { this.note(o, b.code, b.text, now); return }
    const listing = listingById(t.listingId)!
    const q = this.feed.quote(listing.id, now)!
    const depth = t.side === 'buy' ? q.askSize : q.bidSize
    const r = lotRule(listing)
    let want = remaining < depth ? remaining : depth
    if (want < remaining) want = (want / r.step) * r.step // a part fill is in whole lots; an odd remainder fills whole
    if (want <= 0n) { this.note(o, 'no-depth', 'Waiting for shares to be offered at the best price.', now); return }
    const price = t.side === 'buy' ? q.ask : q.bid
    const date = zonedParts(now, ZONE).date
    const gross = grossMinor(want, price, t.side)
    // Costs are charged on the ORDER's cumulative value: each line is its formula (the commission's minimum included) applied to everything
    // the order has filled so far, less what earlier fills of it already paid. The total over any split of an order equals the one-fill
    // figure for its total value to the minor unit, and no fill is charged a negative amount.
    const prior = this.chargedBefore(o)
    const cum = costsFor(listing, t.route, t.side, prior.gross + gross, t.currency)
    const lines = cum.lines.map((l) => ({ ...l, cumulative: l.amount, amount: l.amount - (prior.paid.get(l.id) ?? 0n) }))
    for (const l of lines) if (l.amount < 0n) throw new Error(`The charge ${l.id} would be negative on this fill`)
    const c = { lines, tax: lines.filter((l) => l.kind === 'tax').reduce((a, l) => a + l.amount, 0n), fee: lines.filter((l) => l.kind !== 'tax').reduce((a, l) => a + l.amount, 0n), total: lines.reduce((a, l) => a + l.amount, 0n) }
    const outside = this.fillOutsideSigned(o, price, want, t.side === 'buy' ? gross + c.total : c.total)
    if (outside) { this.note(o, 'approval-lapsed', outside, now); return }
    const sd = settlementDates(date, t.route)
    const cashAt = t.side === 'sell' ? zonedInstant(sd.cashDate!, '09:00', ZONE) : null
    const state = want === remaining ? 'filled' : 'accepted'
    const snap = {
      kind: 'cnhk-fill', paper: true, route: t.route, routeLabel: ROUTES[t.route].label, listing: listing.id, code: listing.code, board: listing.board, currency: t.currency, side: t.side, qty: want.toString(), price: fmtPx(price, 2), gross: gross.toString(),
      provider: q.provider, synthetic: true, sourceTs: q.sourceTs, recvTs: q.recvTs, words: SYNTHETIC_WORDS, listDate: this.effective(listing, date).listDate,
      costs: c.lines.map((l) => ({ id: l.id, label: l.label, amount: l.amount.toString(), cumulative: l.cumulative.toString(), kind: l.kind, rate: l.rate, rounding: l.rounding, status: l.status, source: l.source })),
      settlement: { securities: sd.securitiesDate, cash: sd.cashDate }, notVerified: notVerified().filter((x) => (t.route === 'hk-direct') === x.id.startsWith('hk.')).map((x) => x.id), notModelled: NOT_MODELLED.length,
    }
    let fill!: VenueFill
    this.db.tx(() => {
      const cur2 = this.db.get<{ state: string }>('SELECT state FROM pv_orders WHERE id = ?', o.id)
      if (!cur2 || (cur2.state !== 'new' && cur2.state !== 'accepted')) return
      const snapshotId = this.snapshot(listing.instrumentId, 'cnhk-fill', snap)
      this.addFill(o, { ts: now, effectiveDate: date, qty: want, price: fmtPx(price, 4), amount: gross, fee: c.fee, tax: c.tax, cashAt, snapshotId, note: `Simulated fill at the best price on offer (a generated price, ${q.provider}); not executed by an exchange or a broker.` })
      this.setState(o.id, state)
      fill = this.get(o.clientRef)!.fills.at(-1)!
    })
    if (this.crashBetweenFillAndBooking) throw new CrashHook()
    if (fill) this.bookFill(o.userId, listing, t, fill)
  }
  /** Book a fill in the ledger, once (the entry's reference is the fill's id), consuming what was set aside for it. */
  private bookFill(userId: string, listing: Listing, t: Terms, f: VenueFill): void {
    const o = this.db.get<{ id: string }>('SELECT order_id id FROM pv_fills WHERE id = ?', f.id)!
    const ref = `cnhk:fill:${f.id}`
    const c = t.currency
    const asset = cnhkAssetId(listing)
    const pos = `pos:${listing.instrumentId}`
    const now = this.clock.now()
    const meta = { orderId: o.id, fillId: f.id, route: t.route, listing: listing.id, price: f.price, paper: true, snapshotId: f.snapshotId }
    this.ensureAccounts(userId, listing, c)
    if (t.side === 'buy') {
      const cash = f.amount + f.fee + f.tax
      post(this.db, { userId, ts: now, effectiveTs: f.ts, kind: 'buy', ref, memo: `Bought ${f.qty.toLocaleString('en-US')} of ${listing.name} (${listing.code}) at ${f.price} ${c}, ${ROUTES[t.route].label}`, meta, consumeHolds: [{ ref: `cnhk:${o.id}`, amount: cash }],
        movement: { at: 'booked', source: 'desk:cnhk', kind: 'cnhk-fill', counterparty: 'paper-cnhk', rail: t.route, legs: { [pos]: 'paper-cnhk', [this.cashCode(userId, c)]: 'paper-bank' }, outsideRef: f.id },
        lines: [{ account: pos, amount: f.qty }, { account: `trade:${asset}`, amount: -f.qty }, { account: `trade:${c}`, amount: f.amount }, { account: `exp:fees:${c}`, amount: f.fee + f.tax }, { account: this.cashCode(userId, c), amount: -cash }] })
    } else {
      const net = f.amount - f.fee - f.tax
      post(this.db, { userId, ts: now, effectiveTs: f.ts, kind: 'sell', ref, memo: `Sold ${f.qty.toLocaleString('en-US')} of ${listing.name} (${listing.code}) at ${f.price} ${c}, ${ROUTES[t.route].label}`, meta, consumeHolds: [{ ref: `cnhk:${o.id}`, amount: f.qty }],
        movement: { at: 'booked', source: 'desk:cnhk', kind: 'cnhk-fill', counterparty: 'paper-cnhk', rail: t.route, legs: { [pos]: 'paper-cnhk', [`recv:${c}`]: 'paper-cnhk' }, outsideRef: f.id },
        lines: [{ account: `trade:${asset}`, amount: f.qty }, { account: pos, amount: -f.qty }, { account: `recv:${c}`, amount: net }, { account: `exp:fees:${c}`, amount: f.fee + f.tax }, { account: `trade:${c}`, amount: -f.amount }] })
    }
  }
  /** Every fill the venue has recorded that the ledger has not booked (after a stop between the two): booked now, once. */
  bookPending(): number {
    let n = 0
    const rows = this.db.all<{ id: string; user_id: string; order_id: string }>(`SELECT f.id, f.user_id, f.order_id FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.venue = ? AND LOWER(COALESCE(f.note, '')) NOT LIKE LOWER('fixture%') AND NOT EXISTS (SELECT 1 FROM entries e WHERE e.user_id = f.user_id AND e.ref = 'cnhk:fill:' || f.id)`, this.name)
    for (const r of rows) {
      const ord = this.db.get<{ client_ref: string }>('SELECT client_ref FROM pv_orders WHERE id = ?', r.order_id)!
      const vo = this.get(ord.client_ref)!
      const f = vo.fills.find((x) => x.id === r.id)!
      withHome(this.db, r.user_id, () => this.bookFill(r.user_id, listingById((vo.meta.terms as Terms).listingId)!, vo.meta.terms as Terms, f)); n++
    }
    return n
  }
  /**
   * Cash settlement: a sale's proceeds move from `recv:` to the settled balance on their date. Whether it has happened is the ledger entry
   * `cnhk:cash:<fill>`, never `pv_fills.cash_done`: the securities desks' tick (venues.ts) sets cash_done on every venue's fills once their
   * time has come, which would otherwise mark a fill settled before this desk had moved the money.
   */
  settleCash(): number {
    const now = this.clock.now()
    let n = 0
    for (const f of this.db.all<{ id: string; user_id: string; instrument_id: string; amount: number; fee: number; tax: number; cash_at: number; order_id: string }>(`SELECT f.id, f.user_id, f.instrument_id, f.amount, f.fee, f.tax, f.cash_at, f.order_id FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.venue = ? AND f.cash_at IS NOT NULL AND f.cash_at <= ? AND NOT EXISTS (SELECT 1 FROM entries e WHERE e.user_id = f.user_id AND e.ref = 'cnhk:cash:' || f.id)`, this.name, now)) {
      const booked = this.db.get('SELECT 1 FROM entries WHERE user_id = ? AND ref = ?', f.user_id, `cnhk:fill:${f.id}`)
      if (!booked) continue
      const t = parse<{ terms: Terms }>(this.db.get<{ meta_json: string }>('SELECT meta_json FROM pv_orders WHERE id = ?', f.order_id)?.meta_json, { terms: null as never }).terms
      const net = BigInt(f.amount) - BigInt(f.fee) - BigInt(f.tax)
      withHome(this.db, f.user_id, () => this.db.tx(() => {
        post(this.db, { userId: f.user_id, ts: now, effectiveTs: f.cash_at, kind: 'sale-settled', ref: `cnhk:cash:${f.id}`, memo: `Sale settled: ${net.toString()} ${t.currency} reached your balance`, meta: { fillId: f.id, paper: true }, lines: [{ account: this.cashCode(f.user_id, t.currency), amount: net }, { account: `recv:${t.currency}`, amount: -net }],
          movement: { at: 'booked', source: 'desk:cnhk', kind: 'cnhk-settlement', counterparty: 'paper-cnhk', rail: t.route, legs: { [this.cashCode(f.user_id, t.currency)]: 'paper-bank', [`recv:${t.currency}`]: 'paper-cnhk' }, outsideRef: f.id } })
        this.db.run('UPDATE pv_fills SET cash_done = 1 WHERE id = ?', f.id)
      }))
      n++
    }
    return n
  }

  // ------------------------------------------------------------------------------------------------ evidence and reconciliation
  /** The record of an order: terms, state, the reason it is waiting, every fill with its cost lines and source, and the ledger entries. */
  record(userId: string, clientRef: string): Record<string, unknown> | null {
    const o = this.get(clientRef)
    if (!o || o.userId !== userId) return null
    const t = o.meta.terms as Terms
    const l = listingById(t.listingId)!
    return {
      clientRef: o.clientRef, state: o.state, route: t.route, routeLabel: ROUTES[t.route].label, listing: l.id, code: l.code, name: l.name, side: t.side, qty: t.qty, limitPrice: t.limitPrice, currency: t.currency, tif: t.tif,
      placedHk: o.meta.placedHk, expiresAt: o.meta.expiresAt, waiting: o.meta.lastNote ?? null, waitingCode: o.meta.lastCode ?? null, filledQty: o.filledQty.toString(), reject: o.rejectReason,
      synthetic: true, words: SYNTHETIC_WORDS,
      fills: o.fills.map((f) => ({ id: f.id, qty: f.qty.toString(), price: f.price, amount: f.amount.toString(), fee: f.fee.toString(), tax: f.tax.toString(), ts: f.ts, date: f.effectiveDate, cashAt: f.cashAt, cashDone: f.cashAt === null || !!this.db.get('SELECT 1 FROM entries WHERE user_id = ? AND ref = ?', userId, `cnhk:cash:${f.id}`),
        costs: f.snapshotId ? parse<{ costs: unknown; settlement: unknown; provider: string; sourceTs: number; recvTs: number }>(this.db.get<{ body_json: string }>('SELECT body_json FROM snapshots WHERE id = ?', f.snapshotId)?.body_json, { costs: [], settlement: null, provider: '', sourceTs: 0, recvTs: 0 }) : null,
        entryId: this.db.get<{ id: string }>('SELECT id FROM entries WHERE user_id = ? AND ref = ?', userId, `cnhk:fill:${f.id}`)?.id ?? null })),
    }
  }
  /** Does the venue's book agree with the ledger? Holdings, every fill booked once with its amounts, and every settled sale's cash. */
  reconcile(userId: string): { state: 'reconciled' | 'break'; breaks: string[] } {
    const breaks: string[] = []
    const ids = new Set(this.fills(userId).map((f) => f.instrumentId))
    for (const id of ids) {
      const l = LISTING_BY_INSTRUMENT(id)!
      const book = venueHolding(this.db, userId, id), led = this.held(userId, l)
      if (book !== led) breaks.push(`${l.code}: the venue holds ${book}, the ledger ${led}`)
    }
    for (const f of this.fills(userId)) {
      if (f.price === '0') continue // a fixture opening position has no cash side
      const e = this.db.get<{ id: string }>('SELECT id FROM entries WHERE user_id = ? AND ref = ?', userId, `cnhk:fill:${f.id}`)
      if (!e) { breaks.push(`fill ${f.id} is not booked`); continue }
      const lines = this.db.all<{ code: string; amount: string }>(`SELECT a.code, el.amount_text amount FROM postings el JOIN accounts a ON a.id = el.account_id WHERE el.entry_id = ?`, e.id)
      const cash = lines.filter((x) => /^(bank(:|$)|recv:)/.test(x.code)).reduce((s, x) => s + BigInt(x.amount), 0n)
      const want = f.side === 'buy' ? -(f.amount + f.fee + f.tax) : f.amount - f.fee - f.tax
      if (cash !== want) breaks.push(`fill ${f.id}: the entry moves ${cash}, the fill ${want}`)
    }
    const dup = this.db.get<{ n: number }>(`SELECT count(*) n FROM (SELECT ref FROM entries WHERE user_id = ? AND LOWER(ref) LIKE LOWER('cnhk:fill:%') GROUP BY ref HAVING count(*) > 1)`, userId)?.n ?? 0
    if (dup) breaks.push(`${dup} fills are booked more than once`)
    return { state: breaks.length ? 'break' : 'reconciled', breaks }
  }
  /**
   * The paper desk's own fixture path for a holding a test needs (for example a sell-only code, which cannot be bought): an opening
   * position with a labelled venue record and no cash side. It is never used by an order, is marked `fixture` in the record, and is
   * skipped by booking and by the cash side of reconciliation.
   */
  fixtureOpen(userId: string, l: Listing, qty: bigint, date: string): void {
    const now = this.clock.now()
    this.ensureAccounts(userId, l, 'CNH')
    const asset = cnhkAssetId(l)
    const id = `fix_${l.code}_${date}`
    this.db.run(`INSERT INTO pv_orders (id, venue, client_ref, user_id, instrument_id, side, type, qty, limit_price, state, created_at, updated_at, meta_json) VALUES (?, ?, ?, ?, ?, 'buy', 'limit', ?, NULL, 'filled', ?, ?, ?)`,
      `pvo_${id}`, this.name, `fixture:${l.code}:${date}`, userId, l.instrumentId, Number(qty), now, now, j({ fixture: 'A holding created by the paper desk\'s fixture path for a test, not by an order', terms: { route: l.mic === 'XSHG' ? 'northbound-shanghai' : 'northbound-shenzhen', listingId: l.id, side: 'buy', type: 'limit', qty: qty.toString(), limitPrice: null, currency: 'CNH', tif: 'day' } }))
    this.db.run(`INSERT INTO pv_fills (id, order_id, user_id, instrument_id, side, ts, effective_date, qty, price, amount, fee, tax, cash_at, cash_done, snapshot_id, note) VALUES (?, ?, ?, ?, 'buy', ?, ?, ?, '0', 0, 0, 0, NULL, 1, NULL, 'fixture: an opening position, not a fill')`, `pvf_${id}`, `pvo_${id}`, userId, l.instrumentId, now, date, Number(qty))
    post(this.db, { userId, ts: now, kind: 'fixture-holding', ref: `cnhk:fixture:${l.id}:${date}`, memo: `Fixture holding of ${qty} ${l.code} (paper desk test path)`, meta: { fixture: true, paper: true }, lines: [{ account: `pos:${l.instrumentId}`, amount: qty }, { account: `trade:${asset}`, amount: -qty }],
      movement: { at: 'booked', source: 'desk:cnhk', kind: 'cnhk-fixture', counterparty: 'paper-cnhk', rail: 'paper-cnhk', legs: { [`pos:${l.instrumentId}`]: 'paper-cnhk' } } })
  }
  /** SEAM (the US lane's "the most that can go into this instrument now"): the most this desk could buy of a listing now, by money and quota. */
  maxBuy(userId: string, raw: { route: string; listingId: string }): { qty: bigint; limitedBy: 'money' | 'quota' | 'cap' | 'none' } {
    const now = this.clock.now()
    const l = listingById(raw.listingId); if (!l || !Object.hasOwn(ROUTES, raw.route)) return { qty: 0n, limitedBy: 'none' }
    const route = raw.route as RouteId, c = settlementCurrency(l, route)
    const q = this.feed.quote(l.id, now); if (!q) return { qty: 0n, limitedBy: 'none' }
    const step = lotRule(l).step
    const bp = this.cash(userId, c).buyingPower
    const byMoney = (bp * 100n * 10_000n) / (q.ask * 10_050n) // with a margin for costs
    let qty = byMoney, by: 'money' | 'quota' | 'cap' | 'none' = 'money'
    if (route !== 'hk-direct') { const byQ = (this.quotaLeft(route, zonedParts(now, ZONE).date) * 100n) / q.ask; if (byQ < qty) { qty = byQ; by = 'quota' } }
    const byCap = (CONFIG.orderCapMinor * 100n) / q.ask; if (byCap < qty) { qty = byCap; by = 'cap' }
    return { qty: (qty / step) * step, limitedBy: by }
  }
}
/** Which markets a household may use (D-197, D-257): a rupee household all of them (it converts rupees at the paper FX desk); a household whose home currency is CNH or HKD only the listings settled in that currency; every other home currency none, because QED converts no two foreign currencies. */
export const deskOpenTo = (home: string, settlement: string): boolean => listingOpenTo(settlement, home)
export const deskClosedWhy = (home: string, settlement: string): string => `This market settles in ${settlement}, and your home currency is ${home}. QED never converts one foreign currency into another, so it keeps your money in your own currency.`
class CrashHook extends Error { constructor() { super('stopped between the fill and its booking (test hook)') } }
const LISTING_BY_INSTRUMENT = (id: string): Listing | undefined => (id.startsWith('xcn:') || id.startsWith('xhk:') ? listingsByInstrument.get(id) : undefined)
import { LISTINGS } from '../shared/cnhk/identity.ts'
const listingsByInstrument = new Map(LISTINGS.map((l) => [l.instrumentId, l]))

import { createApproval } from './approvals.ts'
import { withHome } from './home-currency.ts'
import { DESK_SIZING_WORDS, deskSizesIn, listingOpenTo } from './parts-table.ts'
function createDeskApproval(db: Db, userId: string, subject: string, document: string, sizePaise: number, now: number): ReturnType<typeof createApproval> {
  return createApproval(db, userId, { purpose: 'cnhk-order', subject, document, ...(sizePaise > 0 ? { sizePaise } : {}) }, now)
}
export { reasonOf, addDays }
