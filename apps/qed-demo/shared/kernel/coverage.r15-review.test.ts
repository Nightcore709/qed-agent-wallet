/**
 * R15 FIN-A review of the guarantee-or-abstain checker (shared/kernel/coverage.ts): the owner's certificate semantics
 * (28 Nov directive section 4; R13 mandate section 3), tested against outcomes derived independently. Same-model-family
 * reviewer, not an external audit.
 *
 * Every hard-coded expectation below comes from docs/research/qed-math-formal/r15-fin-a/derive.py (exact rationals,
 * no QED code) or is worked in the comment beside it. The property tests compare the checker with a reference model
 * written here from section 5.1's timing rule (cash at maturity + R + lag(R + 1); a charge funded by due - R) and with
 * monotonicity laws that need no model at all. A failing test here is a finding: it is kept failing, not weakened.
 * All inputs are SYNTHETIC.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { check, dayNum, isoOf, type Outcome } from './coverage.ts'

const AS_OF = '2026-11-24'
const T0 = dayNum(AS_OF)
const d = (n: number) => isoOf(T0 + n)
const certified = (o: Outcome) => o.status === 'CERTIFIED_BY_CONSTRUCTION' || o.status === 'CERTIFIED_CONTRACTUAL'
const codes = (o: Outcome) => [...new Set(o.reasons.map((r) => r.code))].sort()

// ------------------------------------------------------------------------------------------------ principal (nominal)
const ust = (x: Record<string, unknown> = {}) => ({ id: 'Z', kind: 'sovereign_zero', currency: 'USD', issuer: 'United States Treasury', issuer_is_currency_sovereign: true, maturity: '2029-11-15', face_per_lot_minor: 10_000, ...x })
const buy = (x: Record<string, unknown> = {}) => ({ instrument_id: 'Z', lots: 1000, custody: 'Broker', custody_kind: 'custodian', status: 'to_buy', limit_price_per_lot_minor: 8_800, ...x })
const principal = (o: Record<string, unknown> = {}) => ({ type: 'principal', as_of: AS_OF, currency: 'USD', principal_minor: 10_000_000, horizon: '2029-11-30', basis: 'nominal', tax_basis: 'before_tax', budget_minor: 10_000_000, positions: [buy()], instruments: [ust()], ...o })
/** a floor of exactly `face` minor units: `face` lots of a 1-minor-unit zero, bought at 1 a lot */
const floorOf = (face: number, x: Record<string, unknown> = {}) => ({ instruments: [ust({ face_per_lot_minor: 1, ...x })], positions: [buy({ lots: face, limit_price_per_lot_minor: 1 })], budget_minor: Math.max(face, 10_000_000) })

