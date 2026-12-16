/**
 * US share returns (R14): what the household's own US fills made, in dollars and in rupees. Pure: no database, no clock, no network.
 * The loader (us-returns-data.ts) reads the fills and the dollar conversions; this file does the arithmetic, in whole minor units
 * (US cents, paise) with every rounding named.
 *
 * Rules (each is tested in us-returns.test.ts):
 *  - Lots, FIFO per instrument. A buy's lot costs its amount PLUS its commission. A sale consumes the oldest lots first; realised
 *    gain = the sale's amount less its commission, less the cost of the shares it consumed. A lot sold in part keeps the rest of its
 *    cost exactly (the part taken is rounded half up; the last share takes the remainder), so no cent is made or lost.
 *  - Corporate actions come from an event list (empty today: the paper exchange has no feed, and nothing is invented). A split on
 *    date D changes every lot held before D (quantity x num/den, never the total cost); a split that leaves a fraction of a share
 *    is refused, not rounded. A cash dividend is paid on the shares held before its ex-date, rounded half up once on the whole
 *    payment, counted at its pay date; withholding tax is not modelled. Dates are New York dates; a fill on D itself is after D's
 *    action. An action dated after today (or paid after today) is left out until it has happened.
 *  - The rupee cost of dollars. The paper dollar balance is a POOL with a US-dollar total and the rupees paid for it. Every
 *    conversion of rupees into dollars adds its dollars and the rupees that left the bank for them (rate and fee). Every dollar that
 *    leaves (a purchase, a conversion back) takes the pool's AVERAGE rupee cost. Sale money and dividends return to the pool at the
 *    pool's own average, so a sale never reprices dollars still in the pool; if the pool is empty they return at the rupee rate of
 *    the lots sold. A purchase the pool cannot cover in full gets no rupee cost: dollars with no recorded conversion are not guessed.
 *  - Value now in rupees = dollars x the reference rate, rounded down (as Grow's headline is). The rupee gain splits exactly:
 *    security effect = (value - cost) in dollars x the average rate paid (rounded half up); FX effect = the rest, which is within
 *    one paisa of value x (rate now - rate paid). The two always add to the gain.
 *  - Annualised: the money-weighted rate (XIRR) in dollars over the buys, sales, dividends and the value now, only when the first
 *    flow is at least 365 days old and exactly one rate solves it. Otherwise the period gain stands and the reason is said.
 */
import { convertMinor, minorUnit } from '../shared/currency.ts'
import { divRound, mulRatio, parseRatio, pow10, type Ratio, ratio, roundRatio } from '../shared/instrument.ts'
import { openLotCost } from './ledger.ts'
import { zonedInstant, zonedParts } from '../shared/zone.ts'

const DAY = 86_400_000
const NY = 'America/New_York'
export const MIN_ANNUAL_DAYS = 365
export const PRACTICE_NOTE = 'Practice only: these are practice trades with simulated dollars, simulated remittance tracking and paper performance. They are not brokerage holdings, remittances or taxable events, and none of it belongs on a tax return.'
export const NO_EVENTS_NOTE = 'No dividends or splits recorded for your holding period: QED has no verified source of corporate actions yet, so none is assumed.'

export interface UsFill { id: string; ts: number; instrumentId: string; side: 'buy' | 'sell'; qty: bigint; amountCents: bigint; feeCents: bigint }
export type CorpEvent =
  | { kind: 'split'; instrumentId: string; date: string; num: bigint; den: bigint; source: string }
  | { kind: 'dividend'; instrumentId: string; exDate: string; payDate?: string; perShare: string; source: string }
