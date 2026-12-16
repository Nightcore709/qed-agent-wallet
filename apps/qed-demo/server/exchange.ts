/**
 * THE EXCHANGE FOR EVERY HOME (R17 EXCHANGE, the brief's step 4; ADR-5 decisions 3 and 5, amendments A3 and A8).
 *
 * One conversion changes the household's HOME currency and ONE other currency, for every home: never two foreign currencies, so no
 * conversion passes through a third currency's balance (A3's reading of "no household ever holds a third currency").
 *   - ONE FILL, at the pair's rate from the one set (server/pair-table.ts): for a rupee household the pair's middle, which is what the
 *     rupee desk prices today (A3 keeps the Hong Kong dollar as it is there; the dirham's peg changes a label only); for every other home
 *     the END against the household (A3: a new use takes the edge tighter for it).
 *   - ONE SPREAD: the larger of the two currencies' tiers (decision 5), from the table of the 55 pairs below; never the sum.
 *   - THE FEE: the protective table's desk fee, in the home currency (a price: rounded up, no synthetic tenth; review m6).
 *   - PAY UP, RECEIVE DOWN: the rate is stated to nine significant figures against the household (decision 3), and the amount is
 *     converted ONCE at it: what it pays rounded up, what it receives rounded down. A round trip never returns more than it took.
 *   - THE GUARDS (A8): the floor and reserve guard runs whenever HOME money is sold (on the rupee desk, whenever rupees were); every
 *     conversion asks for the step-up; the size is stated in the home currency; India's remittance ceiling is counted on a RUPEE leg,
 *     whatever the home, exactly as the desk counts it today (a count and no tax: A8).
 *   - The document is format 3 (server/document-format3.ts), so it is judged by its own figures.
 *
 * WIRED (11 Dec): POST /api/fx/quote and /api/fx/convert call quoteForHome and convertForHome below: a rupee household keeps the rupee desk
 * (server/fx.ts), every other home takes this module. The parts table's row `fx.exchange` is open to every home and India only by
 * country. The door (prepareExchange) and the conversion (convertExchange) ask that row themselves, as the rupee desk does (R17 ACCESS M6).
 * The desk's entry (exchangeDeskView) is read in the same row, GET /api/fx/exchange (FIX-X): the money read is closed to these homes.
 * NOT YET: one floor and reserve verdict decided again at booking for every home (the floor lane's round 3); two legs; instruction kinds.
 */
import { consumeApproval, createApproval } from './approvals.ts'
import { AppError, audit, bad, type Db, emit, j, newId, refused } from './core.ts'
import { format3 } from './document-format3.ts'
import { assertOffered, FX_DESK_OFFER } from './eligibility.ts'
import { amountIn, approvedQuote, bankOf, conversionReceipt, conversionSummary, conversionTerms, convertApproved, costPercentText, prepareConversion, rupeeOutflowChanged, assertWithinLrs, clockText, DESK, type FillRow, FX_QUOTE_TTL_MS, LRS, LRS_HELD_NOTE, type QuoteDoc, rupeeOutflowWarnings, type SheetLine, TZ_VERSION, usdCents, withBankTotal } from './fx.ts'
import { referenceRates } from './fx-rates.ts'
import { householdHome } from './home-currency.ts'
import { getProfile, jurisdictionOf, zoneOf } from './household.ts'
import { account, available, ensureAccount, post } from './ledger.ts'
import { storeMode } from './mode.ts'
import { paperHolders } from './movements.ts'
import { assertPart } from './parts-effect.ts'
import { foreignInNet } from './valuation.ts'
import { pairRate, type PairRate, sigRatio, sigText } from './pair-table.ts'
import { protectiveMinor } from './protective-table.ts'
import type { Ctx } from './types.ts'
import { convertMinor, type Currency, exactMinor, CURRENCY_NAMES, currencyOfInstrumentId, instrumentIdOf, isPaperCurrency, money, moneyText, PAPER_CURRENCIES, pluralName } from '../shared/currency.ts'
import { absRatio, type Amount, amountToJSON, invRatio, mulRatio, parseRatio, type Rate, type Ratio, ratio, roundRatio, showRatio, subRatio } from '../shared/instrument.ts'
import { canonical } from '../shared/sha256.ts'

type Foreign = Exclude<Currency, 'INR'>
type Raw = Record<string, unknown>

// ------------------------------------------------------------------------------------------------ one spread: the table of the 55 pairs

