/**
 * The simulator of Sumsub's documented subset that server/adapters/sumsub uses (read 10 Dec 2026, the pages cited there). Every call carries `X-App-Token`,
 * `X-App-Access-Ts` (seconds, within one minute of now) and `X-App-Access-Sig`: the lower-case hex HMAC-SHA256, keyed by the secret key, of
 * `<ts><METHOD><path with query><body exactly as sent>`.
 *   GET  /resources/applicants/-/byExternalUserId/{id}   { exists, applicant? }
 *   POST /resources/applicants?levelName=...             { externalUserId, fixedInfo } -> 201 the applicant; a second externalUserId is 409
 *   POST /resources/applicants/{id}/status/pending       { ok: 1 }: request the check
 *   POST /resources/applicants/{id}/recheck/aml          { ok: 1 }: a new AML check (and ongoing monitoring)
 *   GET  /resources/applicants/{id}/status               { reviewStatus, reviewResult: { reviewAnswer } }
 *   GET  /resources/api/applicants/{id}/amlCase          { review: { reviewAnswer }, hits[] }; 404 until a check has finished
 * The documented sandbox AML test names (https://docs.sumsub.com/docs/test-aml-screening) decide the answer: "Joelamltest Red" (hit, RED), "... Yellow"
 * (YELLOW), "... Testpep" and "... Testsanc" (RED, PEP and sanctions), "... GreenWithHits" (GREEN with an adverse-media hit); any other name has no hit.
 * Review is asynchronous: `finish` plays Sumsub completing the review. Sumsub documents NO idempotency key, NO lookup by QED's reference (only by
 * externalUserId) and no test host or key format, so this simulator offers none of them.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Abilities } from '../../server/ports/common.ts'
import type { SimProvider, SimRequest, SimResponse } from '../host.ts'

export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: false, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: false, retentionMs: null,
  source: [
    { url: 'https://docs.sumsub.com/reference/authentication', readOn: '2026-12-10' },
    { url: 'https://docs.sumsub.com/reference/create-applicant', readOn: '2026-12-10' },
    { url: 'https://docs.sumsub.com/reference/run-aml-check', readOn: '2026-12-10' },
    { url: 'https://docs.sumsub.com/reference/get-aml-case-data', readOn: '2026-12-10' },
    { url: 'https://docs.sumsub.com/docs/test-aml-screening', readOn: '2026-12-10' },
  ],
}
export interface SimApplicant { id: string; externalUserId: string; name: string; reviewStatus: 'init' | 'pending' | 'completed'; hasCase: boolean; checks: number; reviewedAt: number | null }
export interface SumsubSim extends SimProvider {
  appToken: string
  secretKey: string
  applicants: SimApplicant[]
  now: () => number
  /** Play a provider that still shows the previous completed review right after a re-check was requested. */
  keepStaleReview: boolean
  finish(id: string): void
}
const json = (status: number, o: unknown): SimResponse => ({ status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(o) })
const err = (status: number, errorName: string, description: string): SimResponse => json(status, { description, code: status, correlationId: 'sim-correlation', errorName })

function verdict(name: string): { answer: 'GREEN' | 'YELLOW' | 'RED'; hits: { id: string; name: string; type: string }[] } {
  const n = name.toLowerCase()
  if (n.startsWith('joelamltest red')) return { answer: 'RED', hits: [{ id: 'hit-1', name, type: 'any' }] }
  if (n.startsWith('joelamltest yellow')) return { answer: 'YELLOW', hits: [{ id: 'hit-1', name, type: 'any' }] }
  if (n.startsWith('joelamltest testpep')) return { answer: 'RED', hits: [{ id: 'hit-1', name, type: 'pep' }] }
  if (n.startsWith('joelamltest testsanc')) return { answer: 'RED', hits: [{ id: 'hit-1', name, type: 'sanctions' }] }
  if (n.startsWith('joelamltest greenwithhits')) return { answer: 'GREEN', hits: [{ id: 'hit-1', name, type: 'adverse-media' }] }
  return { answer: 'GREEN', hits: [] }
}