describe('4. principal floor: the owner\'s minimum counterexamples, derived independently', () => {
  it('USD 99,800 at the horizon fails a USD 100,000 floor; USD 100,000.00 passes; USD 99,999.99 fails (derive.py floor_*)', () => {
    expect(check(principal(floorOf(9_980_000))).status).toBe('ABSTAIN')
    expect(codes(check(principal(floorOf(9_980_000))))).toContain('FLOOR_SHORT')
    expect(check(principal(floorOf(10_000_000))).status).toBe('CERTIFIED_BY_CONSTRUCTION')
    expect(check(principal(floorOf(9_999_999))).status).toBe('ABSTAIN')
  })
  it('fees are deducted before the comparison (net outcome): a USD 200 charge needs USD 100,200 of floor, to the minor unit', () => {
    const fee = { fees: [{ due: '2029-11-29', amount_minor: 20_000 }] }
    expect(check(principal({ ...floorOf(10_000_000), ...fee })).status).toBe('ABSTAIN')
    expect(check(principal({ ...floorOf(10_019_999), ...fee })).status).toBe('ABSTAIN')
    expect(check(principal({ ...floorOf(10_020_000), ...fee })).status).toBe('CERTIFIED_BY_CONSTRUCTION')
  })
  it('a charge due before any floor line has paid cannot be met by construction, however large the floor', () => {
    // cash from a zero maturing 2029-11-15 counts from 2029-11-19 (R = 4); a charge on 2029-11-20 must be funded by
    // 2029-11-16 (due - R), before the cash: refused even with twice the face needed
    expect(codes(check(principal({ ...floorOf(20_000_000), fees: [{ due: '2029-11-20', amount_minor: 1 }] })))).toContain('CHARGE_NOT_FUNDED')
  })
  it('timing at the +-1 day boundary: cash counts from maturity + R + lag(R + 1) (derive.py cash_offset_days)', () => {
    const H = dayNum('2029-11-30')
    // R = 4, lag 0: a zero maturing H - 4 pays by H; H - 3 does not
    expect(check(principal({ instruments: [ust({ maturity: isoOf(H - 4) })] })).status).toBe('CERTIFIED_BY_CONSTRUCTION')
    expect(check(principal({ instruments: [ust({ maturity: isoOf(H - 3) })] })).status).toBe('ABSTAIN')
    // R = 4, lag 1 business day: maturity + 4 + 5 = H needs maturity H - 9
    expect(check(principal({ instruments: [ust({ maturity: isoOf(H - 9), payment_lag_business_days: 1 })] })).status).toBe('CERTIFIED_BY_CONSTRUCTION')
    expect(check(principal({ instruments: [ust({ maturity: isoOf(H - 8), payment_lag_business_days: 1 })] })).status).toBe('ABSTAIN')
    // R = 0 (a payment system that runs every day, asserted by the request): maturity H passes, H + 1 fails
    expect(check(principal({ max_nonbusiness_run_days: 0, instruments: [ust({ maturity: isoOf(H) })] })).status).toBe('CERTIFIED_BY_CONSTRUCTION')
    expect(check(principal({ max_nonbusiness_run_days: 0, instruments: [ust({ maturity: isoOf(H + 1) })] })).status).toBe('ABSTAIN')
  })
  it('the currency of the promise is the currency compared: a EUR floor never certifies a USD promise, whatever its face', () => {
    const o = check(principal({ instruments: [ust({ currency: 'EUR', face_per_lot_minor: 1_000_000 })] }))
    expect(o.status).toBe('ABSTAIN')
    expect(codes(o)).toContain('CURRENCY_MISMATCH')
  })
  it('after tax charged on payout: tax = ceil(rate x (face - cost)) is reserved; 9,850,000 passes and 9,850,001 fails at 30% (derive.py tax_*)', () => {
    const at = (p: number, rate: number) => check(principal({ principal_minor: p, tax_basis: 'after_tax', tax_timing: 'on_payout', max_tax_rate: rate, positions: [buy({ limit_price_per_lot_minor: 9_500 })] }))
    expect(at(9_850_000, 0.3).status).toBe('CERTIFIED_BY_CONSTRUCTION')
    expect(at(9_850_001, 0.3).status).toBe('ABSTAIN')
    // 0.1 + 0.2 is 0.30000000000000004 as written: tax 150,001, never less than at 0.3
    expect(at(9_850_000, 0.1 + 0.2).status).toBe('ABSTAIN')
    expect(at(9_849_999, 0.1 + 0.2).status).toBe('CERTIFIED_BY_CONSTRUCTION')
  })
})

describe('4. real (inflation-linked) protection is not confused with nominal', () => {
  const tips = (maturity: string) => ust({ id: 'Z', kind: 'sovereign_inflation_zero', maturity, index: 'CPI-U NSA', index_lag_months: 3 })
  const real = (maturity: string) => principal({ basis: 'real', instruments: [tips(maturity)] })
  it('an index-linked zero paying on the horizon itself establishes the real floor', () => {
    const o = check(real('2029-11-30'))
    expect(o.status).toBe('CERTIFIED_BY_CONSTRUCTION')
    expect(o.protected.basis).toBe('real')
  })
  it('an earlier payout has no evidenced path to a later real floor (one day early fails); one day late is a market price (fails)', () => {
    expect(codes(check(real('2029-11-29')))).toContain('REAL_FLOOR_PAYS_EARLY')
    expect(codes(check(real('2029-12-01')))).toContain('MATURES_AFTER_HORIZON')
  })
  it('a nominal floor never certifies a real promise, and an indexed floor is never counted in a nominal reserve as nominal money', () => {
    expect(check(principal({ basis: 'real' })).status).toBe('ABSTAIN')
    const reserve = check({ type: 'reserve', as_of: AS_OF, currency: 'USD', horizon_days: 60, instruments: [tips(d(10))], positions: [{ instrument_id: 'Z', lots: 1, custody: 'Broker', custody_kind: 'custodian' }], obligations: [{ id: 'o', due: d(40), currency: 'USD', amount_minor: 1 }] })
    expect(codes(reserve)).toContain('INDEXED_NOT_NOMINAL')
  })
})