/** Each currency's tier against the rupee (server/fx.ts DESK.spreadBps); the rupee's own is nought. */
export const tierOf = (c: Currency): number => (c === 'INR' ? 0 : DESK.spreadBps[c as Foreign])
/**
 * Decision 5: the spread of a pair is the LARGER of its two currencies' tiers, never the sum: written out for all 55 pairs, so a
 * reviewer reads it here; the test holds every entry to the rule and to the oracle.
 */
export const SPREAD_TABLE: Readonly<Record<string, number>> = Object.freeze({
  'INR/USD': 50, 'INR/EUR': 50, 'INR/GBP': 50, 'INR/AED': 75, 'INR/SGD': 75, 'INR/JPY': 50, 'INR/BHD': 75, 'INR/CNY': 75, 'INR/CNH': 75, 'INR/HKD': 75,
  'USD/EUR': 50, 'USD/GBP': 50, 'USD/AED': 75, 'USD/SGD': 75, 'USD/JPY': 50, 'USD/BHD': 75, 'USD/CNY': 75, 'USD/CNH': 75, 'USD/HKD': 75,
  'EUR/GBP': 50, 'EUR/AED': 75, 'EUR/SGD': 75, 'EUR/JPY': 50, 'EUR/BHD': 75, 'EUR/CNY': 75, 'EUR/CNH': 75, 'EUR/HKD': 75,
  'GBP/AED': 75, 'GBP/SGD': 75, 'GBP/JPY': 50, 'GBP/BHD': 75, 'GBP/CNY': 75, 'GBP/CNH': 75, 'GBP/HKD': 75,
  'AED/SGD': 75, 'AED/JPY': 75, 'AED/BHD': 75, 'AED/CNY': 75, 'AED/CNH': 75, 'AED/HKD': 75,
  'SGD/JPY': 75, 'SGD/BHD': 75, 'SGD/CNY': 75, 'SGD/CNH': 75, 'SGD/HKD': 75,
  'JPY/BHD': 75, 'JPY/CNY': 75, 'JPY/CNH': 75, 'JPY/HKD': 75,
  'BHD/CNY': 75, 'BHD/CNH': 75, 'BHD/HKD': 75,
  'CNY/CNH': 75, 'CNY/HKD': 75,
  'CNH/HKD': 75,
})
const pairKey = (a: Currency, b: Currency): string => (PAPER_CURRENCIES.indexOf(a) < PAPER_CURRENCIES.indexOf(b) ? `${a}/${b}` : `${b}/${a}`)
export function exchangeSpread(a: Currency, b: Currency): number {
  const s = SPREAD_TABLE[pairKey(a, b)]
  if (s === undefined) throw new AppError(409, 'pair_not_offered', `There is no spread for ${a} against ${b}.`)
  return s
}
/** The fee of one conversion, in the home currency's smallest units: the protective table's desk fee (a price; review m6). */
export const exchangeFee = (home: Currency): bigint => protectiveMinor('desk-fee', home)

// ------------------------------------------------------------------------------------------------ the pair, and the price

const cleanCode = (v: unknown): string => (typeof v === 'string' ? v.trim().toUpperCase().slice(0, 8) : '')
/** The pair, checked: two currencies the paper bank holds, one of them the household's home currency. */
export function exchangePair(home: Currency, sellRaw: unknown, buyRaw: unknown): { sell: Currency; buy: Currency; other: Currency; ownerBuys: boolean } {
  const sell = cleanCode(sellRaw), buy = cleanCode(buyRaw)
  for (const c of [sell, buy]) if (!isPaperCurrency(c)) throw new AppError(400, 'currency_not_held', `The paper bank does not hold ${c || 'that currency'}. It holds ${PAPER_CURRENCIES.join(', ')}.`)
  if (sell === buy) throw bad('Choose two different currencies.')
  if (sell !== home && buy !== home) throw new AppError(409, 'pair_not_offered', `The exchange changes your home currency, ${home}, and one other currency. To change ${sell} into ${buy}, change ${sell} into ${home} first: QED never routes a conversion through a third currency for you.`)
  return { sell: sell as Currency, buy: buy as Currency, other: (sell === home ? buy : sell) as Currency, ownerBuys: sell === home }
}

export interface ExchangePriced { homeMinor: bigint; otherMinor: bigint; reference: Ratio; stated: Ratio; statedText: string; spreadBps: number }
/**
 * One conversion's terms, in integers. Pure. `pair` is the other currency against the home (home units for ONE unit of the other);
 * `fixed` says whose amount the household named.
 */
