/**
 * Paper venues. Each keeps its own book (the pv_* tables) and is reached only through the functions below, the way
 * a broker, a fund registrar or a payment rail would be reached through its API. Nothing here touches the wallet's
 * ledger. No fill produced here was executed by an exchange, a fund house or a bank: every record is labelled paper.
 *
 *   PaperCryptoVenue  fills against the real INR order book fetched at the moment of execution: walks real depth,
 *                     applies the venue's own lot rules, a taker fee, and 1% TDS on sales; partial fills and
 *                     rejections follow from the book, not from chance.
 *   PaperFundVenue    a purchase is with the registrar at once; its money reaches the fund house a paper instant
 *                     transfer later (FUND_PAY_IN_MS), and the day it arrives, against the cut-off, sets the NAV day;
 *                     units are allotted at the first NAV the fund house actually publishes for that day. Redemptions
 *                     are with the registrar until their NAV, then pay out on a later business day.
 *   PaperRail         a payment rail model with per-rail limits and timings. Failure paths are reached by naming a
 *                     test payee (decline@paper, slow@paper, timeout@paper, reverse@paper), as provider sandboxes do.
 */
import { assertDoorOpen } from './door.ts'
import { householdHome, withHome } from './home-currency.ts'
import { withAgentIdentity } from './agent-identity.ts'
import { AppError, addDays, type Clock, type Db, ist, istInstant, j, newId, parse, whenIst } from './core.ts'
import { type Book, DeniedProvider, fetchCoindcxBook, freshness, type Market, tickAgeMs } from './market.ts'
import { type Instrument, instrument, term, termValue } from './registry.ts'
import { fromAmountText } from '../shared/amount-text.ts'
import { closedText, IN_PART_FILL_PAISE, matured, securityCostsFor, sessionOf, settlementBasis, settlementInstant } from './securities.ts'
import { US_VENUE, US_ZONE, usSettlementInstant } from './us-equities.ts'
import { isHeldForChecking, usPriceState } from './us-prices.ts'
import { zonedParts } from '../shared/zone.ts'
import { floorToStep, fraction, mulDiv, notional, parseDec, parsePrice, pow10, PRICE_SCALE, quantityFor, toNum } from '../shared/fixed.ts'
import { allowedSql } from './deployment.ts'
import { fundStamp } from './valuation.ts'
import { indiaRailsOpenTo } from './parts-table.ts'

export type Side = 'buy' | 'sell'
export type OrderType = 'market' | 'limit' | 'stop' | 'nav'
/** 'funded' (since schema v8) is a fund purchase whose money the fund house has received, waiting for its NAV. */
export type OrderState = 'new' | 'accepted' | 'funded' | 'filled' | 'partially_filled' | 'rejected' | 'cancelled' | 'expired'

export interface OrderRequest {
  clientRef: string; userId: string; instrumentId: string; side: Side; type: OrderType
  qty?: bigint; amount?: bigint; limitPrice?: string; stopPrice?: string; maxSlippageBps?: number; sellAll?: boolean
  /** A resting order only: the instant it stops standing. Absent means good until cancelled. */
  expiresAt?: number
}
export interface VenueFill { id: string; ts: number; effectiveDate: string | null; qty: bigint; price: string; amount: bigint; fee: bigint; tax: bigint; cashAt: number | null; cashDone: boolean; snapshotId: string | null; note: string | null }
export interface VenueOrder {
  id: string; venue: string; clientRef: string; userId: string; instrumentId: string; side: Side; type: OrderType; qty: bigint | null; amount: bigint | null
  limitPrice: string | null; stopPrice: string | null; maxSlippageBps: number | null; state: OrderState; rejectReason: string | null
  filledQty: bigint; filledAmount: bigint; fees: bigint; taxes: bigint; createdAt: number; updatedAt: number; meta: Record<string, unknown>; fills: VenueFill[]
  /** When the fund house received a purchase's money (paper-mf buys); null before then, and for everything else. */
  fundsAt: number | null
}
/** The states in which an order can still fill, be cancelled or expire. */
const OPEN_ORDER: ReadonlySet<string> = new Set(['new', 'accepted'])
export const TERMINAL_ORDER: ReadonlySet<OrderState> = new Set(['filled', 'partially_filled', 'rejected', 'cancelled', 'expired'])

const big = (v: unknown): bigint => (typeof v === 'bigint' ? v : BigInt(Math.trunc(Number(v ?? 0))))

function loadOrder(db: Db, row: Record<string, unknown>): VenueOrder {
  const fills = db.all<Record<string, unknown>>('SELECT * FROM pv_fills WHERE order_id = ? ORDER BY ts, id', String(row.id)).map((f): VenueFill => ({
    id: String(f.id), ts: Number(f.ts), effectiveDate: (f.effective_date as string | null) ?? null, qty: big(f.qty), price: String(f.price), amount: big(f.amount), fee: big(f.fee), tax: big(f.tax),
    cashAt: (f.cash_at as number | null) ?? null, cashDone: Number(f.cash_done) === 1, snapshotId: (f.snapshot_id as string | null) ?? null, note: (f.note as string | null) ?? null,
  }))
  return {
    id: String(row.id), venue: String(row.venue), clientRef: String(row.client_ref), userId: String(row.user_id), instrumentId: String(row.instrument_id), side: row.side as Side, type: row.type as OrderType,
    qty: row.qty === null ? null : big(row.qty), amount: row.amount === null ? null : big(row.amount), limitPrice: (row.limit_price as string | null) ?? null, stopPrice: (row.stop_price as string | null) ?? null,
    maxSlippageBps: (row.max_slippage_bps as number | null) ?? null, state: row.state as OrderState, rejectReason: (row.reject_reason as string | null) ?? null,
    filledQty: big(row.filled_qty), filledAmount: big(row.filled_amount), fees: big(row.fees), taxes: big(row.taxes), createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
    meta: parse<Record<string, unknown>>(row.meta_json, {}), fills, fundsAt: row.funds_at === null || row.funds_at === undefined ? null : Number(row.funds_at),
  }
}

/** What the venue's own book says the customer holds: fills only, independent of the wallet's ledger. */
export function venueHolding(db: Db, userId: string, instrumentId: string): bigint {
  const r = db.get<{ b: string; s: string }>(
    `SELECT amount_sum(CASE WHEN side = 'buy' THEN qty ELSE 0 END) b, amount_sum(CASE WHEN side = 'sell' THEN qty ELSE 0 END) s FROM pv_fills WHERE user_id = ? AND instrument_id = ?`, userId, instrumentId)
  return fromAmountText(r?.b, `the venue's bought ${instrumentId}`) - fromAmountText(r?.s, `the venue's sold ${instrumentId}`)
}
/** Quantity already promised to open sell orders at the venue. */
function venueOpenSells(db: Db, userId: string, instrumentId: string): bigint {
  const r = db.get<{ q: string }>(`SELECT amount_sum(qty - filled_qty) q FROM pv_orders WHERE user_id = ? AND instrument_id = ? AND side = 'sell' AND state IN ('new', 'accepted') AND qty IS NOT NULL`, userId, instrumentId)
  return fromAmountText(r?.q, `the open sells of ${instrumentId}`)
}

export abstract class OrderVenue {
  abstract name: string
  protected readonly db: Db
  protected readonly clock: Clock
  constructor(db: Db, clock: Clock) { this.db = db; this.clock = clock }

