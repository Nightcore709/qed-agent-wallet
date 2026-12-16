/**
 * The PAPER flavours of the markets ports (R17, ADR-3 section 6): today's desks, reached through the ports' words and changed in no way. Each function here only
 * CALLS a public entry point of an existing desk (the order venues' `submit`, `get`, `cancel`; the conversion desk's `prepareConversion` and `convertApproved`; the
 * payment-abroad desk's `payAbroad` and `paymentView`; the market's `get`) and renames what it returns. It writes nothing of its own, bypasses no guard, and changes no
 * rule: a refusal of the desk is the desk's refusal. The conversion and payment-abroad desks are being changed by the EXCHANGE lane, so this file calls them only
 * through their exported functions and reads only the fields named below (a change to those fields is a change to this file, named in the lane's report).
 *
 * Where a port asks for something the desks do not do, the method refuses with the reason, never invents it:
 *   - Broker: corporate actions, dividends and contract notes (the desks keep their own records, outside this port); a buy states an amount (`notional`), as the desks do.
 *   - Exchange: a quote is the desk's quote AND its opened approval (`prepareConversion`); `quoteId` is that approval's id, and a fill refuses until the owner has approved it.
 *   - Cross-border: a quote states a route's modelled terms; `send` pays an approved payment (`payAbroad`), whose id is the approval; the paper routes model no returns.
 *   - Market data: last or ask price of an instrument; no bars and no reference-rate set through this port yet.
 * Money flows through the desks' own ledgers; nothing here is a provider, and nothing here moves money by itself.
 */
import { isPaperCurrency, money } from '../shared/currency.ts'
import { PROVIDER_RIGHTS } from '../shared/price-rights.ts'
import { fmtDec, parseDec } from '../shared/fixed.ts'
import { CallFailure } from './ports/common.ts'
import type { BrokerPort, Fill, Order, Position } from './ports/broker.ts'
import type { CrossBorderPayment, CrossBorderPort } from './ports/cross-border.ts'
import type { ExchangeFill, ExchangePort, FirmQuote } from './ports/exchange.ts'
import type { MarketDataPort, Quote } from './ports/market-data.ts'
import type { Db } from './core.ts'
import { getApproval } from './approvals.ts'
import { readApprovalDocument } from './document-versions.ts'
import { instrument } from './registry.ts'
import type { Market } from './market.ts'
import type { Ctx } from './types.ts'
import { type OrderRequest, type OrderVenue, venueHolding, type VenueOrder } from './venues.ts'
import { convertApproved, prepareConversion, type FillRow } from './fx.ts'
import { payAbroad, paymentView, ROUTES } from './abroad.ts'
import { toDecimalString } from '../shared/instrument.ts'
import { currencyOfInstrumentId } from '../shared/currency.ts'

const refuse = (what: string) => async (): Promise<never> => { throw new CallFailure('refused', `The paper desks do not offer ${what} through this port.`) }

// ------------------------------------------------------------------------------------------------ broker