/** Dollars into the pool (with the rupees paid for them, fee included), or out of it (a conversion back, a payment). */
export type PoolEvent = { ts: number; kind: 'in'; usd: bigint; inr: bigint } | { ts: number; kind: 'out'; usd: bigint }
/** The reference now: rupees for ONE whole unit of the currency the figures are in (ReturnsInput.currency). */
export interface RateNow { mid: Ratio; text: string; label: string; source: string; observedAt: number }
export interface ReturnsInput {
  fills: UsFill[]; events: CorpEvent[]; pool: PoolEvent[]; now: number
  /** Value of the shares held now, in US cents, by instrument; null when there is no price. */
  values: Record<string, bigint | null>
  rate: RateNow | null; home: 'INR' | 'USD' | string
  /**
   * The currency every figure of this input is in (its fills, values, pool and dividends): the US dollar when not named;
   * cn-hk-returns.ts names CNH or HKD. R17: the rupee figures are made by the one conversion, which takes both currencies' decimal
   * places itself, and a dividend is in this currency's own smallest units; before, both assumed two places.
   */
  currency?: string
}

// ------------------------------------------------------------------------------------------------ annualised

export interface Flow { ts: number; amount: number }
export type XirrReason = 'one-sided' | 'no-solution' | 'ambiguous'
/**
 * The money-weighted annual rate: the r where the flows, discounted by (1+r)^(days/365) from the first, sum to nothing. Searched on
 * x = ln(1+r) over a fine grid; exactly one sign change is bisected, none or several are refused (a guess would mislead).
 */
export function xirr(flows: Flow[]): { rate: number | null; reason: XirrReason | null } {
  const f = flows.filter((x) => x.amount !== 0 && Number.isFinite(x.amount)).sort((a, b) => a.ts - b.ts)
  if (!f.some((x) => x.amount < 0) || !f.some((x) => x.amount > 0)) return { rate: null, reason: 'one-sided' }
  const t0 = f[0]!.ts
  if (f[f.length - 1]!.ts === t0) return { rate: null, reason: 'no-solution' }
  const yrs = f.map((x) => (x.ts - t0) / (365 * DAY))
  const scale = f.reduce((s, x) => s + Math.abs(x.amount), 0)
  const npv = (x: number): number => f.reduce((s, c, i) => s + c.amount * Math.exp(-x * yrs[i]!), 0)
  const lo = -20, hi = 10, step = 0.01
  let prevX = lo, prev = npv(lo), roots: [number, number][] = []
  for (let k = 1; k <= Math.round((hi - lo) / step); k++) {
    const x = lo + k * step, v = npv(x)
    if (v === 0) roots.push([x, x])
    else if (prev !== 0 && Math.sign(v) !== Math.sign(prev)) roots.push([prevX, x])
    prevX = x; prev = v
  }
  roots = roots.filter((r, i) => i === 0 || r[0] !== roots[i - 1]![1] || r[0] !== r[1])
  if (roots.length === 0) return { rate: null, reason: 'no-solution' }
  if (roots.length > 1) return { rate: null, reason: 'ambiguous' }
  let [a, b] = roots[0]!
  for (let i = 0; i < 200 && b - a > 1e-14; i++) { const m = (a + b) / 2; if (Math.sign(npv(m)) === Math.sign(npv(a))) a = m; else b = m }
  const x = (a + b) / 2
  if (Math.abs(npv(x)) / scale > 1e-9) return { rate: null, reason: 'no-solution' }
  return { rate: Math.exp(x) - 1, reason: null }
}

export interface Annual { rate: number | null; reason: 'young' | XirrReason | 'no-price' | null; heldDays: number; text: string }
function annualOf(flows: Flow[], now: number, priced: boolean): Annual {
  const first = flows.reduce((m, f) => Math.min(m, f.ts), Infinity)
  const heldDays = Number.isFinite(first) ? Math.max(0, Math.floor((now - first) / DAY)) : 0
  const no = (reason: NonNullable<Annual['reason']>, why: string): Annual => ({ rate: null, reason, heldDays, text: `Annualised: not shown, ${why}` })
  if (!priced) return no('no-price', 'the value of what you hold is not available now')
  if (heldDays < MIN_ANNUAL_DAYS) return no('young', `held ${heldDays} ${heldDays === 1 ? 'day' : 'days'} (needs a full year)`)
  const r = xirr(flows)
  if (r.rate === null) return no(r.reason!, r.reason === 'ambiguous' ? 'the cash flows have more than one annual rate that fits' : r.reason === 'one-sided' ? 'the cash flows all run one way' : 'no single annual rate fits the cash flows')
  return { rate: r.rate, reason: null, heldDays, text: `Annualised: ${(r.rate * 100).toFixed(1)}% a year (money-weighted, in US dollars)` }
}