  /**
   * The order this reference already made, for THIS household. A reference another household used is refused, never returned (R17 review M6: a matching key returned
   * another household's order). Today's references are unique per venue, so the other household must choose a new one.
   */
  protected existing(req: Pick<OrderRequest, 'clientRef' | 'userId'>): VenueOrder | undefined {
    const have = this.get(req.clientRef)
    if (have && have.userId !== req.userId) throw new AppError(409, 'reference_taken', 'That order reference is already used. Use a new one.')
    return have
  }
  get(clientRef: string): VenueOrder | undefined {
    const row = this.db.get<Record<string, unknown>>('SELECT * FROM pv_orders WHERE venue = ? AND client_ref = ?', this.name, clientRef)
    return row ? loadOrder(this.db, row) : undefined
  }
  /** `now`: the moment of acceptance, when the caller has already used it for something the order records (a pay-in's due time). */
  protected insert(req: OrderRequest, state: OrderState, rejectReason: string | null, meta: Record<string, unknown>, qty: bigint | null = req.qty ?? null, now: number = this.clock.now()): VenueOrder {
    this.db.run(`INSERT INTO pv_orders (id, venue, client_ref, user_id, instrument_id, side, type, qty, amount, limit_price, stop_price, max_slippage_bps, state, reject_reason, created_at, updated_at, meta_json)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      newId('pvo', now), this.name, req.clientRef, req.userId, req.instrumentId, req.side, req.type, qty === null ? null : toNum(qty), req.amount === undefined ? null : toNum(req.amount),
      req.limitPrice ?? null, req.stopPrice ?? null, req.maxSlippageBps ?? null, state, rejectReason, now, now, j(meta))
    return this.get(req.clientRef)!
  }
  protected setState(id: string, state: OrderState, rejectReason: string | null = null, meta?: Record<string, unknown>): void {
    if (meta) this.db.run('UPDATE pv_orders SET state = ?, reject_reason = ?, updated_at = ?, meta_json = ? WHERE id = ?', state, rejectReason, this.clock.now(), j(meta), id)
    else this.db.run('UPDATE pv_orders SET state = ?, reject_reason = ?, updated_at = ? WHERE id = ?', state, rejectReason, this.clock.now(), id)
  }
  protected addFill(o: VenueOrder, f: Omit<VenueFill, 'id' | 'cashDone'>): void {
    this.db.run(`INSERT INTO pv_fills (id, order_id, user_id, instrument_id, side, ts, effective_date, qty, price, amount, fee, tax, cash_at, cash_done, snapshot_id, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      newId('pvf', f.ts), o.id, o.userId, o.instrumentId, o.side, f.ts, f.effectiveDate, toNum(f.qty), f.price, toNum(f.amount), toNum(f.fee), toNum(f.tax), f.cashAt, f.cashAt === null ? 1 : 0, f.snapshotId, f.note)
    this.db.run('UPDATE pv_orders SET filled_qty = filled_qty + ?, filled_amount = filled_amount + ?, fees = fees + ?, taxes = taxes + ?, updated_at = ? WHERE id = ?',
      toNum(f.qty), toNum(f.amount), toNum(f.fee), toNum(f.tax), f.ts, o.id)
  }
  cancel(clientRef: string): VenueOrder | undefined {
    const o = this.get(clientRef)
    if (!o) return undefined
    // One guarded change: it applies only while the order is still open, so a cancel can never end an order a fill has just closed.
    if (!TERMINAL_ORDER.has(o.state)) {
      this.db.run(`UPDATE pv_orders SET state = ?, reject_reason = ?, updated_at = ? WHERE id = ? AND state IN ('new', 'accepted')`,
        o.filledQty > 0n ? 'partially_filled' : 'cancelled', o.filledQty > 0n ? 'Cancelled after a partial fill' : 'Cancelled before any fill', this.clock.now(), o.id)
    }
    return this.get(clientRef)
  }
  /**
   * End a resting order whose time has come: state `expired`, what filled before stays. One guarded change in one
   * transaction: it applies only while the order is still open and its time has been reached, so it can never follow a
   * fill that completed the order or a cancel, and a fill that arrives later is refused (work, below). Returns whether
   * it applied. The caller frees what was reserved (execute.ts settleOrder), once, from the terminal state.
   */
  expire(clientRef: string, at: number = this.clock.now()): boolean {
    return this.db.tx(() => {
      const row = this.db.get<Record<string, unknown>>('SELECT * FROM pv_orders WHERE venue = ? AND client_ref = ?', this.name, clientRef)
      if (!row || !OPEN_ORDER.has(String(row.state))) return false
      const meta = parse<Record<string, unknown>>(row.meta_json, {})
      const due = meta.expiresAt
      if (typeof due !== 'number' || due > at) return false
      const note = big(row.filled_qty) > 0n
        ? `Expired: its time (${whenIst(due)}) came before all of it had filled; what had filled stays.`
        : `Expired: its time (${whenIst(due)}) came and nothing had filled.`
      return this.db.run(`UPDATE pv_orders SET state = 'expired', reject_reason = ?, updated_at = ?, meta_json = ? WHERE id = ? AND state IN ('new', 'accepted')`,
        note, this.clock.now(), j({ ...meta, expiredAt: due }), String(row.id)).changes > 0
    })
  }
  /** Expire every open order of this venue whose time has come (the tick, and the first tick after a restart). */
  expireDue(): number {
    const now = this.clock.now()
    const due = this.db.all<{ client_ref: string; user_id: string }>(`SELECT client_ref, user_id FROM pv_orders WHERE venue = ? AND state IN ('new', 'accepted') AND CAST(json_extract(meta_json, '$.expiresAt') AS BIGINT) <= ?`, this.name, now)
    let n = 0
    for (const d of due) if (withHome(this.db, d.user_id, () => this.expire(d.client_ref, now))) n++ // D-265: in the order's own household
    return n
  }
  /**
   * Mark the money of this venue's own fills as due once its time has come. Only this venue's: each desk has its own settlement day and
   * hour, so one desk's pass must never mark another's cash as done before it moves (found by the China and Hong Kong lane, R15).
   */
  protected markCashDue(now: number): void {
    this.db.run(`UPDATE pv_fills SET cash_done = 1 WHERE cash_done = 0 AND cash_at IS NOT NULL AND cash_at <= ? AND order_id IN (SELECT id FROM pv_orders WHERE venue = ?)`, now, this.name)
  }
  protected snapshot(instrumentId: string, kind: string, body: unknown): string {
    const id = newId('snap', this.clock.now())
    this.db.run('INSERT INTO snapshots (id, ts, instrument_id, kind, body_json) VALUES (?, ?, ?, ?, ?)', id, this.clock.now(), instrumentId, kind, j(body))
    return id
  }
}

// ---------------------------------------------------------------------------------------------- crypto spot

export interface MatchPiece { price: string; qty: bigint; amount: bigint }
export interface MatchResult { pieces: MatchPiece[]; filledQty: bigint; filledAmount: bigint; complete: boolean; stoppedBy: 'done' | 'price_limit' | 'depth' | 'no_liquidity' }

/**
 * Walk one side of a real order book. Buys take asks from the lowest price up, sells take bids from the highest
 * down, never beyond `bound` (the limit price or the slippage cap). Quantities respect the venue's step size.
 * `used` is depth this venue's own recent paper fills already took at a price, so the same displayed size is not sold twice.
 */
/**
 * The smallest rupee amount, in paise, that a market purchase must carry to be filled at all at `price`: the venue
 * fills whole steps of quantity and rejects a fill worth less than its minimum, and its fee comes out of the amount.
 * At ₹65,00,000 a bitcoin with steps of 0.00001, one step is ₹65: ₹100 buys one step, which is under a ₹100 minimum.
 */
export function smallestMarketBuy(r: { step: bigint; minNotional: bigint; feeRate: string }, inst: Instrument, price: string): bigint {
  const stepValue = notional(r.step, inst.baseScale, parsePrice(price), inst.quoteScale, 'up')
  if (stepValue <= 0n) return r.minNotional
  const steps = (r.minNotional + stepValue - 1n) / stepValue
  return mulDiv(steps * stepValue, pow10(12) + parseDec(r.feeRate, 12), pow10(12), 'up')
}

export function matchBook(side: Side, levels: { price: string; qty: string }[], want: { qty?: bigint; amount?: bigint }, bound: bigint | null, baseScale: number, quoteScale: number, step: bigint, used: (price: string) => bigint = () => 0n): MatchResult {
  const pieces: MatchPiece[] = []
  let needQty = want.qty ?? null
  let needAmount = want.amount ?? null
  let filledQty = 0n, filledAmount = 0n
  let stoppedBy: MatchResult['stoppedBy'] = levels.length ? 'depth' : 'no_liquidity'
  for (const lv of levels) {
    const price = parsePrice(lv.price)
    if (price <= 0n) continue
    if (bound !== null && (side === 'buy' ? price > bound : price < bound)) { stoppedBy = 'price_limit'; break }
    let avail = parseDec(lv.qty, baseScale, 'down') - used(lv.price)
    if (avail <= 0n) continue
    let q: bigint
    if (needQty !== null) q = avail < needQty ? avail : needQty
    else { const affordable = quantityFor(needAmount!, quoteScale, price, baseScale, 'down'); q = avail < affordable ? avail : affordable }
    q = floorToStep(q, step)
    if (q <= 0n) { if (needQty !== null ? needQty < step : true) { stoppedBy = 'done'; break } continue }
    const amount = notional(q, baseScale, price, quoteScale, side === 'buy' ? 'up' : 'down')
    if (needAmount !== null && amount > needAmount) { stoppedBy = 'done'; break }
    pieces.push({ price: lv.price, qty: q, amount })
    filledQty += q; filledAmount += amount
    avail -= q
    if (needQty !== null) { needQty -= q; if (needQty < step) { stoppedBy = 'done'; break } }
    else { needAmount! -= amount; if (quantityFor(needAmount!, quoteScale, price, baseScale, 'down') < step) { stoppedBy = 'done'; break } }
  }
  const complete = stoppedBy === 'done'
  return { pieces, filledQty, filledAmount, complete, stoppedBy: pieces.length === 0 && stoppedBy === 'depth' ? 'no_liquidity' : stoppedBy }
}

/**
 * A purchase by amount is an all-in budget: its consideration and the fee on each piece must fit inside it. The book is
 * matched for the consideration (the budget less the fee rate, rounded down), but each piece's fee is rounded up on its
 * own, so several pieces could come to a paisa or more over the budget: in R13's test, ₹128.67 bought two pieces whose
 * consideration and fees came to ₹128.68, past a per-run limit of ₹128.67 the order was checked against. Steps are taken
 * off the last piece until consideration and fees fit. Without a budget (a purchase or sale by quantity) it is unchanged.
 */
export function fitBudget(m: MatchResult, budget: bigint | null, feeRate: string, step: bigint, baseScale: number, quoteScale: number): MatchResult {
  if (budget === null) return m
  const fee = (a: bigint): bigint => fraction(a, feeRate, 'up')
  const pieces = [...m.pieces]
  let total = pieces.reduce((s, p) => s + p.amount + fee(p.amount), 0n)
  if (total <= budget) return m
  while (total > budget && pieces.length) {
    const last = pieces[pieces.length - 1]!
    total -= last.amount + fee(last.amount)
    const qty = last.qty - step
    if (qty <= 0n) { pieces.pop(); continue }
    const amount = notional(qty, baseScale, parsePrice(last.price), quoteScale, 'up')
    pieces[pieces.length - 1] = { ...last, qty, amount }
    total += amount + fee(amount)
  }
  return { ...m, pieces, filledQty: pieces.reduce((s, p) => s + p.qty, 0n), filledAmount: pieces.reduce((s, p) => s + p.amount, 0n) }
}

/** What a waiting order says, where a person reads it (the action's venueNote), when the only book on offer is a denied provider's (RISK-046; the review's Low item): plain words, no provider's name. */
export const WAITING_FOR_A_BOOK_IT_MAY_USE = 'Waiting for an order book this installation may use: the one on offer is from a source it may not use, so nothing is filled at it.'
export class PaperCryptoVenue extends OrderVenue {
  name = 'paper-crypto'
  private readonly market: Market
  private readonly fetchBook: (market: Market, inst: Instrument) => Promise<Book>
  /** Depth this venue's own paper fills took recently: "instrument|side|price" -> { qty, ts }. */
  private readonly consumed = new Map<string, { qty: bigint; ts: number }>()
  consumedMemoryMs = 60_000
  /** A market order that cannot get a fresh book within this time is rejected rather than filled on an old one. */
  giveUpMs = 30_000