/** The venue's order state as the port's. A finished order that filled in part is `cancelled` with its fills kept (it is never `failed`). */
export function brokerState(o: VenueOrder): Order['state'] {
  switch (o.state) {
    case 'new': case 'accepted': case 'funded': return o.filledQty > 0n ? 'partly-filled' : 'accepted'
    case 'filled': return 'filled'
    case 'partially_filled': case 'cancelled': return 'cancelled'
    case 'rejected': return 'rejected'
    case 'expired': return 'expired'
  }
}
/** The securities desks and the fund desk each have `submit`; the base class leaves it to them. */
export type SubmittingVenue = OrderVenue & { submit(req: OrderRequest): VenueOrder }
export function paperBroker(db: Db, venue: SubmittingVenue, userId: string): BrokerPort {
  const scaleOf = (id: string): number => instrument(db, id)?.baseScale ?? 0
  const currencyOf = (id: string): string | null => { const q = instrument(db, id)?.quote_asset; return q && isPaperCurrency(q) ? q : null }
  const view = (o: VenueOrder): Order => {
    const ccy = currencyOf(o.instrumentId)
    return {
      orderId: o.clientRef, state: brokerState(o), reason: o.rejectReason,
      fills: o.fills.map((f): Fill => ({ fillId: f.id, quantity: fmtDec(f.qty, scaleOf(o.instrumentId), { trim: true }), price: f.price, amount: ccy ? money(ccy, f.amount) : null, fee: ccy ? money(ccy, f.fee) : null, at: f.ts })),
    }
  }
  const mine = (clientRef: string): VenueOrder => {
    const o = venue.get(clientRef)
    if (!o || o.userId !== userId) throw new CallFailure('refused', 'The desk has no such order for this household.')
    return o
  }
  return {
    async placeOrder(req) {
      const inst = instrument(db, req.instrument)
      const byAmount = req.notional !== null && req.notional !== undefined
      if (byAmount === (req.quantity !== null)) throw new CallFailure('refused', 'An order states a quantity or an amount, never both and never neither.')
      // the household's signed terms: a market order is bounded by its tolerance, the notional is in the instrument's currency and is the order's amount
      if (req.type === 'market' && (req.maxSlippageBps === null || !Number.isInteger(req.maxSlippageBps) || req.maxSlippageBps <= 0)) throw new CallFailure('refused', 'A market order carries the household\'s price tolerance: an unbounded market order is refused.')
      const want = currencyOf(req.instrument)
      if (req.limit && want !== null && currencyOfInstrumentId(req.limit.instrument) !== want) throw new CallFailure('refused', `This instrument is priced in ${want}: the limit price is in another currency.`)
      if (byAmount) {
        if (want !== null && currencyOfInstrumentId(req.notional!.instrument) !== want) throw new CallFailure('refused', `This instrument is paid for in ${want}: the amount is in another currency.`)
        if (req.amount.instrument !== req.notional!.instrument || req.amount.minor !== req.notional!.minor) throw new CallFailure('refused', 'The order\'s amount is not its notional.')
      }
      const o = venue.submit({
        clientRef: req.idempotencyKey, userId, instrumentId: req.instrument, side: req.side, type: req.type,
        ...(byAmount ? { amount: req.notional!.minor } : { qty: inst ? parseDec(req.quantity!, inst.baseScale, 'down') : 0n }),
        ...(req.limit ? { limitPrice: toDecimalString(req.limit) } : {}),
        ...(req.maxSlippageBps !== null ? { maxSlippageBps: req.maxSlippageBps } : {}),
        ...(req.expiresAt !== null ? { expiresAt: req.expiresAt } : {}),
      })
      return view(o)
    },
    async cancelOrder(req) { mine(req.orderId); return view(venue.cancel(req.orderId)!) },
    async getOrder(orderId, _account) { return view(mine(orderId)) },
    async positions(_account): Promise<readonly Position[]> {
      const ids = db.all<{ instrument_id: string }>('SELECT DISTINCT instrument_id FROM pv_orders WHERE venue = ? AND user_id = ?', venue.name, userId)
      return ids.map((r): Position => ({ instrument: r.instrument_id, quantity: fmtDec(venueHolding(db, userId, r.instrument_id), scaleOf(r.instrument_id), { trim: true }), costBasis: null })).filter((p) => p.quantity !== '0')
    },
    corporateActions: refuse('corporate actions'), dividends: refuse('dividends'), contractNote: refuse('contract notes'),
  }
}

// ------------------------------------------------------------------------------------------------ exchange