// ------------------------------------------------------------------------------------------------ results

export interface InrView { costInr: bigint; valueInr: bigint; gainInr: bigint; securityInr: bigint; fxInr: bigint; costUsd: bigint; purchaseRate: string }
export interface HoldingReturns {
  instrumentId: string; status: 'ok' | 'incomplete'; why: string | null
  qty: bigint; costUsd: bigint; valueUsd: bigint | null; unrealisedUsd: bigint | null; unrealisedPct: number | null
  boughtUsd: bigint; realisedUsd: bigint; dividendsUsd: bigint; feesUsd: bigint; totalReturnUsd: bigint | null; totalReturnPct: number | null
  inr: InrView | null; inrWhy: string | null; annual: Annual; firstFlowTs: number | null
}
export interface UsReturns {
  holdings: HoldingReturns[]; total: HoldingReturns; eventsRecorded: number; rateNow: { text: string; label: string; source: string; observedAt: number } | null
  practice: string; noEvents: string | null
}

/** A lot as bought (q0 units for c0 cents, r0 rupees) and what is left of it; its cost is sliced by the ledger's own rule (R15-FA-19). */
interface Lot { qty: bigint; usd: bigint; inr: bigint | null; q0: bigint; c0: bigint; r0: bigint | null }
interface Acc { lots: Lot[]; realised: bigint; dividends: bigint; fees: bigint; bought: bigint; flows: Flow[]; bad: string | null }

const pct = (n: bigint, d: bigint): number | null => (d > 0n ? Number(n) / Number(d) : null)
/** Rupees paid for one WHOLE unit of the figure's currency, to four places: both amounts are in their own smallest units, so each is scaled by its own currency's decimals. */
const rateText = (inr: bigint, usd: bigint, currency: string): string => { const s = divRound(inr * 10_000n * pow10(minorUnit(currency)), usd * pow10(minorUnit('INR')), 'halfExpand').toString().padStart(5, '0'); return `${s.slice(0, -4)}.${s.slice(-4)}` }