export function simulator(o: { now?: () => number } = {}): SumsubSim {
  const s: SumsubSim = {
    id: 'sumsub', abilities, appToken: 'sim-app-token-0001', secretKey: 'sim-secret-key-0001', applicants: [], keepStaleReview: false, now: o.now ?? Date.now,
    reset() { s.applicants.length = 0; s.keepStaleReview = false },
    finish(id) { const a = s.applicants.find((x) => x.id === id); if (!a) throw new Error(`no applicant ${id}`); a.reviewStatus = 'completed'; a.hasCase = true; a.reviewedAt = s.now() },
    handle(req: SimRequest): SimResponse {
      const ts = String(req.headers['x-app-access-ts'] ?? ''), sig = String(req.headers['x-app-access-sig'] ?? '')
      if (req.headers['x-app-token'] !== s.appToken) return err(401, 'app-token-invalid', 'App token is invalid')
      if (!/^\d{9,12}$/.test(ts) || Math.abs(s.now() / 1000 - Number(ts)) > 60) return err(401, 'timestamp-invalid', 'Request timestamp is not within one minute of the server time')
      const uri = req.path + (req.query.size > 0 ? `?${req.query.toString()}` : '')
      const want = createHmac('sha256', s.secretKey).update(`${ts}${req.method}${uri}`).update(req.body).digest('hex')
      const a = Buffer.from(sig), b = Buffer.from(want)
      if (a.length !== b.length || !timingSafeEqual(a, b)) return err(401, 'app-token-signature mismatch', 'Request signature mismatch')
      const by = /^\/resources\/applicants\/-\/byExternalUserId\/([A-Za-z0-9_.:-]{1,128})$/.exec(req.path)
      if (req.method === 'GET' && by) { const x = s.applicants.find((p) => p.externalUserId === by[1]); return json(200, x ? { exists: true, applicant: { id: x.id, externalUserId: x.externalUserId } } : { exists: false }) }
      if (req.method === 'POST' && req.path === '/resources/applicants') {
        if (!req.query.get('levelName')) return err(400, 'level-missing', 'levelName is required')
        let j: { externalUserId?: unknown; fixedInfo?: { firstName?: unknown; lastName?: unknown } }
        try { j = JSON.parse(req.body.toString('utf8')) as typeof j } catch { return err(400, 'bad-json', 'Invalid JSON') }
        if (typeof j.externalUserId !== 'string' || typeof j.fixedInfo?.firstName !== 'string' || typeof j.fixedInfo?.lastName !== 'string') return err(400, 'bad-request', 'externalUserId and fixedInfo names are required')
        if (s.applicants.some((p) => p.externalUserId === j.externalUserId)) return err(409, 'duplicate', 'Applicant with this externalUserId already exists')
        const x: SimApplicant = { id: `65${(s.applicants.length + 1).toString(16).padStart(22, '0')}`, externalUserId: j.externalUserId, name: `${j.fixedInfo.firstName} ${j.fixedInfo.lastName}`, reviewStatus: 'init', hasCase: false, checks: 0, reviewedAt: null }
        s.applicants.push(x)
        return json(201, { id: x.id, externalUserId: x.externalUserId, review: { reviewStatus: 'init' } })
      }
      const m = /^\/resources\/(?:api\/)?applicants\/([0-9a-f]{24})\/(status\/pending|recheck\/aml|status|amlCase)$/.exec(req.path)
      if (m) {
        const x = s.applicants.find((p) => p.id === m[1])
        if (!x) return err(404, 'applicant-not-found', 'Applicant not found')
        if (req.method === 'POST' && (m[2] === 'status/pending' || m[2] === 'recheck/aml')) { if (!(s.keepStaleReview && x.reviewStatus === 'completed')) x.reviewStatus = 'pending'; x.checks++; return json(200, { ok: 1 }) }
        if (req.method === 'GET' && m[2] === 'status') { const v = verdict(x.name); return json(200, { reviewId: `rev-${x.id.slice(-4)}`, levelName: 'aml-level', reviewStatus: x.reviewStatus, ...(x.reviewStatus === 'completed' ? { reviewDate: new Date(x.reviewedAt ?? 0).toISOString().replace('T', ' ').replace('Z', ''), reviewResult: { reviewAnswer: v.answer === 'RED' ? 'RED' : 'GREEN' } } : {}) }) }
        if (req.method === 'GET' && m[2] === 'amlCase') {
          if (!x.hasCase || x.reviewStatus !== 'completed') return err(404, 'aml-case-not-found', 'AML case not found')
          const v = verdict(x.name)
          return json(200, { id: `case-${x.id.slice(-4)}`, targetEntityType: 'applicant', targetEntityId: x.id, review: { reviewAnswer: v.answer }, riskLabels: [], hits: v.hits.map((h) => ({ id: h.id, name: h.name, entityType: 'individual', review: { reviewAnswer: v.answer } })) })
        }
      }
      return err(404, 'not-found', 'Not found')
    },
  }
  return s
}
