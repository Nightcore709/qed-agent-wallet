/**
 * US shares and ETFs on a paper US exchange (R14, priority 5, capability 1). Pure rules, with no database or ledger: the
 * session (NYSE hours in America/New_York with a holiday list), settlement (T+1), and the modelled costs. The desk is in
 * venues.ts, the money in us-money.ts, the order sheet in us-order.ts, the kernel's checks in policy.ts.
 *
 * What is real and what is not. The names are real US tickers; the prices are SYNTHETIC unless the owner adds a Finnhub key
 * (us-prices.ts), in which case they are observed last-trade prices and say so. Nothing is sent to an exchange or a broker.
 *
 * The calendar. The holiday and early-close lists below (2026 and 2027, 23 dates) were checked on 26 Nov 2026 against NYSE's
 * hours and calendars page, https://www.nyse.com/markets/hours-calendars, and all 23 match. Early closes are 1:00 pm. Dates
 * outside 2026 and 2027 are treated as closed ("the calendar ends"), never as open. T+1 follows the SEC's release 2023-29
 * (compliance date 28 May 2024). The 10:00 New York hand-over of a sale's money is QED's own modelling choice, not a rule. The
 * commission is a modelled figure, not a broker's price, and the SEC and FINRA regulatory fees are not modelled.
 */
import { addDays } from './core.ts'
import { zonedInstant, zonedParts } from '../shared/zone.ts'

export const US_VENUE = 'paper-us-exchange'
export const US_ZONE = 'America/New_York'
export const US_HOURS = { open: '09:30', close: '16:00' } as const
export const isUsVenue = (x: { venue: string }): boolean => x.venue === US_VENUE
/**
 * SQL for a query over `realised` or `lots`: leaves out US shares. Their figures are stored in US cents, not paise, so a rupee
 * statement (tax, institutional report) must never add them in. US instrument ids are all `xus:<TICKER>` (registry.ts).
 */
export const NOT_US_SQL = "instrument_id NOT LIKE 'xus:%'"
/** The line a rupee statement carries so that a reader knows why US trades are missing from it. */
export const US_NOT_IN_STATEMENT = 'US shares and ETFs are not in this statement: their gains are in US dollars and are not translated or taxed here.'

/** NYSE full-day closures, 2026 and 2027: checked against nyse.com/markets/hours-calendars on 26 Nov 2026 (see the header). */
export const NYSE_HOLIDAYS: Readonly<Record<string, string>> = {
  '2026-01-01': 'New Year\'s Day', '2026-01-19': 'Martin Luther King Jr. Day', '2026-02-16': 'Presidents\' Day', '2026-04-03': 'Good Friday', '2026-05-25': 'Memorial Day',
  '2026-06-19': 'Juneteenth', '2026-07-03': 'Independence Day (observed)', '2026-09-07': 'Labor Day', '2026-11-26': 'Thanksgiving Day', '2026-12-25': 'Christmas Day',
  '2027-01-01': 'New Year\'s Day', '2027-01-18': 'Martin Luther King Jr. Day', '2027-02-15': 'Presidents\' Day', '2027-03-26': 'Good Friday', '2027-05-31': 'Memorial Day',
  '2027-06-18': 'Juneteenth (observed)', '2027-07-05': 'Independence Day (observed)', '2027-09-06': 'Labor Day', '2027-11-25': 'Thanksgiving Day', '2027-12-24': 'Christmas Day (observed)',
}
/** Days the exchange closes early, at 1:00 pm New York time: checked against the same page on 26 Nov 2026. */
export const NYSE_EARLY_CLOSE: Readonly<Record<string, string>> = { '2026-11-27': '13:00', '2026-12-24': '13:00', '2027-11-26': '13:00' }
export const CALENDAR_FIRST = '2026-01-01', CALENDAR_LAST = '2027-12-31'
export const CALENDAR_STATUS = 'Source: the NYSE hours and calendars page (nyse.com/markets/hours-calendars), checked 26 Nov 2026; settlement is T+1 under SEC release 2023-29, skipping the Federal Reserve\'s Columbus Day and Veterans Day (federalreserve.gov/aboutthefed/k8.htm, read 26 Nov 2026). The 10:00 New York hand-over of a sale\'s money is QED\'s own modelling choice. Dates after 2027 are treated as closed.'
/**
 * Federal Reserve holidays on which NYSE is open. Bank money does not move on them, so T+1 skips them as well as weekends and NYSE
 * holidays: Columbus Day and Veterans Day. Source: the Federal Reserve's K.8 schedule, https://www.federalreserve.gov/aboutthefed/k8.htm,
 * read 26 Nov 2026, which confirms Columbus Day (12 Oct 2026, 11 Oct 2027) and Veterans Day (11 Nov 2026 and 2027).
 */
export const FED_ONLY_HOLIDAYS: Readonly<Record<string, string>> = { '2026-10-12': 'Columbus Day', '2026-11-11': 'Veterans Day', '2027-10-11': 'Columbus Day', '2027-11-11': 'Veterans Day' }

const covered = (date: string): boolean => date >= CALENDAR_FIRST && date <= CALENDAR_LAST
const weekdayOf = (date: string): number => new Date(`${date}T00:00:00Z`).getUTCDay()
const tradingDay = (date: string): boolean => { const w = weekdayOf(date); return w >= 1 && w <= 5 && !NYSE_HOLIDAYS[date] }
const minutesOf = (hm: string): number => { const [h, m] = hm.split(':').map(Number); return (h ?? 0) * 60 + (m ?? 0) }

