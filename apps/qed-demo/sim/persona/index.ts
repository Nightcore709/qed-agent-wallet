/**
 * The simulator of Persona's documented subset that server/adapters/persona uses (read 10 Dec 2026, the pages cited there):
 *   POST /api/v1/inquiries         Bearer key; `data.attributes` names one template (`inquiry-template-id` itmpl_..., `template-id` tmpl_... or
 *                                  `inquiry-template-version-id` itmplv_...); `redirect-uri`, `reference-id`, `fields`; `meta.auto-create-one-time-link`.
 *                                  201 with the inquiry and `meta.one-time-link`. `Idempotency-Key`: the first answer is kept and returned again for the
 *                                  same key and the same body; another body with the key is an error; keys older than 24 hours are pruned (documented).
 *   GET  /api/v1/inquiries         newest first; `filter[reference-id]`, `filter[status]`, `filter[inquiry-id]`.
 *   GET  /api/v1/inquiries/{id}    the inquiry with `fields`; 404 for an id it does not hold.
 *   Errors: `{ "errors": [ { "title": ... } ] }` with 400, 401, 403, 404, 409, 422, 429.
 * Statuses: created, pending, completed, expired, failed, needs_review, approved, declined (documented; "do not assume a static enumeration").
 * `decide` is how a test plays the person and the reviewer: Persona's real sandbox decides by what the person submits, which a simulator cannot reproduce.
 * Webhooks: `webhookRequest` builds a delivery signed as documented: `Persona-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<body>">`, one set per active secret.
 */
import { createHmac } from 'node:crypto'
import type { Abilities } from '../../server/ports/common.ts'
import type { SimProvider, SimRequest, SimResponse } from '../host.ts'

export const KEY_RETENTION_MS = 24 * 3_600_000
export const abilities: Abilities = {
  lookupByReference: true, idempotency: { supported: true, windowMs: KEY_RETENTION_MS }, refunds: false, partFills: false, webhooks: true, statements: false, retentionMs: null,
  source: [
    { url: 'https://docs.withpersona.com/api-reference/inquiries/create-an-inquiry', readOn: '2026-12-10' },
    { url: 'https://docs.withpersona.com/idempotence', readOn: '2026-12-10' },
    { url: 'https://docs.withpersona.com/api-reference/inquiries/list-all-inquiries', readOn: '2026-12-10' },
    { url: 'https://docs.withpersona.com/api-keys', readOn: '2026-12-10' },
    { url: 'https://docs.withpersona.com/2026-09-29/webhooks-best-practices', readOn: '2026-12-10' },
  ],
}
export type PersonaStatus = 'created' | 'pending' | 'completed' | 'expired' | 'failed' | 'needs_review' | 'approved' | 'declined'
export interface SimInquiry { id: string; status: PersonaStatus | string; referenceId: string | null; templateId: string; redirectUri: string | null; createdAt: number; fields: Record<string, { type: string; value: string }> }
export interface PersonaSim extends SimProvider {
  /** The sandbox key this simulator accepts (the documented `persona_sandbox_` prefix). */
  apiKey: string
  inquiries: SimInquiry[]
  now: () => number
  /** Play the person and the reviewer: set the status and the fields the template collected. */
  decide(id: string, status: PersonaStatus | string, fields?: Record<string, string>): void
  webhookRequest(event: { name: string; inquiryId: string; status: string; createdAt?: number }, secrets: string[], at?: number): { headers: Record<string, string>; body: string }
}

const json = (status: number, o: unknown): SimResponse => ({ status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(o) })
const err = (status: number, title: string): SimResponse => json(status, { errors: [{ title }] })
const iso = (t: number): string => new Date(t).toISOString()
const TEMPLATE = /^(itmpl_|tmpl_|itmplv_)[A-Za-z0-9]{8,40}$/

