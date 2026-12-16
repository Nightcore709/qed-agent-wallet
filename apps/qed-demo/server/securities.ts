/**
 * The paper securities desks' rules and data (R13, audit G2): exchange-traded funds and shares on a paper exchange, a
 * Treasury bill and a government bond on a paper government-securities desk. The desks themselves are in venues.ts; this
 * module holds what they and the screens share: trading hours, the costs applied at execution, the price of a bill and a
 * bond from its yield, the coupons a bond pays, the synthetic data feed, and the catalogue of what is not offered yet.
 *
 * Data. No live market data is used for any of these. Prices come from a synthetic feed (provider "synthetic-markets"): a
 * seeded random walk that starts from a value the instrument names, with its source. An ETF starts from the NAV AMFI
 * published for its scheme on a stated day (a recorded public value, which is a fund's NAV and not an exchange price); a
 * share starts from a round number; a bill and a bond start from a round yield. Every price after the start is generated on
 * this computer. The feed's source name is shown wherever a price is.
 *
 * Costs. Every rate here is read from the terms table (registry.ts SECURITY_TERMS) when an order is filled, and each carries
 * its own status: the exchange's and SEBI's charges, securities transaction tax and stamp duty were read from their primary
 * sources on 24 Nov 2026; GST on the exchange's charges is not verified, and the brokerage and the depository charge are
 * modelled prices, not rules. The screens show each status. Market holidays are not modelled.
 */
import { existsSync, readFileSync } from 'node:fs'
import { addDays, type Db, ist, istInstant, whenIst } from './core.ts'
import { type Market, type Provider, type Tick } from './market.ts'
import { type Instrument, type InstrumentMeta, instruments, termValue } from './registry.ts'
import { businessDayOnOrBefore, fixed, Walk } from './synthetic.ts'
import { fromAmountText } from '../shared/amount-text.ts'
import { decimalToMinor, fraction, pow10 } from '../shared/fixed.ts'
import { minorUnit } from '../shared/currency.ts'
import { isUsVenue, US_ZONE, usClosedText, usCosts, usSession } from './us-equities.ts'

export const SYNTH_MARKETS = 'synthetic-markets'
export const SECURITY_KINDS: ReadonlySet<string> = new Set(['etf', 'equity', 'tbill', 'gsec'])
export const isSecurity = (inst: { kind: string }): boolean => SECURITY_KINDS.has(inst.kind)
export const isDebt = (inst: { kind: string }): boolean => inst.kind === 'tbill' || inst.kind === 'gsec'
export const DATA_LABEL = 'Synthetic prices generated on this QED installation, not market data'

// ---------------------------------------------------------------------------------------------- hours

const minutesOf = (hm: string): number => { const [h, m] = hm.split(':').map(Number); return (h ?? 0) * 60 + (m ?? 0) }
const HOURS_DEFAULT = { open: '09:15', close: '15:30' }

/**
 * The exchange's TRADING holidays for equities in 2026 (the days its market is shut on a weekday), as the exchange's own page listed them
 * on 28 Nov 2026 (docs/research/lead/20261128-india-holidays-first-hand.md; BSE's list agreed on every date). The page prints no "as on" date
 * and may be amended. Nothing is known after 31 Dec 2026, so a later weekday is treated as open and the screens say the list ends there. The
 * Muhurat session of Sunday 8 Nov 2026 is not modelled. The government-securities desk's own holiday lists were not read: NOT VERIFIED, so that
 * desk keeps weekends only. Equals the note's rows (in-calendar.test.ts).
 */
