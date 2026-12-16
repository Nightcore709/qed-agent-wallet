/**
 * Persona behind the Identity port: the document-and-liveness provider for every market outside India (R17, ADR-3 section 2).
 *
 * Chosen because the launch-requirements study (docs/research/qed-fin-infra-compliance/20261210-r17-launch-requirements-us-uk-eu.md, KYC row) names it
 * with a self-serve sandbox key, and because its API publishes an idempotency key with a stated window, a lookup by reference, and a signed webhook.
 *
 * Read 10 Dec 2026 (Persona's own pages; its robots policy bars only /dashboard, /inquiry and /verify, none of which is touched):
 *   Create:  https://docs.withpersona.com/api-reference/inquiries/create-an-inquiry   (POST https://api.withpersona.com/api/v1/inquiries; Bearer key;
 *            headers Idempotency-Key, Persona-Version and Key-Inflection; body data.attributes with exactly one template id, redirect-uri, reference-id;
 *            meta.auto-create-one-time-link returns meta.one-time-link; 201; errors 400, 401, 403, 404, 422, 429)
 *   Read:    https://docs.withpersona.com/api-reference/inquiries/retrieve-an-inquiry   and   .../list-all-inquiries (filter[reference-id], filter[status])
 *   Status:  created, pending, completed, expired, failed, needs_review, approved, declined ("do not assume a static enumeration")
 *   Idempotency: https://docs.withpersona.com/idempotence  (the first status and body are kept for a key, errors included; keys at least 24 hours old
 *            are pruned; another body under the same key is an error; "always set a reference-id on objects you create ... to find the object later")
 *   Keys:    https://docs.withpersona.com/api-keys  (sandbox and production serve the SAME host; keys are `persona_sandbox_...` and `persona_production_...`)
 *   Webhooks: see ./hook.ts
 *
 * REGISTER: Persona's test and live share ONE host, so the proof of environment is the documented key prefix alone (docs.withpersona.com/api-keys, read 10 Dec 2026: "Sandbox
 * API keys (`persona_sandbox_...`) cannot be used against the Production environment, and Production keys (`persona_production_...`)"); there is no second proof (ADR-1 A2).
 *
 * QED sets `reference-id` to its own idempotency key on every inquiry, so a possible start is found by asking (never started twice). Persona has one host
 * for test and live: a `sandbox` installation is protected by the key's documented prefix (`proveCredential`), and the register says so (ADR-1 A2).
 *
 * What a check keeps: the attributes read back are the fields the owner's template collected (`name-first`, `name-last`, `birthdate`, `address-street-1`,
 * `address-city`, `address-subdivision`, `address-postal-code`, `address-country-code`, ...). Which fields a template has is the owner's configuration:
 * NOT VERIFIED against a real template. No photograph, no document number and no selfie is ever read here.
 */
import { CallFailure, type Abilities } from '../../ports/common.ts'
import type { CheckResult, CheckSession, IdentityPort, IdentityTier, VerifiedAttribute } from '../../ports/identity.ts'
import { mapProviderState } from '../../ports/states.ts'
import { isRecord, jsonCall, str } from '../json-call.ts'
import type { AdapterContext, AdapterInstance, AdapterModule, LookupResult } from '../types.ts'

export const PERSONA_HOST = 'https://api.withpersona.com'
export const PERSONA_VERSION = '2026-09-29'
export const PERSONA_KEY_WINDOW_MS = 24 * 3_600_000

export const abilities: Abilities = {
  lookupByReference: true, idempotency: { supported: true, windowMs: PERSONA_KEY_WINDOW_MS }, refunds: false, partFills: false, webhooks: true, statements: false, retentionMs: null,
  source: [
    { url: 'https://docs.withpersona.com/api-reference/inquiries/create-an-inquiry', readOn: '2026-12-10' },
    { url: 'https://docs.withpersona.com/idempotence', readOn: '2026-12-10' },
    { url: 'https://docs.withpersona.com/api-reference/inquiries/list-all-inquiries', readOn: '2026-12-10' },
    { url: 'https://docs.withpersona.com/api-keys', readOn: '2026-12-10' },
    { url: 'https://docs.withpersona.com/2026-09-29/webhooks-best-practices', readOn: '2026-12-10' },
  ],
}