export function priceExchange(p: { home: Currency; other: Currency; ownerBuys: boolean; fixed: 'home' | 'other'; amount: bigint; pair: Pick<PairRate, 'mid' | 'low' | 'high'>; spreadBps: number }): ExchangePriced {
  // the reference: a rupee household's is the middle (today's desk); any other home's is the end against it (A3)
  const reference = p.home === 'INR' ? p.pair.mid : p.ownerBuys ? p.pair.high : p.pair.low
  const moved = mulRatio(reference, ratio(BigInt(10_000 + (p.ownerBuys ? p.spreadBps : -p.spreadBps)), 10_000n))
  const mode = p.ownerBuys ? 'up' as const : 'down' as const
  const stated = sigRatio(moved, mode)
  let homeMinor: bigint, otherMinor: bigint
  if (p.fixed === 'other') { otherMinor = p.amount; homeMinor = convertMinor(otherMinor, p.other, p.home, stated, p.ownerBuys ? 'ceil' : 'floor') }
  else { homeMinor = p.amount; otherMinor = convertMinor(homeMinor, p.home, p.other, invRatio(stated), p.ownerBuys ? 'floor' : 'ceil') }
  return { homeMinor, otherMinor, reference, stated, statedText: sigText(moved, mode), spreadBps: p.spreadBps }
}

/** The references in use (the same the rupee desk prices from: every household meets one rate for one pair at one instant). */
const references = (ctx: Ctx, at: number): Map<Foreign, Rate> => referenceRates(ctx.market, at)
/** The account a currency is held in by a household of this home: the home's own is `bank`. */
export const accountOf = (c: Currency, home: Currency): string => (c === home ? 'bank' : `bank:${c}`)
const freeIn = (db: Db, userId: string, c: Currency, home: Currency): bigint => { const code = accountOf(c, home); return account(db, userId, code) ? available(db, userId, code) : 0n }

export const EXCHANGE_ROUNDING = 'The desk states its rate to nine significant figures, moved by its spread against you and rounded against you. The amount is then converted once, at that rate, to the currency\'s minor unit (ISO 4217): what you pay is rounded up and what you receive is rounded down.'

/**
 * F6: the FULL cost of a conversion from the reference, as a percent of what the other currency's amount is worth at the reference's
 * middle, rounded UP to the hundredth (never understated). The sheet and the fill compute it here from the same three figures, and the
 * money is the fill's recorded figure (bookExchange stores it), so the two cannot differ. Derived: it describes a fill and decides nothing.
 */
export function costFromReference(homeMinor: bigint, otherMinor: bigint, other: Currency, home: Currency, mid: Ratio): { minor: bigint; percentText: string } {
  const worth = exactMinor(otherMinor, other, home, mid)
  const minor = roundRatio(absRatio(subRatio(ratio(homeMinor), worth)), 'ceil') // UP in money too: never understated (the rupee desk's spreadCost rounds half)
  return { minor, percentText: costPercentText(homeMinor, otherMinor, other, mid, home) } // the percent rule is one, for every sheet (fx.ts)
}
/** Refused at the request boundary: a size the document (a JSON number) could not carry exactly. */
const assertSafeSize = (minor: bigint, what: string, field: string): void => {
  if (minor > BigInt(Number.MAX_SAFE_INTEGER)) throw bad(`${what} is larger than QED can state exactly (${Number.MAX_SAFE_INTEGER.toLocaleString('en-US')} minor units). Enter a smaller amount.`, { [field]: 'This amount is too large.' })
}

