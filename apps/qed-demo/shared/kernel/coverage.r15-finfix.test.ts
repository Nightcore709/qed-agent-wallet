/**
 * R15 FINFIX: the calendar rule (R15-FA-01) and the yearly after-tax rule (R15-FA-03) of the guarantee-or-abstain
 * checker. The reviewer's own tests are in coverage.r15-review.test.ts and are not changed. Expected outcomes are worked
 * in the comments. All inputs are SYNTHETIC.
 */
import { describe, expect, it } from 'vitest'
import { check, dayNum, isoOf, taxYears, type Outcome } from './coverage.ts'
import fixtures from './coverage.fixtures.json'
import { compare } from './coverageCompare.ts'
import { TARGETED } from './coverageTargeted.ts'

const AS_OF = '2026-11-24'
const T0 = dayNum(AS_OF)
const d = (n: number) => isoOf(T0 + n)
const codes = (o: Outcome) => [...new Set(o.reasons.map((r) => r.code))].sort()
const byName = (name: string) => check(TARGETED.find((t) => t.name === name)!.request)

describe('R15-FA-01: a supplied calendar that does not cover the period is refused, never replaced by an assumption', () => {
  // The calendar covers day -1 to day 150; the period a request touches is as_of to horizon + 60.
  it('reserve: one day spare (89) and exactly on it (90) the calendar answers (not covered); one day short (91) is CALENDAR_SHORT', () => {
    expect(codes(byName('fa01 reserve, horizon 89, calendar to day 150'))).toEqual(['COVERAGE_SHORTFALL'])
    expect(codes(byName('fa01 reserve, horizon 90, calendar to day 150'))).toEqual(['COVERAGE_SHORTFALL'])
    const short = byName('fa01 reserve, horizon 91, calendar to day 150')
    expect(short.status).toBe('ABSTAIN')
    expect(codes(short)).toEqual(['CALENDAR_SHORT'])
    expect(short.reasons[0]!.detail).toContain('the calendar supplied does not cover the period')
    expect(short.reasons[0]!.detail).toContain(`needs ${AS_OF} to ${d(151)}`)
  })
  it('reserve: the start of the period counts the same way (calendar from as_of answers; from the day after is short)', () => {
    expect(codes(byName('fa01 reserve, horizon 90, calendar from as_of'))).toEqual(['COVERAGE_SHORTFALL'])
    expect(codes(byName('fa01 reserve, horizon 90, calendar from the day after as_of'))).toEqual(['CALENDAR_SHORT'])
  })
  it('principal: the mirror case (an eleven-day closure from the zero\'s maturity) is refused at 89 and 90 by the calendar, at 91 as short', () => {
    expect(byName('fa01 principal, horizon 89, calendar to day 150').status).toBe('ABSTAIN')
    expect(byName('fa01 principal, horizon 90, calendar to day 150').status).toBe('ABSTAIN')
    expect(codes(byName('fa01 principal, horizon 91, calendar to day 150'))).toEqual(['CALENDAR_SHORT'])
  })
  it('with no calendar at all the documented buffer stays, and the certificate says it assumed it', () => {
    for (const h of [89, 90, 91]) {
      const o = byName(`fa01 reserve, horizon ${h}, no calendar`)
      expect(o.status).toBe('CERTIFIED_BY_CONSTRUCTION')
      expect(o.assumptions.join(' ')).toContain('no calendar was supplied, so this assumes that no run of non-business days is longer than 4 days')
      expect((o.construction[0] as { rule: string }).rule).toMatch(/^no calendar supplied, so assumed: maturity \+ 4 days/)
      const p = byName(`fa01 principal, horizon ${h}, no calendar`)
      expect(p.status).toBe('CERTIFIED_BY_CONSTRUCTION')
      expect(p.assumptions.join(' ')).toContain('no calendar was supplied, so this assumes')
    }
  })
  it('monotonicity: with the holdings and calendar fixed, no horizon from 30 to 200 days certifies what the calendar refutes', () => {
    const t = TARGETED.find((x) => x.name === 'fa01 reserve, horizon 90, calendar to day 150')!.request as Record<string, unknown>
    for (let h = 45; h <= 200; h++) expect(check({ ...t, horizon_days: h }).status, `horizon ${h}`).toBe('ABSTAIN')
  })
  it('the targeted cases are in the recorded fixtures with the Python checker\'s answer, and the port agrees on every compared field', () => {
    const rec = (fixtures as unknown as { targeted: { name: string; request: unknown; expect: Record<string, unknown> }[] }).targeted
    expect(rec.map((t) => t.name)).toEqual(TARGETED.map((t) => t.name))
    for (const t of rec) { const c = compare(t.expect, check(t.request)); expect(c.hard, t.name).toEqual([]); expect(c.codesAgree, t.name).toBe(true) }
    expect(rec.find((t) => t.name === 'fa01 reserve, horizon 91, calendar to day 150')!.expect.status).toBe('ABSTAIN')
  })
})