export const IN_TRADING_HOLIDAYS_2026: readonly (readonly [string, string])[] = [
  ['2026-01-15', 'Municipal Corporation Election - Maharashtra'], ['2026-01-26', 'Republic Day'], ['2026-03-03', 'Holi'], ['2026-03-26', 'Shri Ram Navami'],
  ['2026-03-31', 'Shri Mahavir Jayanti'], ['2026-04-03', 'Good Friday'], ['2026-04-14', 'Dr. Baba Saheb Ambedkar Jayanti'], ['2026-05-01', 'Maharashtra Day'],
  ['2026-05-28', 'Bakri Id'], ['2026-06-26', 'Muharram'], ['2026-09-14', 'Ganesh Chaturthi'], ['2026-10-02', 'Mahatma Gandhi Jayanti'],
  ['2026-10-20', 'Dussehra'], ['2026-11-10', 'Diwali-Balipratipada'], ['2026-11-24', 'Prakash Gurpurb Sri Guru Nanak Dev'], ['2026-12-25', 'Christmas'],
]
/** The exchange's trading holiday on an India date, by its published name, or null (never after 31 Dec 2026, which the list does not reach). */
export const tradingHoliday = (inst: { venue?: string }, date: string): string | null => (inst.venue === 'paper-exchange' && date <= '2026-12-31' ? IN_TRADING_HOLIDAYS_2026.find(([d]) => d === date)?.[1] ?? null : null)
export const HOLIDAY_LIST_WORDS = 'Trading holidays are the exchange\'s 2026 list as its page showed it on 28 Nov 2026 (it may amend it); it had published none after 31 Dec 2026, so later weekdays are treated as open. The Muhurat session of Sunday 8 Nov 2026 is not modelled.'

export interface Session { open: boolean; opens: string; closes: string; nextOpenAt: number | null; holiday?: string | null }
/** Is the desk open at `now`: its hours, Monday to Friday, India time. Holidays are not modelled. */
export function sessionOf(inst: { meta: InstrumentMeta; venue?: string }, now: number): Session {
  // a US instrument keeps New York's hours and the exchange's holiday list (us-equities.ts)
  if (inst.meta.zone === US_ZONE) { const u = usSession(now); return { open: u.open, opens: u.opens, closes: u.closes, nextOpenAt: u.nextOpenAt } }
  const h = inst.meta.hours ?? HOURS_DEFAULT
  const t = ist(now)
  const holiday = tradingHoliday(inst, t.date)
  const weekday = t.weekday >= 1 && t.weekday <= 5 && !holiday
  const open = weekday && t.minutes >= minutesOf(h.open) && t.minutes < minutesOf(h.close)
  let nextOpenAt: number | null = null
  if (!open) {
    let d = weekday && t.minutes < minutesOf(h.open) ? t.date : addDays(t.date, 1)
    for (let k = 0; k < 14; k++) { const w = new Date(`${d}T00:00:00Z`).getUTCDay(); if (w >= 1 && w <= 5 && !tradingHoliday(inst, d)) break; d = addDays(d, 1) }
    nextOpenAt = istInstant(d, h.open)
  }
  return { open, opens: h.open, closes: h.close, nextOpenAt, holiday }
}
/**
 * The close of the current or next trading session after `now` for an Indian desk (what "until the end of today's session" means
 * for a resting order): its own hours, Monday to Friday, India time; holidays are not modelled. Never null: the weekday rule has no end.
 */
export function sessionEndOf(inst: { meta: InstrumentMeta; venue?: string }, now: number): number {
  const h = inst.meta.hours ?? HOURS_DEFAULT
  let d = ist(now).date
  for (let k = 0; k < 8; k++, d = addDays(d, 1)) {
    const w = new Date(`${d}T00:00:00Z`).getUTCDay()
    if (w < 1 || w > 5 || tradingHoliday(inst, d)) continue
    const at = istInstant(d, h.close)
    if (at > now) return at
  }
  return istInstant(addDays(ist(now).date, 1), h.close) // unreachable: a week always holds a weekday
}
/**
 * How much value one pass of an Indian desk's price fills of a resting order: Rs 50,000 at the displayed price, as whole lots (at
 * least one lot). A modelling choice, not an exchange rule: the paper desk shows one price and no depth, so it is given a size to show.
 * It is what lets a resting order fill in parts, each part on its own fresh price and with its own charges.
 */
