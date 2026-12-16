/**
 * How much can go into this instrument now (R15): the largest order the engine would accept for a household, an instrument and a side,
 * with the check that binds and its figures. There is no second copy of any rule. Each candidate is made by the order sheet's own builder
 * (owner.ts buildOrder) and judged by the engine's own decide() (policy.ts), as the sheet and the execution do; nothing is stored.
 * The figure is what the rules accept WITHOUT the owner knowingly going below the floor or into the bank's reserve (an owner may accept
 * those with the password; that is a choice, not capacity). For a purchase the search is over the amount in the order's currency (minor units),
 * exact to the minor unit; a sale is judged as "everything free to sell".
 */
import { AppError } from './core.ts'
import { cnhkCapacity, isCnhkInstrument } from './cn-hk-api.ts'
import { available } from './ledger.ts'
import { buildOrder, engineRefusal } from './owner.ts'
import { instrument } from './registry.ts'
import { isUsVenue } from './us-equities.ts'
import { translateUsd, usCashAccount } from './us-money.ts'
import { sessionOf } from './securities.ts'
import { staysLiquid } from './liquidity.ts'
import { dueLater, limitFor, worstCase } from './valuation.ts'
import { usWhen } from './us-equities.ts'
/** R17 H-DEMO5 (DELTA-H H-13a): a time in India as the app shows dates ("Tue 15 Dec, 09:15"), never a machine date. */
const indiaWhen = (ms: number): string => new Date(ms).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })
import { householdHome } from './home-currency.ts'
import type { Ctx } from './types.ts'
import { money, moneyText } from '../shared/currency.ts'
import { homeMoneyMinor, homeUnits } from '../shared/home-money.ts'

export interface Capacity {
  instrumentId: string; side: 'buy' | 'sell'
  /** Minor units of `currency` for a purchase; for a sale, the quantity text that is free to sell. */
  max: string
  currency: string
  /** The same in the household's own currency at the reference rate, when it differs; null otherwise. */
  homeMax: string | null
  text: string
  homeText: string | null
  /** The check that stops a larger order, with its own figures; null when only the balance limits it. */
  binding: { check: string; detail: string } | null
  /** Why nothing can be put in at all, when max is zero. */
  why: string | null
}

type Eval = { ok: true } | { ok: false; kind: 'small' | 'refused'; check: string; detail: string }

async function evaluate(ctx: Ctx, userId: string, raw: Record<string, unknown>, now: number): Promise<Eval> {
  try {
    const built = await buildOrder(ctx, userId, raw, now)
    if (built.refusal) return { ok: false, kind: 'refused', check: 'sheet', detail: built.refusal }
    const decided = refuseFirst(ctx, userId, built, now)
    return decided ? { ok: false, kind: 'refused', ...decided } : { ok: true }
  } catch (e) {
    if (e instanceof AppError) return { ok: false, kind: e.status === 400 ? 'small' : 'refused', check: e.code, detail: e.message }
    throw e
  }
}
/** engineRefusal's text is its first failing check's detail; the name comes from the same decide() through the same function. */
function refuseFirst(ctx: Ctx, userId: string, built: Awaited<ReturnType<typeof buildOrder>>, now: number): { check: string; detail: string } | null {
  const why = engineRefusal(ctx, userId, built, '', `cap-${now}`, now, true)
  return why ?? null
}


/**
 * The capacity line is its own plain sentence, written from the binding check's NAME and the figures at the capacity itself, never from another
 * context's detail text (which may speak of an approval or a send that has not happened). The checks that can bind, and their sentence:
 *   funds-available                 the balance that pays holds no more
 *   worst-case-stays-above-floor    more (at nothing: even the smallest purchase, a US share's one share) would take the worst case below the
 *                                   floor, with the share of this holding counted as at risk; for a US share, every dollar it costs (R17 FIX-UI-A)
 *   worst-case-stays-above-floor-with-later-dues   the same once what falls due after the next 30 days is counted (R17, P8): the search
 *                                   runs the engine's own decide(), so the figure is already the smaller of the two checks' room
 *   stays-liquid                    more would leave the bank with less than it must keep for what is due
 *   market-open                     the exchange is shut until its next open
 *   price-fresh, us-price-live      the price cannot be relied on now
 *   us-order-within-cap             QED's cap for one paper order
 *   instrument-tradable, us-instrument-in-scope, us-home-currency, no_market_access, not offered (thrown): the instrument's own rules
 *   reference-rate-usable           no usable dollar rate to size it in the household's own currency
 * Any other check falls back to a neutral sentence that names the check; it never shows the raw detail.
 * The floor, the dues and the money kept are the household's own: written in its home currency (R17 FIX-V1, C-1: a dollar home read them
 * as rupees), through the one home-money formatter, which writes a rupee home's figures exactly as before.
 */