/** Persona's documented key prefixes. Anything else proves nothing. */
export function proveCredential(secret: string): 'test' | 'live' | 'unknown' {
  if (/^persona_sandbox_[A-Za-z0-9_-]{8,}$/.test(secret)) return 'test'
  if (/^persona_production_[A-Za-z0-9_-]{8,}$/.test(secret)) return 'live'
  return 'unknown'
}

/** Persona's inquiry status as a state of QED's identity-check machine; a status not in this table is `unknown`. */
export const STATE_TABLE: Readonly<Record<string, string>> = {
  created: 'created', pending: 'in-progress', completed: 'in-progress', needs_review: 'needs-review', approved: 'verified', declined: 'rejected', failed: 'rejected', expired: 'expired',
}
const TEMPLATE = /^(itmpl_|tmpl_|itmplv_)[A-Za-z0-9]{8,40}$/
const TIER_SETTING: Readonly<Record<IdentityTier, string>> = { basic: 'templateBasic', document: 'templateDocument', 'document-and-liveness': 'templateDocumentAndLiveness' }

const asState = (s: string): CheckResult['state'] => mapProviderState('identity-check', STATE_TABLE, s).state as CheckResult['state']
const inquiryOf = (body: unknown): { id: string; status: string; fields: Record<string, unknown>; templateId: string | null } => {
  const d = isRecord(body) ? body.data : null
  const a = isRecord(d) && isRecord(d.attributes) ? d.attributes : null
  const id = isRecord(d) ? str(d.id) : null, status = a ? str(a.status) : null
  if (!id || !status) throw new CallFailure('in-doubt', 'Persona\'s answer did not hold an inquiry with an id and a status.')
  const rel = isRecord(d) && isRecord(d.relationships) && isRecord(d.relationships['inquiry-template']) && isRecord(d.relationships['inquiry-template'].data) ? d.relationships['inquiry-template'].data : null
  return { id, status, fields: a && isRecord(a.fields) ? a.fields : {}, templateId: rel ? str(rel.id) : null }
}
const fieldText = (f: Record<string, unknown>, name: string): string | null => {
  const v = f[name]
  const t = isRecord(v) ? v.value : v
  return typeof t === 'string' && t.trim().length > 0 && t.length <= 200 ? t.trim() : null
}

