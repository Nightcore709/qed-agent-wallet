/**
 * Test support: a made-up payments provider, `testpay`, with its simulator, so that the worker's rules (ADR-3 section 3, A1, A2) are proven over real HTTP
 * against a provider that can be told what it documents: whether it honours an idempotency key and for how long, and whether it can be asked by QED's
 * reference. It is not in the registry (no folder of the modules directory) and no provider is named so. Imported by tests only (the boundary test holds that).
 */
import { CallFailure, type Abilities } from '../ports/common.ts'
import type { Payment, PaymentRequest, PaymentsPort } from '../ports/payments.ts'
import { toRequestJson } from '../outbox.ts'
import type { SimProvider, SimRequest, SimResponse } from '../../sim/host.ts'
import { statusFailure } from './http.ts'
import type { AdapterContext, AdapterInstance, AdapterModule } from './types.ts'

export const TESTPAY_WINDOW_MS = 24 * 3_600_000
export const abilitiesOf = (o: { lookup: boolean; idempotency: boolean }): Abilities => ({
  lookupByReference: o.lookup, idempotency: { supported: o.idempotency, windowMs: o.idempotency ? TESTPAY_WINDOW_MS : null }, refunds: false, partFills: false, webhooks: false, statements: false, retentionMs: null,
  source: [{ url: 'https://example.invalid/testpay-docs', readOn: '2026-12-10' }],
})

export interface TestPaySim extends SimProvider {
  /** Payouts the provider actually made (by its own record). */
  payouts: { id: string; key: string; body: Record<string, unknown> }[]
  /** Lookups answered. */
  lookups: number
  /** Every request that reached the provider, in order: 'payout:<key>' | 'cancel:<key>'. */
  calls: string[]
  /** Reject the next payouts with this status (the provider refuses; nothing is made). */
  refuseWith: number | null
}
export function testpaySim(o: { lookup: boolean; idempotency: boolean }): TestPaySim {
  const s: TestPaySim = {
    id: 'testpay', abilities: abilitiesOf(o), payouts: [], lookups: 0, calls: [], refuseWith: null,
    reset() { s.payouts.length = 0; s.lookups = 0; s.calls.length = 0; s.refuseWith = null },
    handle(req: SimRequest): SimResponse {
      const j = (status: number, b: unknown): SimResponse => ({ status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) })
      if (req.method === 'POST' && req.path === '/payouts') {
        if (s.refuseWith) return j(s.refuseWith, { error: 'refused' })
        const key = String(req.headers['idempotency-key'] ?? '')
        if (!key) return j(400, { error: 'idempotency-key header required' })
        const have = o.idempotency ? s.payouts.find((p) => p.key === key) : undefined
        if (have) return j(200, { id: have.id, reference: key, status: 'submitted' })
        s.calls.push(`payout:${key}`)
        const body = JSON.parse(req.body.toString('utf8')) as Record<string, unknown>
        const id = `po_${s.payouts.length + 1}`
        s.payouts.push({ id, key, body })
        return j(201, { id, reference: key, status: 'submitted' })
      }
      if (req.method === 'POST' && req.path === '/cancel') { s.calls.push(`cancel:${String(req.headers['idempotency-key'] ?? '')}`); return j(200, { id: 'po_cancel', reference: String(req.headers['idempotency-key'] ?? ''), status: 'cancelled' }) }
      if (req.method === 'GET' && req.path === '/payouts') {
        if (!o.lookup) return j(404, { error: 'no such endpoint' })
        s.lookups++
        const ref = req.query.get('reference')
        const found = s.payouts.find((p) => p.key === ref)
        return j(200, { data: found ? [{ id: found.id, reference: found.key, status: 'submitted' }] : [] })
      }
      return j(404, { error: 'not found' })
    },
  }
  return s
}

export function testpayAdapter(o: { lookup: boolean; idempotency: boolean }): AdapterModule {
  const create = (ctx: AdapterContext): AdapterInstance => {
    const toPayment = (j: { id: string; reference: string; status: string }, r: { rail?: Payment['rail']; amount?: Payment['amount'] } | null): Payment => ({ paymentId: j.id, qedReference: j.reference, state: j.status === 'submitted' ? 'submitted' : j.status === 'cancelled' ? 'failed' : 'unknown', rail: r?.rail ?? 'imps', amount: r?.amount ?? ({ instrument: 'INR', exponent: 2, minor: 0n } as Payment['amount']), reason: null })
    const port: PaymentsPort = {
      async payout(req) {
        const res = await ctx.transport(`${ctx.baseUrl}/payouts`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': req.idempotencyKey }, body: JSON.stringify(toRequestJson(req)) })
        if (res.status >= 300) throw statusFailure(res.status, 'testpay')
        return toPayment((await res.json()) as { id: string; reference: string; status: string }, req)
      },
      async cancel(req) { const res = await ctx.transport(`${ctx.baseUrl}/cancel`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': req.idempotencyKey }, body: JSON.stringify({ paymentId: req.paymentId }) }); if (res.status >= 300) throw statusFailure(res.status, 'testpay'); return toPayment((await res.json()) as { id: string; reference: string; status: string }, null) },
      async collect(req) { const res = await ctx.transport(`${ctx.baseUrl}/payouts`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': req.idempotencyKey }, body: JSON.stringify(toRequestJson(req)) }); if (res.status >= 300) throw statusFailure(res.status, 'testpay'); return toPayment((await res.json()) as { id: string; reference: string; status: string }, req) }, async refund() { throw new CallFailure('refused', 'not offered') },
      async createVirtualAccount() { throw new CallFailure('refused', 'not offered') },
      async checkPayeeName() { return { match: 'unavailable', registeredName: null } },
      async getPayment() { throw new CallFailure('refused', 'not offered') },
      async lookupByReference() { return null },
    }
    return {
      ports: { payments: port },
      refOf: (_p: string, _o: string, r: unknown) => (r as Payment).paymentId,
      ...(o.lookup ? { async lookup(_p: string, _op: string, key: string, _request: unknown) {
        const res = await ctx.transport(`${ctx.baseUrl}/payouts?reference=${encodeURIComponent(key)}`, { method: 'GET' })
        if (res.status !== 200) throw statusFailure(res.status, 'testpay lookup')
        const j = (await res.json()) as { data: { id: string; reference: string; status: string }[] }
        return j.data.length ? { providerRef: j.data[0]!.id, outcome: { providerRef: j.data[0]!.id } } : null
      } } : {}),
    }
  }
  return { id: 'testpay', name: 'testpay (a made-up provider for tests)', ports: ['payments'], abilities: abilitiesOf(o), flavours: { simulator: { path: '/testpay' }, 'test-environment': null, live: null }, create }
}