export function capacitySentence(ctx: Ctx, userId: string, instId: string, check: string, side: 'buy' | 'sell', capacityMinor: bigint, now: number, fmt: (m: bigint) => string): string {
  const inst = instrument(ctx.db, instId)!
  const name = inst.name
  const us = isUsVenue(inst)
  const lead = capacityMinor > 0n ? `You can put up to ${fmt(capacityMinor)} into ${name} today: ` : `Nothing can be put into ${name} today: `
  const own = householdHome(ctx.db, userId)
  const home = (p: number | bigint): string => homeMoneyMinor(BigInt(p), own)
  // R17 FIX-UI-A (SPECS-S1 fault 3): the floor's sentence says what the floor does with this purchase. A US share counts as nothing toward the
  // floor (policy.ts: the floor cannot sell it, US orders being the owner's own; valuation.ts counts it as zero), so every dollar it costs comes
  // off the worst case; a home-market holding counts after its limit, with its charges and the spread in full. At nothing, it is not "more"
  // that would cross the floor but the smallest purchase: one whole share of a US share (whole shares only, us-order.ts).
  const more = capacityMinor > 0n ? 'more' : us ? 'even one share' : 'even the smallest purchase'
  const counted = (): string => {
    if (us) return 'a US share counts as nothing toward your floor, because the floor cannot sell it: every dollar it costs comes off your worst case'
    const fall = limitFor(ctx.db, inst).fall
    return `QED counts ${Math.round(fall * 1000) / 10}% of ${inst.kind === 'mutual_fund' ? 'this fund' : inst.kind === 'etf' ? 'this ETF' : inst.kind === 'equity' ? 'this share' : 'this holding'} as at risk, and its charges and the spread in full`
  }
  switch (check) {
    case 'funds-available': case 'insufficient_funds': return `${lead}that is what ${us ? 'your US-dollar balance' : 'your bank account'} holds that is free to use.`
    case 'worst-case-stays-above-floor': {
      const w = worstCase(ctx.db, ctx.market, userId, now)
      return `${lead}${more} would take your worst case below your floor of ${home(w.line)} (${counted()}).`
    }
    case 'worst-case-stays-above-floor-with-later-dues': {
      const w = worstCase(ctx.db, ctx.market, userId, now), later = dueLater(ctx.db, userId, now)
      return `${lead}${more} would take your worst case below your floor of ${home(w.line)} once the ${home(later.total)} on record that falls due after the next 30 days is counted (${counted()}).`
    }
    case 'stays-liquid': {
      const kept = staysLiquid(ctx.db, userId, now, 0).needAfter
      return `${lead}more would leave less in your bank than the ${home(kept)} kept for what is due.`
    }
    case 'market-open': case 'sheet': {
      const sess = sessionOf(inst, now)
      if (!sess.open) return `Nothing can be bought now: the exchange is shut${sess.nextOpenAt === null ? '' : ` until ${isUsVenue(inst) ? usWhen(sess.nextOpenAt) : `${indiaWhen(sess.nextOpenAt)} India time`}`}.`
      return `${lead}the price cannot be relied on now.`
    }
    case 'price-fresh': case 'us-price-live': case 'no_price': return `Nothing can be bought now: the price cannot be relied on (it is stale, missing or being checked). ${capacityMinor > 0n ? lead.trimEnd() : ''}`.trim()
    case 'us-order-within-cap': case 'over_cap': return `${lead}that is QED's cap for one paper order.`
    case 'book-can-fill': return `${lead}that is as much as the order book as it stands can fill.`
    case 'instrument-tradable': case 'us-instrument-in-scope': case 'us_home_currency': case 'no_market_access': case 'not_offered': return `${lead}${name} is not open to this household here.`
    case 'reference-rate-usable': case 'no_rate': return `${lead}there is no usable dollar rate to size it in ${homeUnits(own)}.`
    default: return `${lead}the rule "${check}" allows no more.`
  }
}