/** The executable quote's terms, priced now from the one set, for any home. Refuses what the pair table refuses, by name. */
export function exchangeQuote(ctx: Ctx, userId: string, req: { sell: Currency; buy: Currency; fixed: 'sell' | 'buy'; amount: Amount }, now: number): { quote: QuoteDoc; pair: PairRate; home: Currency; other: Currency; ownerBuys: boolean } {
  const home = householdHome(ctx.db, userId)
  const { other, ownerBuys } = exchangePair(home, req.sell, req.buy)
  const pair = pairRate(references(ctx, now), other, home, { at: now, mode: storeMode(ctx.db) })
  const spreadBps = exchangeSpread(home, other)
  const fixed: 'home' | 'other' = (req.fixed === 'sell') === ownerBuys ? 'home' : 'other'
  const priced = priceExchange({ home, other, ownerBuys, fixed, amount: req.amount.minor, pair, spreadBps })
  if (priced.homeMinor <= 0n || priced.otherMinor <= 0n) throw refused('too_small', `That comes to less than one minor unit of ${priced.homeMinor <= 0n ? home : other} at this rate.`)
  const s = ownerBuys ? priced.homeMinor : priced.otherMinor, b = ownerBuys ? priced.otherMinor : priced.homeMinor
  const id = newId('fxq', now)
  const quote: QuoteDoc & { home: string; used: { reference: string; end: 'middle' | 'low' | 'high'; kind: string } } = {
    id, desk: DESK.name, sell: amountToJSON(money(req.sell, s)), buy: amountToJSON(money(req.buy, b)), fixed: req.fixed,
    rate: { kind: 'executable', base: instrumentIdOf(other), quote: instrumentIdOf(home), value: priced.statedText, source: `${DESK.name}: the reference moved ${spreadBps} basis points against you (modelled)`, label: 'sandbox' },
    reference: { kind: 'reference', base: instrumentIdOf(other), quote: instrumentIdOf(home), mid: showRatio(pair.mid), midText: pair.midText, source: pair.label, label: pair.kind === 'synthetic' ? 'synthetic' : pair.kind, observedAt: pair.observedAt },
    spreadBps, fee: amountToJSON(money(home, exchangeFee(home))), quotedAt: now, expiresAt: now + FX_QUOTE_TTL_MS, rounding: EXCHANGE_ROUNDING,
    home, used: { reference: sigText(priced.reference, 'half'), end: home === 'INR' ? 'middle' : ownerBuys ? 'high' : 'low', kind: pair.kind },
  }
  return { quote, pair, home, other, ownerBuys }
}

const symbolOf = (home: Currency): string => (home === 'INR' ? '₹' : `${home} `)
/** The lines the household reads before approving, in its own currency: rate, reference, spread and fee apart, and the expiry. */
export function exchangeLines(q: QuoteDoc, home: Currency, other: Currency, zone: string): SheetLine[] {
  const sell = money(currencyOfInstrumentId(q.sell.instrument)!, q.sell.minor), buy = money(currencyOfInstrumentId(q.buy.instrument)!, q.buy.minor)
  const used = (q as QuoteDoc & { used?: { reference: string; end: 'middle' | 'low' | 'high' } }).used
  const ownerBuys = currencyOfInstrumentId(q.sell.instrument) === home
  const cost = costFromReference(ownerBuys ? sell.minor : buy.minor, ownerBuys ? buy.minor : sell.minor, other, home, parseRatio(q.reference.mid))
  return [
    { label: 'Rate', value: `${symbolOf(home)}${q.rate.value} per ${other}`, basis: 'exact', note: 'The paper desk\'s executable price until the quote expires, stated to nine significant figures: not a market\'s, and no real money' },
    { label: 'Reference', value: `${symbolOf(home)}${q.reference.midText} per ${other}`, basis: 'reference', note: `${q.reference.source}. A reference rate: nobody can trade at it.${q.reference.label === 'synthetic' ? ' Synthetic.' : ''}` },
    ...(used && used.end !== 'middle' ? [{ label: 'Reference end used', value: `${symbolOf(home)}${used.reference} per ${other}`, basis: 'reference' as const, note: used.end === 'high' ? 'The top of the reference range: the end that costs you more when you buy, against you, instead of the middle above' : 'The bottom of the reference range: the end that pays you less when you sell, against you, instead of the middle above' }] : []),
    { label: 'Spread', value: `${(q.spreadBps / 100).toFixed(2)}%`, basis: 'rule', note: 'The desk\'s modelled spread over the reference, the larger of the two currencies\' own, apart from the fee' },
    { label: 'Cost from the reference', value: `${cost.percentText} (${moneyText(money(home, cost.minor))})`, basis: 'exact', note: 'Everything between the reference\'s middle and the price: the end used and the spread, apart from the fee. The same figure is recorded when it is filled' },
    { label: 'Fee', value: moneyText(money(home, q.fee.minor)), basis: 'rule', note: 'Charged apart from the rate, in your home currency (modelled)' },
    { label: 'You pay', value: moneyText(sell), basis: 'exact', note: q.fixed === 'sell' ? 'As you asked' : 'Rounded up to the minor unit' },
    { label: 'You receive', value: moneyText(buy), basis: 'exact', note: q.fixed === 'buy' ? 'As you asked' : 'Rounded down to the minor unit' },
    { label: 'Quote expires', value: clockText(q.expiresAt, zone), basis: 'exact', note: 'After this it is refused, even if approved: ask for a new one' },
  ]
}

