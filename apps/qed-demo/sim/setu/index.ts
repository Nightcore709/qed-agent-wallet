/**
 * The simulator of Setu's documented subset that server/adapters/setu uses (read 10 Dec 2026, the pages cited there). Headers on every call:
 * `x-client-id`, `x-client-secret`, `x-product-instance-id`.
 *   POST /api/digilocker/                 { redirectUrl } -> { id, status: "unauthenticated", url, validUpto }; a redirect address that is not https:
 *                                         is 400 `invalid_redirect_url`.
 *   GET  /api/digilocker/:id/status       -> { id, status (unauthenticated | authenticated | revoked), url, validUpto, digilockerUserDetails, traceId };
 *                                         404 `request_not_found` for an id it does not hold or that expired.
 *   GET  /api/digilocker/:id/aadhaar      -> { aadhaar: { name, dateOfBirth (dd-mm-yyyy), address, maskedNumber, verified, xml, ... }, id, status };
 *                                         401 `user_not_authenticated`, 400 `aadhaar_not_linked`, 404.
 *   GET  /api/digilocker/:id/revoke       -> { success: true }; the request is then `revoked`.
 *   POST /api/verify/pan                  { pan, consent, reason } -> the documented sandbox values: ABCDE1234A valid, ABCDE1234B invalid (200 with
 *                                         verification "failed"), anything else 404 "PAN not found."; consent other than Y or y is 400 `consent_not_given`;
 *                                         a reason under 20 characters is 400 `insufficient_reason_length`.
 * Setu documents NO idempotency key, NO lookup by QED's reference and NO webhook for these calls, so the simulator offers none. `consent` plays the person
 * at DigiLocker's screen.
 */
import type { Abilities } from '../../server/ports/common.ts'
import type { SimProvider, SimRequest, SimResponse } from '../host.ts'

export const VALID_UNTIL_MS = 600_000
export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: false, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: false, retentionMs: null,
  source: [
    { url: 'https://docs.setu.co/data/digilocker/quickstart', readOn: '2026-12-10' },
    { url: 'https://docs.setu.co/data/pan/quickstart', readOn: '2026-12-10' },
  ],
}
export interface SimDigilocker { id: string; status: 'unauthenticated' | 'authenticated' | 'revoked'; redirectUrl: string; createdAt: number; aadhaarLinked: boolean }
export interface SetuSim extends SimProvider {
  credentials: { clientId: string; clientSecret: string; instanceId: string }
  requests: SimDigilocker[]
  panChecks: number
  aadhaarReads: number
  /** whether DigiLocker's signature on the Aadhaar document verifies */
  signatureValid: boolean
  now: () => number
  /** The person consents at DigiLocker (or, with `aadhaarLinked` false, has not linked Aadhaar). */
  consent(id: string, o?: { aadhaarLinked?: boolean }): void
}
const json = (status: number, o: unknown): SimResponse => ({ status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(o) })
const err = (status: number, code: string, detail: string): SimResponse => json(status, { error: { code, detail, traceId: '' } })

