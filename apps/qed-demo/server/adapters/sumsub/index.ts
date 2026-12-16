/**
 * Sumsub behind the Screening port: the one VENDOR adapter beside the local engine (R17, ADR-3 section 2). AML screening of sanctions, politically exposed
 * persons and adverse media is a service no local list replaces (PEP data is not a free public file).
 *
 * Chosen because the study (US-UK-EU file, KYC and AML screening row) lists it with a sandbox toggle, mock AML hits and no billing; ComplyAdvantage was
 * listed "NOT VERIFIED" and its pages were not read.
 *
 * Read 10 Dec 2026 (https://docs.sumsub.com; its robots policy bars only login, edit and api-next paths):
 *   https://docs.sumsub.com/reference/authentication (X-App-Token, X-App-Access-Ts in seconds within one minute, X-App-Access-Sig: lower-case hex HMAC-SHA256
 *     keyed by the secret key over ts + METHOD + request URI with query + the body as sent; https only)
 *   https://docs.sumsub.com/reference/create-applicant (POST /resources/applicants?levelName=..., externalUserId, fixedInfo)
 *   https://docs.sumsub.com/reference/check-applicant-existence-by-externaluserid (GET /resources/applicants/-/byExternalUserId/{id}: { exists })
 *   https://docs.sumsub.com/reference/request-applicant-check (POST /resources/applicants/{id}/status/pending)
 *   https://docs.sumsub.com/reference/run-aml-check (POST /resources/applicants/{id}/recheck/aml; "approved applicants only"; 100 a minute; an extra fee)
 *   https://docs.sumsub.com/reference/get-applicant-review-status (GET /resources/applicants/{id}/status) and
 *   https://docs.sumsub.com/reference/get-aml-case-data (GET /resources/api/applicants/{id}/amlCase: review.reviewAnswer RED, YELLOW or GREEN, and hits)
 *   https://docs.sumsub.com/docs/test-aml-screening (the sandbox test names the simulator reproduces)
 *   https://docs.sumsub.com/reference/about-sumsub-api: sandbox and production are BOTH at api.sumsub.com, and a token works in the mode it was made in.
 *
 * Consequences, stated plainly: the lead asked whether sandbox tokens carry a documented prefix (`sbx:` is said to be one). It is NOT documented on any page read on 10 Dec 2026
 * (docs.sumsub.com app-tokens, reference/authentication, reference/about-sumsub-api, docs/sandbox-mode, docs/go-live, reference/get-started-with-api): REFUTED as a documented
 * format. So `proveCredential` proves nothing, there is NO test-environment flavour and NO live flavour (closed in `live`, per the lead's rule): only the simulator runs.
 * Register: test and live would share one host (api.sumsub.com, ADR-1 A2) and nothing proves which a token is. It documents no idempotency and no lookup by QED's reference (only by `externalUserId`, which QED sets to the SUBJECT, so a possible start is
 * not found by the key); a screening is asynchronous, so `screen` answers `pending` until the review completes and `getResult` is asked again. The checks
 * it reads: the AML case's review answer (RED is a match, YELLOW a possible match, GREEN clear with its hits shown as evidence). The country sent is
 * the caller's text (Sumsub's expected code form NOT VERIFIED). A Sumsub level with the AML check must exist (the owner's configuration; its name is the
 * setting `level`).
 */
import { createHmac } from 'node:crypto'
import { CallFailure, type Abilities } from '../../ports/common.ts'
import type { ScreenHit, ScreenResult, ScreeningPort } from '../../ports/screening.ts'
import { isRecord, jsonCall, str } from '../json-call.ts'
import type { AdapterContext, AdapterInstance, AdapterModule } from '../types.ts'

export const SUMSUB_HOST = 'https://api.sumsub.com'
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
/** No documented key format: nothing is proved. */
export const proveCredential = (_secret: string): 'test' | 'live' | 'unknown' => 'unknown'
const SIM_SECRET = 'sim-app-token-0001:sim-secret-key-0001'
const SECRET = /^([A-Za-z0-9._:-]{8,120}):([A-Za-z0-9._-]{8,120})$/