/**
 * The two exchange routes for every home: a rupee household keeps the rupee desk, unchanged; every other home takes the exchange. Both ask
 * the parts table first (prepareConversion, prepareExchange and their conversions each call assertPart).
 */
export const quoteForHome = (ctx: Ctx, userId: string, raw: Raw): ExchangePreview | ReturnType<typeof prepareConversion> => (householdHome(ctx.db, userId) === 'INR' ? prepareConversion(ctx, userId, raw) : prepareExchange(ctx, userId, raw))
export const convertForHome = (ctx: Ctx, userId: string, approvalId: string): ExchangeFill | ReturnType<typeof convertApproved> => (householdHome(ctx.db, userId) === 'INR' ? convertApproved(ctx, userId, approvalId) : convertExchange(ctx, userId, approvalId))

/**
 * The desk's entry for a household whose home is not the rupee (GET /api/fx/exchange, field `exchange`, in the exchange's own part; null
 * for a rupee home, whose entry is the rupee desk's `references` and `desk` on GET /api/money): its fee in its own money, and each other
 * currency it may change with, the spread, the reference with its label or why that pair is closed now, and what the household holds
 * in it, free to change (`freeText`, null when nothing), so the desk can offer to change it back. Reads only; it prices nothing and
 * writes nothing.
 */
export function exchangeDeskView(ctx: Ctx, userId: string): Record<string, unknown> | null {
  const home = householdHome(ctx.db, userId)
  if (home === 'INR') return null
  const now = ctx.clock.now()
  const refs = references(ctx, now)
  const pairs = PAPER_CURRENCIES.filter((c) => c !== home).map((other) => {
    const spreadBps = exchangeSpread(home, other)
    const free = freeIn(ctx.db, userId, other, home)
    const freeText = free > 0n ? moneyText(money(other, free)) : null
    try {
      const p = pairRate(refs, other, home, { at: now, mode: storeMode(ctx.db) })
      return { other, name: CURRENCY_NAMES[other], spreadBps, direction: `1 ${other} = ? ${home}`, midText: p.midText, kind: p.kind, source: p.label, observedAt: p.observedAt, closed: null as string | null, freeText }
    } catch (e) {
      if (!(e instanceof AppError)) throw e
      return { other, name: CURRENCY_NAMES[other], spreadBps, direction: `1 ${other} = ? ${home}`, midText: null, kind: null, source: null, observedAt: null, closed: e.message, freeText }
    }
  })
  // R17 G-RATES (walk faults W-17, W-17b): what the household holds in each other currency, exactly as its net position counts it
  // (valuation.ts foreignInNet: one rule, so My accounts and Home never disagree): the balance, its worth in the home's money at the
  // reference, the rate; or why it is not counted. Money just bought is listed here, not gone.
  const net = foreignInNet(ctx.db, ctx.market, userId, now)
  const held = net.lines.filter((l) => !l.own).map((l) => ({ currency: l.currency, name: CURRENCY_NAMES[l.currency as Currency], text: l.heldText, valueText: l.counted === null ? null : moneyText(money(home, BigInt(l.counted))), rateText: l.rate, why: l.why }))
  return { home, name: DESK.name, fee: amountToJSON(money(home, exchangeFee(home))), feeText: moneyText(money(home, exchangeFee(home))), ttlSeconds: FX_QUOTE_TTL_MS / 1000, rounding: EXCHANGE_ROUNDING, words: DESK.words, pairs, held, heldLeftOut: net.leftOut }
}

export interface ExchangePreview { approvalId: string; document: string; docHash: string; expiresAt: number; quote: QuoteDoc; lines: SheetLine[]; warnings: string[]; summary: string; lrs: { usedText: string; afterText: string; ceilingText: string; source: string } | null }
export interface ExchangeTerms { quote: QuoteDoc; lines: SheetLine[]; warnings: string[]; summary: string; lrs: ExchangePreview['lrs']; document: string }

/**
 * The terms of one conversion, checked, and the document to be signed (A8): priced from the one set, with every guard below. It writes
 * nothing and opens nothing: the door (prepareExchange) asks the parts table and the offer first, and only then opens the approval.
 */