export function simulator(o: { now?: () => number } = {}): SetuSim {
  const s: SetuSim = {
    id: 'setu', abilities, credentials: { clientId: 'sim-client-0001', clientSecret: 'sim-secret-0001', instanceId: 'sim-instance-0001' }, requests: [], panChecks: 0, aadhaarReads: 0, signatureValid: true, now: o.now ?? Date.now,
    reset() { s.requests.length = 0; s.panChecks = 0; s.aadhaarReads = 0; s.signatureValid = true },
    consent(id, opts = {}) { const r = s.requests.find((x) => x.id === id); if (!r) throw new Error(`no request ${id}`); r.status = 'authenticated'; r.aadhaarLinked = opts.aadhaarLinked ?? true },
    handle(req: SimRequest): SimResponse {
      const h = req.headers
      if (h['x-client-id'] !== s.credentials.clientId || h['x-client-secret'] !== s.credentials.clientSecret || h['x-product-instance-id'] !== s.credentials.instanceId) return err(401, 'unauthorized', 'The credentials were not accepted.')
      const live = (r: SimDigilocker): boolean => s.now() - r.createdAt < VALID_UNTIL_MS
      const view = (r: SimDigilocker) => ({ id: r.id, status: r.status, url: `https://digilocker.example/consent/${r.id}`, validUpto: new Date(r.createdAt + VALID_UNTIL_MS).toISOString(), ...(r.status === 'authenticated' ? { digilockerUserDetails: { digilockerId: 'DL-8de97146-e7f0-5b80-a3b2-0f01nd6c14ad', email: '', phoneNumber: '' } } : { digilockerUserDetails: {} }), traceId: `1-sim-${r.id.slice(0, 8)}` })
      if (req.method === 'POST' && req.path === '/api/digilocker/') {
        let j: { redirectUrl?: unknown }
        try { j = JSON.parse(req.body.toString('utf8')) as typeof j } catch { return err(400, 'invalid_payload', 'redirect url for the user') }
        if (typeof j.redirectUrl !== 'string') return err(400, 'invalid_payload', 'redirect url for the user')
        let u: URL
        try { u = new URL(j.redirectUrl) } catch { return err(400, 'invalid_redirect_url', 'Please enter a valid redirect URL.') }
        if (u.protocol !== 'https:' || !u.hostname.includes('.')) return err(400, 'invalid_redirect_url', 'Please enter a valid redirect URL.')
        const r: SimDigilocker = { id: `ea31e1e6-96eb-4e56-a355-${(s.requests.length + 1).toString(16).padStart(12, '0')}`, status: 'unauthenticated', redirectUrl: j.redirectUrl, createdAt: s.now(), aadhaarLinked: true }
        s.requests.push(r)
        return json(200, view(r))
      }
      const m = /^\/api\/digilocker\/([0-9a-f-]{36})\/(status|aadhaar|revoke)$/.exec(req.path)
      if (req.method === 'GET' && m) {
        const r = s.requests.find((x) => x.id === m[1])
        if (!r || !live(r)) return err(404, 'request_not_found', 'The request id is invalid/expired.')
        if (m[2] === 'status') return json(200, view(r))
        if (r.status === 'unauthenticated') return err(401, 'user_not_authenticated', 'The user has not authenticated.')
        if (r.status === 'revoked') return err(401, 'token_revoked', 'The user has revoked the token for the given request.')
        if (m[2] === 'revoke') { r.status = 'revoked'; return json(200, { success: true }) }
        s.aadhaarReads++
        if (!r.aadhaarLinked) return err(400, 'aadhaar_not_linked', 'The user has not linked his Aadhaar card with Digilocker account.')
        return json(200, { aadhaar: { address: { careOf: 'S/O John Doe', country: 'India', district: 'Pune', house: '12 Sample Apartments', landmark: '', locality: 'Kothrud', pin: '411038', postOffice: '', state: 'Maharashtra', street: 'Sample Road', subDistrict: '', vtc: 'Pune' }, dateOfBirth: '01-01-1990', email: '', gender: 'M', generatedAt: new Date(s.now()).toISOString(), maskedNumber: 'xxxx-xxxx-1234', name: 'Jack Doe', phone: '', photo: 'BASE64PHOTO', verified: { email: false, phone: false, signature: s.signatureValid }, xml: { fileUrl: 'https://files.example/aadhaar.xml', shareCode: '', validUntil: new Date(s.now() + VALID_UNTIL_MS).toISOString() } }, id: r.id, status: 'complete' })
      }
      if (req.method === 'POST' && req.path === '/api/verify/pan') {
        let j: { pan?: unknown; consent?: unknown; reason?: unknown }
        try { j = JSON.parse(req.body.toString('utf8')) as typeof j } catch { return err(400, 'invalid_payload', 'The body is not JSON.') }
        if (typeof j.consent !== 'string' || j.consent.toLowerCase() !== 'y') return err(400, 'consent_not_given', 'Consent is required and should be Y/y.')
        if (typeof j.reason !== 'string' || j.reason.length < 20) return err(400, 'insufficient_reason_length', 'Reason should be at least 20 characters in length.')
        if (typeof j.pan !== 'string' || !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(j.pan)) return err(400, 'invalid_payload', 'The PAN is not in the documented form.')
        s.panChecks++
        if (j.pan === 'ABCDE1234A') return json(200, { data: { aadhaar_seeding_status: 'LINKED', category: 'Individual', full_name: 'John Hartwell Walter Doe', first_name: 'John Hartwell', middle_name: 'Walter', last_name: 'Doe' }, message: 'PAN is valid', verification: 'success', traceId: `1-sim-pan-${s.panChecks}` })
        if (j.pan === 'ABCDE1234B') return json(200, { verification: 'failed', message: 'PAN is invalid', traceId: `1-sim-pan-${s.panChecks}` })
        return json(404, { message: 'PAN not found.', verification: 'failed' })
      }
      return err(404, 'not_found', 'There is no such path.')
    },
  }
  return s
}
