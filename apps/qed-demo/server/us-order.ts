/**
 * The sheet for a US share or ETF order (R14): what the owner reads, and what the passkey signs, before anything is sent.
 * The kernel (policy.ts) decides every figure again when the order is sent; nothing here is trusted by it.
 *
 * Money. A rupee household pays from its US-dollar paper balance; the dollars came from the paper FX desk's quoted conversion
 * (server/fx.ts), which showed its spread and fee and counted toward the Liberalised Remittance Scheme ceiling. This order
 * adds nothing to that count. The sheet says so, and shows what the household has counted so far.
 */
import { bad, refused } from './core.ts'
import { lrsStatus } from './fx.ts'
import { householdHome } from './home-currency.ts'
import { available } from './ledger.ts'
import { type Instrument, term } from './registry.ts'
import { DATA_LABEL, securityCosts, sessionOf } from './securities.ts'
import { usPriceState } from './us-prices.ts'
import { CALENDAR_STATUS, US_COMMISSION, US_ORDER_CAP_CENTS, US_ZONE, usClosedText, usHoursText, usSessionEnd, usSettlementDate, usWhen } from './us-equities.ts'
import { countedUsd, translateUsd, US_HAIRCUT_WORDS, US_HOME_REASON, usCashAccount, usHomeOk } from './us-money.ts'
import { resolveValidity } from './validity.ts'
import { modeWords, storeMode } from './mode.ts'
import type { Built } from './owner.ts'
import type { Ctx, OrderParams } from './types.ts'
import { money, moneyText } from '../shared/currency.ts'
import { floorToStep, mulDiv, notional, parsePrice, quantityFor } from '../shared/fixed.ts'
import { zonedParts } from '../shared/zone.ts'

type Raw = Record<string, unknown>
type Side = 'buy' | 'sell'
const usd = (cents: bigint): string => moneyText(money('USD', cents))
const isCents = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= 100_000_000_000

/** How the price was obtained, in the words the sheet and the record use: synthetic is never presented as real. */
export function priceSourceWords(provider: string, recvTs: number): { short: string; long: string; synthetic: boolean } {
  const synthetic = provider === 'synthetic-markets' || provider === 'synthetic'
  return synthetic
    ? { short: 'Synthetic', synthetic, long: `${DATA_LABEL}. They are not US market prices.` }
    : { short: `Observed (${provider})`, synthetic, long: `An observed last-trade price from ${provider}, received ${new Date(recvTs).toISOString()}. It is a delayed or end-of-feed figure, not a price this desk can be filled at: the paper desk fills at it, on paper.` }
}

export function standsUntilUs(v: { kind: string; expiresAt?: number } | undefined): string {
  return !v || v.kind === 'gtc' ? 'Until you cancel it' : usWhen(v.expiresAt!)
}