export function createPersona(ctx: AdapterContext): AdapterInstance {
  // the simulator flavour holds no real key: it is handed the simulator's own sandbox-shaped one; a real address never is
  const secret = ctx.secret ?? (ctx.baseUrl !== PERSONA_HOST ? 'persona_sandbox_qed-simulator' : null)
  if (secret === null) throw new CallFailure('refused', 'Persona needs its API key.')
  const headers = { Authorization: `Bearer ${secret}`, 'Persona-Version': PERSONA_VERSION, 'Key-Inflection': 'kebab' }
  const api = `${ctx.baseUrl}/api/v1`

  async function startCheck(req: Parameters<IdentityPort['startCheck']>[0]): Promise<CheckSession> {
    const template = ctx.settings[TIER_SETTING[req.tier]]
    if (!template || !TEMPLATE.test(template)) throw new CallFailure('refused', `No Persona template is configured for the "${req.tier}" tier: nothing was sent.`)
    let back: URL
    try { back = new URL(req.returnUrl) } catch { throw new CallFailure('refused', 'The return address is not an address.') }
    if (back.protocol !== 'https:' && !(back.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(back.hostname))) throw new CallFailure('refused', 'The return address must be https.')
    const r = await jsonCall(ctx.transport, 'Persona', `${api}/inquiries`, {
      method: 'POST', headers: { ...headers, 'Idempotency-Key': req.idempotencyKey },
      body: { data: { attributes: { 'inquiry-template-id': template, 'redirect-uri': back.toString(), 'reference-id': req.idempotencyKey } }, meta: { 'auto-create-account': true, 'auto-create-account-reference-id': req.personRef, 'auto-create-one-time-link': true } },
    }, [201], { refused: [400, 401, 403, 404, 422] })
    const q = inquiryOf(r.body)
    const link = isRecord(r.body) && isRecord(r.body.meta) ? str(r.body.meta['one-time-link']) : null
    return { checkId: q.id, redirectUrl: link }
  }

  async function getCheck(checkId: string): Promise<CheckResult> {
    if (!/^inq_[A-Za-z0-9]{4,60}$/.test(checkId)) throw new CallFailure('refused', 'That is not a Persona inquiry id.')
    const r = await jsonCall(ctx.transport, 'Persona', `${api}/inquiries/${checkId}`, { method: 'GET', headers }, [200], { refused: [400, 401, 403, 404] })
    const q = inquiryOf(r.body)
    return { checkId: q.id, state: asState(q.status), tier: tierOf(ctx, q.templateId) }
  }

  async function attributes(checkId: string): Promise<readonly VerifiedAttribute[]> {
    if (!/^inq_[A-Za-z0-9]{4,60}$/.test(checkId)) throw new CallFailure('refused', 'That is not a Persona inquiry id.')
    const r = await jsonCall(ctx.transport, 'Persona', `${api}/inquiries/${checkId}`, { method: 'GET', headers }, [200], { refused: [400, 401, 403, 404] })
    const q = inquiryOf(r.body)
    if (STATE_TABLE[q.status] !== 'verified') return [] // nothing is read from a check that did not verify
    const f = q.fields, at = ctx.now(), out: VerifiedAttribute[] = []
    const first = fieldText(f, 'name-first'), last = fieldText(f, 'name-last'), dob = fieldText(f, 'birthdate')
    if (first && last) out.push({ name: 'legal-name', value: `${first} ${last}`, verifiedAt: at })
    if (dob && /^\d{4}-\d{2}-\d{2}$/.test(dob)) out.push({ name: 'date-of-birth', value: dob, verifiedAt: at })
    const addr = ['address-street-1', 'address-street-2', 'address-city', 'address-subdivision', 'address-postal-code', 'address-country-code'].map((k) => fieldText(f, k)).filter((x): x is string => x !== null)
    if (addr.length >= 3) out.push({ name: 'address', value: addr.join(', '), verifiedAt: at })
    return out
  }

  async function verifyTaxId(): Promise<never> { throw new CallFailure('refused', 'Persona\'s identity checks do not verify a tax number: that is the India provider\'s check.') }

  async function find(reference: string): Promise<LookupResult | null> {
    const r = await jsonCall(ctx.transport, 'Persona', `${api}/inquiries?filter%5Breference-id%5D=${encodeURIComponent(reference)}`, { method: 'GET', headers }, [200], { refused: [400, 401, 403] })
    const rows = isRecord(r.body) && Array.isArray(r.body.data) ? r.body.data : null
    if (rows === null) throw new CallFailure('in-doubt', 'Persona\'s answer to the lookup was not a list.')
    if (rows.length === 0) return null
    const q = inquiryOf({ data: rows[0] })
    return { providerRef: q.id, outcome: { checkId: q.id, redirectUrl: null } }
  }

  const port: IdentityPort = { startCheck, getCheck, attributes, verifyTaxId }
  return { ports: { identity: port }, async lookup(portId, operation, key, _request) { return portId === 'identity' && operation === 'startCheck' ? find(key) : null } }
}

/** The tier of a check is recovered from the template it ran: the one configured for a tier. A template QED does not know is the lowest tier: never guessed upward. */
function tierOf(ctx: AdapterContext, templateId: string | null): IdentityTier {
  for (const t of ['document-and-liveness', 'document', 'basic'] as const) if (templateId !== null && ctx.settings[TIER_SETTING[t]] === templateId) return t
  return 'basic'
}

export const adapter: AdapterModule = {
  id: 'persona', name: 'Persona (document and liveness identity checks)', ports: ['identity'], abilities, proveCredential,
  flavours: {
    simulator: { path: '/persona' },
    'test-environment': { baseUrl: PERSONA_HOST, hosts: ['api.withpersona.com'], credential: 'required' },
    live: { baseUrl: PERSONA_HOST, hosts: ['api.withpersona.com'], credential: 'required' },
  },
  create: createPersona,
}