export function computeReturns(input: ReturnsInput): UsReturns {
  const { now, rate } = input
  const currency = input.currency ?? 'USD'
  const today = zonedParts(now, NY).date
  const ids = new Set(input.fills.map((f) => f.instrumentId))
  const parsed = new Map<CorpEvent, Ratio>()
  type Item = { ts: number; rank: number; seq: number; run: () => void }
  const items: Item[] = []
  const acc = new Map<string, Acc>()
  const of = (id: string): Acc => { let a = acc.get(id); if (!a) acc.set(id, a = { lots: [], realised: 0n, dividends: 0n, fees: 0n, bought: 0n, flows: [], bad: null }); return a }
  let pool = { usd: 0n, inr: 0n }
  let seq = 0, recorded = 0
  const push = (ts: number, rank: number, run: () => void): void => { items.push({ ts, rank, seq: seq++, run }) }
  /** Take `usd` out of the pool at its average; null when the pool cannot cover it. */
  const draw = (usd: bigint): bigint | null => {
    if (usd <= 0n) return 0n
    if (pool.usd < usd) return null
    const out = usd === pool.usd ? pool.inr : divRound(pool.inr * usd, pool.usd, 'halfExpand')
    pool = { usd: pool.usd - usd, inr: pool.inr - out }
    return out
  }
  /** Put `usd` back: at the pool's average, else at `fallback` (rupees for these dollars), else not at all. */
  const give = (usd: bigint, fallback: bigint | null): void => {
    if (usd <= 0n) return
    const inr = pool.usd > 0n ? divRound(pool.inr * usd, pool.usd, 'halfExpand') : fallback
    if (inr !== null) pool = { usd: pool.usd + usd, inr: pool.inr + inr }
  }

  for (const p of input.pool) push(p.ts, 0, () => { if (p.kind === 'in') pool = { usd: pool.usd + p.usd, inr: pool.inr + p.inr }; else draw(p.usd) })

  for (const e of input.events) {
    if (!ids.has(e.instrumentId)) continue
    if (e.kind === 'split') {
      if (e.date > today) continue
      recorded++
      push(zonedInstant(e.date, '00:00', NY), 1, () => {
        const a = of(e.instrumentId); if (a.bad) return
        for (const l of a.lots) { if ((l.qty * e.num) % e.den !== 0n) { a.bad = `a ${e.num}-for-${e.den} split on ${e.date} would leave a fraction of a share, which QED does not hold`; return } }
        for (const l of a.lots) l.qty = (l.qty * e.num) / e.den
      })
    } else {
      const pay = e.payDate ?? e.exDate
      if (pay > today || e.exDate > today) continue
      recorded++
      const per = parseRatio(e.perShare); parsed.set(e, per)
      push(zonedInstant(e.exDate, '00:00', NY), 1, () => {
        const a = of(e.instrumentId); if (a.bad) return
        const held = a.lots.reduce((s, l) => s + l.qty, 0n)
        // shares × the payment per share, in the smallest units of the figure's currency (its own decimals, not a hundred), rounded half up once
        const amount = roundRatio(mulRatio(per, ratio(held * pow10(minorUnit(currency)))), 'halfExpand')
        if (amount <= 0n) return
        a.dividends += amount; a.flows.push({ ts: zonedInstant(pay, '00:00', NY), amount: Number(amount) })
        give(amount, null)
      })
    }
  }

  for (const f of input.fills) push(f.ts, 2, () => {
    const a = of(f.instrumentId); if (a.bad) return
    a.fees += f.feeCents
    if (f.side === 'buy') {
      const usd = f.amountCents + f.feeCents
      const inr = draw(usd)
      a.lots.push({ qty: f.qty, usd, inr, q0: f.qty, c0: usd, r0: inr }); a.bought += usd; a.flows.push({ ts: f.ts, amount: -Number(usd) })
      return
    }
    if (a.lots.reduce((s, l) => s + l.qty, 0n) < f.qty) { a.bad = `the fills show a sale of more shares than were bought (${f.qty} sold), so the history is incomplete`; return }
    let left = f.qty, usdGone = 0n, inrGone: bigint | null = 0n
    while (left > 0n) {
      const l = a.lots[0]!
      const take = left >= l.qty ? l.qty : left
      // R15-FA-19: one allocation rule for a lot's cost, the ledger's (ledger.ts openLotCost): what the slice takes is what is left
      // of the lot's cost before it less what is left after it, so the returns agree with the record to the minor unit
      const u = openLotCost(l.c0, l.q0, l.qty) - openLotCost(l.c0, l.q0, l.qty - take)
      const i = l.inr === null || l.r0 === null ? null : openLotCost(l.r0, l.q0, l.qty) - openLotCost(l.r0, l.q0, l.qty - take)
      usdGone += u; inrGone = inrGone === null || i === null ? null : inrGone + i
      if (take === l.qty) a.lots.shift(); else { l.qty -= take; l.usd -= u; if (l.inr !== null && i !== null) l.inr -= i }
      left -= take
    }
    const net = f.amountCents - f.feeCents
    a.realised += net - usdGone; a.flows.push({ ts: f.ts, amount: Number(net) })
    give(net, inrGone === null || usdGone === 0n ? null : divRound(inrGone * net, usdGone, 'halfExpand'))
  })

  items.sort((x, y) => x.ts - y.ts || x.rank - y.rank || x.seq - y.seq).forEach((i) => i.run())

  const usable = rate !== null && input.home === 'INR'
  const holdings: HoldingReturns[] = [...ids].sort().map((id) => {
    const a = of(id)
    const empty = (why: string): HoldingReturns => ({ instrumentId: id, status: 'incomplete', why, qty: 0n, costUsd: 0n, valueUsd: null, unrealisedUsd: null, unrealisedPct: null, boughtUsd: a.bought, realisedUsd: 0n, dividendsUsd: 0n, feesUsd: 0n, totalReturnUsd: null, totalReturnPct: null, inr: null, inrWhy: null, annual: { rate: null, reason: null, heldDays: 0, text: 'Annualised: not shown, the history is incomplete' }, firstFlowTs: null })
    if (a.bad) return empty(a.bad)
    const qty = a.lots.reduce((s, l) => s + l.qty, 0n)
    const costUsd = a.lots.reduce((s, l) => s + l.usd, 0n)
    const value = qty === 0n ? 0n : input.values[id] ?? null
    const unrealised = value === null ? null : value - costUsd
    const total = unrealised === null ? null : a.realised + a.dividends + unrealised
    let inr: InrView | null = null, inrWhy: string | null = null
    if (qty > 0n && input.home === 'INR') {
      if (!usable) inrWhy = 'there is no usable reference rate for the US dollar'
      else if (value === null) inrWhy = null
      else if (a.lots.some((l) => l.inr === null)) inrWhy = 'some of the dollars have no recorded conversion into rupees, so their rupee cost is unknown'
      else {
        const costInr = a.lots.reduce((s, l) => s + l.inr!, 0n)
        const valueInr = convertMinor(value, currency, 'INR', rate!.mid, 'floor')
        const gainInr = valueInr - costInr
        const securityInr = divRound((value - costUsd) * costInr, costUsd, 'halfExpand')
        inr = { costInr, valueInr, gainInr, securityInr, fxInr: gainInr - securityInr, costUsd, purchaseRate: rateText(costInr, costUsd, currency) }
      }
    }
    const flows = [...a.flows]
    if (qty > 0n && value !== null) flows.push({ ts: now, amount: Number(value) })
    return {
      instrumentId: id, status: 'ok', why: null, qty, costUsd, valueUsd: value, unrealisedUsd: unrealised, unrealisedPct: unrealised === null ? null : pct(unrealised, costUsd),
      boughtUsd: a.bought, realisedUsd: a.realised, dividendsUsd: a.dividends, feesUsd: a.fees, totalReturnUsd: total, totalReturnPct: total === null ? null : pct(total, a.bought),
      inr, inrWhy, annual: annualOf(flows, now, qty === 0n || value !== null), firstFlowTs: a.flows.length ? Math.min(...a.flows.map((f) => f.ts)) : null,
    }
  })

  // the total over every instrument ever traded: any incomplete one makes the total unknown rather than partial
  const ok = holdings.every((h) => h.status === 'ok')
  const sum = (f: (h: HoldingReturns) => bigint): bigint => holdings.reduce((s, h) => s + f(h), 0n)
  const priced = holdings.every((h) => h.qty === 0n || h.valueUsd !== null)
  const allFlows: Flow[] = []
  for (const h of holdings) { const a = acc.get(h.instrumentId)!; allFlows.push(...a.flows); if (h.qty > 0n && h.valueUsd !== null) allFlows.push({ ts: now, amount: Number(h.valueUsd) }) }
  const open = holdings.filter((h) => h.qty > 0n)
  let tInr: InrView | null = null, tWhy: string | null = null
  if (ok && input.home === 'INR' && open.length) {
    if (open.some((h) => h.inr === null)) tWhy = open.find((h) => h.inrWhy)?.inrWhy ?? null
    else {
      const costInr = open.reduce((s, h) => s + h.inr!.costInr, 0n), costUsd = open.reduce((s, h) => s + h.inr!.costUsd, 0n)
      const valueInr = open.reduce((s, h) => s + h.inr!.valueInr, 0n), securityInr = open.reduce((s, h) => s + h.inr!.securityInr, 0n)
      const gainInr = valueInr - costInr
      tInr = { costInr, valueInr, gainInr, securityInr, fxInr: gainInr - securityInr, costUsd, purchaseRate: rateText(costInr, costUsd, currency) }
    }
  }
  const val = ok && priced ? sum((h) => h.valueUsd ?? 0n) : null
  const costUsd = sum((h) => h.costUsd), bought = sum((h) => h.boughtUsd)
  const unreal = val === null ? null : val - costUsd
  const tot = unreal === null ? null : sum((h) => h.realisedUsd) + sum((h) => h.dividendsUsd) + unreal
  const total: HoldingReturns = {
    instrumentId: 'all', status: ok ? 'ok' : 'incomplete', why: ok ? null : 'one holding\'s history is incomplete, so no total is shown',
    qty: sum((h) => h.qty), costUsd, valueUsd: val, unrealisedUsd: unreal, unrealisedPct: unreal === null ? null : pct(unreal, costUsd),
    boughtUsd: bought, realisedUsd: sum((h) => h.realisedUsd), dividendsUsd: sum((h) => h.dividendsUsd), feesUsd: sum((h) => h.feesUsd), totalReturnUsd: tot, totalReturnPct: tot === null ? null : pct(tot, bought),
    inr: tInr, inrWhy: tWhy, annual: ok ? annualOf(allFlows, now, priced) : { rate: null, reason: null, heldDays: 0, text: 'Annualised: not shown, the history is incomplete' },
    firstFlowTs: allFlows.length ? Math.min(...allFlows.map((f) => f.ts)) : null,
  }
  return { holdings, total, eventsRecorded: recorded, rateNow: rate ? { text: rate.text, label: rate.label, source: rate.source, observedAt: rate.observedAt } : null, practice: PRACTICE_NOTE, noEvents: recorded === 0 ? NO_EVENTS_NOTE : null }
}

