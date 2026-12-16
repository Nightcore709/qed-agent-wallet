/**
 * Postmark behind the Message port (R17, ADR-3 section 2): the EXISTING email path (server/postmark.ts, the mail queue's sender) is the send; this
 * module puts the Message port's words around it and adds the lookup that the existing path never needed.
 *
 * Read 10 Dec 2026:
 *   Send: https://postmarkapp.com/developer/api/email-api ("POST /email", header X-Postmark-Server-Token, body From/To/Subject/TextBody/Metadata/
 *     MessageStream; the answer has ErrorCode, Message, MessageID, SubmittedAt; no idempotency key is documented, so `idempotency.supported` is false)
 *   Lookup: https://postmarkapp.com/developer/api/messages-api ("GET /messages/outbound" with `metadata_<key>`: filter by one metadata field; messages
 *     expire after the retention period, 45 days by default, 7 to 365 configurable)
 *   Test token: https://postmarkapp.com/developer/api/overview ("passing the POSTMARK_API_TEST value in the X-Postmark-Server-Token header" validates
 *     a request and does not deliver it): the documented test-only key format, so `test-environment` exists (ADR-1 A1)
 *   Webhooks: https://postmarkapp.com/developer/webhooks/webhooks-overview (see ./hook.ts)
 *
 * Ownership of the queue: messages stay with the existing mail queue (at most once; a stale send is marked failed). This module is the port's
 * implementation of that same send; the outbox does not queue messages (ADR-3 section 3). Postmark serves test and live from ONE host, so a
 * `sandbox` installation is protected by the credential proof (`proveCredential`) and by holding no live token (ADR-1 A2), and the register says so.
 */
import { CallFailure, type Abilities } from '../../ports/common.ts'
import { statusFailure } from '../http.ts'
import type { MessagePort, MessageRecord, MessageReceipt, MessageRequest } from '../../ports/message.ts'
import { DeliveryError } from '../../delivery.ts'
import { postmarkAdapter, POSTMARK_TIMEOUT_MS } from '../../postmark.ts'
import type { PostmarkConfig } from '../../postmark-config.ts'
import type { AdapterContext, AdapterInstance, AdapterModule, LookupResult } from '../types.ts'

export const POSTMARK_HOST = 'https://api.postmarkapp.com'
/** The documented test-only token. */
export const POSTMARK_TEST_TOKEN = 'POSTMARK_API_TEST'
/** Postmark's documented default retention of a message (45 days). */
export const POSTMARK_RETENTION_MS = 45 * 86_400_000
/** The metadata key QED sets on every send, so that the send can be found again by QED's own reference. */
export const REFERENCE_KEY = 'qed_ref'

export const abilities: Abilities = {
  lookupByReference: true, idempotency: { supported: false, windowMs: null }, refunds: false, partFills: false, webhooks: true, statements: false, retentionMs: POSTMARK_RETENTION_MS,
  source: [
    { url: 'https://postmarkapp.com/developer/api/email-api', readOn: '2026-12-10' },
    { url: 'https://postmarkapp.com/developer/api/messages-api', readOn: '2026-12-10' },
    { url: 'https://postmarkapp.com/developer/webhooks/webhooks-overview', readOn: '2026-12-10' },
  ],
}

/** Which environment a token belongs to, by its documented format alone (no call): the test token, or a server token's UUID shape (treated as live). */
export function proveCredential(secret: string): 'test' | 'live' | 'unknown' {
  if (secret === POSTMARK_TEST_TOKEN) return 'test'
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(secret) ? 'live' : 'unknown'
}

export function createPostmark(ctx: AdapterContext): AdapterInstance {
  const token = ctx.secret ?? POSTMARK_TEST_TOKEN
  const from = ctx.settings.from ?? 'QED <no-reply@mail.example.com>'
  const cfg: PostmarkConfig = { token, from, fromAddress: /<([^>]+)>/.exec(from)?.[1] ?? from, stream: ctx.settings.stream ?? 'outbound', baseUrl: ctx.baseUrl, standIn: ctx.baseUrl !== POSTMARK_HOST }
  // the shared transport classifies a failed call; the existing sender swallows the error into its own, so the last one is kept to be rethrown as it was
  let transportFailed: CallFailure | null = null
  const transport: typeof fetch = async (...a) => { try { return await ctx.transport(...a) } catch (e) { if (e instanceof CallFailure) transportFailed = e; throw e } }
  const sender = postmarkAdapter(cfg, transport)

  async function send(req: MessageRequest & { idempotencyKey: string }): Promise<MessageReceipt> {
    if (req.channel !== 'email') throw new CallFailure('refused', 'Postmark is the email adapter: text and push messages are not sent through it.')
    transportFailed = null
    try {
      const r = await sender.send({ id: req.idempotencyKey, channel: req.channel, to: req.to, personId: null, purpose: req.purpose, subject: req.subject, body: req.body, reference: req.idempotencyKey })
      return { providerRef: r.providerRef }
    } catch (e) {
      if (transportFailed) throw transportFailed
      if (!(e instanceof DeliveryError)) throw e
      // What the existing sender decided: a refusal is final; "may retry" and an answer that is not the documented one mean Postmark may have taken it, so it is in doubt (never sent again blindly).
      throw new CallFailure(e.retry || e.maybeSent ? 'in-doubt' : 'refused', e.message)
    }
  }

  async function find(qedReference: string): Promise<MessageRecord | null> {
    const res = await ctx.transport(`${ctx.baseUrl}/messages/outbound?count=1&offset=0&metadata_${REFERENCE_KEY}=${encodeURIComponent(qedReference)}`, { method: 'GET', headers: { Accept: 'application/json', 'X-Postmark-Server-Token': token }, signal: AbortSignal.timeout(POSTMARK_TIMEOUT_MS) })
    if (res.status !== 200) throw statusFailure(res.status, 'Postmark (lookup)')
    let j: { TotalCount?: unknown; Messages?: { MessageID?: unknown; Status?: unknown; To?: unknown }[] }
    try { j = JSON.parse((await res.text()).slice(0, 200_000)) as typeof j } catch { throw new CallFailure('in-doubt', 'Postmark\'s answer to the lookup was not JSON.') }
    if (j.TotalCount === 0 || !Array.isArray(j.Messages) || j.Messages.length === 0) return null
    const m = j.Messages[0]!
    if (typeof m.MessageID !== 'string') throw new CallFailure('in-doubt', 'Postmark\'s lookup named a message without an id.')
    const st = typeof m.Status === 'string' ? m.Status.toLowerCase() : ''
    return { providerRef: m.MessageID, qedReference, to: '', status: st === 'sent' || st === 'processed' ? 'sent' : st === 'queued' ? 'queued' : 'unknown' }
  }

  const port: MessagePort = { send, lookup: find }
  return {
    ports: { message: port },
    async lookup(portId, operation, key, _request): Promise<LookupResult | null> {
      if (portId !== 'message' || operation !== 'send') return null
      const m = await find(key)
      return m ? { providerRef: m.providerRef, outcome: { providerRef: m.providerRef } } : null
    },
  }
}

export const adapter: AdapterModule = {
  id: 'postmark', name: 'Postmark (transactional email)', ports: ['message'], abilities, proveCredential,
  flavours: {
    simulator: { path: '/postmark' },
    'test-environment': { baseUrl: POSTMARK_HOST, hosts: ['api.postmarkapp.com'], credential: 'required' },
    live: { baseUrl: POSTMARK_HOST, hosts: ['api.postmarkapp.com'], credential: 'required' },
  },
  create: createPostmark,
}