  constructor(db: Db, market: Market, clock: Clock, fetchBook: (market: Market, inst: Instrument) => Promise<Book> = fetchCoindcxBook) {
    super(db, clock)
    this.market = market
    // RISK-046, in depth: whatever fetcher this desk was given, the book of a provider this installation may not use is not a book it has (the question market.setBook
    // asks). No preview is priced on it and no order fills at it or stores it: the order waits for a book it may use, and a market order is then refused in words (work).
    // R15 (the mandate: a preview and the gate agree on the same state): the book this desk gives is the book on record in this process, so what
    // prices the sheet and what the floor's figure walks (valuation.ts buyAtRisk, through decide) are one book. The API process holds no book of its
    // own in presentation mode (the generated book was returned, never kept): the sheet then judged a buy larger than the book as filling whole, and
    // the engine refused the same order on the same state. A live book was kept already (market.ts fetchCoindcxBook); a denied one never is.
    this.fetchBook = async (m, i) => { const b = await fetchBook(m, i); if (!m.allows(b.provider)) throw new DeniedProvider(`this installation may not use ${b.provider}'s order book`); m.setBook(b); return b }
  }

  /** The order book this venue would fill against now, from the same source its fills use. A preview must not look at a different book. */
  book(inst: Instrument): Promise<Book> { return this.fetchBook(this.market, inst) }
  rules(inst: Instrument): { step: bigint; minNotional: bigint; maxMarketQty: bigint | null; feeRate: string; tdsRate: string } {
    return {
      step: parseDec(inst.meta.qtyStep ?? '0.00001', inst.baseScale, 'up'),
      minNotional: parseDec(inst.meta.minNotional ?? '100', inst.quoteScale, 'up'),
      maxMarketQty: inst.meta.maxMarketQty ? parseDec(inst.meta.maxMarketQty, inst.baseScale, 'down') : null,
      feeRate: termValue(this.db, 'fee.paper-crypto.taker', 'rate', '0.005'),
      tdsRate: termValue(this.db, 'tax.vda.tds', 'rate', '0.01'),
    }
  }

  /** Accept or reject an order. Idempotent: the same client reference returns the order already on the book. */
  submit(req: OrderRequest): VenueOrder {
    assertDoorOpen(this.db, 'buy') // R17 (R4-3): a store whose mode refuses outside value takes no order and no payment: refused before a row is written
    const have = this.existing(req)
    if (have) return have
    const inst = instrument(this.db, req.instrumentId)
    const reject = (why: string) => this.insert(req, 'rejected', why, {})
    if (!inst || inst.venue !== this.name || !inst.tradable) return reject('This venue does not trade that instrument.')
    if (!['market', 'limit', 'stop'].includes(req.type)) return reject('Unsupported order type.')
    const r = this.rules(inst)
    if (req.side === 'sell' && req.sellAll) {
      const all = floorToStep(venueHolding(this.db, req.userId, inst.id) - venueOpenSells(this.db, req.userId, inst.id), r.step)
      if (all <= 0n) return reject('Nothing held at this venue to sell.')
      req = { ...req, qty: all }
    }
    const byQty = req.qty !== undefined, byAmount = req.amount !== undefined
    if (byQty === byAmount) return reject('State either a quantity or an amount, not both.')
    if (req.side === 'sell' && !byQty) return reject('A sale must state a quantity.')
    if (byQty && (req.qty! <= 0n || req.qty! % r.step !== 0n)) return reject(`Quantity must be a positive multiple of ${inst.meta.qtyStep ?? 'the step size'}.`)
    if (byAmount && req.amount! < r.minNotional) return reject(`Below the venue minimum of ₹${inst.meta.minNotional ?? '100'}.`)
    if (req.type === 'limit' && !req.limitPrice) return reject('A limit order needs a limit price.')
    if (req.expiresAt !== undefined && req.type !== 'limit') return reject('Only a resting order can have a time it stands until.')
    if (req.expiresAt !== undefined && req.expiresAt <= this.clock.now()) return reject('The time you chose for it to stand until had already passed when it was placed.')
    if (req.type === 'stop' && (!req.stopPrice || req.side !== 'sell')) return reject('Only sell-stop orders are supported, and they need a stop price.')
    if (req.type === 'market' && byQty && r.maxMarketQty !== null && req.qty! > r.maxMarketQty) return reject(`Above the venue's market-order limit of ${inst.meta.maxMarketQty} ${inst.base_asset}.`)
    if (req.side === 'sell') {
      const free = venueHolding(this.db, req.userId, inst.id) - venueOpenSells(this.db, req.userId, inst.id)
      if (req.qty! > free) return reject('The venue does not hold enough to sell that quantity.')
    }
    return this.insert(req, req.type === 'market' ? 'new' : 'accepted', null, { tif: req.type === 'market' ? 'IOC' : req.expiresAt !== undefined ? 'GTD' : 'GTC', ...(req.expiresAt !== undefined ? { expiresAt: req.expiresAt } : {}) }, req.qty ?? null)
  }

  /**
   * What this desk fills of an order against `book` now: inside its price bound, inside the all-in budget of a purchase by amount (its
   * consideration and the fee on each piece), less the depth this desk's own recent fills took, with the fee, and the tax on a sale, as a
   * fill charges them: on each piece, rounded up. One computation, for the fill (work) and for the sheet's estimate (owner.ts buildOrder),
   * so on the same book the sheet's figures are the fill's to the paisa (R15, the mandate: a preview and the gate agree on the same state).
   */
  fillOf(inst: Instrument, book: Book, o: { side: Side; bound: bigint | null; qty: bigint | null; budget: bigint | null }, now: number): { m: MatchResult; fees: bigint; taxes: bigint } {
    const r = this.rules(inst)
    const forConsideration = o.budget !== null ? mulDiv(o.budget, pow10(12), pow10(12) + parseDec(r.feeRate, 12), 'down') : null
    const want = o.qty !== null ? { qty: o.qty } : { amount: forConsideration! }
    const m = fitBudget(matchBook(o.side, o.side === 'buy' ? book.asks : book.bids, want, o.bound, inst.baseScale, inst.quoteScale, r.step, this.used(inst.id, o.side, now)), o.budget, r.feeRate, r.step, inst.baseScale, inst.quoteScale)
    const fees = m.pieces.reduce((t, p) => t + fraction(p.amount, r.feeRate, 'up'), 0n)
    const taxes = o.side === 'sell' ? m.pieces.reduce((t, p) => t + fraction(p.amount, r.tdsRate, 'up'), 0n) : 0n
    return { m, fees, taxes }
  }

  private used(instId: string, side: Side, now: number): (price: string) => bigint {
    return (price) => {
      const k = `${instId}|${side}|${price}`
      const c = this.consumed.get(k)
      if (!c) return 0n
      if (now - c.ts > this.consumedMemoryMs) { this.consumed.delete(k); return 0n }
      return c.qty
    }
  }

  /** Advance open orders against current real market data. */
  async tick(): Promise<void> {
    // first, whatever has run out of time, so nothing that is past its time is worked against the book (also the catch-up after a restart)
    this.expireDue()
    const open = this.db.all<Record<string, unknown>>(`SELECT * FROM pv_orders WHERE venue = ? AND state IN ('new', 'accepted') ORDER BY created_at`, this.name)
    for (const row of open) {
      const o = loadOrder(this.db, row)
      await withHome(this.db, o.userId, async () => { try { await this.work(o) } catch (e) { this.note(o, `Not evaluated: ${e instanceof Error ? e.message : String(e)}`) } }) // D-265
    }
  }

  private note(o: VenueOrder, text: string): void {
    const meta = { ...o.meta, lastNote: text, lastNoteAt: this.clock.now() }
    this.db.run('UPDATE pv_orders SET meta_json = ? WHERE id = ?', j(meta), o.id)
  }