// ------------------------------------------------------------------------------------------------ CVaR by construction
const cvar = (holdings: Record<string, unknown>[], o: Record<string, unknown> = {}) => check({ type: 'cvar', as_of: AS_OF, base_currency: 'USD', level: 0.95, horizon_end: d(90), threshold: 0.05, holdings, ...o })
const zero = (value: number, face: number, x: Record<string, unknown> = {}) => ({ id: 'bill', value_minor: value, currency: 'USD', kind: 'sovereign_zero', maturity: d(90), issuer_is_currency_sovereign: true, face_minor: face, ...x })

describe('4. loss ceiling: a 5.05% loss fails a 5% ceiling, including for a bill bought above face (derive.py cvar_*)', () => {
  it('a bill bought at 10,000.00 that pays 9,495.00 loses 5.05%: fails; 9,500.00 (5% exactly) passes; 9,499.99 fails', () => {
    expect(cvar([zero(1_000_000, 949_500)]).status).toBe('ABSTAIN')
    expect(cvar([zero(1_000_000, 950_000)]).status).toBe('CERTIFIED_BY_CONSTRUCTION')
    expect(cvar([zero(1_000_000, 949_999)]).status).toBe('ABSTAIN')
  })
  it('rounding: on a total of 10,001 minor units the 5% bound is 500.05: a worst loss of 500 passes, 501 fails', () => {
    const book = (loss: number) => cvar([zero(10_001 - loss, 10_001 - loss), { id: 'eq', value_minor: loss, currency: 'USD', kind: 'equity_fund' }])
    expect(book(500).status).toBe('CERTIFIED_BY_CONSTRUCTION')
    expect(book(501).status).toBe('ABSTAIN')
  })
  it('charges are a certain loss: 40,000 above face + 10,000 of charges is 5% of 1,000,000 (passes); one more minor unit fails', () => {
    expect(cvar([zero(1_000_000, 960_000)], { charges_minor: 10_000 }).status).toBe('CERTIFIED_BY_CONSTRUCTION')
    expect(cvar([zero(1_000_000, 960_000)], { charges_minor: 10_001 }).status).toBe('ABSTAIN')
  })
  it('a zero maturing on the horizon pays face (counts); one day after, its value is a market price (full loss)', () => {
    expect(cvar([zero(1_000_000, 1_000_000)]).status).toBe('CERTIFIED_BY_CONSTRUCTION')
    expect(cvar([zero(1_000_000, 1_000_000, { maturity: d(91) })]).status).toBe('ABSTAIN')
  })
  it('a zero in another currency is not the base currency\'s sovereign: its whole value is at risk', () => {
    expect(cvar([zero(1_000_000, 1_000_000, { currency: 'EUR' })], { threshold: 0.99 }).status).toBe('ABSTAIN')
  })
})

// ------------------------------------------------------------------------------------------------ reserve timing
const inr = (id: string, maturity: string, face = 1_000_000) => ({ id, kind: 'sovereign_zero', currency: 'INR', issuer: 'Government of India', issuer_is_currency_sovereign: true, maturity, face_per_lot_minor: face })
const reg = (id: string) => ({ instrument_id: id, lots: 1, custody: 'RBI Retail Direct', custody_kind: 'sovereign_registry' })
const reserve = (o: Record<string, unknown> = {}) => ({ type: 'reserve', as_of: AS_OF, currency: 'INR', horizon_days: 120, instruments: [inr('B', d(30))], positions: [reg('B')], obligations: [{ id: 'o', due: d(43), currency: 'INR', amount_minor: 1_000_000 }], ...o })

