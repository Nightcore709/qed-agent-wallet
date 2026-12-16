/**
 * R15 FIN-A (final mandate section 10): the certificate's two edges from the kernel to the screen, with no rounding on the path that
 * turns a failure into a pass or prints one as if it met the rule. Same-model-family reviewer, not an external audit. SYNTHETIC inputs.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CertificateCard } from './certificate.tsx'
import { checkCoverage } from '../../shared/kernel/index.ts'

const card = (outcome: ReturnType<typeof checkCoverage>) => renderToStaticMarkup(createElement(CertificateCard, { title: 't', outcome })).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
const ust = (face: number) => ({ id: 'Z', kind: 'sovereign_zero', currency: 'USD', issuer: 'United States Treasury', issuer_is_currency_sovereign: true, maturity: '2029-11-15', face_per_lot_minor: face })
const principal = (face: number) => checkCoverage({ type: 'principal', as_of: '2026-11-24', currency: 'USD', principal_minor: 10_000_000, horizon: '2029-11-30', basis: 'nominal', tax_basis: 'before_tax', budget_minor: 10_000_000, positions: [{ instrument_id: 'Z', lots: 1000, custody: 'Broker', custody_kind: 'custodian', status: 'to_buy', limit_price_per_lot_minor: 8800 }], instruments: [ust(face)] } as never)
const cvar = (face: number, threshold = 0.05) => checkCoverage({ type: 'cvar', as_of: '2026-11-24', base_currency: 'USD', level: 0.95, horizon_end: '2027-02-22', threshold, holdings: [{ id: 'bill', value_minor: 1_000_000, currency: 'USD', kind: 'sovereign_zero', maturity: '2027-02-22', issuer_is_currency_sovereign: true, face_minor: face }] } as never)

describe('certificate edges on the screen', () => {
  it('a USD 99,800 outcome against a net USD 100,000 floor reads "Not promised", with both figures exact, and never "Holds"', () => {
    const o = principal(9_980)
    expect(o.status).toBe('ABSTAIN')
    const t = card(o)
    expect(t).toMatch(/Not promised/)
    expect(t).not.toMatch(/Holds by/)
    expect(t).toMatch(/\$99,800/); expect(t).toMatch(/\$100,000/)
  })
  it('USD 100,000.00 exactly is promised (the edge is the floor itself)', () => {
    expect(card(principal(10_000))).toMatch(/[Hh]old by construction|Holds by construction/) // "Would hold by construction, once bought": the floor is a purchase not yet made
  })
  it('a 5.05% loss against a 5% maximum reads "Not promised" and prints 5.05% against 5.00%, never as 5% or 5.0%', () => {
    const o = cvar(949_500)
    expect(o.status).toBe('ABSTAIN')
    const t = card(o)
    expect(t).toMatch(/Not promised/)
    expect(t).toMatch(/5\.05%/)
    expect(t).not.toMatch(/\b5\.05?%? (?:meets|within)/)
  })
  it('FINDING R15-FA-29 (Low): a loss just over the maximum (5.004%) is never printed as equal to it ("5.00% ... above the 5.00% threshold") (FAILS today)', () => {
    const o = cvar(949_960) // a loss of 400.40 on 10,000.00: 5.004%
    expect(o.status).toBe('ABSTAIN')
    const reason = o.reasons.map((r) => r.detail).join(' ')
    expect(reason, reason).not.toMatch(/5\.00% of value, above the 5\.00% threshold/)
  })
})
