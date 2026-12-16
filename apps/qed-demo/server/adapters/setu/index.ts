/**
 * Setu behind the Identity port: India's DigiLocker and PAN checks through one aggregator (R17, ADR-3 section 2).
 *
 * Chosen because the India launch-requirements study (docs/research/qed-fin-infra-compliance/20261210-r17-launch-requirements-india.md, KYC row) lists
 * Setu for PAN, Aadhaar and DigiLocker and its pages are public, with a stated sandbox host and sample values. Whether Setu's contract needs a licence or
 * a partner bank is the owner's (the study's IN-001: who performs KYC is the regulated partner's duty): needs legal review.
 *
 * Read 10 Dec 2026 (https://docs.setu.co; its robots policy allows the documentation pages and bars only /api paths of the documentation site itself):
 *   DigiLocker: https://docs.setu.co/data/digilocker/quickstart   (sandbox https://dg-sandbox.setu.co, production https://dg.setu.co; headers x-client-id,
 *     x-client-secret, x-product-instance-id; POST /api/digilocker/ with redirectUrl; GET /api/digilocker/:id/status (unauthenticated, authenticated, revoked);
 *     GET /api/digilocker/:id/aadhaar; GET /api/digilocker/:id/revoke; errors request_not_found, user_not_authenticated, aadhaar_not_linked, token_revoked)
 *   PAN: https://docs.setu.co/data/pan/quickstart   (POST /api/verify/pan with pan, consent Y and a reason of 20 characters or more; sandbox values
 *     ABCDE1234A valid, ABCDE1234B invalid, anything else 404)
 *   Error codes: https://docs.setu.co/data/digilocker/error-codes
 *
 * What it offers and what it does not (a flag it cannot cite is false): no idempotency key and no lookup by QED's reference are documented, and no webhook
 * for these calls, so a status is read by asking. Only the `document` tier is offered (DigiLocker); `basic` and `document-and-liveness` are refused: Setu's
 * video-KYC and liveness pages were not read. The bank-account check (a penny drop moves a rupee) is NOT here: it is a payment and belongs with the
 * Pay-in and pay-out lane.
 *
 * Data: the Aadhaar NUMBER is never read (only the masked form exists in the answer and it is dropped), nor the photograph or the XML file. The name, the
 * date of birth and the address are kept as verified attributes only when DigiLocker's own signature check passed (`verified.signature`). After the read
 * the request is revoked at Setu, so the consent does not outlive its use.
 *
 * Credential: Setu documents three values and no key format. QED's owner places them as ONE secret `<sandbox|live>:<client id>:<client secret>:<product
 * instance id>`. The prefix is QED's own label (NOT a Setu format): it chooses the host, so a live credential is never sent to the sandbox and the reverse.
 * REGISTER (the lead's decision O-21): Setu has NO documented key format; its sandbox flavour is proved by its fixed sandbox host alone (ADR-1 A1's second proof). The label is a
 * cross-check and never a proof: `createSetu` refuses a label that disagrees with the constant host of its flavour.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { withFileLock } from '../../durable-file.ts'
import { CallFailure, type Abilities } from '../../ports/common.ts'
import { log } from '../../log.ts'
import type { CheckResult, CheckSession, IdentityPort, TaxCheckReason, TaxIdResult, VerifiedAttribute } from '../../ports/identity.ts'
import { mapProviderState } from '../../ports/states.ts'
import { isRecord, jsonCall, str } from '../json-call.ts'
import type { AdapterContext, AdapterInstance, AdapterModule } from '../types.ts'

export const SETU_SANDBOX_HOST = 'https://dg-sandbox.setu.co'
export const SETU_LIVE_HOST = 'https://dg.setu.co'

export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: false, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: false, retentionMs: null,
  source: [
    { url: 'https://docs.setu.co/data/digilocker/quickstart', readOn: '2026-12-10' },
    { url: 'https://docs.setu.co/data/pan/quickstart', readOn: '2026-12-10' },
  ],
}

const SECRET = /^(sandbox|live):([A-Za-z0-9._-]{4,80}):([A-Za-z0-9._-]{4,120}):([A-Za-z0-9._-]{4,80})$/
export function proveCredential(secret: string): 'test' | 'live' | 'unknown' {
  const m = SECRET.exec(secret)
  return m ? (m[1] === 'sandbox' ? 'test' : 'live') : 'unknown'
}
const SIM_CREDENTIAL = 'sandbox:sim-client-0001:sim-secret-0001:sim-instance-0001'
const credentialOf = (secret: string | null, host: string): { 'x-client-id': string; 'x-client-secret': string; 'x-product-instance-id': string } => {
  const m = secret === null ? null : SECRET.exec(secret)
  // the label is QED's own cross-check, never a proof: a label that disagrees with the constant host of the flavour in use is refused (the host is the proof, ADR-1 A1's second)
  if (m && ((m[1] === 'sandbox' && host === SETU_LIVE_HOST) || (m[1] === 'live' && host === SETU_SANDBOX_HOST))) throw new CallFailure('refused', `The credential's label (${m[1]}) does not match the address it would be sent to: nothing was sent.`)
  if (!m) throw new CallFailure('refused', 'Setu needs its credential as "<sandbox|live>:<client id>:<client secret>:<product instance id>".')
  return { 'x-client-id': m[2]!, 'x-client-secret': m[3]!, 'x-product-instance-id': m[4]! }
}

/** Setu's DigiLocker request status, as a state of QED's identity-check machine. `authenticated` alone is not verified: the signed document must be read. */
export const STATE_TABLE: Readonly<Record<string, string>> = { unauthenticated: 'in-progress', authenticated: 'in-progress', revoked: 'expired' }
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/