export function paperExchange(ctx: Ctx, userId: string): ExchangePort {
  const { db } = ctx
  const fillOf = (f: FillRow): ExchangeFill => ({ fillId: f.id, quoteId: f.approval_id, sold: money(f.sell_ccy, f.sell_text), bought: money(f.buy_ccy, f.buy_text), at: f.filled_at })
  return {
    async quote(req): Promise<FirmQuote> {
      const sellCcy = currencyOfInstrumentId(req.sell.instrument)
      if (!sellCcy) throw new CallFailure('refused', 'That is not a currency the paper bank holds.')
      const p = prepareConversion(ctx, userId, { sell: sellCcy, buy: req.buyCurrency, fixed: 'sell', amount: toDecimalString(req.sell) })
      const q = p.quote
      return {
        quoteId: p.approvalId, sell: money(sellCcy, q.sell.minor), buy: money(req.buyCurrency, q.buy.minor), rate: q.rate.value, referenceRate: q.reference.mid, spreadBps: q.spreadBps,
        fee: money('INR', q.fee.minor), expiresAt: q.expiresAt,
      }
    },
    async fill(req): Promise<ExchangeFill> {
      const a = getApproval(db, userId, req.quoteId)
      if (!a) throw new CallFailure('refused', 'There is no such quote for this household.')
      const q = (readApprovalDocument<{ quote?: { sell: { minor: string; instrument: string }; buy: { minor: string; instrument: string } } }>(a).doc).quote
      if (!q || BigInt(q.sell.minor) !== req.amount.minor || q.sell.instrument !== req.amount.instrument || q.buy.instrument !== req.buy.instrument || BigInt(q.buy.minor) !== req.buy.minor) throw new CallFailure('refused', 'The amounts do not match the quote: sell and buy are the quote\'s own.')
      const v = convertApproved(ctx, userId, req.quoteId)
      return fillOf(db.get<FillRow>('SELECT * FROM fx_fills WHERE id = ?', v.fillId)!)
    },
    async getFill(fillId) { const f = db.get<FillRow>('SELECT * FROM fx_fills WHERE id = ? AND user_id = ?', fillId, userId); return f ? fillOf(f) : null },
  }
}

// ------------------------------------------------------------------------------------------------ cross-border

export function paperCrossBorder(ctx: Ctx, userId: string): CrossBorderPort {
  const { db } = ctx
  const stateOf = (s: 'in_transit' | 'credited'): CrossBorderPayment['state'] => (s === 'credited' ? 'settled' : 'submitted')
  return {
    async quote(req) {
      const r = ROUTES.find((x) => x.id === req.route)
      if (!r) throw new CallFailure('refused', `The paper routes are: ${ROUTES.map((x) => x.id).join(', ')}.`)
      if (currencyOfInstrumentId(req.send.instrument) !== r.currency || req.receiveCurrency !== r.currency) throw new CallFailure('refused', `The ${r.name} route pays ${r.currency} and is paid in ${r.currency}; changing the money is the conversion desk's.`)
      return { quoteId: `route:${r.id}`, send: req.send, receive: req.send, fee: money('INR', r.feeMinor), rate: '1', expiresAt: ctx.clock.now() + 60_000 }
    },
    async send(req) {
      // the owner's approval of the prepared payment IS the paper quote: its id travels as `quoteId`
      const a = getApproval(db, userId, req.quoteId)
      if (!a) throw new CallFailure('refused', 'There is no prepared payment by that id for this household.')
      const doc = readApprovalDocument<{ debit?: { instrument: string; minor: string } }>(a).doc.debit
      if (!doc || doc.instrument !== req.amount.instrument || BigInt(doc.minor) !== req.amount.minor) throw new CallFailure('refused', 'The amount is not the prepared payment\'s amount sent (what is paid).')
      const v = payAbroad(ctx, userId, req.quoteId)
      return { paymentId: v.id, state: stateOf(v.state), expectedValueDate: v.valueDate }
    },
    async track(paymentId) {
      const v = paymentView(db, userId, paymentId)
      if (!v) throw new CallFailure('refused', 'There is no such payment for this household.')
      return { paymentId: v.id, state: stateOf(v.state), expectedValueDate: v.valueDate }
    },
    returnPayment: refuse('returns (the paper routes model none)'),
  }
}

// ------------------------------------------------------------------------------------------------ market data

export function paperMarketData(market: Market): MarketDataPort {
  let lastProvider: string | null = null
  return {
    async quote(instrumentId): Promise<Quote> {
      const t = market.get(instrumentId, 'last') ?? market.get(instrumentId, 'ask')
      if (!t) throw new CallFailure('refused', 'The market has no price for that instrument.')
      lastProvider = t.provider
      return { instrument: instrumentId, price: t.price, sourceTime: t.sourceTs, provider: t.provider }
    },
    bars: refuse('bars'), referenceRates: refuse('a reference-rate set'),
    async entitlement(use) {
      const r = lastProvider ? PROVIDER_RIGHTS[lastProvider]?.rights[use] : undefined
      if (!r) return { status: 'unknown', condition: null }
      return { status: r.status === 'permitted' || r.status === 'none' ? 'permitted' : r.status === 'conditional' ? 'conditional' : r.status === 'unverified' ? 'unknown' : 'forbidden', condition: r.condition ?? null }
    },
  }
}