  private async work(o: VenueOrder): Promise<void> {
    const inst = instrument(this.db, o.instrumentId)!
    const now = this.clock.now()
    const maxAge = inst.meta.execMaxAgeMs ?? 15_000
    if (typeof o.meta.expiresAt === 'number' && now >= o.meta.expiresAt) { this.expire(o.clientRef, now); return }

    if (o.type === 'stop') {
      const bid = this.market.get(inst.id, 'bid')
      if (!bid || now - bid.recvTs > maxAge) { this.note(o, 'Price data is stale; the stop is not being evaluated.'); return }
      if (parsePrice(bid.price) > parsePrice(o.stopPrice!)) { if (o.meta.lastNote) this.note(o, ''); return }
      // Triggered: from here it behaves as a market sale and needs a fresh book.
    }

    let book: Book
    try {
      const cached = this.market.book(inst.id)
      book = cached && now - cached.recvTs <= 1500 ? cached : await this.fetchBook(this.market, inst)
    } catch (e) {
      if (o.type === 'market' && now - o.createdAt > this.giveUpMs) this.setState(o.id, 'rejected', 'No fresh order book could be obtained; the order was not filled on stale prices.')
      else this.note(o, e instanceof DeniedProvider ? WAITING_FOR_A_BOOK_IT_MAY_USE : `Waiting for a fresh order book (${e instanceof Error ? e.message : 'unavailable'}).`)
      return
    }
    const bookAge = this.clock.now() - book.recvTs
    if (bookAge > maxAge) { this.note(o, 'The order book is stale; not executing.'); return }

    const r = this.rules(inst)
    const levels = o.side === 'buy' ? book.asks : book.bids
    const best = levels[0] ? parsePrice(levels[0].price) : 0n
    if (best <= 0n) { this.note(o, 'The book has no price on that side.'); return }
    const slip = BigInt(o.maxSlippageBps ?? 100)
    let bound: bigint | null
    if (o.type === 'limit') bound = parsePrice(o.limitPrice!)
    else bound = o.side === 'buy' ? best + mulDiv(best, slip, 10_000n, 'down') : best - mulDiv(best, slip, 10_000n, 'down')

    const remainingQty = o.qty !== null ? o.qty - o.filledQty : null
    // A buy by amount is an all-in budget: consideration plus the fee must fit inside it.
    const budget = o.amount !== null ? o.amount - o.filledAmount - o.fees : null
    const { m } = this.fillOf(inst, book, { side: o.side, bound, qty: remainingQty, budget }, now)

    if (m.pieces.length === 0) {
      if (o.type === 'market' || o.type === 'stop') this.setState(o.id, o.filledQty > 0n ? 'partially_filled' : 'rejected', m.stoppedBy === 'price_limit' ? 'No size was available inside the slippage limit.' : 'No size was available in the book.')
      return
    }
    if (o.filledQty === 0n && m.filledAmount < r.minNotional && (o.type !== 'limit')) { this.setState(o.id, 'rejected', `The fill would be below the venue minimum of ₹${inst.meta.minNotional ?? '100'}.`); return }

    // D-236 (b), R15-FA-26: a crypto buy's fill is decided again by the engine with its own figures, as on every other desk: what it pays,
    // its fee on each piece, and the units at the best bid. A market order the engine stops ends here with the reason (its money is then
    // released by the engine); a limit order keeps resting with it.
    if (fillGate) {
      const fees = m.pieces.reduce((t, p) => t + fraction(p.amount, r.feeRate, 'up'), 0n)
      const bestBid = book.bids[0] ? parsePrice(book.bids[0].price) : 0n
      const valueAtBid = notional(m.filledQty, inst.baseScale, bestBid, inst.quoteScale, 'down')
      const restAfter = o.type === 'limit' && !m.complete && budget !== null ? budget - m.filledAmount - fees : 0n
      const why = withHome(this.db, o.userId, () => fillGate!(this.db, this.market, o, now, { gross: m.filledAmount, charges: fees, valueAtBid, restAfter: restAfter > 0n ? restAfter : 0n }))
      if (why && typeof why === 'object') { this.setState(o.id, o.filledQty > 0n ? 'partially_filled' : 'cancelled', why.withdraw); return }
      if (why) { if (o.type === 'limit') this.note(o, why); else this.setState(o.id, o.filledQty > 0n ? 'partially_filled' : 'rejected', why); return }
    }
    const execTs = this.clock.now()
    this.db.tx(() => {
      // The order was read before the book was fetched: read it again under the write lock. If it was ended meanwhile (an expiry,
      // a cancel, in this process or another), or its time has come, nothing is filled: the expiry and a fill never both apply.
      const cur = this.db.get<{ state: string }>('SELECT state FROM pv_orders WHERE id = ?', o.id)
      if (!cur || !OPEN_ORDER.has(cur.state)) return
      if (typeof o.meta.expiresAt === 'number' && execTs >= o.meta.expiresAt) { this.expire(o.clientRef, execTs); return }
      const snapshotId = this.snapshot(inst.id, 'book', {
        provider: book.provider, sourceTs: book.sourceTs, recvTs: book.recvTs, ageMsAtExecution: execTs - book.recvTs,
        bids: book.bids.slice(0, 10), asks: book.asks.slice(0, 10), bound: bound === null ? null : (Number(bound) / 10 ** PRICE_SCALE).toString(), side: o.side,
      })
      for (const p of m.pieces) {
        const fee = fraction(p.amount, r.feeRate, 'up')
        const tax = o.side === 'sell' ? fraction(p.amount, r.tdsRate, 'up') : 0n
        this.addFill(o, { ts: execTs, effectiveDate: null, qty: p.qty, price: p.price, amount: p.amount, fee, tax, cashAt: null, snapshotId, note: 'Paper fill against the real order book; not executed by an exchange.' })
        const k = `${inst.id}|${o.side}|${p.price}`
        const c = this.consumed.get(k)
        this.consumed.set(k, { qty: (c && execTs - c.ts <= this.consumedMemoryMs ? c.qty : 0n) + p.qty, ts: execTs })
      }
      const done = m.complete
      if (o.type === 'limit') this.setState(o.id, done ? 'filled' : 'accepted')
      else this.setState(o.id, done ? 'filled' : 'partially_filled', done ? null : (m.stoppedBy === 'price_limit' ? 'Filled what was available inside the slippage limit; the rest was cancelled.' : 'Filled what the book offered; the rest was cancelled.'))
    })
  }
}

// ---------------------------------------------------------------------------------------------- mutual funds

/**
 * The earliest NAV date by scheme rule, for money (a purchase) or a request (a redemption) that reaches the fund house at
 * `now`. Weekends handled; holidays resolve when NAVs publish. SEBI's rule allots a purchase at the NAV of the day its
 * money is realised; fundEntitlement applies the paper pay-in to a purchase made now.
 */
export function navEntitlement(inst: Instrument, side: Side, now: number): { minNavDate: string; beforeCutoff: boolean; cutoff: string; rule: string } {
  const t = ist(now)
  const isBusiness = t.weekday >= 1 && t.weekday <= 5
  const liquid = inst.meta.navRule === 'liquid-previous-day'
  // Liquid and overnight purchases cut off at 13:30; all redemptions and other purchases at 15:00.
  const cutoff = liquid && side === 'buy' ? (inst.meta.cutoff ?? '13:30') : '15:00'
  const [ch, cm] = cutoff.split(':').map(Number)
  const beforeCutoff = isBusiness && t.minutes < (ch ?? 15) * 60 + (cm ?? 0)
  const nextBusinessAfter = (date: string): string => { let d = addDays(date, 1); for (;;) { const w = new Date(`${d}T00:00:00Z`).getUTCDay(); if (w !== 0 && w !== 6) return d; d = addDays(d, 1) } }
  const applicableBusinessDay = beforeCutoff ? t.date : nextBusinessAfter(t.date)
  if (liquid) {
    if (side === 'buy') return { minNavDate: addDays(applicableBusinessDay, -1), beforeCutoff, cutoff, rule: 'Liquid and overnight purchase: the NAV of the day before the business day on which the fund house receives the money before the cut-off.' }
    return { minNavDate: addDays(nextBusinessAfter(applicableBusinessDay), -1), beforeCutoff, cutoff, rule: 'Liquid and overnight redemption: the NAV of the day before the next business day.' }
  }
  return side === 'buy'
    ? { minNavDate: applicableBusinessDay, beforeCutoff, cutoff, rule: 'The NAV of the business day on which the fund house receives the money before the cut-off; otherwise the next business day\'s.' }
    : { minNavDate: applicableBusinessDay, beforeCutoff, cutoff, rule: 'The NAV of the business day on which the registrar receives the request before the cut-off; otherwise the next business day\'s.' }
}

/**
 * On paper, a purchase's money reaches the fund house this long after the order reaches the registrar: the paper
 * rail's time for an instant transfer (UPI, IMPS; PaperRail below). The day it arrives, against the cut-off, sets the
 * NAV day, as SEBI's rule does with the day the money is realised.
 */
export const FUND_PAY_IN_MS = 2000

/** The NAV day for an order placed at `now`: a purchase by when its money will reach the fund house, a redemption by now. */
export const fundEntitlement = (inst: Instrument, side: Side, now: number): ReturnType<typeof navEntitlement> => navEntitlement(inst, side, side === 'buy' ? now + FUND_PAY_IN_MS : now)

/**
 * The NAV the fund desk allots or redeems an order at: the first published for its NAV day or a later one, up to `today` (India),
 * from a source this deployment may use; undefined while none is. The desk's tick reads it; R17 I-GROW's example asks it too, so
 * the example buys a fund only when its units are allotted at the desk's next pass (one copy of the rule).
 */
export function allotmentNav(db: Db, instrumentId: string, minNavDate: string, today: string): { value_date: string; value: string; recv_ts: number; source: string } | undefined {
  return db.get<{ value_date: string; value: string; recv_ts: number; source: string }>(
    'SELECT value_date, value, recv_ts, source FROM daily_values WHERE instrument_id = ? AND ' + allowedSql('source') + ' AND value_date >= ? AND value_date <= ? ORDER BY value_date LIMIT 1', instrumentId, minNavDate, today)
}

/**
 * R17 K-EXAMPLE: the close recorded for an instrument on one day, from a source this deployment may use; undefined when none is. The example's
 * months buy their shares at it (example-months.ts), read here with the fund desk's own NAV query so that the price tables keep one reader per use.
 */
export function recordedClose(db: Db, instrumentId: string, date: string): string | undefined {
  return db.get<{ value: string }>('SELECT value FROM daily_values WHERE instrument_id = ? AND value_date = ? AND ' + allowedSql('source'), instrumentId, date)?.value
}

/** The instant cash is paid for a redemption: a number of weekdays after the NAV date, at 10:00 IST. */
export function payoutInstant(navDate: string, businessDays: number): number {
  let d = navDate
  let left = businessDays
  while (left > 0) { d = addDays(d, 1); const w = new Date(`${d}T00:00:00Z`).getUTCDay(); if (w !== 0 && w !== 6) left-- }
  return istInstant(d, '10:00')
}

export class PaperFundVenue extends OrderVenue {
  name = 'paper-mf'

