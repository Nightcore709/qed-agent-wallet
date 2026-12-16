/**
 * The simulator of Setu's Account Aggregator gateway, the documented subset server/adapters/setu-aa uses (read 10 Dec 2026, the pages cited there):
 *   POST /v2/consents (consentDuration, vua, dataRange) -> { id, url, status PENDING }; GET /v2/consents/:id (accountsLinked once ACTIVE); POST /v2/consents/:id/revoke
 *   POST /v2/sessions { consentId, dataRange, format } -> { id, status PENDING }; GET /v2/sessions/:id -> a combined status and fips[].accounts[] with the account's summary and
 *   transactions inside the requested range (amounts and balances as TEXT, as documented)
 * Auth: Authorization: Bearer <HS256 JWT> with aud = the scheme id, iat within 120 seconds, a jti never seen before (a replay is refused); x-product-instance-id. Errors:
 * { errorMsg, errorCode, traceId } with 404 NotFound, 400 InvalidRequest, 401. The simulator offers what the adapter's flags say: no webhooks, no lookup, no idempotency.
 * Controls: `approve` (the person approves on Setu's screens), `reject`, `addAccount` (a mock FIP account with transactions), `readyAfter` (sessions stay PENDING for that many reads).
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Abilities } from '../../server/ports/common.ts'
import type { SimProvider, SimRequest, SimResponse } from '../host.ts'

export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: false, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: true, retentionMs: null,
  source: [
    { url: 'https://docs.setu.co/data/account-aggregator/api-integration/consent-flow', readOn: '2026-12-10' },
    { url: 'https://docs.setu.co/data/account-aggregator/api-integration/data-apis', readOn: '2026-12-10' },
    { url: 'https://docs.setu.co/data/account-aggregator/api-integration/notifications', readOn: '2026-12-10' },
    { url: 'https://docs.setu.co/dev-tools/bridge/v1/org-settings/api-keys/jwt-auth', readOn: '2026-12-10' },
  ],
}
export const SCHEME = '00000000-0000-4000-8000-000000000001', SECRET = 'simulated-jwt-secret-0001', INSTANCE = '00000000-0000-4000-8000-000000000002'
type Obj = Record<string, unknown>
export interface SimTx { amount: string; currentBalance: string; type: 'CREDIT' | 'DEBIT'; txnId: string; reference: string; narration: string; transactionTimestamp: string; valueDate: string }
export interface SimAcct { linkRefNumber: string; maskedAccNumber: string; fipId: string; currency: string; transactions: SimTx[] }
export interface SetuSim extends SimProvider {
  consents: Obj[]; accounts: SimAcct[]; sessions: Obj[]; now: () => number; readyAfter: number
  /** What Setu's Bridge product asks for on every consent (configured there, not in the request): the answer to a create says so. */
  consentTypes: string[]
  /** The fetch frequency and the data life of the Bridge product, as the answer to a create states them (null: not stated). */
  frequency: { value: number; unit: string } | null
  dataLife: { value: number; unit: string } | null
  approve(consentId: string): void; reject(consentId: string): void
}
const json = (status: number, o: unknown): SimResponse => ({ status, headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify(o) })
const err = (status: number, code: string, msg: string): SimResponse => json(status, { traceId: 'sim-trace', errorCode: code, errorMsg: msg })