export const IN_PART_FILL_PAISE = 5_000_000n
const clock12 = (hm: string): string => { const [h, m] = hm.split(':').map(Number); return `${(h! % 12) || 12}:${String(m).padStart(2, '0')} ${h! < 12 ? 'am' : 'pm'}` }
export function closedText(inst: Instrument, now: number): string {
  if (inst.meta.zone === US_ZONE) return usClosedText(now)
  const s = sessionOf(inst, now)
  const desk = inst.venue === 'paper-gsec' ? 'The government-securities desk' : 'The exchange'
  const next = s.nextOpenAt === null ? '' : ` It opens next at ${whenIst(s.nextOpenAt)}.`
  const why = s.holiday ? ` It is shut today for a trading holiday (${s.holiday}).` : ''
  return `${desk} is closed.${why} It trades ${clock12(s.opens)} to ${clock12(s.closes)} India time, Monday to Friday.${next}${inst.venue === 'paper-gsec' ? ' On this paper desk, only weekends count as closed days.' : ''}`
}

/**
 * The exchange's CLEARING holidays for equities in 2026: the days nothing settles. Read first-hand on the exchange's own page ("Holidays for
 * the calendar year 2026 - Equities", tab "Clearing Holidays") on 28 Nov 2026; the page prints no "as on" date and the exchange may amend its
 * list. Four of them are days the exchange trades (19 Feb, 19 Mar, 1 Apr, 26 Aug), which is why this is the clearing list and not the trading
 * list. The exchange had published no list for 2027: nothing after 31 Dec 2026 is stated as a holiday. Equals the note's rows (in-calendar.test.ts).
 */
export const IN_CLEARING_HOLIDAYS_2026: readonly string[] = [
  '2026-01-15', '2026-01-26', '2026-02-19', '2026-03-03', '2026-03-19', '2026-03-26', '2026-03-31', '2026-04-01', '2026-04-03', '2026-04-14',
  '2026-05-01', '2026-05-28', '2026-06-26', '2026-08-26', '2026-09-14', '2026-10-02', '2026-10-20', '2026-11-10', '2026-11-24', '2026-12-25',
]
export const IN_CALENDAR = { source: 'docs/research/lead/20261128-india-holidays-first-hand.md', read: '2026-11-28', listEnds: '2026-12-31' } as const
export type SettlementCalendar = 'exchange' | 'gsec'

/**
 * The date `days` business days after `date`. The exchange calendar skips weekends and, through 31 Dec 2026, the exchange's clearing
 * holidays; after that, and on the government-securities desk (whose own holiday lists were not read), weekends only.
 */
export function settlementDate(date: string, days: number, calendar: SettlementCalendar = 'exchange'): string {
  let d = date, left = days
  while (left > 0) {
    d = addDays(d, 1)
    const w = new Date(`${d}T00:00:00Z`).getUTCDay()
    const holiday = calendar === 'exchange' && d <= IN_CALENDAR.listEnds && IN_CLEARING_HOLIDAYS_2026.includes(d)
    if (w !== 0 && w !== 6 && !holiday) left--
  }
  return d
}
/** Whether a settlement day is dated from an official list or an estimate, and the sentence that says which (for every screen that shows it). */
export function settlementBasis(date: string, days: number, calendar: SettlementCalendar = 'exchange'): { estimate: boolean; date: string; text: string } {
  const day = settlementDate(date, days, calendar)
  if (calendar === 'exchange' && date >= '2026-01-01' && day <= IN_CALENDAR.listEnds) {
    return { estimate: false, date: day, text: `The day skips weekends and the exchange's clearing holidays for 2026, as its page listed them on 28 Nov 2026 (it may amend them).` }
  }
  if (calendar === 'gsec') return { estimate: true, date: day, text: 'This day is an estimate that counts weekdays only; on a Reserve Bank or CCIL holiday the money arrives the working day after.' }
  return { estimate: true, date: day, text: 'This day is an estimate counting weekdays only, because the exchange had not published its 2027 list; on a holiday the money arrives the working day after.' }
}
/** When the money from a sale made on `date` reaches the bank: `days` business days later at 10:00 India time. */
export const settlementInstant = (date: string, days: number, calendar: SettlementCalendar = 'exchange'): number => istInstant(settlementDate(date, days, calendar), '10:00')