export interface UsSession { open: boolean; opens: string; closes: string; nextOpenAt: number | null; why: 'open' | 'weekend' | 'holiday' | 'before' | 'after' | 'calendar'; holiday: string | null }
/** Is the US exchange open at `now`: 9:30 am to 4:00 pm New York time on a trading day (1:00 pm on an early-close day). */
export function usSession(now: number): UsSession {
  const t = zonedParts(now, US_ZONE)
  const close = NYSE_EARLY_CLOSE[t.date] ?? US_HOURS.close
  const base = { opens: US_HOURS.open, closes: close }
  const nextAfter = (from: string): number | null => {
    let d = from
    for (let k = 0; k < 14; k++) { if (!covered(d)) return null; if (tradingDay(d)) return zonedInstant(d, US_HOURS.open, US_ZONE); d = addDays(d, 1) }
    return null
  }
  if (!covered(t.date)) return { ...base, open: false, nextOpenAt: null, why: 'calendar', holiday: null }
  const w = t.weekday
  if (w === 0 || w === 6) return { ...base, open: false, nextOpenAt: nextAfter(addDays(t.date, 1)), why: 'weekend', holiday: null }
  const holiday = NYSE_HOLIDAYS[t.date] ?? null
  if (holiday) return { ...base, open: false, nextOpenAt: nextAfter(addDays(t.date, 1)), why: 'holiday', holiday }
  if (t.minutes < minutesOf(US_HOURS.open)) return { ...base, open: false, nextOpenAt: nextAfter(t.date), why: 'before', holiday: null }
  if (t.minutes >= minutesOf(close)) return { ...base, open: false, nextOpenAt: nextAfter(addDays(t.date, 1)), why: 'after', holiday: null }
  return { ...base, open: true, nextOpenAt: null, why: 'open', holiday: null }
}
const clock12 = (hm: string): string => { const [h, m] = hm.split(':').map(Number); return `${(h! % 12) || 12}:${String(m).padStart(2, '0')} ${h! < 12 ? 'am' : 'pm'}` }
export function usClosedText(now: number): string {
  const s = usSession(now)
  if (s.why === 'calendar') return `The US exchange's holiday list that QED holds ends on 31 Dec 2027, so QED does not treat this date as open. ${CALENDAR_STATUS}`
  const next = s.nextOpenAt === null ? '' : ` It opens next at ${new Date(s.nextOpenAt).toLocaleString('en-GB', { timeZone: US_ZONE, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })} New York time.`
  const why = s.holiday ? ` It is closed today for ${s.holiday}.` : ''
  return `The US exchange is closed.${why} It trades ${clock12(US_HOURS.open)} to ${clock12(US_HOURS.close)} New York time, Monday to Friday, except holidays.${next} ${CALENDAR_STATUS}`
}
export const usHoursText = (): string => `${clock12(US_HOURS.open)} to ${clock12(US_HOURS.close)} New York time, Monday to Friday, except NYSE holidays`

/** The close of the current or next trading session after `now` (what "until the end of the day" means for a US order), or null past the calendar. */
export function usSessionEnd(now: number): number | null {
  let d = zonedParts(now, US_ZONE).date
  for (let k = 0; k < 14; k++, d = addDays(d, 1)) {
    if (!covered(d)) return null
    if (!tradingDay(d)) continue
    const at = zonedInstant(d, NYSE_EARLY_CLOSE[d] ?? US_HOURS.close, US_ZONE)
    if (at > now) return at
  }
  return null
}

/** The US business day `days` after `date`: weekends, NYSE holidays and the Federal Reserve holidays on which NYSE is open skipped. */
export function usSettlementDate(date: string, days: number): string {
  let d = date, left = days
  while (left > 0) { d = addDays(d, 1); if (!FED_ONLY_HOLIDAYS[d] && (tradingDay(d) || !covered(d) && weekdayOf(d) % 6 !== 0)) left-- }
  return d
}
/** When the money from a sale made on `date` is the customer's: 10:00 New York time on T+1 (QED's modelling choice). */
export const usSettlementInstant = (date: string, days: number): number => zonedInstant(usSettlementDate(date, days), '10:00', US_ZONE)

// ---------------------------------------------------------------------------------------------- costs

/** A modelled commission: 0.10% of the value, at least USD 1.00, each way. Not a broker's price; SEC and FINRA fees are not modelled. */
export const US_COMMISSION = { rateBps: 10n, minCents: 100n, status: 'modelled', words: 'A modelled commission of 0.10% of the value, at least $1.00, on each buy and each sale. It is QED\'s own figure, not a broker\'s price. The SEC and FINRA regulatory fees are not modelled.' } as const
export interface UsCosts { fee: bigint; tax: bigint; parts: { label: string; amount: bigint; kind: 'fee' | 'tax' }[] }
export function usCosts(gross: bigint): UsCosts {
  if (gross <= 0n) return { fee: 0n, tax: 0n, parts: [] }
  const pct = (gross * US_COMMISSION.rateBps + 9_999n) / 10_000n
  const fee = pct < US_COMMISSION.minCents ? US_COMMISSION.minCents : pct
  return { fee, tax: 0n, parts: [{ label: 'Commission (modelled)', amount: fee, kind: 'fee' }] }
}

/** A cap on one paper order, in US cents: QED's own safety figure for what a single order may be. */
export const US_ORDER_CAP_CENTS = 5_000_000n

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** A moment in New York time as a person reads it: "18 Nov 2026, 16:00 EST" (Intl's short name for the zone, EST or EDT). */
export function usWhen(ms: number): string {
  const t = zonedParts(ms, US_ZONE)
  const label = new Intl.DateTimeFormat('en-US', { timeZone: US_ZONE, timeZoneName: 'short' }).formatToParts(new Date(ms)).find((p) => p.type === 'timeZoneName')?.value ?? 'ET'
  return `${t.d} ${MON[t.m - 1]} ${t.y}, ${t.hm} ${label}`
}
