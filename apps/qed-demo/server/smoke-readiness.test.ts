import { describe, expect, it } from 'vitest'
import { readinessReport } from '../scripts/lib/smoke-readiness.ts'

/** R17 H-FIX: the smoke journey records the operator's readiness (GET /api/ops/readiness: it carries the homeContext a person's page leaves out). */
describe('the smoke journey reads the operator\'s readiness', () => {
  it('records the operator\'s answer, with its home-context count, when the account may read it', () => {
    const r = readinessReport({ status: 200, json: { homeContext: { total: 0, sites: [] } } }, { status: 200, json: { ready: false } })
    expect(r).toEqual({ source: 'operator', status: 200, homeContext: { total: 0, sites: [] } })
  })
  it('a fresh account is not an operator: the operator\'s refusal is recorded, and the person\'s answer stands in without a count', () => {
    const r = readinessReport({ status: 403, json: { error: { code: 'not_operator' } } }, { status: 200, json: { ready: false } })
    expect(r).toEqual({ source: 'person', status: 200, homeContext: null, operatorStatus: 403 })
  })
  it('an answer that did not arrive is recorded as the error it was', () => {
    expect(readinessReport(new Error('refused'), new Error('refused'))).toEqual({ error: 'refused' })
  })
})