// ---------------------------------------------------------------------------------------------- costs

export interface SecurityCosts { fee: bigint; tax: bigint; parts: { label: string; amount: bigint; kind: 'fee' | 'tax' }[] }
/**
 * What a trade of `gross` paise costs on top of its price, from the terms table. `fee` is everything charged as a fee
 * (brokerage, exchange and SEBI charges, GST, securities transaction tax, the depository's charge); `tax` is the stamp
 * duty on a purchase. A government-securities trade has none: its cost is the gap between its buy and sell prices.
 */
export function securityCosts(db: Db, inst: { kind: string; venue: string; meta: InstrumentMeta }, side: 'buy' | 'sell', gross: bigint): SecurityCosts {
  const parts: SecurityCosts['parts'] = []
  if (isUsVenue(inst)) return usCosts(gross)
  if (inst.venue !== 'paper-exchange' || gross <= 0n) return { fee: 0n, tax: 0n, parts }
  const rate = (id: string, key: string, dflt: string): string => termValue(db, id, key, dflt)
  const brokerage0 = fraction(gross, rate('fee.exchange.brokerage', 'rate', '0.0003'), 'up')
  const cap = BigInt(termValue(db, 'fee.exchange.brokerage', 'capPaise', '2000'))
  const brokerage = brokerage0 < cap ? brokerage0 : cap
  const txn = fraction(gross, rate('fee.exchange.charges', 'txnRate', '0.0000307'), 'up')
  const sebi = fraction(gross, rate('fee.exchange.charges', 'sebiRate', '0.000001'), 'up')
  const gst = fraction(brokerage + txn + sebi, rate('fee.exchange.gst', 'gstOnFee', '0.18'), 'up')
  const cls = inst.meta.sttClass ?? 'none'
  const stt = side === 'sell' || cls === 'equity-delivery' ? fraction(gross, rate('tax.stt', cls, '0'), 'up') : 0n
  const dp = side === 'sell' ? BigInt(termValue(db, 'fee.exchange.dp', 'sellPaise', '1534')) : 0n
  parts.push({ label: 'Brokerage', amount: brokerage, kind: 'fee' }, { label: 'Exchange transaction charge and SEBI fee', amount: txn + sebi, kind: 'fee' }, { label: 'GST on those', amount: gst, kind: 'fee' })
  if (stt > 0n) parts.push({ label: 'Securities transaction tax', amount: stt, kind: 'fee' })
  if (dp > 0n) parts.push({ label: 'Depository charge', amount: dp, kind: 'fee' })
  const stamp = side === 'buy' ? fraction(gross, rate('tax.stamp.exchange', 'buyRate', '0.00015'), 'up') : 0n
  if (stamp > 0n) parts.push({ label: 'Stamp duty', amount: stamp, kind: 'tax' })
  const sum = (k: 'fee' | 'tax'): bigint => parts.filter((p) => p.kind === k).reduce((s, p) => s + p.amount, 0n)
  return { fee: sum('fee'), tax: sum('tax'), parts }
}

/**
 * What one fill of an order pays, when the order has already filled `priorGross` paise. Every line is its own formula applied to the order's
 * CUMULATIVE value, less what the earlier fills of the order already paid for that line (so a split order costs what one fill of the whole
 * would, to the paisa, and the brokerage cap "at most Rs 20 an order" holds for the order). The depository charge is not a line of the order: it
 * is "per security per day", so `dpDue` says whether the sale is the first of the day in that security (the caller reads that), and then the fill
 * pays it once. A purchase has none.
 */
