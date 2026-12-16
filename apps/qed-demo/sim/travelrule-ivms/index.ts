/**
 * The simulator of QED's OWN travel-rule contract (no provider is named: the research study says the registered partner's travel-rule network is the supplier, and
 * ADR-3 asks for "the interface and a simulator"). Its payload is shaped after the interVASP Messaging Standard's originator and beneficiary parts; it does NOT
 * claim to implement IVMS 101 (the standard's text was not read: NOT VERIFIED), and it is not a provider's API. A real network's adapter replaces it, with its own
 * simulator written from that network's published documentation.
 *   POST /v1/transfers          { transferRef, amount { instrument, exponent, minor (text) }, originator { name, accountRef, country }, beneficiary {...},
 *                               counterpartyProvider } -> 201 { recordId, state: "sent" }; the same transferRef twice is a second record (NO idempotency)
 *   GET  /v1/transfers/{id}     { recordId, state: sent | acknowledged | rejected }; 404 for an id it does not hold
 * Header `Authorization: Bearer <token>`. Offers no lookup by QED's reference, no idempotency and no webhook.
 */
import type { Abilities } from '../../server/ports/common.ts'
import type { SimProvider, SimRequest, SimResponse } from '../host.ts'

export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: false, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: false, retentionMs: null,
  source: [{ url: 'https://www.intervasp.org/', readOn: '2026-12-10' }],
}
export interface SimRecord { recordId: string; state: 'sent' | 'acknowledged' | 'rejected'; body: Record<string, unknown> }
export interface TravelRuleSim extends SimProvider { token: string; records: SimRecord[]; respond(id: string, state: 'acknowledged' | 'rejected'): void }
const json = (status: number, o: unknown): SimResponse => ({ status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(o) })

export function simulator(): TravelRuleSim {
  const s: TravelRuleSim = {
    id: 'travelrule-ivms', abilities, token: 'sim-travel-rule-token', records: [],
    reset() { s.records.length = 0 },
    respond(id, state) { const r = s.records.find((x) => x.recordId === id); if (!r) throw new Error(`no record ${id}`); r.state = state },
    handle(req: SimRequest): SimResponse {
      if (req.headers.authorization !== `Bearer ${s.token}`) return json(401, { error: 'unauthorised' })
      if (req.method === 'POST' && req.path === '/v1/transfers') {
        let j: Record<string, unknown>
        try { j = JSON.parse(req.body.toString('utf8')) as Record<string, unknown> } catch { return json(400, { error: 'not json' }) }
        const party = (p: unknown): boolean => typeof p === 'object' && p !== null && typeof (p as Record<string, unknown>).name === 'string' && typeof (p as Record<string, unknown>).accountRef === 'string' && /^[A-Z]{2}$/.test(String((p as Record<string, unknown>).country))
        if (typeof j.transferRef !== 'string' || !party(j.originator) || !party(j.beneficiary) || typeof j.counterpartyProvider !== 'string' || typeof (j.amount as { minor?: unknown } | undefined)?.minor !== 'string') return json(422, { error: 'incomplete originator or beneficiary information' })
        const r: SimRecord = { recordId: `trr_${(s.records.length + 1).toString().padStart(6, '0')}`, state: 'sent', body: j }
        s.records.push(r)
        return json(201, { recordId: r.recordId, state: r.state })
      }
      const m = /^\/v1\/transfers\/(trr_\d{6})$/.exec(req.path)
      if (req.method === 'GET' && m) { const r = s.records.find((x) => x.recordId === m[1]); return r ? json(200, { recordId: r.recordId, state: r.state }) : json(404, { error: 'not found' }) }
      return json(404, { error: 'not found' })
    },
  }
  return s
}