export function createSumsub(ctx: AdapterContext): AdapterInstance {
  const secret = ctx.secret ?? (ctx.baseUrl !== SUMSUB_HOST ? SIM_SECRET : null)
  const m = secret === null ? null : SECRET.exec(secret)
  if (!m) throw new CallFailure('refused', 'Sumsub needs its credential as "<app token>:<secret key>".')
  const [token, key] = [m[1]!, m[2]!]
  const level = ctx.settings.level ?? 'aml-level'
  // what the configured level actually screens (the owner's configuration): a list asked for that it does not cover is refused, never answered clear
  const covers = new Set((ctx.settings.levelCovers ?? 'sanctions').split(',').map((x) => x.trim()).filter(Boolean))

  /** A signed call: the signature covers the URI as the PROVIDER sees it (no simulator path prefix), exactly as sent, so the query is built once. */
  async function call(method: 'GET' | 'POST', uri: string, body: unknown, o: { pass?: readonly number[] } = {}) {
    const ts = String(Math.floor(ctx.now() / 1000))
    const raw = body === undefined ? '' : JSON.stringify(body)
    const sig = createHmac('sha256', key).update(`${ts}${method}${uri}${raw}`).digest('hex')
    return jsonCall(ctx.transport, 'Sumsub', `${ctx.baseUrl}${uri}`, { method, headers: { 'X-App-Token': token, 'X-App-Access-Ts': ts, 'X-App-Access-Sig': sig }, ...(body !== undefined ? { rawBody: raw } : {}) }, [200, 201], { refused: [400, 401, 403, 404, 422], ...o })
  }

  async function findApplicant(external: string): Promise<string | null> {
    const r = await call('GET', `/resources/applicants/-/byExternalUserId/${encodeURIComponent(external)}`, undefined)
    const b = isRecord(r.body) ? r.body : {}
    if (b.exists === false) return null
    const a = isRecord(b.applicant) ? str(b.applicant.id) : null
    if (b.exists !== true || !a) throw new CallFailure('in-doubt', 'Sumsub\'s answer to the existence check was neither found nor not found.')
    return a
  }

  /** `since`: a re-check was requested at this time, so only a review COMPLETED after it counts (the status may still show the previous review). */
  const stamp = (v: unknown): number => { const t = typeof v === 'string' ? Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(v) ? v.replace(' ', 'T') : `${v.replace(' ', 'T')}Z`) : NaN; return Number.isFinite(t) ? t : 0 }
  async function result(id: string, since?: number): Promise<ScreenResult> {
    if (!/^[0-9a-f]{24}$/.test(id)) throw new CallFailure('refused', 'That is not a Sumsub applicant id.')
    const at = ctx.now()
    const st = await call('GET', `/resources/applicants/${id}/status`, undefined)
    const b = isRecord(st.body) ? st.body : {}
    if (b.reviewStatus !== 'completed' || (since !== undefined && stamp(b.reviewDate) <= since)) return { screeningId: id, outcome: 'pending', listsVersion: 'sumsub', screenedAt: at }
    let c: { status: number; body: unknown }
    try { c = await call('GET', `/resources/api/applicants/${id}/amlCase`, undefined) } catch (e) { if (e instanceof CallFailure && e.detail.status === 404) return { screeningId: id, outcome: 'pending', listsVersion: 'sumsub', screenedAt: at }; throw e }
    const cb = isRecord(c.body) ? c.body : {}
    const answer = isRecord(cb.review) ? str(cb.review.reviewAnswer) : null
    const outcome = answer === 'RED' ? 'match' : answer === 'YELLOW' ? 'possible-match' : answer === 'GREEN' ? 'clear' : null
    if (outcome === null) throw new CallFailure('in-doubt', 'Sumsub\'s AML case held no review answer QED knows.')
    const hits: ScreenHit[] = (Array.isArray(cb.hits) ? cb.hits : []).filter(isRecord).slice(0, 20).map((h) => ({ listId: 'sumsub', entryRef: str(h.id) ?? 'hit', matchedName: str(h.name) ?? '', basis: answer === 'GREEN' ? 'resolved-clear' : 'vendor-hit' }))
    return { screeningId: id, outcome, listsVersion: `sumsub:${str(cb.id) ?? 'case'}`, screenedAt: at, hits }
  }

  const port: ScreeningPort = {
    async screen(req) {
      if (req.lists.length === 0) throw new CallFailure('refused', 'Nothing was asked to be screened.')
      if (req.lists.some((l) => !['sanctions', 'pep', 'adverse-media'].includes(l))) throw new CallFailure('refused', 'Sumsub screens sanctions, politically exposed persons and adverse media.')
      const missing = req.lists.filter((l) => !covers.has(l))
      if (missing.length > 0) throw new CallFailure('refused', `The configured Sumsub level does not cover ${missing.join(' and ')}: nothing was sent (the owner names what the level covers in the setting levelCovers).`)
      // QED's stable reference for the person is the party's own account reference (the resolved party carries no other)
      const ref = req.subject.accountRef
      if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(ref)) throw new CallFailure('refused', 'The person has no reference Sumsub can hold (letters, digits and _ . : -): nothing was sent.')
      const words = req.subject.name.trim().split(/\s+/)
      if (words.length < 2 || req.subject.name.length > 200) throw new CallFailure('refused', 'A name to screen is a first name and a last name: nothing was sent.')
      if (req.subject.dateOfBirth !== null && !/^\d{4}-\d{2}-\d{2}$/.test(req.subject.dateOfBirth)) throw new CallFailure('refused', 'A birth date is YYYY-MM-DD: nothing was sent.')
      let id = await findApplicant(ref)
      if (id === null) {
        const fixedInfo: Record<string, string> = { firstName: words.slice(0, -1).join(' '), lastName: words[words.length - 1]! }
        if (req.subject.dateOfBirth) fixedInfo.dob = req.subject.dateOfBirth
        if (req.subject.country) fixedInfo.country = req.subject.country
        try {
          const r = await call('POST', `/resources/applicants?${new URLSearchParams({ levelName: level }).toString()}`, { externalUserId: ref, fixedInfo })
          id = isRecord(r.body) ? str(r.body.id) : null
          if (!id) throw new CallFailure('in-doubt', 'Sumsub created an applicant and did not say its id.')
        } catch (e) {
          // a create whose answer was lost is settled by asking, never by creating again
          if (!(e instanceof CallFailure) || e.kind !== 'in-doubt') throw e
          id = await findApplicant(ref)
          if (id === null) throw e
        }
        try { await call('POST', `/resources/applicants/${id}/status/pending`, undefined) } catch (e) {
          if (!(e instanceof CallFailure) || e.kind !== 'in-doubt') throw e
          const st = await call('GET', `/resources/applicants/${id}/status`, undefined)
          if (!isRecord(st.body) || st.body.reviewStatus === 'init') await call('POST', `/resources/applicants/${id}/status/pending`, undefined) // still not requested: ask once more
        }
        return result(id)
      }
      const since = ctx.now()
      await call('POST', `/resources/applicants/${id}/recheck/aml`, undefined)
      return result(id, since)
    },
    async watch(req) {
      const id = await findApplicant(req.subjectRef)
      if (id === null) throw new CallFailure('refused', 'There is no screened applicant for that subject to keep watching: screen first.')
      await call('POST', `/resources/applicants/${id}/recheck/aml`, undefined)
      return { watchId: id }
    },
    getResult: (screeningId) => result(screeningId),
  }
  return { ports: { screening: port } }
}

export const adapter: AdapterModule = {
  id: 'sumsub', name: 'Sumsub (AML screening)', ports: ['screening'], abilities, proveCredential,
  flavours: { simulator: { path: '/sumsub' }, 'test-environment': null, live: null },
  create: createSumsub,
}