export async function maxOrder(ctx: Ctx, userId: string, instrumentId: string, side: 'buy' | 'sell', now: number): Promise<Capacity> {
  // R15 CNHK: the China and Hong Kong desk answers for its own instruments, with its own check (whole lots, quota, T+1), not the engine's order sheet
  if (isCnhkInstrument(instrumentId)) return cnhkCapacity(ctx, userId, instrumentId, side, now) as unknown as Capacity
  const inst = instrument(ctx.db, instrumentId)
  if (!inst) throw new AppError(404, 'not_found', 'No such instrument.')
  const us = isUsVenue(inst)
  const home = householdHome(ctx.db, userId)
  const currency = us ? 'USD' : 'INR'
  const base = { instrumentId, side, currency } as const
  const fmt = (minor: bigint): string => moneyText(money(currency as 'INR' | 'USD', minor))
  const homeOf = (minor: bigint): string | null => {
    if (!us || home === 'USD') return null
    const t = translateUsd(ctx.market, now, minor, home, 'floor')
    return t.home === null ? null : homeMoneyMinor(t.home, home) // the home's own grouping (moneyText groups every currency in lakhs)
  }
  if (side === 'sell') {
    const e = await evaluate(ctx, userId, { kind: 'order', instrumentId, side: 'sell', sellAll: true, ...(us ? { type: 'market' } : {}) }, now)
    return { ...base, max: e.ok ? 'all' : '0', homeMax: null, text: e.ok ? `You can sell everything you hold of ${inst.name} that is free to sell today.` : e.check === 'insufficient_holding' || e.check === 'invalid' ? `Nothing can be sold: you hold none of ${inst.name} that is free to sell.` : capacitySentence(ctx, userId, instrumentId, e.check, 'sell', 0n, now, fmt).replace(/Nothing can be put into/, 'Nothing can be sold of'), homeText: null, binding: e.ok ? null : { check: e.check, detail: e.detail }, why: e.ok ? null : capacitySentence(ctx, userId, instrumentId, e.check, 'sell', 0n, now, fmt) }
  }
  const cashAccount = us ? usCashAccount(home) : 'bank'
  const hi0 = available(ctx.db, userId, cashAccount)
  const mk = (amount: bigint): Record<string, unknown> => ({ kind: 'order', instrumentId, side: 'buy', amount: Number(amount), ...(us ? { type: 'market' } : inst.kind === 'mutual_fund' ? {} : { type: 'market', maxSlippageBps: 100 }) })
  if (hi0 <= 0n) return { ...base, max: '0', homeMax: null, text: `Nothing can be put into ${inst.name} today: no money is free in ${us ? 'your US-dollar balance' : 'your bank account'}.`, homeText: null, binding: { check: 'funds-available', detail: 'No money is available.' }, why: 'No money is available.' }
  let hi = hi0
  const top = await evaluate(ctx, userId, mk(hi), now)
  let binding: Capacity['binding'] = null
  let lo = 0n
  if (top.ok) lo = hi
  else {
    // largest x for which an order is accepted or only too small to buy a lot (monotone: more money is never easier)
    let a = 0n, b = hi // a: small-or-ok, b: refused
    let atB: Eval = top // the answer at b: when the search ends, the refusal of the smallest amount refused by a rule
    while (b - a > 1n) {
      const m = (a + b) / 2n
      const e = await evaluate(ctx, userId, mk(m), now)
      if (e.ok || (!e.ok && e.kind === 'small')) a = m; else { b = m; atB = e }
    }
    const ok = a > 0n && (await evaluate(ctx, userId, mk(a), now)).ok
    lo = ok ? a : 0n
    const over = await evaluate(ctx, userId, mk(lo + 1n), now)
    // R17 FIX-UI-A: at nothing, the check that binds is the one that refuses the smallest purchase, not the one that refuses the whole balance
    // (the whole balance can be stopped by the first floor check while one share is stopped by the second, with later dues counted)
    binding = lo === 0n ? (atB.ok ? null : { check: atB.check, detail: atB.detail }) : over.ok ? null : { check: over.check, detail: over.detail }
  }
  if (lo === 0n) {
    const why = binding ? capacitySentence(ctx, userId, instrumentId, binding.check, 'buy', 0n, now, fmt) : `Nothing can be put into ${inst.name} today: even the smallest purchase is not accepted.`
    return { ...base, max: '0', homeMax: null, text: why, homeText: null, binding, why }
  }
  const hm = homeOf(lo)
  const lead = `You can put up to ${fmt(lo)} into ${inst.name} today`
  return { ...base, max: String(lo), homeMax: hm, text: binding ? capacitySentence(ctx, userId, instrumentId, binding.check, 'buy', lo, now, fmt) : `${lead}: only your ${us ? 'US-dollar balance' : 'bank balance'} limits it.`, homeText: hm ? `About ${hm} at the reference rate; a reference rate is not a price anyone can trade at.` : null, binding, why: null }
}