/** A count of failed revokes: a non-personal signal (a number, never an id or a person) for the operator, beside the log line. */
export const revokeSignals = { failed: 0 }

/** Setu wants a reason of 20 characters or more: each listed reason has one fixed sentence. */
const TAX_REASON_TEXT: Readonly<Record<TaxCheckReason, string>> = { 'account-opening': 'To open the account the person asked for', 'periodic-review': 'A periodic review of the account holder', 'income-verification': 'To verify the income the person declared' }

export function createSetu(ctx: AdapterContext): AdapterInstance {
  const hosted = ctx.baseUrl === SETU_SANDBOX_HOST || ctx.baseUrl === SETU_LIVE_HOST
  const headers = credentialOf(ctx.secret ?? (hosted ? null : SIM_CREDENTIAL), ctx.baseUrl) // the simulator holds no real credential: it gets its own; a real host never does
  const dl = `${ctx.baseUrl}/api/digilocker`
  // The durable "to revoke" record: a request id is written BEFORE the Aadhaar read and removed once the revoke succeeded, so a crash between the read and the revoke leaves
  // a record that the next start revokes and clears. The record holds a request id and a time, nothing about the person. A hosted flavour must name the file.
  const ledger = ctx.settings.revokeLedger ?? null
  if (hosted && !ledger) throw new CallFailure('refused', 'Setu needs the setting revokeLedger (a file path) so that no consent can outlive a crash: nothing was sent.')
  const memory = new Set<string>()
  /** The ledger only ever grows: `{op:"pending",id,at}` when a request is opened, `{op:"revoked",id,at}` once it is revoked. What is still to revoke is every id with a pending line and no later revoked one. A line without `op` is a pending one (the older format). */
  const inFile = (): Set<string> => {
    const open = new Set<string>()
    if (ledger && existsSync(ledger)) {
      for (const line of readFileSync(ledger, 'utf8').split('\n')) {
        try {
          const j = JSON.parse(line) as { id?: unknown; op?: unknown }
          if (typeof j.id !== 'string' || !ID.test(j.id)) continue
          if (j.op === 'revoked') open.delete(j.id); else open.add(j.id)
        } catch { /* a torn last line: ignored */ }
      }
    }
    return open
  }
  const listed = (): string[] => [...new Set([...memory, ...inFile()])]
  /** Every change is ONE appended line under the lock (one writer across processes), mode 0600; no line is ever rewritten or removed. */
  const append = (op: 'pending' | 'revoked', id: string): void => { if (ledger) withFileLock(ledger, () => appendFileSync(ledger, `${JSON.stringify({ op, id, at: ctx.now() })}\n`, { mode: 0o600 })) }
  const record = (id: string): void => { memory.add(id); if (ledger && !inFile().has(id)) append('pending', id) }
  const forget = (id: string): void => { memory.delete(id); if (ledger && inFile().has(id)) append('revoked', id) }
  /** Revoke at Setu; a request Setu no longer holds (404) is as good as revoked. */
  async function revoke(id: string): Promise<boolean> {
    try { await jsonCall(ctx.transport, 'Setu', `${dl}/${id}/revoke`, { method: 'GET', headers }, [200], fail); return true } catch (e) {
      if (e instanceof CallFailure && e.detail.status === 404) return true // only Setu's 404 "request not found" means there is nothing left to revoke; a 401 may be anything, so it is kept and signalled
      return false
    }
  }
  /** Every call starts by revoking what an earlier read or a crash left: a failure is the signal, and the record stays for the next call. */
  let recovering: Promise<void> | null = null
  async function recover(): Promise<void> {
    if (recovering) return recovering
    recovering = (async () => {
      for (const id of listed()) { if (await revoke(id)) forget(id); else { revokeSignals.failed++; log('setu', 'warn', 'a DigiLocker consent could not be revoked yet', { pending: listed().length }) } }
    })().finally(() => { recovering = null })
    return recovering
  }
  const fail = { refused: [400, 401, 403, 404, 422] } as const

  async function startCheck(req: Parameters<IdentityPort['startCheck']>[0]): Promise<CheckSession> {
    if (req.tier !== 'document') throw new CallFailure('refused', `Setu's DigiLocker offers the "document" tier only, not "${req.tier}".`)
    let back: URL
    try { back = new URL(req.returnUrl) } catch { throw new CallFailure('refused', 'The return address is not an address: nothing was sent.') }
    if (back.protocol !== 'https:') throw new CallFailure('refused', 'The return address must be https: nothing was sent.')
    const r = await jsonCall(ctx.transport, 'Setu', `${dl}/`, { method: 'POST', headers, body: { redirectUrl: req.returnUrl } }, [200], fail)
    const b = isRecord(r.body) ? r.body : {}
    const id = str(b.id), url = str(b.url)
    if (!id || !ID.test(id) || !url) throw new CallFailure('in-doubt', 'Setu\'s answer did not hold a request id and an address.')
    return { checkId: id, redirectUrl: url }
  }

  /** The request's state; `null` for one Setu does not hold or that expired (its documented 404). */
  async function status(id: string): Promise<{ status: string; validUpto: number | null } | null> {
    if (!ID.test(id)) throw new CallFailure('refused', 'That is not a Setu DigiLocker request id.')
    try {
      const r = await jsonCall(ctx.transport, 'Setu', `${dl}/${id}/status`, { method: 'GET', headers }, [200], fail)
      const b = isRecord(r.body) ? r.body : {}
      const st = str(b.status)
      if (!st) throw new CallFailure('in-doubt', 'Setu\'s answer held no status.')
      const until = typeof b.validUpto === 'string' ? Date.parse(b.validUpto) : NaN
      return { status: st, validUpto: Number.isFinite(until) ? until : null }
    } catch (e) { if (e instanceof CallFailure && e.detail.status === 404) return null; throw e }
  }

  async function aadhaar(id: string): Promise<Record<string, unknown> | 'not-linked' | 'not-authenticated'> {
    try {
      const r = await jsonCall(ctx.transport, 'Setu', `${dl}/${id}/aadhaar`, { method: 'GET', headers }, [200], fail)
      const a = isRecord(r.body) && isRecord(r.body.aadhaar) ? r.body.aadhaar : null
      if (!a) throw new CallFailure('in-doubt', 'Setu\'s answer held no Aadhaar data.')
      return a
    } catch (e) {
      if (e instanceof CallFailure && e.detail.status === 400) return 'not-linked'
      if (e instanceof CallFailure && e.detail.status === 401) return 'not-authenticated'
      throw e
    }
  }

  /**
   * The state from the request's STATUS alone: it never reads the Aadhaar payload. Consent given is `in-progress` (the signed document is not yet read); a request revoked or
   * expired is `expired`. The verified answer is made by `attributes()`, which reads and verifies the signed document and then revokes the consent, so the request reads
   * `expired` ever after: the FLOW keeps the verified answer it was given (design note), and a later status read must not be taken to overturn it.
   */
  async function getCheck(checkId: string): Promise<CheckResult> {
    const s = await status(checkId)
    const tier = 'document' as const
    if (s === null) return { checkId, state: 'expired', tier }
    return { checkId, state: mapProviderState('identity-check', STATE_TABLE, s.status).state as CheckResult['state'], tier }
  }

  async function attributes(checkId: string): Promise<readonly VerifiedAttribute[]> {
    const s = await status(checkId)
    if (s === null || s.status !== 'authenticated') return []
    // Data minimisation: the consent ends with its use, whatever the read found (unsigned, no linked Aadhaar, a transport failure). The request id is recorded durably BEFORE the read
    // and cleared only once the revoke succeeded; a failed revoke is retried once now, signalled, and left for the next call (or the next start) to finish. It also expires by itself (validUpto).
    record(checkId)
    try {
      const a = await aadhaar(checkId)
      if (typeof a === 'string' || !(isRecord(a.verified) && a.verified.signature === true)) return []
      const at = ctx.now(), out: VerifiedAttribute[] = []
      const name = str(a.name)
      if (name && name.length <= 200) out.push({ name: 'legal-name', value: name, verifiedAt: at })
      const dob = typeof a.dateOfBirth === 'string' ? /^(\d{2})-(\d{2})-(\d{4})$/.exec(a.dateOfBirth) : null
      if (dob) out.push({ name: 'date-of-birth', value: `${dob[3]}-${dob[2]}-${dob[1]}`, verifiedAt: at })
      if (isRecord(a.address)) {
        const ad = a.address
        const parts = ['house', 'street', 'locality', 'vtc', 'district', 'state', 'pin', 'country'].map((k) => str(ad[k])).filter((x): x is string => x !== null)
        if (parts.length >= 3) out.push({ name: 'address', value: parts.join(', ').slice(0, 400), verifiedAt: at })
      }
      return out
    } finally {
      if ((await revoke(checkId)) || (await revoke(checkId))) forget(checkId)
      else { revokeSignals.failed++; log('setu', 'warn', 'a DigiLocker consent could not be revoked: it is recorded and will be retried', { pending: listed().length }) }
    }
  }

  async function verifyTaxId(req: Parameters<IdentityPort['verifyTaxId']>[0]): Promise<TaxIdResult> {
    const pan = req.holder?.accountRef
    if (typeof pan !== 'string' || !PAN.test(pan)) throw new CallFailure('refused', 'That is not a PAN in the form AAAAA9999A: nothing was sent.')
    if (req.consent !== true) throw new CallFailure('refused', 'A PAN is checked only with the person\'s consent: nothing was sent.')
    const reason = TAX_REASON_TEXT[req.reason as TaxCheckReason]
    if (!reason) throw new CallFailure('refused', 'Setu needs a reason for the check from the closed list: nothing was sent.')
    const r = await jsonCall(ctx.transport, 'Setu', `${ctx.baseUrl}/api/verify/pan`, { method: 'POST', headers, body: { pan, consent: 'Y', reason } }, [200], { refused: [400, 401, 403, 422], pass: [404] })
    const b = isRecord(r.body) ? r.body : {}
    const trace = str(b.traceId) ?? 'no-trace'
    if (r.status === 404) {
      if (b.verification === 'failed') return { verified: false, legalName: null, category: null, providerRef: trace } // Setu's documented "PAN not found"
      throw new CallFailure('in-doubt', 'Setu answered 404 without saying the PAN was not found: it is not read as "not verified".')
    }
    if (b.verification === 'success') {
      const d = isRecord(b.data) ? b.data : {}
      return { verified: true, legalName: str(d.full_name), category: str(d.category), providerRef: trace }
    }
    if (b.verification === 'failed') return { verified: false, legalName: null, category: null, providerRef: trace }
    throw new CallFailure('in-doubt', 'Setu\'s answer to the PAN check was neither success nor failed.')
  }

  const first = <A extends unknown[], R>(f: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => { await recover(); return f(...a) }
  const port: IdentityPort = { startCheck: first(startCheck), getCheck: first(getCheck), attributes: first(attributes), verifyTaxId: first(verifyTaxId) }
  return { ports: { identity: port } }
}

export const adapter: AdapterModule = {
  id: 'setu', name: 'Setu (DigiLocker and PAN checks, India)', ports: ['identity'], abilities, proveCredential,
  flavours: {
    simulator: { path: '/setu' },
    'test-environment': { baseUrl: SETU_SANDBOX_HOST, hosts: ['dg-sandbox.setu.co'], credential: 'required' },
    live: { baseUrl: SETU_LIVE_HOST, hosts: ['dg.setu.co'], credential: 'required' },
  },
  create: createSetu,
}