export function exchangeTerms(ctx: Ctx, userId: string, raw: Raw, now: number): ExchangeTerms {
  const { db } = ctx
  const profile = getProfile(db, userId)
  const home = householdHome(db, userId)
  const { sell, buy, other, ownerBuys } = exchangePair(home, raw.sell, raw.buy)
  const fixed = raw.fixed === 'sell' ? 'sell' : raw.fixed === 'buy' ? 'buy' : null
  if (!fixed) throw bad('Say which amount is fixed: what you sell or what you buy.', { fixed: 'Choose sell or buy.' })
  const amt = amountIn(fixed === 'sell' ? sell : buy, raw.amount)
  assertSafeSize(amt.minor, 'That amount', 'amount')
  const { quote } = exchangeQuote(ctx, userId, { sell, buy, fixed, amount: amt }, now)
  const s = BigInt(quote.sell.minor), b = BigInt(quote.buy.minor), fee = BigInt(quote.fee.minor)
  assertSafeSize(ownerBuys ? s + fee : b, 'That conversion', 'amount') // sizePaise is a JSON number (F7): the derived size, before any balance is read
  // A8: the floor and reserve guard whenever HOME money is sold (its figures are the household's own; its sentences are given the home
  // currency at integration, with the floor lane's version of it); the money a rupee household buys counts at its haircut
  const guard = ownerBuys ? rupeeOutflowWarnings(ctx, userId, s + fee, now, money(buy, b)) : { warnings: [], acknowledged: { belowFloor: false, intoReserve: false } }
  if (ownerBuys) {
    const free = freeIn(db, userId, home, home)
    if (s + fee > free) throw new AppError(409, 'insufficient_funds', `You have ${moneyText(money(home, free))} free in your bank account; this needs ${moneyText(money(home, s + fee))} with the fee.`)
  } else {
    const free = freeIn(db, userId, other, home)
    if (s > free) throw new AppError(409, 'insufficient_funds', `You have ${moneyText(money(other, free))} free; this needs ${moneyText(money(other, s))}.`)
    if (b <= fee) throw refused('too_small', `This would give you ${moneyText(money(home, b))}, no more than the desk's fee of ${moneyText(money(home, fee))}.`)
  }
  // A8: India's remittance ceiling is counted on a rupee leg, whatever the home, as the desk counts it today
  let lrs: ExchangePreview['lrs'] = null
  if (sell === 'INR') {
    const cents = usdCents(money(buy, b), references(ctx, now), now)
    const st = assertWithinLrs(db, userId, cents, now)
    const usd = (c: bigint): string => moneyText(money('USD', c))
    lrs = { usedText: usd(st.usedCents), afterText: usd(st.usedCents + cents), ceilingText: usd(st.ceilingCents), source: LRS.source }
  }
  const zone = zoneOf(profile)
  const lines = withBankTotal(exchangeLines(quote, home, other, zone), quote, home) // R17 G-FX (W-09): the bank line states the fee included
  if (lrs) lines.push({ label: 'Liberalised Remittance Scheme', value: `${lrs.afterText} of ${lrs.ceilingText} this financial year`, basis: 'rule', note: `${LRS.source}. ${LRS_HELD_NOTE} ${LRS.label}` })
  const summary = conversionSummary(quote, home) // W-09: the headline names the fee
  const size = ownerBuys ? s + fee : b // the size is stated in the home currency (A8)
  const document = canonical({
    ...format3(db, home), kind: 'fx-conversion', what: summary, quote,
    account: { from: accountOf(sell, home), to: accountOf(buy, home) }, rail: 'paper-fx-desk', recipient: 'Yourself: your own balances at the paper bank',
    timeZone: zone, tzVersion: TZ_VERSION, calendar: 'none: a conversion settles at once on paper',
    sizePaise: Number(size), sizeInstrument: instrumentIdOf(home), acknowledged: guard.acknowledged, estimate: lines, warnings: guard.warnings,
    note: 'Approving lets QED make exactly this conversion, once, before the quote expires. Paper desk: no real money moves.',
  })
  return { quote, lines, warnings: guard.warnings, summary, lrs, document }
}