// ------------------------------------------------------------------------------------------------ the whole US portfolio

/**
 * The US-dollar cash in five figures that are not the same thing (R15), in US cents:
 *   settledUsd      what the dollar balance holds (settled money only: a sale's proceeds are not in it until T+1)
 *   heldUsd         set aside for resting buy orders (a limit order reserves its dollars until it fills, is cancelled or expires)
 *   buyingPowerUsd  settled and not set aside: the most a new purchase may use. Unsettled proceeds are NOT buying power (a cash account)
 *   unsettledUsd    sale proceeds due on their settlement day (recv:USD): not spendable, not convertible, not withdrawable
 *   withdrawableUsd the most that can leave as dollars: a conversion back to rupees can use only settled, unreserved dollars. Today this
 *                   equals buying power; they are stated apart because they answer different questions and may part.
 */
export interface UsCash { settledUsd: bigint; heldUsd: bigint; buyingPowerUsd: bigint; unsettledUsd: bigint; withdrawableUsd: bigint }
export function usCashFigures(settled: bigint, available: bigint, unsettled: bigint): UsCash {
  const buyingPower = available < 0n ? 0n : available > settled ? settled : available
  return { settledUsd: settled, heldUsd: settled - buyingPower, buyingPowerUsd: buyingPower, unsettledUsd: unsettled, withdrawableUsd: buyingPower }
}