export function usOrder(ctx: Ctx, userId: string, inst: Instrument, side: Side, raw: Raw, now: number, free: bigint, lim: { fall: number }): Built {
  const { db } = ctx
  const home = householdHome(db, userId)
  if (!usHomeOk(home)) throw refused('us_home_currency', US_HOME_REASON(home))
  const ask = ctx.market.get(inst.id, 'ask'), bid = ctx.market.get(inst.id, 'bid')
  if (!ask || !bid) throw refused('no_price', `No price has been received for ${inst.name} yet.`)
  const type = raw.type === 'limit' ? 'limit' : raw.type === undefined || raw.type === 'market' ? 'market' : null
  if (type === null) throw bad('The US exchange takes market and limit orders.', { type: 'Choose a market or a limit order.' })
  const validity = resolveValidity(raw, type, now, { zone: US_ZONE, sessionEnd: usSessionEnd })
  let limitPrice: string | undefined
  if (type === 'limit') {
    const text = typeof raw.limitPrice === 'string' ? raw.limitPrice.trim() : ''
    let ok = false
    try { ok = /^\d+(\.\d{1,2})?$/.test(text) && parsePrice(text) > 0n } catch { ok = false }
    if (!ok) throw bad('Enter your price in US dollars, to the cent.', { limitPrice: 'Enter your price in US dollars, such as 187.50.' })
    limitPrice = text
  }
  const session = sessionOf(inst, now)
  const src = priceSourceWords(ask.provider, ask.recvTs)
  const days = inst.meta.settlementDays ?? 1
  const lines: Built['lines'] = [], warnings: string[] = [], basis: string[] = []
  const unit = 'shares' // a US ETF is bought in shares as a US stock is: the sheet, the ticket and the record all say so
  basis.push(`Prices: ${src.short}. ${src.long} ${inst.name}: sellers ask ${ask.price}, buyers offer ${bid.price} US dollars, from ${ask.provider}, received ${new Date(ask.recvTs).toISOString()}. ${inst.meta.anchor && src.synthetic ? `Where the synthetic series started: ${inst.meta.anchor.source}.` : ''}`)
  const rests = type === 'limit'
  if (!session.open) warnings.push(rests ? `${usClosedText(now)} Your limit order is placed now and rests until the exchange opens.` : `${usClosedText(now)} A market order placed now is refused; nothing is held until it opens.`)
  lines.push({ label: 'Placed with', value: 'a paper US exchange, on paper', basis: 'rule', note: `${modeWords(storeMode(ctx.db)) ? `${modeWords(storeMode(ctx.db))}: no` : 'No'} exchange, broker or bank is contacted. Prices: ${src.short}.` })
  lines.push({ label: 'Price source', value: src.short, basis: src.synthetic ? 'estimate' : 'reference', note: src.long })
  lines.push({ label: 'Asset', value: `${unit === 'shares' ? 'Shares' : 'Units'} of ${inst.name}, in US dollars`, basis: 'exact' })
  lines.push({ label: 'Trading hours', value: usHoursText(), basis: 'rule', note: `${session.open ? 'Open now.' : 'Closed now.'} ${CALENDAR_STATUS} (${term(db, 'rule.us.hours')?.status ?? 'unverified'})` })
  lines.push({ label: 'Buyers offer / sellers ask', value: `$${bid.price} / $${ask.price}`, basis: 'estimate', note: 'A price for one share or unit, in US dollars' })

  let params: OrderParams, summary: string, cents: bigint, foreign: Built['foreign']
  const base = { instrumentId: inst.id, side, type, currency: 'USD', purpose: 'manual' } as const
  if (side === 'buy') {
    if (!isCents(raw.amount)) throw bad('Enter the amount in US dollars.', { amount: 'Enter the amount in US dollars.' })
    const amt = BigInt(raw.amount)
    if (amt > US_ORDER_CAP_CENTS) throw refused('over_cap', `${usd(amt)} is above QED's cap of ${usd(US_ORDER_CAP_CENTS)} for one paper order.`)
    const cash = usCashAccount(home)
    const have = available(db, userId, cash)
    const price = parsePrice(limitPrice !== undefined && parsePrice(limitPrice) < parsePrice(ask.price) ? limitPrice : ask.price)
    let qty = quantityFor(amt, 2, price, 0, 'down'), gross = notional(qty, 0, price, 2, 'up')
    while (qty > 0n) { const c = securityCosts(db, inst, 'buy', gross); if (gross + c.fee + c.tax <= amt) break; qty -= 1n; gross = notional(qty, 0, price, 2, 'up') }
    if (qty <= 0n) { const msg = `At the current price ${usd(amt)} buys less than one share once its commission is taken from it.`; throw bad(msg, { amount: msg }) }
    const c = securityCosts(db, inst, 'buy', gross)
    lines.push({ label: 'You would get', value: `${qty.toLocaleString('en-US')} ${unit}`, basis: 'estimate', note: `Whole ${unit} only; what is left of the amount stays in your balance${rests ? '. A limit order fills only at your price or better, at the price shown then' : ''}` })
    lines.push({ label: 'Paid for it', value: usd(gross), basis: 'estimate' })
    for (const p of c.parts) lines.push({ label: p.label, value: usd(p.amount), basis: 'estimate', note: `${US_COMMISSION.words} (${term(db, 'fee.us.commission')?.status ?? 'modelled'})` })
    lines.push({ label: 'Leaves your US-dollar balance', value: usd(gross + c.fee + c.tax), basis: 'estimate', note: home === 'USD' ? 'Your bank account is in US dollars.' : undefined })
    lines.push({ label: home === 'USD' ? 'In your bank account' : 'In your US-dollar balance', value: `${usd(have)} now; ${usd(have - amt)} at most after`, basis: 'exact' })
    if (have < amt) throw refused('insufficient_funds', home === 'USD' ? `You have ${usd(have)} available in your bank account; this needs ${usd(amt)}.` : `You have ${usd(have)} in your US-dollar balance; this needs ${usd(amt)}. Dollars come from a quoted conversion of rupees: open Money, change some rupees into dollars (it shows its spread, its fee and what it counts toward the Liberalised Remittance Scheme limit), then place this order again.`)
    cents = amt
    foreign = { currency: 'USD', account: cash, minor: String(amt) }
    params = { ...base, amount: String(raw.amount), ...(limitPrice ? { limitPrice } : {}), ...(validity && type === 'limit' ? { validity } : {}) }
    summary = `Buy ${usd(amt)} of ${inst.name}${limitPrice ? ` at $${limitPrice} or better` : ''}`.replace(/\s+/g, ' ')
  } else {
    const sellAll = raw.sellAll === true
    const qty = floorToStep(sellAll ? free : typeof raw.qty === 'string' && /^\d+$/.test(raw.qty) ? BigInt(raw.qty) : 0n, 1n)
    if (qty <= 0n) throw bad('Enter how many to sell, in whole shares.', { qty: 'Enter a whole number.' })
    if (qty > free) throw refused('insufficient_holding', `You have ${free.toLocaleString('en-US')} ${unit} free to sell.`)
    const gross = notional(qty, 0, parsePrice(bid.price), 2, 'down')
    const c = securityCosts(db, inst, 'sell', gross)
    lines.push({ label: 'You would sell', value: `${qty.toLocaleString('en-US')} ${unit}`, basis: 'exact' })
    lines.push({ label: 'Received for it', value: usd(gross), basis: 'estimate' })
    for (const p of c.parts) lines.push({ label: p.label, value: usd(p.amount), basis: 'estimate', note: US_COMMISSION.words })
    lines.push({ label: 'Reaches your US-dollar balance', value: `about ${usd(gross - c.fee)}, on ${usSettlementDate(zonedParts(now, US_ZONE).date, days)} (the next US business day)`, basis: 'estimate', note: `Settlement is T+${days}, at 10:00 New York time (QED's modelling choice). Until then the proceeds count in your worst case as money on its way.` })
    cents = gross
    params = { ...base, qty: String(qty), ...(limitPrice ? { limitPrice } : {}), ...(validity && type === 'limit' ? { validity } : {}) }
    summary = `Sell ${qty.toLocaleString('en-US')} ${unit} of ${inst.name}${limitPrice ? ` at $${limitPrice} or better` : ''}`.replace(/\s+/g, ' ')
  }
  if (rests) lines.push({ label: 'Stands until', value: standsUntilUs(validity), basis: 'exact', note: validity.kind === 'gtc' ? 'Until you cancel it. Part of it never fills part way: it fills whole or not at all.' : 'When that time comes, what has not filled is cancelled and the money or holding set aside for it is free again. America/New_York time.' })
  // what it is worth in the household's own money: a reference translation, never a price anyone can trade at
  const tr = translateUsd(ctx.market, now, cents, home, 'floor')
  // A purchase cannot be sized without a usable rate; a sale never waits on one (selling only brings dollars in), so it is shown without rupees.
  if (home === 'INR' && tr.home === null && side === 'sell') {
    warnings.push(`The dollar's reference rate cannot be used now (${tr.why}), so this sale is not shown in rupees. It can still be sold.`)
  } else if (home === 'INR') {
    if (tr.home === null) throw refused('no_rate', `This cannot be sized in rupees: ${tr.why}.`)
    lines.push({ label: 'In rupees, about', value: moneyText(money('INR', tr.home)), basis: 'reference', note: `At the US dollar's reference rate of ₹${tr.rate} (${tr.source}). A reference rate is not a price anyone can trade at; nothing is converted by this order.` })
    const l = lrsStatus(db, userId, now)
    lines.push({ label: 'Remittance count this financial year', value: `${usd(l.usedCents)} of ${usd(l.ceilingCents)}`, basis: 'rule', note: `This order changes nothing here: dollars were counted when rupees were changed into them (${l.label})` })
  }
  lines.push({ label: 'Once you approve', value: session.open ? (rests ? 'It fills at once if the price is at your limit or better, else it rests' : 'It fills at once at the price shown, or is refused') : (rests ? 'It rests until the exchange opens and the price reaches your limit' : 'It is refused: the exchange is closed'), basis: 'rule', note: 'A fill cannot be undone. A price older than 15 seconds is never used.' })
  const sizeHome = home === 'USD' ? cents : (translateUsd(ctx.market, now, cents, home, 'ceil').home ?? 0n) // 0 only for a sale with no usable rate (a purchase threw above)
  const counted = countedUsd(ctx.market, now, cents, home).counted
  // US shares count as zero toward the floor, so a purchase lowers the worst case by all the dollars it spends (policy.ts says the same)
  const worstDelta = side === 'buy' ? -Number(counted) : 0
  if (side === 'sell' && cents > US_ORDER_CAP_CENTS) warnings.push(`This sale is worth ${usd(cents)}, over ${usd(US_ORDER_CAP_CENTS)}, QED's cap for one paper order, so it will be refused. Sell part of it instead.`)
  if (side === 'buy') warnings.push(`US shares count as zero toward your floor, because the floor cannot sell them. This purchase lowers your worst case by the dollars it spends (${home === 'USD' ? 'counted in full' : 'at the reference rate less 12%'}). ${home === 'USD' ? '' : US_HAIRCUT_WORDS}`.trim())
  // A market order that would be refused if sent now cannot be approved: the sheet says why and offers a limit order (which rests).
  const ps = usPriceState(ctx.market, inst.id, now)
  lines.push({ label: 'Price status', value: `${ps.label}, ${ps.exchange}`, basis: ps.usable ? 'reference' : 'estimate', note: `${ps.text} Source: ${ps.source}${ps.sourceTs === null ? '' : `, source time ${usWhen(ps.sourceTs)}`}.` })
  const refusal = type === 'market' && !session.open ? `${usClosedText(now)} A market order is refused while the exchange is shut. Choose a limit order instead: it rests until the exchange opens and the price reaches your limit.`
    : type === 'market' && !ps.usable ? `The price cannot be relied on: ${ps.text} A market order is refused until it can. A limit order rests until it can.` : undefined
  return { ...(refusal ? { refusal } : {}), ...(ps.attribution ? { attribution: ps.attribution } : {}), kind: 'order', venue: inst.venue, params, summary, lines, warnings, basis, sizePaise: Number(sizeHome), worstDelta, quote: { source: ask.provider, best: ask.price }, ...(foreign ? { foreign } : {}) }
}