  submit(req: OrderRequest): VenueOrder {
    assertDoorOpen(this.db, 'buy') // R17 (R4-3): a store whose mode refuses outside value takes no order and no payment: refused before a row is written
    const have = this.existing(req)
    if (have) return have
    const inst = instrument(this.db, req.instrumentId)
    const reject = (why: string) => this.insert(req, 'rejected', why, {})
    if (!inst || inst.venue !== this.name || !inst.tradable) return reject('This venue does not handle that scheme.')
    if (req.type !== 'nav') return reject('Fund orders execute at NAV only.')
    let qty = req.qty ?? null
    if (req.side === 'buy') {
      if (req.amount === undefined || req.qty !== undefined) return reject(`A purchase states an amount in ${inst.quote_asset === 'INR' ? 'rupees' : 'US dollars'}.`)
      if (req.amount < parseDec(inst.meta.minAmount ?? '100', 2, 'up')) return reject(`Below the scheme minimum of ₹${inst.meta.minAmount ?? '100'}.`)
    } else {
      const free = venueHolding(this.db, req.userId, inst.id) - venueOpenSells(this.db, req.userId, inst.id)
      if (req.sellAll) qty = free
      if (qty === null || qty <= 0n) return reject('A redemption states a number of units.')
      if (qty > free) return reject('The registrar does not hold that many units.')
    }
    const now = this.clock.now()
    const ent = fundEntitlement(inst, req.side, now)
    // a purchase is with the registrar now; its money arrives at fundsDueAt (FUND_PAY_IN_MS), which its NAV day follows
    return this.insert(req, 'accepted', null, { ...ent, placedIst: `${ist(now).date} ${ist(now).hm}`, ...(req.side === 'buy' ? { fundsDueAt: now + FUND_PAY_IN_MS } : {}) }, qty, now)
  }

  /**
   * Record the money that has reached the fund house, allot units for orders whose NAV has been published, and release
   * redemption payouts that have fallen due. Money is recorded at the time it arrived (its pay-in), however late this
   * runs; its NAV day is worked out from that time again, so a pay-in that ever arrived late would take a later NAV.
   */
  async tick(): Promise<void> {
    const now = this.clock.now()
    for (const row of this.db.all<Record<string, unknown>>(`SELECT * FROM pv_orders WHERE venue = ? AND side = 'buy' AND state = 'accepted' ORDER BY created_at`, this.name)) {
      const o = loadOrder(this.db, row)
      const due = typeof o.meta.fundsDueAt === 'number' ? o.meta.fundsDueAt : o.createdAt
      if (due > now) continue
      const inst = instrument(this.db, o.instrumentId)!
      const ent = navEntitlement(inst, 'buy', due)
      const meta = ent.minNavDate > String(o.meta.minNavDate ?? '') ? { ...o.meta, ...ent } : o.meta
      this.db.run(`UPDATE pv_orders SET state = 'funded', funds_at = ?, updated_at = ?, meta_json = ? WHERE id = ? AND state = 'accepted'`, due, now, j(meta), o.id)
    }
    const open = this.db.all<Record<string, unknown>>(`SELECT * FROM pv_orders WHERE venue = ? AND ((side = 'buy' AND state = 'funded') OR (side = 'sell' AND state = 'accepted')) ORDER BY created_at`, this.name)
    // A NAV is a price at the close of its own day: units are allotted or redeemed at it on that day or later, never
    // before. A NAV on record for a day that has not come (a faulty feed, or a test control that published early) waits
    // for its day; until 24 Nov 2026 it was used at once ("NAV for Wed 25 Nov; allotted Tue 24 Nov", R13 section 4).
    const today = ist(now).date
    for (const row of open) {
      const o = loadOrder(this.db, row)
      const inst = instrument(this.db, o.instrumentId)!
      const minDate = String(o.meta.minNavDate ?? '')
      const nav = allotmentNav(this.db, inst.id, minDate, today)
      if (!nav) continue
      const price = parsePrice(nav.value)
      const snapshotId = this.snapshot(inst.id, 'nav', { navDate: nav.value_date, nav: nav.value, source: nav.source, receivedAt: nav.recv_ts, entitledFrom: minDate, rule: o.meta.rule })
      withHome(this.db, o.userId, () => this.db.tx(() => { // D-265: in the order's own household
        if (o.side === 'buy') {
          // Stamp duty is charged on the amount invested net of the duty itself: the one figure the manual sheet shows (valuation.ts fundStamp)
          const stamp = fundStamp(this.db, o.amount!, 'half')
          const net = o.amount! - stamp
          const units = quantityFor(net, inst.quoteScale, price, inst.baseScale, 'down')
          if (units <= 0n) { this.setState(o.id, 'rejected', 'The amount buys less than one thousandth of a unit.'); return }
          this.addFill(o, { ts: now, effectiveDate: nav.value_date, qty: units, price: nav.value, amount: net, fee: 0n, tax: stamp, cashAt: null, snapshotId, note: 'Paper allotment at the published NAV; not processed by the fund house.' })
        } else {
          const gross = notional(o.qty!, inst.baseScale, price, inst.quoteScale, 'down')
          const load = this.exitLoad(o, inst, nav.value_date, gross)
          const due = payoutInstant(nav.value_date, inst.meta.payoutDays ?? 2)
          this.addFill(o, { ts: now, effectiveDate: nav.value_date, qty: o.qty!, price: nav.value, amount: gross, fee: load, tax: 0n, cashAt: Math.max(due, now), snapshotId, note: 'Paper redemption at the published NAV; not processed by the fund house.' })
        }
        this.setState(o.id, 'filled')
      }))
    }
    this.markCashDue(now)
  }

