/**
 * Targeted requests for the differential comparison and the recorded fixtures (R15-FA-01): the review's counterexample
 * and its neighbours, where a supplied calendar ends one day before the period the request can touch (as_of to the
 * horizon + 60 days), exactly on it, and one day after; and the same requests with no calendar, where the documented
 * buffer applies. The random generator (coverageGen.ts) rarely lands on these edges, and the defect was one both checkers
 * shared, so a differential on random requests alone could not see it. SYNTHETIC inputs only.
 *
 * The reserve case is the review's (docs/research/qed-math-formal/r15-fin-a/fa01-requests.json): a Government of India
 * bill maturing on day 30, holidays on days 30 to 43, an obligation due on day 44, a calendar covering day -1 to day 150.
 * The principal case is its mirror: a US Treasury zero maturing on day 85, holidays on days 85 to 95, a promise at the
 * horizon, a calendar covering day -1 to day 150.
 */
import { dayNum, isoOf } from './coverage.ts'

const AS_OF = '2026-11-24'
const T0 = dayNum(AS_OF)
const d = (n: number): string => isoOf(T0 + n)
const days = (from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, i) => d(from + i))

const reserveCal = (from: number, to: number) => ({ name: 'synthetic: two long holiday runs', holidays: days(30, 43), covers_from: d(from), covers_to: d(to), weekend: [] as number[] })
const reserve = (horizon: number, calendar: unknown) => ({
  type: 'reserve', as_of: AS_OF, currency: 'INR', horizon_days: horizon,
  instruments: [{ id: 'B', kind: 'sovereign_zero', currency: 'INR', issuer: 'Government of India', issuer_is_currency_sovereign: true, maturity: d(30), face_per_lot_minor: 1_000_000 }],
  positions: [{ instrument_id: 'B', lots: 1, custody: 'RBI Retail Direct', custody_kind: 'sovereign_registry' }],
  obligations: [{ id: 'o', due: d(44), currency: 'INR', amount_minor: 1_000_000 }],
  calendar,
})
const principalCal = (from: number, to: number) => ({ name: 'synthetic: an eleven-day closure', holidays: days(85, 95), covers_from: d(from), covers_to: d(to), weekend: [] as number[] })
const principal = (horizon: number, calendar: unknown) => ({
  type: 'principal', as_of: AS_OF, currency: 'USD', principal_minor: 10_000_000, horizon: d(horizon), basis: 'nominal', tax_basis: 'before_tax', budget_minor: 10_000_000,
  instruments: [{ id: 'Z', kind: 'sovereign_zero', currency: 'USD', issuer: 'United States Treasury', issuer_is_currency_sovereign: true, maturity: d(85), face_per_lot_minor: 10_000 }],
  positions: [{ instrument_id: 'Z', lots: 1000, custody: 'Broker', custody_kind: 'custodian', status: 'to_buy', limit_price_per_lot_minor: 8_800 }],
  calendar,
})

/** Name, request. Horizon h needs a calendar to day h + 60: the calendar to day 150 is one day spare at 89, on it at 90, one day short at 91. */
export const TARGETED: { name: string; request: unknown }[] = [
  ...[89, 90, 91].map((h) => ({ name: `fa01 reserve, horizon ${h}, calendar to day 150`, request: reserve(h, reserveCal(-1, 150)) })),
  { name: 'fa01 reserve, horizon 90, calendar from as_of', request: reserve(90, reserveCal(0, 150)) },
  { name: 'fa01 reserve, horizon 90, calendar from the day after as_of', request: reserve(90, reserveCal(1, 150)) },
  ...[89, 90, 91].map((h) => ({ name: `fa01 reserve, horizon ${h}, no calendar`, request: reserve(h, null) })),
  ...[89, 90, 91].map((h) => ({ name: `fa01 principal, horizon ${h}, calendar to day 150`, request: principal(h, principalCal(-1, 150)) })),
  ...[89, 90, 91].map((h) => ({ name: `fa01 principal, horizon ${h}, no calendar`, request: principal(h, null) })),
]
