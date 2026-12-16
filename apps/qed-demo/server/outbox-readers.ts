/**
 * The readers of standing authorities (R17, round 3; the proposed ADR-3 amendment A8 in server/adapters/README.md). A port lane adds ONE `registerAuthorityReader`
 * line here, for its kind of authority, reading the authority's own signed document through the closed list of document versions. Loaded by outbox.ts, so the API
 * (which writes rows) and the worker (which re-proves them) both see every reader.
 */
import { mandateAuthorityProof } from './approval-proof.ts'
import { parse } from './core.ts'
import { registerAuthorityReader } from './outbox-authorities.ts'

// An agent's budget: a commerce mandate (server/commerce-mandate.ts), whose signed document (commerce-mandate, version 1) states what one purchase and one month may
// spend and which services it names. The first reader, as the pattern.
registerAuthorityReader('agent-budget', 'paid-services', {
  // the service an agent pays is named in the request itself (pay's `service`), never by the caller beside it
  payeeKey: (_db, _userId, request) => { const s = (request as { service?: unknown } | null)?.service; return typeof s === 'string' ? s : null },
  read(db, id) {
    const m = db.get<{ user_id: string; per_purchase: number; per_month: number; services_json: string; expires_at: number; approval_id: string; doc_hash: string; state: string }>('SELECT user_id, per_purchase, per_month, services_json, expires_at, approval_id, doc_hash, state FROM commerce_mandates WHERE id = ?', id)
    if (!m) return null
    const services = parse<string[]>(m.services_json, [])
    const proof = mandateAuthorityProof(db, m.user_id, { approvalId: m.approval_id, docHash: m.doc_hash, perPurchase: m.per_purchase, perMonth: m.per_month, services })
    return {
      userId: m.user_id, revoked: m.state !== 'active', problem: proof.ok ? null : proof.detail,
      terms: { perCall: BigInt(m.per_purchase), perPeriod: BigInt(m.per_month), maxCalls: null, instrument: 'INR', periodOf: (now: number) => new Date(now).toISOString().slice(0, 7), allowed: services, expiresAt: m.expires_at },
    }
  },
})