  /** Exit load on a redemption, applied first-in-first-out to this customer's earlier allotments at the venue. */
  private exitLoad(o: VenueOrder, inst: Instrument, navDate: string, gross: bigint): bigint {
    const t = term(this.db, inst.meta.exitLoad ?? 'mf.exitload.none')
    const byDay = Array.isArray(t?.value.byDay) ? (t!.value.byDay as string[]) : null
    if (!byDay) return fraction(gross, typeof t?.value.rate === 'string' ? t.value.rate : '0', 'up')
    const buys = this.db.all<{ qty: number; effective_date: string | null }>(`SELECT qty, effective_date FROM pv_fills WHERE user_id = ? AND instrument_id = ? AND side = 'buy' ORDER BY ts, id`, o.userId, inst.id)
    let sold = fromAmountText(this.db.get<{ s: string }>(`SELECT amount_sum(qty) s FROM pv_fills WHERE user_id = ? AND instrument_id = ? AND side = 'sell'`, o.userId, inst.id)?.s, `the sold ${inst.id}`)
    let left = o.qty!
    let load = 0n
    for (const b of buys) {
      let lot = big(b.qty)
      if (sold >= lot) { sold -= lot; continue }
      lot -= sold; sold = 0n
      const take = lot < left ? lot : left
      const days = b.effective_date ? Math.round((Date.parse(`${navDate}T00:00:00Z`) - Date.parse(`${b.effective_date}T00:00:00Z`)) / 86_400_000) : 99
      const rate = days >= 0 && days < byDay.length ? byDay[days]! : '0'
      load += fraction(mulDiv(gross, take, o.qty!, 'down'), rate, 'up')
      left -= take
      if (left <= 0n) break
    }
    return load
  }
}

// ---------------------------------------------------------------------------------------------- securities desks

/**
 * The paper exchange (ETFs and shares) and the paper government-securities desk (a Treasury bill and a bond). Both fill a
 * market order, in whole lots, at the desk's one displayed price on the side taken (the ask to buy, the bid to sell),
 * only while the desk is open, and refuse it out of hours rather than hold it. Both also take limit orders (R15), which rest
 * until they fill, expire or are cancelled: every attempt to fill reads the price again and fills only on a usable price, with the
 * desk open, the instrument tradable and the limit met; a fill is at most IN_PART_FILL_PAISE of value, so a larger order fills in
 * parts, each with its own charges and its own settlement. They take no stop orders (a stop needs a trigger watched on every price,
 * and nothing here would hold a price that is held, stale or delayed to the same standard; see docs/ORDERS-R15.md). Costs and the
 * settlement date come from the terms table when a fill is made (securities.ts). A purchase takes its money as each part fills and
 * the units are the customer's at once; the money from a sale reaches the bank at the settlement date and hour. The prices are
 * synthetic (securities.ts). Nothing here was executed by an exchange, a broker, or the Reserve Bank.
 */
/**
 * D-236 (b), R15-L1: the engine's decision on one fill of a buy, asked by the securities desks before every fill (null: it may fill;
 * otherwise the reason it keeps resting). The engine registers it (execute.ts); the desk does not restate the rule. A desk run with no
 * engine (a venue's own unit test) has no gate and fills by its own rules alone.
 */
/** Null: it may fill. A string: it keeps resting with that reason (a market order ends with it). `withdraw`: the order ends now with the reason (D-225: its signature no longer counts). */
export type FillGate = (db: Db, market: Market, o: VenueOrder, now: number, fill: { gross: bigint; charges: bigint; valueAtBid: bigint; restAfter: bigint }) => string | { withdraw: string } | null
let fillGate: FillGate | null = null
export function setFillGate(g: FillGate | null): void { fillGate = g }

abstract class PaperSecuritiesDesk extends OrderVenue {
  protected readonly market: Market
  /** A market order that cannot get a fresh price within this time is rejected rather than filled on an old one. */
  giveUpMs = 30_000
  /** Whether this desk also takes limit orders, which rest until they fill, expire or are cancelled (all three securities desks do). */
  protected readonly takesLimit: boolean = true
  /** The most value one pass fills of a resting order, in paise at the displayed price (a test lowers or raises it). */
  partFillPaise: bigint = IN_PART_FILL_PAISE
  constructor(db: Db, market: Market, clock: Clock) { super(db, clock); this.market = market }
  /** The desk's own calendar day, and when the money from a sale made on it is final. India's for the Indian desks. */
  protected localDate(_inst: Instrument, now: number): string { return ist(now).date }
  protected cashInstant(_inst: Instrument, date: string, days: number): number { return settlementInstant(date, days, this.name === 'paper-gsec' ? 'gsec' : 'exchange') }

  rules(inst: Instrument): { step: bigint } { return { step: BigInt(inst.meta.qtyStep ?? '1') } }

  submit(req: OrderRequest): VenueOrder {
    assertDoorOpen(this.db, 'buy') // R17 (R4-3): a store whose mode refuses outside value takes no order and no payment: refused before a row is written
    const have = this.existing(req)
    if (have) return have
    const inst = instrument(this.db, req.instrumentId)
    const reject = (why: string) => this.insert(req, 'rejected', why, {})
    if (!inst || inst.venue !== this.name || !inst.tradable) return reject('This desk does not trade that instrument.')
    const now = this.clock.now()
    const resting = this.takesLimit && req.type === 'limit'
    if (req.type !== 'market' && !resting) return reject('This desk takes market and limit orders only. A market order fills at the price shown when it is placed, or is refused; a limit order rests until your price.')
    if (resting) {
      let limit = 0n
      try { limit = req.limitPrice ? parsePrice(req.limitPrice) : 0n } catch { limit = 0n }
      if (limit <= 0n || !/^\d+(\.\d{1,2})?$/.test(req.limitPrice ?? '')) return reject('A limit order needs a limit price above zero, to the paisa.')
      if (req.expiresAt !== undefined && req.expiresAt <= now) return reject('The time you chose for it to stand until had already passed when it was placed.')
    } else {
      if (req.expiresAt !== undefined) return reject('Only a resting order can have a time it stands until.')
      if (!sessionOf(inst, now).open) return reject(closedText(inst, now))
    }
    if (req.side === 'buy' && matured(inst, ist(now).date)) return reject('This bill has matured, so it can no longer be bought.')
    const { step } = this.rules(inst)
    let qty: bigint | null = null
    if (req.side === 'buy') {
      if (req.amount === undefined || req.qty !== undefined || req.amount <= 0n) return reject('A purchase states an amount in rupees.') // rupee-ok: the paper exchange's rupee-quoted instruments
    } else {
      const free = venueHolding(this.db, req.userId, inst.id) - venueOpenSells(this.db, req.userId, inst.id)
      qty = req.sellAll ? floorToStep(free, step) : req.qty ?? null
      if (qty === null || qty <= 0n) return reject('A sale states a quantity, and nothing is held to sell.')
      if (qty % step !== 0n) return reject(`A sale is in multiples of ${step} unit${step === 1n ? '' : 's'}.`)
      if (qty > free) return reject('The desk does not hold that many units for you.')
    }
    const local = inst.meta.zone ? zonedParts(now, inst.meta.zone) : ist(now)
    return this.insert(req, 'new', null, { tif: resting ? (req.expiresAt !== undefined ? 'GTD' : 'GTC') : 'IOC', ...(req.expiresAt !== undefined ? { expiresAt: req.expiresAt } : {}), hours: inst.meta.hours ?? null, placedIst: `${ist(now).date} ${ist(now).hm}`, placedLocal: `${local.date} ${local.hm}`, ...(inst.meta.zone ? { zone: inst.meta.zone } : {}) }, qty, now)
  }

  async tick(): Promise<void> {
    // a resting order whose time has come ends first (also the catch-up after a restart), so nothing past its time is worked
    if (this.takesLimit) this.expireDue()
    for (const row of this.db.all<Record<string, unknown>>(`SELECT * FROM pv_orders WHERE venue = ? AND state = 'new' ORDER BY created_at`, this.name)) {
      const o = loadOrder(this.db, row)
      withHome(this.db, o.userId, () => { try { this.work(o) } catch (e) { this.db.run('UPDATE pv_orders SET meta_json = ? WHERE id = ?', j({ ...o.meta, lastNote: `Not evaluated: ${e instanceof Error ? e.message : String(e)}`, lastNoteAt: this.clock.now() }), o.id) } }) // D-265: in the order's own household
    }
    this.markCashDue(this.clock.now())
  }

  /**
   * Why the instrument's price cannot be filled on now, or null. The desk's own rule (the US desk reads the price state the kernel reads,
   * us-prices.ts): both sides must have been published within the instrument's own freshness rule (execMaxAgeMs), not once a day, the book
   * must not be crossed, and the price must not be held for checking. The Indian desks are fed by the synthetic feed only.
   */
  protected priceUnusable(inst: Instrument, now: number): string | null {
    const no = (label: string, text: string): string => `The price is not usable for a fill now (${label}): ${text}`
    const bid = this.market.get(inst.id, 'bid'), ask = this.market.get(inst.id, 'ask')
    if (!bid || !ask) return no('Unavailable', 'no price has been received.')
    for (const t of [bid, ask]) {
      const f = freshness(t, inst, now)
      if (t.precision === 'day') return no('Delayed', 'it is published once a day, not as it trades.')
      if (!f.usableForExecution) return no('Stale', `it is ${Math.round(f.ageMs / 1000)} s old; at most ${Math.round((inst.meta.execMaxAgeMs ?? 15_000) / 1000)} s is used.`)
    }
    if (parsePrice(bid.price) <= 0n || parsePrice(ask.price) <= 0n) return no('Unavailable', 'a price is not above zero.')
    if (parsePrice(bid.price) > parsePrice(ask.price)) return no('Crossed', `buyers offer ${bid.price}, more than sellers ask, ${ask.price}.`)
    if (isHeldForChecking(this.market, inst.id)) return no('Held for checking', 'the price moved too far at once and is being checked.')
    return null
  }

  /** End an order that can fill no more: nothing filled is refused; what filled stays and the order is done in part. */
  private endOrder(o: VenueOrder, why: string): void { this.setState(o.id, o.filledQty > 0n ? 'partially_filled' : 'rejected', why) }