/** Ask the desk for an executable quote between the home currency and one other, and open the approval of its exact terms. */
export function prepareExchange(ctx: Ctx, userId: string, raw: Raw): ExchangePreview {
  const { db } = ctx
  assertPart(db, 'fx.exchange', userId) // as the rupee desk asks it (fx.ts prepareConversion; R17 ACCESS M6): the exchange's row, again behind the gate
  const now = ctx.clock.now()
  assertOffered(FX_DESK_OFFER, jurisdictionOf(getProfile(db, userId)))
  const t = exchangeTerms(ctx, userId, raw, now)
  // every conversion asks for the step-up (A8)
  const a = createApproval(db, userId, { purpose: 'fx-conversion', subject: `fx:${t.quote.id}`, document: t.document, ttlMs: FX_QUOTE_TTL_MS, requiresStepUp: true }, now)
  return { approvalId: a.id, document: a.document, docHash: a.doc_hash, expiresAt: t.quote.expiresAt, quote: t.quote, lines: t.lines, warnings: t.warnings, summary: t.summary, lrs: t.lrs }
}

/**
 * Book a conversion at its quote's terms, for any home: the home currency and the other each on their own accounts, balanced in each,
 * the fee apart, in the home currency; then the fill record, in one transaction (inside the caller's, it joins it: core.ts tx). The pair must still be priceable from
 * the one set at this instant (a reference can lapse inside a quote's life).
 */