describe('4. reserve: due - 9 and maturity + 4 (section 5.1), at the +-1 day and +-1 minor-unit boundaries', () => {
  it('a bill maturing 13 days before the due date covers it; 12 days before does not (derive.py reserve_latest_maturity_before_due)', () => {
    expect(check(reserve()).status).toBe('CERTIFIED_BY_CONSTRUCTION')
    expect(check(reserve({ obligations: [{ id: 'o', due: d(42), currency: 'INR', amount_minor: 1_000_000 }] })).status).toBe('ABSTAIN')
  })
  it('face 10,000.00 covers 10,000.00 and not 10,000.01', () => {
    expect(check(reserve({ obligations: [{ id: 'o', due: d(43), currency: 'INR', amount_minor: 1_000_001 }] })).status).toBe('ABSTAIN')
  })
})

// ------------------------------------------------------------------------------------------------ reference model and monotonicity
/**
 * A reference model of a nominal, before-tax principal request with one zero bought now, no calendar, dated charges and
 * no risky part, written from section 5.1 and the R13 ruling only: certified iff the zero's cash (maturity + R +
 * lag(R + 1)) is in by the horizon, every charge's funding deadline (due - R) is on or after that cash date, the face
 * covers the principal plus every charge, and the cost fits the budget.
 */
interface Case { R: number; lag: number; mat: number; hor: number; face: number; p: number; fees: { due: number; amount: number }[]; cost: number; budget: number }
const model = (c: Case): boolean => {
  const cash = c.mat + c.R + c.lag * (c.R + 1)
  return c.mat > 0 && cash <= c.hor && c.fees.every((f) => f.due - c.R >= cash) && c.face >= c.p + c.fees.reduce((s, f) => s + f.amount, 0) && c.cost <= c.budget
}
const asRequest = (c: Case) => principal({
  max_nonbusiness_run_days: c.R, principal_minor: c.p, horizon: d(c.hor), budget_minor: c.budget,
  instruments: [ust({ face_per_lot_minor: c.face, maturity: d(c.mat), payment_lag_business_days: c.lag })],
  positions: [buy({ lots: 1, limit_price_per_lot_minor: c.cost })],
  fees: c.fees.map((f) => ({ due: d(f.due), amount_minor: f.amount })),
})
const caseArb: fc.Arbitrary<Case> = fc.record({ R: fc.integer({ min: 0, max: 5 }), lag: fc.integer({ min: 0, max: 3 }), mat: fc.integer({ min: 1, max: 60 }), hor: fc.integer({ min: 2, max: 90 }), face: fc.integer({ min: 1, max: 20_000 }), p: fc.integer({ min: 0, max: 20_000 }), cost: fc.integer({ min: 1, max: 20_000 }), budget: fc.integer({ min: 0, max: 20_000 }), nf: fc.integer({ min: 0, max: 3 }), seeds: fc.array(fc.tuple(fc.integer({ min: 0, max: 1_000 }), fc.integer({ min: 0, max: 3_000 })), { minLength: 3, maxLength: 3 }) })
  .map(({ nf, seeds, ...c }) => ({ ...c, fees: seeds.slice(0, nf).map(([u, a]) => ({ due: 1 + (u % c.hor), amount: a })) }))