  private work(o: VenueOrder): void {
    const inst = instrument(this.db, o.instrumentId)!
    const now = this.clock.now()
    const today = this.localDate(inst, now)
    const resting = o.type === 'limit'
    const wait = (text: string): void => { if (o.meta.lastNote !== text) this.db.run('UPDATE pv_orders SET meta_json = ? WHERE id = ?', j({ ...o.meta, lastNote: text, lastNoteAt: now }), o.id) }
    if (resting && typeof o.meta.expiresAt === 'number' && now >= o.meta.expiresAt) { this.expire(o.clientRef, now); return }
    if (!inst.tradable) { if (resting) wait('This instrument cannot be traded now.'); else this.setState(o.id, 'rejected', 'This instrument cannot be traded now.'); return }
    if (!sessionOf(inst, now).open) { if (resting) wait(sessionOf(inst, now).holiday ? `The exchange is shut today for a trading holiday (${sessionOf(inst, now).holiday}). Waiting for it to open.` : 'Waiting for the exchange to open.'); else this.setState(o.id, 'rejected', closedText(inst, now)); return }
    if (o.side === 'buy' && matured(inst, today)) { this.endOrder(o, 'This bill has matured, so it can no longer be bought.'); return }
    const ask = this.market.get(inst.id, 'ask'), bid = this.market.get(inst.id, 'bid')
    const t = o.side === 'buy' ? ask : bid
    const maxAge = inst.meta.execMaxAgeMs ?? 15_000
    if (!t || !bid || !ask || tickAgeMs(t, now) > maxAge) {
      if (resting) wait('Waiting for a fresh price.')
      else if (now - o.createdAt > this.giveUpMs) this.setState(o.id, 'rejected', 'No fresh price could be obtained; the order was not filled on an old one.')
      else this.db.run('UPDATE pv_orders SET meta_json = ? WHERE id = ?', j({ ...o.meta, lastNote: 'Waiting for a fresh price.', lastNoteAt: now }), o.id)
      return
    }
    // A fill needs a price whose state is usable for filling at this moment, whatever it was when the order was decided (R15-FA-14): a held,
    // stale, unavailable or delayed price never fills. A resting order stays resting and says why; a market order is not filled.
    const unusable = this.priceUnusable(inst, now)
    if (unusable) {
      if (resting) wait(unusable)
      // a market order waits briefly, as for a stale price, and then is refused: nothing fills late
      else if (now - o.createdAt > this.giveUpMs) this.setState(o.id, 'rejected', `No usable price could be had, so the order was not filled. ${unusable}`)
      else this.db.run('UPDATE pv_orders SET meta_json = ? WHERE id = ?', j({ ...o.meta, lastNote: unusable, lastNoteAt: now }), o.id)
      return
    }
    const price = parsePrice(t.price)
    const limit = resting ? parsePrice(o.limitPrice!) : null
    if (limit !== null && (o.side === 'buy' ? price > limit : price < limit)) { wait(`Waiting for the price to reach your limit of ${o.limitPrice}.`); return }
    const { step } = this.rules(inst)
    // what this order may still use: a purchase's budget less every charge already taken; a sale's units not yet sold
    const left = o.side === 'buy' ? o.amount! - o.filledAmount - o.fees - o.taxes : o.qty! - o.filledQty
    // a resting order fills at most partFillPaise of value in one pass (and at least one lot), so a larger one fills in parts
    const partQty = resting ? floorToStep(quantityFor(this.partFillPaise, inst.quoteScale, price, inst.baseScale, 'down'), step) || step : null
    let qty: bigint, gross: bigint
    if (o.side === 'buy') {
      qty = floorToStep(quantityFor(left, inst.quoteScale, price, inst.baseScale, 'down'), step)
      if (partQty !== null && qty > partQty) qty = partQty
      gross = notional(qty, inst.baseScale, price, inst.quoteScale, 'up')
      // the amount is an all-in budget: the price and every cost must fit inside it, so steps come off until they do
      while (qty > 0n) { const c = securityCostsFor(this.db, inst, 'buy', o.filledAmount, gross, false); if (gross + c.fee + c.tax <= left) break; qty -= step; gross = notional(qty, inst.baseScale, price, inst.quoteScale, 'up') }
      if (qty <= 0n) {
        const why = `The amount${o.filledQty > 0n ? ' left' : ''} buys less than the smallest lot of ${step} unit${step === 1n ? '' : 's'} once its costs are taken from it.`
        if (resting) wait(why); else this.setState(o.id, 'rejected', why)
        return
      }
    } else {
      qty = partQty !== null && left > partQty ? partQty : left
      gross = notional(qty, inst.baseScale, price, inst.quoteScale, 'down')
    }
    if (o.side === 'sell' && venueHolding(this.db, o.userId, inst.id) < qty) { if (resting) wait('The desk does not hold that many units for you.'); else this.setState(o.id, 'rejected', 'The desk does not hold that many units for you.'); return }
    // charged on the order's cumulative value, less what its earlier fills paid; the depository charge once per security per day (securityCostsFor)
    const dpDue = o.side === 'sell' && !this.db.get(`SELECT 1 FROM pv_fills WHERE user_id = ? AND instrument_id = ? AND side = 'sell' AND effective_date = ? LIMIT 1`, o.userId, inst.id, today)
    const costs = securityCostsFor(this.db, inst, o.side, o.filledAmount, gross, dpDue)
    // D-236 (b), D-243 (b), D-225: every fill is decided again by the engine, now: a buy with this fill's own figures (what it pays, its
    // charges, and what the units are worth at the bid); a sale only for its signature (D-236 (c))
    if (fillGate) {
      // what will still be set aside after this fill: nothing for a market order (it ends with this fill and releases the rest), else
      // the budget left, unless one more lot no longer fits it at the limit price (the order then ends, as below)
      let restAfter = 0n
      if (resting && o.side === 'buy') { // a sale's `left` is units, not money; the gate reads a sale only for its signature
        const after = left - (gross + costs.fee + costs.tax)
        const lotGross = notional(step, inst.baseScale, limit!, inst.quoteScale, 'up'), lc = securityCostsFor(this.db, inst, 'buy', o.filledAmount + gross, lotGross, false)
        restAfter = after < lotGross + lc.fee + lc.tax ? 0n : after
      }
      const why = withHome(this.db, o.userId, () => fillGate!(this.db, this.market, o, now, { gross, charges: costs.fee + costs.tax, valueAtBid: notional(qty, inst.baseScale, parsePrice(bid.price), inst.quoteScale, 'down'), restAfter }))
      if (why && typeof why === 'object') { this.setState(o.id, o.filledQty > 0n ? 'partially_filled' : 'cancelled', why.withdraw); return }
      if (why) { if (resting) wait(why); else this.setState(o.id, 'rejected', why); return }
    }
    const snapshotId = this.snapshot(inst.id, 'quote', {
      provider: t.provider, sourceTs: t.sourceTs, recvTs: t.recvTs, ageMsAtExecution: now - t.recvTs, side: o.side, currency: inst.quote_asset,
      bids: [{ price: bid.price, qty: '' }], asks: [{ price: ask.price, qty: '' }], costs: costs.parts.map((p) => ({ label: p.label, paise: p.amount.toString(), kind: p.kind })),
    })
    const days = inst.meta.settlementDays ?? 1
    this.db.tx(() => {
      // The order was read before the fill: read it again under the write lock, as the crypto venue does. A cancel or an expiry
      // that landed meanwhile (here or in another process) stands, and nothing is filled.
      const cur = this.db.get<{ state: string; filled_qty: number }>('SELECT state, filled_qty FROM pv_orders WHERE id = ?', o.id)
      if (!cur || !OPEN_ORDER.has(cur.state) || big(cur.filled_qty) !== o.filledQty) return
      this.addFill(o, { ts: now, effectiveDate: today, qty, price: t.price, amount: gross, fee: costs.fee, tax: costs.tax, cashAt: o.side === 'sell' ? this.cashInstant(inst, today, days) : null, snapshotId,
        note: `Paper fill${resting ? ` ${o.fills.length + 1}` : ''} at the desk's displayed price (${t.provider}); not executed by an exchange or a broker. ${o.side === 'sell' ? `Money reaches the bank ${days} business day${days === 1 ? '' : 's'} later (T+${days}). ${this.name === US_VENUE ? 'US exchange holidays are skipped.' : settlementBasis(today, days, this.name === 'paper-gsec' ? 'gsec' : 'exchange').text}` : 'The money left at once; units are yours at once.'}` })
      // is anything left to fill? a sale: units; a purchase: whether one more lot fits the budget at the order's own limit price
      let done = true
      if (resting) {
        if (o.side === 'sell') done = left - qty <= 0n
        else {
          const lotGross = notional(step, inst.baseScale, limit!, inst.quoteScale, 'up'), lc = securityCostsFor(this.db, inst, 'buy', o.filledAmount + gross, lotGross, false)
          done = left - (gross + costs.fee + costs.tax) < lotGross + lc.fee + lc.tax
        }
      }
      if (done) this.setState(o.id, 'filled')
      else { const { lastNote: _a, lastNoteAt: _b, ...rest } = o.meta; this.db.run('UPDATE pv_orders SET meta_json = ? WHERE id = ?', j(rest), o.id) }
    })
  }
}
export class PaperExchangeVenue extends PaperSecuritiesDesk { name = 'paper-exchange' }
export class PaperDebtVenue extends PaperSecuritiesDesk { name = 'paper-gsec' }
/**
 * The paper US exchange (R14): the same desk, for US shares and ETFs quoted in US dollars. New York's hours and holiday list
 * (securities.ts sessionOf, us-equities.ts), T+1 settlement on US business days, a modelled commission, and limit orders that
 * rest until they fill, expire or are cancelled. Market orders fill at the displayed price while the exchange is open, or are
 * refused. The prices are synthetic unless the owner added an observed-price key (us-prices.ts); each fill's record says which.
 * Nothing here was executed by an exchange or a broker.
 */
export class PaperUsExchangeVenue extends PaperSecuritiesDesk {
  name = US_VENUE
  /** A US order fills whole or not at all (its sheet says so): no pass cap. */
  override partFillPaise = 10n ** 18n
  protected override localDate(_inst: Instrument, now: number): string { return zonedParts(now, US_ZONE).date }
  protected override priceUnusable(inst: Instrument, now: number): string | null { const ps = usPriceState(this.market, inst.id, now); return ps.usable ? null : `The price is not usable for a fill now (${ps.label}): ${ps.text}` }
  protected override cashInstant(_inst: Instrument, date: string, days: number): number { return usSettlementInstant(date, days) }
}

// ---------------------------------------------------------------------------------------------- payment rail

/** `transfer` is the one simulated bank transfer of a household whose home currency is not the rupee (R15): India's rails are facts about rupee payments. */
export type RailName = 'upi' | 'imps' | 'neft' | 'rtgs' | 'internal' | 'transfer'
export type PaymentState = 'pending' | 'settled' | 'failed' | 'reversed' | 'unknown'
export interface PaymentRequest { clientRef: string; userId: string; payeeHandle: string; amount: bigint; rail?: RailName }
export interface VenuePayment { id: string; clientRef: string; userId: string; rail: RailName; payeeHandle: string; amount: bigint; state: PaymentState; reason: string | null; reference: string | null; createdAt: number; updatedAt: number; resolveAt: number | null; meta: Record<string, unknown> }
export const TERMINAL_PAYMENT: ReadonlySet<PaymentState> = new Set(['settled', 'failed', 'reversed'])

export class PaperRail {
  name = 'paper-rail'
  private readonly db: Db
  private readonly clock: Clock
  constructor(db: Db, clock: Clock) { this.db = db; this.clock = clock }