export function simulator(o: { apiKey?: string; now?: () => number } = {}): PersonaSim {
  const keys = new Map<string, { at: number; hash: string; answer: SimResponse }>()
  const view = (q: SimInquiry, withFields: boolean): unknown => ({
    type: 'inquiry', id: q.id,
    attributes: { status: q.status, 'reference-id': q.referenceId, 'created-at': iso(q.createdAt), 'redirect-uri': q.redirectUri, ...(withFields ? { fields: Object.fromEntries(Object.entries(q.fields)) } : {}) },
    relationships: { 'inquiry-template': { data: { type: 'inquiry-template', id: q.templateId } } },
  })
  const s: PersonaSim = {
    id: 'persona', abilities, apiKey: o.apiKey ?? 'persona_sandbox_qed-simulator', inquiries: [], now: o.now ?? Date.now,
    reset() { s.inquiries.length = 0; keys.clear() },
    decide(id, status, fields = {}) {
      const q = s.inquiries.find((i) => i.id === id); if (!q) throw new Error(`no inquiry ${id}`)
      q.status = status
      for (const [k, v] of Object.entries(fields)) q.fields[k] = { type: 'string', value: v }
    },
    webhookRequest(e, secrets, at = Math.floor(s.now() / 1000)) {
      const body = JSON.stringify({ data: { type: 'event', id: `evt_${e.inquiryId.slice(4, 16)}${e.name.length}`, attributes: { name: e.name, payload: { data: { type: 'inquiry', id: e.inquiryId, attributes: { status: e.status, 'reference-id': null } } }, 'created-at': iso(e.createdAt ?? s.now()) } } })
      const sets = secrets.map((sec) => `t=${at},v1=${createHmac('sha256', sec).update(`${at}.${body}`).digest('hex')}`)
      return { headers: { 'persona-signature': sets.join(' '), 'content-type': 'application/json' }, body }
    },
    handle(req: SimRequest): SimResponse {
      const auth = req.headers.authorization
      if (auth !== `Bearer ${s.apiKey}`) return err(401, 'An invalid API key was provided.')
      if (req.method === 'POST' && req.path === '/api/v1/inquiries') {
        let j: unknown
        try { j = JSON.parse(req.body.toString('utf8')) } catch { return err(400, 'The request body is not valid JSON.') }
        const attrs = (j as { data?: { attributes?: Record<string, unknown> } } | null)?.data?.attributes
        const meta = ((j as { meta?: Record<string, unknown> } | null)?.meta ?? {}) as Record<string, unknown>
        if (!attrs || typeof attrs !== 'object') return err(400, 'data.attributes is required.')
        const tpl = ['template-id', 'inquiry-template-id', 'inquiry-template-version-id'].map((k) => attrs[k]).filter((v) => v !== undefined && v !== null)
        if (tpl.length !== 1 || typeof tpl[0] !== 'string' || !TEMPLATE.test(tpl[0])) return err(422, 'Pass exactly one of template-id, inquiry-template-id or inquiry-template-version-id.')
        const key = req.headers['idempotency-key']
        const hash = req.body.toString('utf8')
        if (typeof key === 'string') {
          for (const [k, v] of keys) if (s.now() - v.at >= KEY_RETENTION_MS) keys.delete(k) // pruned once at least 24 hours old (documented)
          const have = keys.get(key)
          if (have) return have.hash === hash ? have.answer : err(409, 'The idempotency key was used with different parameters.')
        }
        const id = `inq_${(s.inquiries.length + 1).toString(36).padStart(4, '0')}${'A1b2C3d4E5f6G7h8J9k0'.slice(0, 20)}`
        const q: SimInquiry = { id, status: 'created', referenceId: typeof attrs['reference-id'] === 'string' ? (attrs['reference-id'] as string) : null, templateId: tpl[0], redirectUri: typeof attrs['redirect-uri'] === 'string' ? (attrs['redirect-uri'] as string) : null, createdAt: s.now(), fields: {} }
        s.inquiries.push(q)
        const link = meta['auto-create-one-time-link'] === true ? `https://inquiry.withpersona.com/verify?code=otl_${id.slice(4)}` : null
        const answer = json(201, { data: view(q, false), meta: { 'session-token': null, 'one-time-link': link, 'one-time-link-short': link ? `https://withpersona.com/verify?code=${id.slice(4, 12)}` : null } })
        if (typeof key === 'string') keys.set(key, { at: s.now(), hash, answer })
        return answer
      }
      if (req.method === 'GET' && req.path === '/api/v1/inquiries') {
        const ref = req.query.get('filter[reference-id]'), st = req.query.get('filter[status]'), ids = req.query.get('filter[inquiry-id]')
        const rows = [...s.inquiries].reverse().filter((q) => (ref === null || q.referenceId === ref) && (st === null || st.split(',').includes(q.status)) && (ids === null || ids.split(',').includes(q.id)))
        return json(200, { data: rows.map((q) => view(q, false)), links: { prev: null, next: null } })
      }
      const one = /^\/api\/v1\/inquiries\/(inq_[A-Za-z0-9]+)$/.exec(req.path)
      if (req.method === 'GET' && one) {
        const q = s.inquiries.find((i) => i.id === one[1])
        return q ? json(200, { data: view(q, true) }) : err(404, 'The requested resource could not be found.')
      }
      return err(404, 'The requested resource could not be found.')
    },
  }
  return s
}