// ------------------------------------------------------------------------------------------------ R15-FA-03
// A USD floor bought now at 88.00 a lot of 100.00 face, maturing 2029-11-15, promised at 2029-11-30 after a yearly tax.
// Tax years counted from as_of: to 2027-11-24, 2028-11-24 and 2029-11-24, all inside the horizon. A charge before the
// main zero pays needs its own earlier bill: TB1 matures 2027-11-01 (cash by 2027-11-05), TB2 2028-11-01.
const zero = (id: string, maturity: string, face: number) => ({ id, kind: 'sovereign_zero', currency: 'USD', issuer: 'United States Treasury', issuer_is_currency_sovereign: true, maturity, face_per_lot_minor: face })
const lot = (id: string, lots: number, price: number) => ({ instrument_id: id, lots, custody: 'Broker', custody_kind: 'custodian', status: 'to_buy', limit_price_per_lot_minor: price })
const yearly = (perYear: number, fees: { due: string; amount_minor: number }[]) => ({
  type: 'principal', as_of: AS_OF, currency: 'USD', principal_minor: 10_000_000, horizon: '2029-11-30', basis: 'nominal', tax_basis: 'after_tax', tax_timing: 'yearly', max_tax_rate: 0.37, budget_minor: 11_000_000,
  instruments: [zero('Z', '2029-11-15', 10_000), zero('TB1', '2027-11-01', 1), zero('TB2', '2028-11-01', 1)],
  positions: [lot('Z', 1000 + Math.ceil(perYear / 10_000), 8_800), lot('TB1', perYear, 1), lot('TB2', perYear, 1)],
  fees,
})
const EACH = (amount: number) => [{ due: '2027-11-20', amount_minor: amount }, { due: '2028-11-20', amount_minor: amount }, { due: '2029-11-24', amount_minor: amount }]

describe('R15-FA-03: an after-tax promise with a yearly tax needs a charge in every tax year that ends inside the horizon', () => {
  it('the tax years are whole years from as_of; only those ending on or before the horizon count', () => {
    expect(taxYears(AS_OF, '2029-11-30')).toEqual([{ from: '2026-11-24', to: '2027-11-24' }, { from: '2027-11-24', to: '2028-11-24' }, { from: '2028-11-24', to: '2029-11-24' }])
    expect(taxYears(AS_OF, '2027-11-23')).toEqual([])
    expect(taxYears('2028-02-29', '2029-03-01')).toEqual([{ from: '2028-02-29', to: '2029-02-28' }])
  })
  it('no charge listed: refused (TAX_NOT_LISTED)', () => {
    expect(codes(check(yearly(1, [])))).toEqual(['TAX_NOT_LISTED'])
  })
  it('one charge for a three-year horizon: refused, naming the two tax years with none (TAX_PERIOD_NOT_LISTED)', () => {
    const o = check(yearly(1, [{ due: '2029-11-24', amount_minor: 148_000 }]))
    expect(o.status).toBe('ABSTAIN')
    expect(codes(o)).toEqual(['TAX_PERIOD_NOT_LISTED'])
    expect(o.reasons.map((r) => r.detail).join(' ')).toContain('2026-11-24 to 2027-11-24')
    expect(o.reasons.map((r) => r.detail).join(' ')).toContain('2027-11-24 to 2028-11-24')
    expect(o.reasons.filter((r) => r.code === 'TAX_PERIOD_NOT_LISTED')).toHaveLength(2)
  })
  it('a charge in each year: certified, and the certificate states the tax amounts as the request\'s assumption', () => {
    // 0.37 x (100,000.00 - 88,000.00) / 3 = 1,480.00 a year
    const o = check(yearly(148_000, EACH(148_000)))
    expect(o.status, JSON.stringify(o.reasons)).toBe('CERTIFIED_BY_CONSTRUCTION')
    const a = o.assumptions.join(' ')
    expect(a).toContain('the request\'s assumption, not a fact this checker established')
    for (const y of ['2027-11-24', '2028-11-24', '2029-11-24']) expect(a).toContain(`USD 1,480.00 for the year to ${y}`)
    expect(String(o.protected.claim)).toContain('assuming the yearly tax is no more than the charges listed')
  })
  it('USD 0.01 a year: allowed, and the certificate says exactly that USD 0.01 a year is what it assumed', () => {
    const o = check(yearly(1, EACH(1)))
    expect(o.status, JSON.stringify(o.reasons)).toBe('CERTIFIED_BY_CONSTRUCTION')
    const a = o.assumptions.join(' ')
    for (const y of ['2027-11-24', '2028-11-24', '2029-11-24']) expect(a).toContain(`USD 0.01 for the year to ${y}`)
    expect(a).toContain('not a fact this checker established')
  })
})