export interface Portfolio {
  cash: UsCash
  sharesUsd: bigint | null; cashUsd: bigint; inTransitUsd: bigint; totalUsd: bigint | null
  /** The total translated at the reference rate, rounded down; null for a US-dollar household or with no usable rate. Never added to the dollar figures. */
  inr: { valueInr: bigint; rate: string; label: string; source: string; observedAt: number } | null
}
/**
 * Shares at the price the desk shows, plus the dollar balance, plus sale money still on its way (T+1), all in US cents. A share
 * value that is not available now makes the total not available now, never a stale or partial figure presented as current. The
 * rupee figure is the dollar total translated once; dollars and paise are never added.
 */
export function portfolioOf(sharesUsd: bigint | null, cashUsd: bigint, inTransitUsd: bigint, rate: RateNow | null, home: string, availableUsd: bigint = cashUsd): Portfolio {
  const totalUsd = sharesUsd === null ? null : sharesUsd + cashUsd + inTransitUsd
  const inr = totalUsd !== null && home === 'INR' && rate ? { valueInr: convertMinor(totalUsd, 'USD', 'INR', rate.mid, 'floor'), rate: rate.text, label: rate.label, source: rate.source, observedAt: rate.observedAt } : null
  return { cash: usCashFigures(cashUsd, availableUsd, inTransitUsd), sharesUsd, cashUsd, inTransitUsd, totalUsd, inr }
}