  get(clientRef: string): VenuePayment | undefined {
    const r = this.db.get<Record<string, unknown>>('SELECT * FROM pv_payments WHERE client_ref = ?', clientRef)
    if (!r) return undefined
    return { id: String(r.id), clientRef: String(r.client_ref), userId: String(r.user_id), rail: r.rail as RailName, payeeHandle: String(r.payee_handle), amount: big(r.amount), state: r.state as PaymentState,
      reason: (r.reason as string | null) ?? null, reference: (r.reference as string | null) ?? null, createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), resolveAt: (r.resolve_at as number | null) ?? null, meta: parse<Record<string, unknown>>(r.meta_json, {}) }
  }

  /**
   * Which rail carries an amount, by the limits on record. India's rails and their limits (in rupees) are facts about rupee payments: `home` is the household's
   * home currency, and one that is not the rupee has the one simulated bank transfer, whatever rail was asked for. No rupee limit is ever compared with another
   * currency's minor units (R15: a dollar payment was routed, refused and named by rupee thresholds applied to cents). A rupee household is routed as it always was.
   */
  chooseRail(amount: bigint, handle: string, preferred?: RailName, home: string = 'INR'): { rail: RailName; error?: string } {
    if (handle.endsWith('@paperbank')) return { rail: 'internal' }
    if (!indiaRailsOpenTo(home)) return { rail: 'transfer' }
    const lim = (id: string, d: number): bigint => { const v = term(this.db, id)?.value.amount; return BigInt(typeof v === 'number' ? v : d) }
    const upi = lim('rail.upi.limit', 10_000_000), imps = lim('rail.imps.limit', 50_000_000), rtgsMin = lim('rail.rtgs.min', 20_000_000)
    if (preferred === 'upi' && amount > upi) return { rail: 'upi', error: 'Above the UPI limit for one payment.' }
    if (preferred === 'imps' && amount > imps) return { rail: 'imps', error: 'Above the IMPS limit for one payment.' }
    if (preferred === 'rtgs' && amount < rtgsMin) return { rail: 'rtgs', error: 'Below the RTGS minimum.' }
    if (preferred) return { rail: preferred }
    if (amount <= upi) return { rail: 'upi' }
    if (amount <= imps) return { rail: 'imps' }
    return { rail: 'rtgs' }
  }

  /**
   * By when the paper rail answers a payment sent at `sentAt` on `rail`, by its own rules: at once inside the bank; a NEFT
   * payment with its half-hourly batch; otherwise within two minutes, which is when its slowest test payee (timeout@paper)
   * answers that the payment failed. The interface states this bound on a pending payment (R12 task comparison, gap 11).
   */
  answerBy(rail: RailName, sentAt: number): number {
    if (rail === 'internal') return sentAt
    const two = sentAt + 120_000
    if (rail === 'neft') { const half = 30 * 60_000; return Math.max(two, Math.ceil((sentAt + 1) / half) * half + 60_000) }
    return two
  }

  /** Idempotent on the client reference: a retry with the same reference returns the payment already on the rail. */
  submit(req: PaymentRequest): VenuePayment {
    assertDoorOpen(this.db, 'payment-sent') // R17 (R4-3): a store whose mode refuses outside value takes no order and no payment: refused before a row is written
    const have = this.get(req.clientRef)
    if (have) return have
    const now = this.clock.now()
    const choice = this.chooseRail(req.amount, req.payeeHandle, req.rail, householdHome(this.db, req.userId))
    const local = req.payeeHandle.split('@')[0]?.toLowerCase() ?? ''
    const test = req.payeeHandle.toLowerCase().endsWith('@paper') ? local : ''
    let state: PaymentState = 'pending', reason: string | null = null, resolveAt: number | null = null
    const meta: Record<string, unknown> = {}
    if (req.amount <= 0n) { state = 'failed'; reason = 'The amount must be positive.' }
    else if (choice.error) { state = 'failed'; reason = choice.error }
    else if (test === 'decline') { state = 'failed'; reason = 'Declined by the payee bank (test payee decline@paper).' }
    else if (test === 'slow') { resolveAt = now + 90_000; meta.outcome = 'settled'; meta.test = 'slow@paper stays pending for 90 seconds' }
    else if (test === 'timeout') { state = 'unknown'; resolveAt = now + 120_000; meta.outcome = 'failed'; meta.test = 'timeout@paper returns no answer for 2 minutes, then fails' }
    else if (test === 'reverse') { resolveAt = now + 2000; meta.outcome = 'settled'; meta.thenReverseAfterMs = 60_000; meta.test = 'reverse@paper settles, then is reversed after a minute' }
    else if (choice.rail === 'neft') { const half = 30 * 60_000; resolveAt = Math.ceil((now + 1) / half) * half + 60_000; meta.outcome = 'settled'; meta.batch = 'next half-hourly batch' }
    else if (choice.rail === 'internal') { resolveAt = now; meta.outcome = 'settled' }
    else { resolveAt = now + 2000; meta.outcome = 'settled' }
    const reference = state === 'failed' ? null : `PAPER${String(now).slice(-9)}${Math.floor(Math.random() * 900 + 100)}`
    this.db.run(`INSERT INTO pv_payments (id, client_ref, user_id, rail, payee_handle, amount, state, reason, reference, created_at, updated_at, resolve_at, meta_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      newId('pvp', now), req.clientRef, req.userId, choice.rail, req.payeeHandle, toNum(req.amount), state, reason, reference, now, now, resolveAt, j(meta))
    return this.get(req.clientRef)!
  }

  async tick(): Promise<void> {
    const now = this.clock.now()
    const due = this.db.all<Record<string, unknown>>(`SELECT * FROM pv_payments WHERE state IN ('pending', 'unknown', 'settled') AND resolve_at IS NOT NULL AND resolve_at <= ?`, now)
    for (const r of due) {
      const meta = parse<Record<string, unknown>>(r.meta_json, {})
      if (r.state === 'settled') {
        this.db.run(`UPDATE pv_payments SET state = 'reversed', reason = ?, updated_at = ?, resolve_at = NULL WHERE id = ?`, 'Returned by the payee bank (test payee reverse@paper).', now, String(r.id))
        continue
      }
      const outcome = meta.outcome === 'failed' ? 'failed' : 'settled'
      const next = outcome === 'settled' && typeof meta.thenReverseAfterMs === 'number' ? now + meta.thenReverseAfterMs : null
      // R15-FA-10: the instant it settled is kept on the row (meta.settledAt), so a later reversal, which rewrites updated_at,
      // cannot move the settlement to the reversal's day. A JSON field of the row: no schema step.
      this.db.run('UPDATE pv_payments SET state = ?, reason = ?, updated_at = ?, resolve_at = ?, meta_json = ? WHERE id = ?', outcome, outcome === 'failed' ? 'No confirmation arrived; the rail reports the payment did not go through (test payee timeout@paper).' : null, now, next, j(outcome === 'settled' ? { ...meta, settledAt: now } : meta), String(r.id))
    }
  }
}

/** exchange and debt are the paper securities desks (securities.ts); optional so that a fixture that builds only the first three still works, and read through securitiesDesk() there. */
export interface Venues { crypto: PaperCryptoVenue; funds: PaperFundVenue; rail: PaperRail; exchange?: PaperExchangeVenue; debt?: PaperDebtVenue; usExchange?: PaperUsExchangeVenue }
/**
 * `fetchBook` replaces the live order book (presentation mode passes syntheticBook, so that neither the engine's fills
 * nor the API's estimates contact CoinDCX).
 */
export function buildVenues(db: Db, market: Market, clock: Clock, fetchBook?: (market: Market, inst: Instrument) => Promise<Book>): Venues {
  // Every call to a simulated institution carries QED's agent identity and is recorded (agent-identity.ts; N-021).
  const id = <T extends object>(name: string, v: T): T => withAgentIdentity(name, v, () => clock.now())
  return { crypto: id('paper-crypto', new PaperCryptoVenue(db, market, clock, fetchBook)), funds: id('paper-mf', new PaperFundVenue(db, clock)), rail: id('paper-rail', new PaperRail(db, clock)), exchange: id('paper-exchange', new PaperExchangeVenue(db, market, clock)), debt: id('paper-gsec', new PaperDebtVenue(db, market, clock)), usExchange: id(US_VENUE, new PaperUsExchangeVenue(db, market, clock)) }
}