describe('4. the checker against an independent reference model, and monotonicity (property tests)', () => {
  it('model: the checker certifies exactly when the reference model says the promise is established (1,500 cases)', () => {
    fc.assert(fc.property(caseArb, (c) => certified(check(asRequest(c))) === model(c)), { numRuns: 1_500, seed: 20261128 })
  })
  it('monotone: lowering the floor asked for never turns a pass into a failure; raising a charge never turns a failure into a pass', () => {
    fc.assert(fc.property(caseArb, fc.integer({ min: 1, max: 5_000 }), (c, k) => {
      const base = certified(check(asRequest(c)))
      if (base && certified(check(asRequest({ ...c, p: Math.max(0, c.p - k) }))) === false) return false
      if (!base && c.fees.length && certified(check(asRequest({ ...c, fees: c.fees.map((f, i) => (i === 0 ? { ...f, amount: f.amount + k } : f)) })))) return false
      return true
    }), { numRuns: 1_000, seed: 7 })
  })
  it('monotone: a later maturity, a longer payment lag or a longer non-business run never turns a failure into a pass', () => {
    fc.assert(fc.property(caseArb, fc.integer({ min: 1, max: 10 }), (c, k) => {
      if (certified(check(asRequest(c)))) return true
      return !certified(check(asRequest({ ...c, mat: c.mat + k }))) && !certified(check(asRequest({ ...c, lag: c.lag + 1 }))) && !certified(check(asRequest({ ...c, R: c.R + 1 })))
    }), { numRuns: 800, seed: 99 })
  })
  it('monotone (CVaR): raising the ceiling never turns a pass into a failure; adding charges never turns a failure into a pass', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 100_000 }), fc.integer({ min: 0, max: 100_000 }), fc.integer({ min: 0, max: 50_000 }), fc.integer({ min: 0, max: 5_000 }), fc.integer({ min: 1, max: 98 }), fc.integer({ min: 0, max: 1_000 }), (value, face, risky, charges, pct, extra) => {
      const hs = [zero(value, face), ...(risky ? [{ id: 'eq', value_minor: risky, currency: 'USD', kind: 'equity_fund' }] : [])]
      const at = (thr: number, ch: number) => certified(cvar(hs, { threshold: thr, charges_minor: ch }))
      const thr = pct / 100
      if (at(thr, charges) && !at(Math.min(0.99, thr + 0.01), charges)) return false
      if (!at(thr, charges) && at(thr, charges + extra)) return false
      return true
    }), { numRuns: 1_000, seed: 4242 })
  })
  it('monotone (reserve, no calendar): a longer horizon never turns a failure into a pass', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 60 }), fc.integer({ min: 2, max: 80 }), fc.integer({ min: 1, max: 60 }), fc.integer({ min: 0, max: 40 }), (mat, due, h, k) => {
      const r = (hd: number) => certified(check(reserve({ horizon_days: hd, instruments: [inr('B', d(mat))], obligations: [{ id: 'o', due: d(due), currency: 'INR', amount_minor: 1_000_000 }] })))
      return r(h) || !r(h + k)
    }), { numRuns: 600, seed: 20261128 })
  })
})

describe('4. FINDING R15-FA-01: a longer horizon makes the checker drop the calendar it was given, and certify what that calendar refutes', () => {
  // Every day a business day (weekend []) except two holiday runs: days 30-37 and 38-43. The bill matures on day 30 and
  // pays on the first business day on or after it, day 44 under this calendar. The obligation is due on day 44; with a
  // lead of one business day it must leave by day 29. Under the request's own calendar the bill's money arrives 15 days
  // too late: the obligation is NOT covered. The checker agrees while the calendar covers as_of .. as_of + horizon + 60
  // (horizon <= 90). At horizon 91 the calendar no longer covers that span, the checker falls back to the 4-day buffer
  // (cash day 34, funding deadline day 35) and CERTIFIES BY CONSTRUCTION, although nothing about the holdings, the
  // obligation or the calendar changed and the calendar it holds shows the buffer's assumption (no run over 4 days) false.
  const holidays = [...Array.from({ length: 8 }, (_, i) => d(30 + i)), ...Array.from({ length: 6 }, (_, i) => d(38 + i))]
  const cal = { name: 'synthetic: two long holiday runs', holidays, covers_from: d(-1), covers_to: d(150), weekend: [] as number[] }
  const req = (h: number) => reserve({ horizon_days: h, calendar: cal, obligations: [{ id: 'o', due: d(44), currency: 'INR', amount_minor: 1_000_000 }] })
  it('under the request\'s own calendar the obligation is not covered (the checker says so at horizon 90)', () => {
    expect(check(req(90)).status).toBe('ABSTAIN')
  })
  it('a longer horizon must not turn that failure into a certificate (FAILS today: horizon 91 is CERTIFIED_BY_CONSTRUCTION)', () => {
    expect(check(req(91)).status).toBe('ABSTAIN')
  })
})