export function securityCostsFor(db: Db, inst: { kind: string; venue: string; meta: InstrumentMeta }, side: 'buy' | 'sell', priorGross: bigint, gross: bigint, dpDue: boolean): SecurityCosts {
  const cum = securityCosts(db, inst, side, priorGross + gross)
  const before = priorGross > 0n ? securityCosts(db, inst, side, priorGross) : { fee: 0n, tax: 0n, parts: [] as SecurityCosts['parts'] }
  const parts: SecurityCosts['parts'] = []
  for (const p of cum.parts) {
    if (p.label === 'Depository charge') { if (dpDue) parts.push(p); continue }
    const was = before.parts.find((x) => x.label === p.label)?.amount ?? 0n
    const amount = p.amount > was ? p.amount - was : 0n
    if (amount > 0n) parts.push({ ...p, amount })
  }
  const sum = (k: 'fee' | 'tax'): bigint => parts.filter((p) => p.kind === k).reduce((s, p) => s + p.amount, 0n)
  return { fee: sum('fee'), tax: sum('tax'), parts }
}

// ---------------------------------------------------------------------------------------------- debt prices

const DAY = 86_400_000
const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY)
/** A bill's price per Rs 100 of face value: the face discounted at a simple yield a year over the days left. */
export function billPrice(yieldPct: number, daysLeft: number): number { return daysLeft <= 0 ? 100 : 100 / (1 + (yieldPct / 100) * (daysLeft / 365)) }
/** The coupon dates of a bond after `asOf`, every six months back from its maturity. */
export function couponDates(maturity: string, issued: string): string[] {
  const out: string[] = []
  const [y, m, d] = maturity.split('-').map(Number) as [number, number, number]
  for (let k = 0; ; k++) {
    const mm = m - 6 * k
    const yy = y + Math.floor((mm - 1) / 12), mo = ((mm - 1) % 12 + 12) % 12 + 1
    const date = `${yy}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    if (date <= issued) break
    out.unshift(date)
  }
  return out
}
/**
 * A bond's full price per Rs 100 of face value on `asOf`: the present value of every coupon still to come and of the face,
 * at a yield a year compounded half-yearly. Being the value of what is still to be paid, it already includes the interest
 * accrued since the last coupon, and it falls by the coupon on the day the coupon is paid.
 */
export function bondPrice(yieldPct: number, couponPct: number, maturity: string, issued: string, asOf: string): number {
  const y = yieldPct / 100
  let pv = 0
  for (const date of couponDates(maturity, issued)) {
    if (date <= asOf) continue
    pv += (couponPct / 2) / Math.pow(1 + y / 2, 2 * (daysBetween(asOf, date) / 365))
  }
  return pv + 100 / Math.pow(1 + y / 2, 2 * (Math.max(0, daysBetween(asOf, maturity)) / 365))
}
/** The price per Rs 100 of face value of a debt instrument on `asOf` at `yieldPct` (page for tests and the feed). */
export function debtPrice(inst: { kind: string; meta: InstrumentMeta }, yieldPct: number, asOf: string): number {
  const d = inst.meta.debt!
  return inst.kind === 'tbill' ? billPrice(yieldPct, daysBetween(asOf, d.maturity)) : bondPrice(yieldPct, d.coupon, d.maturity, d.issued, asOf)
}
export const matured = (inst: { meta: InstrumentMeta }, asOf: string): boolean => !!inst.meta.debt && asOf >= inst.meta.debt.maturity

// ---------------------------------------------------------------------------------------------- the synthetic feed

const SESSION_MS = 375 * 60_000
const HALF_SPREAD: Record<string, number> = { etf: 0.0001, equity: 0.0003, tbill: 0.00025, gsec: 0.0005 }
const priceDp = (i: Instrument): number => (isDebt(i) ? 4 : 2)

/**
 * Two switches for isolated test stacks only (QED_TEST_STACK=1), as in synthetic.ts. While the file named by
 * QED_TEST_SYNTHETIC_PAUSE_FILE exists the feed publishes nothing, so its prices age (the stale-quote refusal). While the file named by
 * QED_TEST_SYNTHETIC_FREEZE_FILE exists it republishes each price unchanged and fresh, so a journey can read the same price on the
 * chart, the quote, the sheet and the receipt. Without QED_TEST_STACK=1 both are ignored.
 */
const testFile = (env: NodeJS.ProcessEnv, key: string): boolean => env.QED_TEST_STACK === '1' && typeof env[key] === 'string' && env[key]!.length > 0 && existsSync(env[key]!)
export const securitiesFrozen = (env: NodeJS.ProcessEnv = process.env): boolean => testFile(env, 'QED_TEST_SYNTHETIC_FREEZE_FILE')
export const securitiesPaused = (env: NodeJS.ProcessEnv = process.env): boolean => testFile(env, 'QED_TEST_SYNTHETIC_PAUSE_FILE')
/**
 * A third switch, same rules (QED_TEST_STACK=1 only; ignored otherwise): while the file named by QED_TEST_SYNTHETIC_PRICES_FILE holds JSON
 * {"<instrument id>": {"bid": "99.95", "ask": "100.00"}} the feed publishes exactly those two prices, fresh, for those instruments, so a
 * journey can move a price to a figure it chose. A malformed file or entry is ignored. It changes what the generator publishes, nothing else:
 * every fill still reads the published price through the desk's own checks.
 */
export function securitiesPriceOverrides(env: NodeJS.ProcessEnv = process.env): Record<string, { bid: string; ask: string }> {
  if (!testFile(env, 'QED_TEST_SYNTHETIC_PRICES_FILE')) return {}
  try {
    const raw = JSON.parse(readFileSync(env.QED_TEST_SYNTHETIC_PRICES_FILE!, 'utf8')) as Record<string, { bid?: unknown; ask?: unknown }>
    const out: Record<string, { bid: string; ask: string }> = {}
    for (const [id, v] of Object.entries(raw)) if (v && typeof v.bid === 'string' && typeof v.ask === 'string' && /^\d+(\.\d+)?$/.test(v.bid) && /^\d+(\.\d+)?$/.test(v.ask)) out[id] = { bid: v.bid, ask: v.ask }
    return out
  } catch { return {} }
}

export class SecuritiesProvider implements Provider {
  name = SYNTH_MARKETS
  private timer: NodeJS.Timeout | null = null
  private lastAt = 0
  private readonly walks = new Map<string, Walk>()
  private readonly market: Market
  private readonly everyMs: number
  /** `observedUs`: observed US prices are on (us-prices.ts), so the synthetic feed leaves the US instruments alone. */
  private readonly observedUs: boolean
  constructor(market: Market, opts: { everyMs?: number; observedUs?: boolean } = {}) { this.market = market; this.everyMs = opts.everyMs ?? 3000; this.observedUs = opts.observedUs ?? false }

  private list(): Instrument[] { return instruments(this.market.db).filter((i) => isSecurity(i) && !(this.observedUs && isUsVenue(i))) }
  /** The walk's start: the last synthetic value on record (so a restart does not jump) or the instrument's own anchor. */
  private walk(i: Instrument): Walk {
    let w = this.walks.get(i.id)
    if (!w) {
      const anchor = Number(i.meta.anchor?.value ?? 100)
      const last = this.market.get(i.id, 'last')
      const lastYield = this.market.get(i.id, 'rate')
      const start = isDebt(i) ? (lastYield && lastYield.provider === SYNTH_MARKETS ? Number(lastYield.price) : anchor) : last && last.provider === SYNTH_MARKETS ? Number(last.price) : anchor
      const vol = isDebt(i) ? (i.meta.vol ?? 0.03) / anchor : (i.meta.vol ?? 0.01)
      w = new Walk(start, vol, `${i.id}:live`, 0.06 / 365)
      this.walks.set(i.id, w)
    }
    return w
  }

  start(): void {
    const now = this.market.clock.now()
    this.seedHistory(now)
    this.lastAt = now
    this.tick(now)
    this.market.status(SYNTH_MARKETS, 'live', { messages: 0, extra: { note: DATA_LABEL } })
    this.timer = setInterval(() => {
      if (securitiesPaused()) { this.market.status(SYNTH_MARKETS, 'degraded', { error: 'Test mode (isolated test stack only): the synthetic feed is paused by a test, so prices age.', extra: { testMode: true, paused: true } }); return }
      const t = this.market.clock.now(); this.tick(t); this.market.status(SYNTH_MARKETS, 'live', { messages: 1, extra: { note: DATA_LABEL } })
    }, this.everyMs)
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; this.market.status(SYNTH_MARKETS, 'idle') }

  /** Business-day closes for 400 days (a bill and a bond only since they were issued), so past figures can be worked out; all synthetic. */
  seedHistory(now: number): void {
    const db = this.market.db
    const today = ist(now).date
    for (const i of this.list()) {
      if (db.get('SELECT 1 FROM daily_values WHERE instrument_id = ? LIMIT 1', i.id)) continue
      const anchor = Number(i.meta.anchor?.value ?? 100)
      const debt = i.meta.debt
      const from = debt ? debt.issued : addDays(today, -400)
      const days = daysBetween(from, today)
      // an ETF's history ends at its anchor (the recorded NAV is the close before today); a debt instrument's yield walks to the anchor
      const w = new Walk(anchor, isDebt(i) ? (i.meta.vol ?? 0.03) / anchor : (i.meta.vol ?? 0.01), `${i.id}:history`, 0.06 / 365)
      const closes: [string, number][] = []
      let v = anchor
      for (let k = days; k >= 1; k--) {
        const d = addDays(today, -k)
        if (!(new Date(`${d}T00:00:00Z`).getUTCDay() % 6)) continue
        v = w.step(1)
        closes.push([d, v])
      }
      // rescale so the last close equals the anchor (the walk was run forward from it; the series is only a shape)
      const last = closes[closes.length - 1]?.[1] ?? anchor
      db.tx(() => {
        for (const [d, raw] of closes) {
          const level = raw * (anchor / last)
          const value = debt ? debtPrice(i, level, d) : level
          if (debt && d < debt.issued) continue
          db.run('INSERT INTO daily_values (instrument_id, value_date, value, recv_ts, source) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING', i.id, d, fixed(value, priceDp(i)), now, SYNTH_MARKETS)
        }
      })
    }
  }

  tick(now: number): void {
    const elapsed = this.lastAt ? Math.max(0, now - this.lastAt) : 0
    this.lastAt = now
    const today = ist(now).date
    const put = (id: string, type: Tick['type'], price: string): void => this.market.update({ instrumentId: id, type, price, size: null, sourceTs: now, precision: 'ms', recvTs: now, provider: SYNTH_MARKETS })
    const over = securitiesPriceOverrides()
    for (const i of this.list()) {
      const w = this.walk(i)
      const open = sessionOf(i, now).open
      if (open && !securitiesFrozen()) w.step(elapsed / SESSION_MS)
      const half = HALF_SPREAD[i.kind] ?? 0.0003
      if (isDebt(i)) {
        const y = w.value
        const dp = priceDp(i)
        const mid = debtPrice(i, y, today)
        const gone = matured(i, today)
        put(i.id, 'rate', y.toFixed(4))
        put(i.id, 'bid', fixed(gone ? 100 : mid * (1 - half), dp)); put(i.id, 'ask', fixed(gone ? 100 : mid * (1 + half), dp)); put(i.id, 'last', fixed(mid, dp))
      } else {
        const mid = w.value
        put(i.id, 'bid', fixed(mid * (1 - half), 2)); put(i.id, 'ask', fixed(mid * (1 + half), 2)); put(i.id, 'last', fixed(mid, 2))
      }
      if (over[i.id]) { put(i.id, 'bid', over[i.id]!.bid); put(i.id, 'ask', over[i.id]!.ask) }
    }
    this.recordClose(now)
  }

  /**
   * The close of the latest finished business day, once, so the record keeps growing as days pass: the price at the first
   * pass after that day, taken as its close (synthetic, like every value here).
   */
  private recordClose(now: number): void {
    const db = this.market.db
    const day = businessDayOnOrBefore(addDays(ist(now).date, -1))
    for (const i of this.list()) {
      const have = db.get<{ value_date: string }>('SELECT MAX(value_date) value_date FROM daily_values WHERE instrument_id = ?', i.id)?.value_date
      if (have && have >= day) continue
      const w = this.walks.get(i.id)
      if (!w) continue
      const value = isDebt(i) ? debtPrice(i, w.value, day) : w.value
      if (isDebt(i) && day < i.meta.debt!.issued) continue
      db.run('INSERT INTO daily_values (instrument_id, value_date, value, recv_ts, source) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING', i.id, day, fixed(value, priceDp(i)), now, SYNTH_MARKETS)
    }
  }
}

// ---------------------------------------------------------------------------------------------- coupons

/** Units of a bond a customer held at the start of an India date: fills before it, bought less sold. */
function heldBefore(db: Db, userId: string, instrumentId: string, date: string): bigint {
  const at = istInstant(date, '00:00')
  const r = db.get<{ b: string; s: string }>(`SELECT amount_sum(CASE WHEN side = 'buy' THEN qty ELSE 0 END) b, amount_sum(CASE WHEN side = 'sell' THEN qty ELSE 0 END) s FROM pv_fills WHERE user_id = ? AND instrument_id = ? AND ts < ?`, userId, instrumentId, at)
  return fromAmountText(r?.b, `the bought ${instrumentId}`) - fromAmountText(r?.s, `the sold ${instrumentId}`)
}
export interface CouponDue { userId: string; instrumentId: string; date: string; units: bigint; paise: bigint; ref: string }
/**
 * The coupons now payable on every bond held: one per holder per coupon date, paid at 10:00 India time on the date to
 * whoever held the units at the start of that day. Each carries a reference, so posting it twice does nothing.
 */
export function couponsDue(db: Db, now: number): CouponDue[] {
  const out: CouponDue[] = []
  for (const i of instruments(db).filter((x) => x.kind === 'gsec' && x.meta.debt)) {
    const d = i.meta.debt!
    for (const date of couponDates(d.maturity, d.issued)) {
      if (istInstant(date, '10:00') > now) continue
      for (const u of db.all<{ user_id: string }>('SELECT DISTINCT user_id FROM pv_fills WHERE instrument_id = ?', i.id)) {
        const units = heldBefore(db, u.user_id, i.id, date)
        if (units <= 0n) continue
        // a unit is Rs 100 of face: Rs 100 x coupon / 2 (a half-yearly coupon; 6.50% pays 325 paise a unit), rounded down. R17: the coupon is read exactly in basis points, and a unit's face is Rs 100 in the rupee's own smallest units
        const couponBps = decimalToMinor(d.coupon, 100, 0), faceMinor = 100n * pow10(minorUnit('INR'))
        const paise = (units * couponBps * faceMinor) / 20_000n
        out.push({ userId: u.user_id, instrumentId: i.id, date, units, paise, ref: `coupon:${i.id}:${date}` })
      }
    }
  }
  return out
}

// ---------------------------------------------------------------------------------------------- what is not offered

export interface NotOffered { id: string; name: string; reason: string }
/** What the mandate names and QED does not trade yet, each with the reason. Shown in Grow's catalogue so nothing is silently missing. */
export const NOT_OFFERED: NotOffered[] = [
  { id: 'fx-trades', name: 'Currency trades', reason: 'Only once-a-day reference rates exist here (the ECB\'s), and nobody can trade at a reference rate. A tradable rate needs a bank\'s two-way quote, and the rules on who may trade currency in India have not been read.' },
  { id: 'futures-options', name: 'Futures and options', reason: 'They need margin, daily settlement of gains and losses, and expiry, none of which the ledger holds, and a position can lose more than the money put in. QED does not paper-trade what its risk checks cannot bound.' },
  { id: 'reits-invits', name: 'REITs and InvITs', reason: 'They trade like shares, but their payouts mix interest, dividends and return of capital, taxed differently, and the ledger has no posting for them yet. They are added once those payouts are modelled.' },
]