export function simulator(o: { now?: () => number } = {}): SetuSim {
  let n = 0
  const jtis = new Set<string>()
  const uuid = (): string => { n++; return `${n.toString(16).padStart(8, '0')}-0000-4000-8000-${(0x5e7000000000 + n).toString(16).padStart(12, '0')}` }
  const s: SetuSim = {
    id: 'setu-aa', abilities, consents: [], accounts: [], sessions: [], now: o.now ?? Date.now, readyAfter: 0, consentTypes: ['TRANSACTIONS', 'PROFILE', 'SUMMARY'], frequency: { value: 3, unit: 'MONTH' }, dataLife: { value: 1, unit: 'MONTH' },
    reset() { s.consents.length = 0; s.accounts.length = 0; s.sessions.length = 0; jtis.clear(); n = 0; s.readyAfter = 0; s.consentTypes = ['TRANSACTIONS', 'PROFILE', 'SUMMARY']; s.frequency = { value: 3, unit: 'MONTH' }; s.dataLife = { value: 1, unit: 'MONTH' } },
    approve(id) { const c = s.consents.find((x) => x.id === id); if (c) { c.status = 'ACTIVE'; c.accountsLinked = s.accounts.map((a) => ({ maskedAccNumber: a.maskedAccNumber, accType: 'SAVINGS', fipId: a.fipId, fiType: 'DEPOSIT', linkRefNumber: a.linkRefNumber })) } },
    reject(id) { const c = s.consents.find((x) => x.id === id); if (c) c.status = 'REJECTED' },
    handle(req: SimRequest): SimResponse {
      // the bearer: HS256 JWT, aud the scheme id, iat fresh, jti new
      const m = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(String(req.headers.authorization ?? ''))
      if (!m || req.headers['x-product-instance-id'] !== INSTANCE) return err(401, 'Unauthorized', 'Invalid credentials.')
      const want = createHmac('sha256', SECRET).update(`${m[1]}.${m[2]}`).digest()
      const got = Buffer.from(m[3]!, 'base64url')
      if (got.length !== want.length || !timingSafeEqual(got, want)) return err(401, 'Unauthorized', 'Invalid signature.')
      try { if ((JSON.parse(Buffer.from(m[1]!, 'base64url').toString('utf8')) as { alg?: unknown }).alg !== 'HS256') return err(401, 'Unauthorized', 'The algorithm is HS256.') } catch { return err(401, 'Unauthorized', 'Invalid token.') }
      let claims: { aud?: unknown; iat?: unknown; jti?: unknown }
      try { claims = JSON.parse(Buffer.from(m[2]!, 'base64url').toString('utf8')) as typeof claims } catch { return err(401, 'Unauthorized', 'Invalid token.') }
      if (claims.aud !== SCHEME || typeof claims.iat !== 'number' || typeof claims.jti !== 'string') return err(401, 'Unauthorized', 'Invalid claims.')
      if (Math.abs(s.now() / 1000 - claims.iat) > 120) return err(401, 'Unauthorized', 'The request is stale.')
      if (jtis.has(claims.jti)) return err(401, 'Unauthorized', 'The request id was used before.')
      jtis.add(claims.jti)
      let b: Obj = {}
      if (req.method === 'POST' && req.body.length) { try { b = JSON.parse(req.body.toString('utf8')) as Obj } catch { return err(400, 'InvalidRequest', 'Invalid request body') } }
      const iso = (t: number): string => new Date(t).toISOString()
      if (req.method === 'POST' && req.path === '/v2/consents') {
        const dr = b.dataRange as { from?: unknown; to?: unknown } | undefined, d = b.consentDuration as { unit?: unknown; value?: unknown } | undefined
        if (typeof b.vua !== 'string' || !/^\d{10}(@\w+)?$/.test(b.vua) || !dr || !Number.isFinite(Date.parse(String(dr.from))) || !Number.isFinite(Date.parse(String(dr.to))) || !d || d.unit !== 'MONTH' || !/^\d+$/.test(String(d.value))) return err(400, 'InvalidRequest', 'Invalid request body')
        const id = uuid()
        const c: Obj = { id, url: `https://fiu-sandbox.setu.co/v2/consents/webview/${id}`, status: 'PENDING', context: [], detail: { vua: b.vua, consentTypes: s.consentTypes, ...(s.frequency ? { frequency: s.frequency } : {}), ...(s.dataLife ? { dataLife: s.dataLife } : {}), consentStart: iso(s.now()), consentExpiry: iso(s.now() + Number(d.value) * 30 * 86_400_000), dataRange: dr }, accountsLinked: [], tags: ['qed'], traceId: 'sim-trace' }
        s.consents.push(c); return json(200, c)
      }
      const one = /^\/v2\/consents\/([0-9a-f-]{36})(\/revoke)?$/.exec(req.path)
      if (one) {
        const c = s.consents.find((x) => x.id === one[1]); if (!c) return err(404, 'NotFound', 'Consent not found')
        if (req.method === 'GET' && !one[2]) return json(200, c)
        if (req.method === 'POST' && one[2]) {
          if (c.status !== 'ACTIVE') return err(400, 'InvalidRequest', `Consent '${c.id}' is not ready`)
          if (Date.parse(String((c.detail as Obj).consentExpiry)) < s.now()) return err(400, 'InvalidRequest', `Consent '${c.id}' has expired`)
          c.status = 'REVOKED'; return json(200, { status: 'REVOKED', traceId: 'sim-trace' })
        }
      }
      if (req.method === 'POST' && req.path === '/v2/sessions') {
        const c = s.consents.find((x) => x.id === b.consentId); if (!c) return err(404, 'NotFound', 'Consent not found')
        const dr = b.dataRange as { from?: unknown; to?: unknown } | undefined
        if (c.status !== 'ACTIVE' || b.format !== 'json' || !dr || !Number.isFinite(Date.parse(String(dr.from))) || !Number.isFinite(Date.parse(String(dr.to)))) return err(400, 'InvalidRequest', 'Invalid request body')
        const cr = (c.detail as { dataRange: { from: string; to: string } }).dataRange
        if (Date.parse(String(dr.from)) < Date.parse(cr.from) || Date.parse(String(dr.to)) > Date.parse(cr.to)) return err(400, 'InvalidRequest', 'The data range is outside the consent\'s.')
        const ses: Obj = { id: uuid(), format: 'json', fips: null, dataRange: dr, status: 'PENDING', consentId: c.id, traceId: 'sim-trace', reads: 0 }
        s.sessions.push(ses); const { reads: _r, ...pub } = ses; return json(200, pub)
      }
      const sg = /^\/v2\/sessions\/([0-9a-f-]{36})$/.exec(req.path)
      if (req.method === 'GET' && sg) {
        const ses = s.sessions.find((x) => x.id === sg[1]); if (!ses) return err(404, 'NotFound', 'Session not found')
        ses.reads = (ses.reads as number) + 1
        if ((ses.reads as number) <= s.readyAfter) return json(200, { id: ses.id, status: 'PENDING', consentId: ses.consentId, fips: null, format: 'json', dataRange: ses.dataRange })
        const dr = ses.dataRange as { from: string; to: string }, from = Date.parse(dr.from), to = Date.parse(dr.to)
        const byFip = new Map<string, Obj[]>()
        for (const a of s.accounts) {
          const txs = a.transactions.filter((t) => { const at = Date.parse(t.transactionTimestamp); return at >= from && at <= to })
          const last = a.transactions.filter((t) => Date.parse(t.transactionTimestamp) <= to).at(-1)
          const acct: Obj = { linkRefNumber: a.linkRefNumber, maskedAccNumber: a.maskedAccNumber, status: 'DELIVERED', data: { account: { linkedAccRef: a.linkRefNumber, maskedAccNumber: a.maskedAccNumber, type: 'deposit', version: '1.1', summary: { currentBalance: last?.currentBalance ?? '0.00', currency: a.currency, balanceDateTime: last?.transactionTimestamp ?? iso(s.now()), status: 'ACTIVE', type: 'SAVINGS' }, transactions: { startDate: dr.from.slice(0, 10), endDate: dr.to.slice(0, 10), transaction: txs } } } }
          byFip.set(a.fipId, [...(byFip.get(a.fipId) ?? []), acct])
        }
        return json(200, { status: 'COMPLETED', format: 'json', fips: [...byFip].map(([fipID, accounts]) => ({ fipID, accounts })), id: ses.id, dataRange: dr, consentId: ses.consentId })
      }
      return err(404, 'NotFound', 'Not found')
    },
  }
  return s
}
