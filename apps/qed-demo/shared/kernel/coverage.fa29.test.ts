/**
 * R15-FA-29 (Low; the reviewer's failing test is src/ui/certificate.r15-review.test.ts): a CVaR request that cannot hold by construction printed its two figures to two
 * decimals, so a loss of 5.004% against a 5% maximum read "5.00% of value, above the 5.00% threshold". The sentence now shows the fewest decimals, two at least, at which
 * the two figures read differently. Words only: the status, the property, the remedy and the evidence are what they were, and where two decimals tell the figures apart
 * the sentence is the one it always was. SYNTHETIC inputs.
 *
 *   npx vitest run shared/kernel/coverage.fa29.test.ts --maxWorkers=2
 */
import { describe, expect, it } from 'vitest'
import { checkCoverage } from './index.ts'

/** One own-currency sovereign zero worth `value`, paying `face`: its largest possible loss is value - face. */
const cvar = (value: number, face: number, threshold = 0.05) => checkCoverage({ type: 'cvar', as_of: '2026-11-24', base_currency: 'USD', level: 0.95, horizon_end: '2027-02-22', threshold, holdings: [{ id: 'bill', value_minor: value, currency: 'USD', kind: 'sovereign_zero', maturity: '2027-02-22', issuer_is_currency_sovereign: true, face_minor: face }] } as never)
const sentence = (o: ReturnType<typeof checkCoverage>): string => o.reasons.find((r) => r.code === 'GUARANTEE_NOT_POSSIBLE_AT_THIS_EXPOSURE')?.detail ?? ''
const figures = (s: string): [string, string] => { const m = /the largest possible loss is (\S+)% of value, above the (\S+)% threshold/.exec(s); return [m?.[1] ?? '', m?.[2] ?? ''] }

describe('R15-FA-29: a loss just over the maximum is never printed as equal to it', () => {
  it('5.004% against 5%: three decimals, and nothing else of the outcome moves', () => {
    const o = cvar(1_000_000, 949_960)
    expect(o.status).toBe('ABSTAIN')
    expect(sentence(o)).toBe('the largest possible loss is 5.004% of value, above the 5.000% threshold; below that only a model can bound the CVaR, and a model bound is not a guarantee')
    expect(o.property).toBe('The 95% CVaR of the loss from 2026-11-24 to 2027-02-22, in USD, is at most 5.00% of today\'s value')
    expect(o.remedies[0]).toMatch(/^to make it hold by construction, move at least USD 0\.40 from loss-bearing holdings/)
    expect(o.request_hash).toBe(cvar(1_000_000, 949_960).request_hash)
  })
  it('5.0004% against 5%: four decimals', () => {
    expect(figures(sentence(cvar(100_000_000, 94_999_600)))).toEqual(['5.0004', '5.0000'])
  })
  it('5.05% against 5%, and 12.5% against 10%: two decimals are enough, and the sentence is the one it always was', () => {
    expect(sentence(cvar(1_000_000, 949_500))).toBe('the largest possible loss is 5.05% of value, above the 5.00% threshold; below that only a model can bound the CVaR, and a model bound is not a guarantee')
    expect(figures(sentence(cvar(1_000_000, 875_000, 0.1)))).toEqual(['12.50', '10.00'])
  })
  it('one minor unit over the maximum on a book of 9e15 minor units (a difference no float holds): still refused, and the two figures still differ', () => {
    const total = 9_000_000_000_000_000, atTheMaximum = 450_000_000_000_000
    expect(cvar(total, total - atTheMaximum).status, 'the edge itself holds by construction: the decision is exact, as before').toBe('CERTIFIED_BY_CONSTRUCTION')
    const o = cvar(total, total - atTheMaximum - 1)
    expect(o.status).toBe('ABSTAIN')
    const [loss, max] = figures(sentence(o))
    expect(loss).not.toBe(max)
    expect([loss, max]).toEqual(['5.00000000000001', '5.00000000000000'])
  })
  it('a threshold written with more decimals than two (5.125%) against a loss of 5.1254%', () => {
    expect(figures(sentence(cvar(100_000_000, 94_874_600, 0.05125)))).toEqual(['5.1254', '5.1250'])
  })
})