export function bookExchange(ctx: Ctx, userId: string, q: QuoteDoc, o: { approvalId: string; now: number }): { fill: FillRow; entryId: string } {
  const { db } = ctx
  return db.tx(() => {
    const home = householdHome(db, userId)
    const sell = currencyOfInstrumentId(q.sell.instrument)!, buy = currencyOfInstrumentId(q.buy.instrument)!
    const { other, ownerBuys } = exchangePair(home, sell, buy)
    pairRate(references(ctx, o.now), other, home, { at: o.now, mode: storeMode(db) }) // refused by name if it cannot be priced now
    const s = BigInt(q.sell.minor), b = BigInt(q.buy.minor), fee = BigInt(q.fee.minor)
    ensureAccount(db, userId, `bank:${other}`, 'asset', other, `${CURRENCY_NAMES[other]} balance (paper)`, true)
    ensureAccount(db, userId, `fx:${other}`, 'trading', other, `${pluralName(other)} bought and sold`, false)
    ensureAccount(db, userId, `fx:${home}`, 'trading', home, `${pluralName(home)} exchanged for other currencies`, false)
    const lines = ownerBuys
      ? [{ account: 'bank', amount: -(s + fee) }, { account: `fx:${home}`, amount: s }, { account: 'exp:fees', amount: fee }, { account: `fx:${other}`, amount: -b }, { account: `bank:${other}`, amount: b }]
      : [{ account: `bank:${other}`, amount: -s }, { account: `fx:${other}`, amount: s }, { account: `fx:${home}`, amount: -b }, { account: 'bank', amount: b - fee }, { account: 'exp:fees', amount: fee }]
    // R17 G-FX (W-19): the line's amount is the one figure in the home currency; the words name what changed and the fee, before the rate
    const memo = `${conversionTerms(sell, s, buy, b, fee, home).what} at ${symbolOf(home)}${q.rate.value} per ${other} (paper desk)`
    const e = post(db, { userId, ts: o.now, kind: 'fx-conversion', ref: `fx:${q.id}`, memo, meta: { paper: true, quoteId: q.id, rate: q.rate.value, spreadBps: q.spreadBps, fee: q.fee.minor, reference: { mid: q.reference.mid, source: q.reference.source, observedAt: q.reference.observedAt } }, lines,
      // the register's row, as the rupee desk writes it (ADR-2: one booked conversion per quote; the desk is the counterparty)
      movement: { at: 'booked', source: 'desk:fx', kind: 'conversion', counterparty: 'paper-fx-desk', rail: 'paper-fx-desk', legs: paperHolders(lines), outsideRef: q.id, approvalId: o.approvalId } })
    const homeMinor = ownerBuys ? s : b, otherMinor = ownerBuys ? b : s
    const lrsCents = sell === 'INR' ? usdCents(money(buy, b), references(ctx, o.now), o.now) : null
    const id = newId('fxf', o.now)
    db.run(`INSERT INTO fx_fills (id, user_id, quote_id, approval_id, entry_id, purpose, sell_ccy, sell_text, buy_ccy, buy_text, rate, reference_json, spread_bps, spread_text, fee_text, lrs_usd_text, filled_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, userId, q.id, o.approvalId, e.id, 'conversion', sell, q.sell.minor, buy, q.buy.minor, q.rate.value, j(q.reference), q.spreadBps, costFromReference(homeMinor, otherMinor, other, home, parseRatio(q.reference.mid)).minor.toString(), q.fee.minor, lrsCents === null ? null : lrsCents.toString(), o.now)
    return { fill: db.get<FillRow>('SELECT * FROM fx_fills WHERE id = ?', id)!, entryId: e.id }
  })
}

export interface ExchangeFill { fillId: string; duplicate: boolean; entryId: string; sellText: string; buyText: string; rate: string; spreadBps: number; spreadText: string; costPercentText: string; feeText: string; reference: QuoteDoc['reference']; filledAt: number; /** R17 G-FX: what left the bank account ('out', the fee included) or reached it ('in', after the fee). */ bankText: string; bankWay: 'out' | 'in' }
const fillCost = (f: FillRow, home: Currency): { minor: bigint; percentText: string } => {
  const ownerBuys = f.sell_ccy === home
  const other = (ownerBuys ? f.buy_ccy : f.sell_ccy) as Currency
  return costFromReference(BigInt(ownerBuys ? f.sell_text : f.buy_text), BigInt(ownerBuys ? f.buy_text : f.sell_text), other, home, parseRatio((JSON.parse(f.reference_json) as QuoteDoc['reference']).mid))
}
/** A fill as the record shows it: the spread's cost and the fee in the household's home currency. */
export function exchangeFill(f: FillRow, duplicate: boolean, home: Currency): ExchangeFill {
  return {
    fillId: f.id, duplicate, entryId: f.entry_id, sellText: moneyText(money(f.sell_ccy, f.sell_text)), buyText: moneyText(money(f.buy_ccy, f.buy_text)), rate: f.rate,
    spreadBps: f.spread_bps, spreadText: moneyText(money(home, f.spread_text)), costPercentText: fillCost(f, home).percentText, feeText: moneyText(money(home, f.fee_text)), reference: JSON.parse(f.reference_json) as QuoteDoc['reference'], filledAt: f.filled_at,
    ...bankOf(f, home),
  }
}

/** Make the approved conversion, for any home. Once: the same approval again returns the same fill. */
export function convertExchange(ctx: Ctx, userId: string, approvalId: string): ExchangeFill {
  const { db } = ctx
  assertPart(db, 'fx.exchange', userId) // as the rupee desk asks it (fx.ts convertApproved; R17 ACCESS M6)
  const home = householdHome(db, userId)
  const done = db.get<FillRow>('SELECT * FROM fx_fills WHERE user_id = ? AND approval_id = ?', userId, approvalId)
  if (done) return exchangeFill(done, true, home)
  const now = ctx.clock.now()
  const zone = zoneOf(getProfile(db, userId))
  const { doc, hash, subject } = approvedQuote(db, userId, approvalId, 'fx-conversion', now, zone)
  return db.tx(() => {
    consumeApproval(db, userId, approvalId, subject, hash, now)
    const q = doc.quote
    // FLOOR's P6 and P8, for every home: the one verdict (fx.ts rupeeOutflowChanged) decided again as it is booked, on what leaves the home bank
    // account under these terms, against what the signed document says the owner accepted. Thrown inside this transaction: the approval is not used up.
    if (currencyOfInstrumentId(q.sell.instrument) === home) {
      const why = rupeeOutflowChanged(ctx, userId, BigInt(q.sell.minor) + BigInt(q.fee.minor), now, doc.acknowledged, { boughtForeign: money(currencyOfInstrumentId(q.buy.instrument)!, q.buy.minor), nothingWas: 'changed' })
      if (why) throw refused('prepare_again', why)
    }
    if (currencyOfInstrumentId(q.sell.instrument) === 'INR') assertWithinLrs(db, userId, usdCents(money(currencyOfInstrumentId(q.buy.instrument)!, q.buy.minor), references(ctx, now), now), now)
    const { fill } = bookExchange(ctx, userId, q, { approvalId, now })
    audit(db, now, userId, 'owner', 'fx.fill', fill.id, { approvalId, docHash: hash, quoteId: q.id, rate: q.rate.value, spreadBps: q.spreadBps, fee: q.fee.minor })
    // R17 G-FX: a receipt, as every finished action has (W-19), and the topic every money view reloads on (W-08), as the rupee desk does
    conversionReceipt(db, userId, fill, home, approvalId, hash, now)
    emit(db, now, userId, 'action', { kind: 'fx-conversion', fillId: fill.id })
    return exchangeFill(fill, false, home)
  })
}
