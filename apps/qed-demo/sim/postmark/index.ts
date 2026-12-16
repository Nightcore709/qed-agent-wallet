/**
 * The simulator of Postmark's documented subset that server/adapters/postmark uses (read 10 Dec 2026, the pages cited there):
 *   POST /email            the Server API token header; From, To, Subject and TextBody required; the answer has ErrorCode, Message, MessageID,
 *                          SubmittedAt, To; Metadata is kept for the lookup. The token POSTMARK_API_TEST validates and delivers NOTHING (documented).
 *   GET  /messages/outbound   count, offset and one `metadata_<key>` filter; the answer has TotalCount and Messages[]. Messages older than the
 *                          retention (45 days, documented) are not returned.
 *   Errors: HTTP 401 ErrorCode 10 (token), 422 ErrorCode 300 (validation), 402 (invalid JSON), 406 (inactive recipient), 429 and 5xx as faults.
 * It has NO idempotency, exactly as Postmark documents none: the same request sent twice is TWO messages. That is the property the in-doubt rule exists for.
 * Webhooks: `webhookRequest` builds what Postmark would send to a webhook address that carries Basic credentials.
 */
import type { Abilities } from '../../server/ports/common.ts'
import type { SimProvider, SimRequest, SimResponse } from '../host.ts'

export interface SimMessage { messageId: string; at: number; to: string; from: string; subject: string; textBody: string; metadata: Record<string, string>; status: 'Sent' }
export interface PostmarkSim extends SimProvider {
  /** The server token this simulator accepts besides the documented test token. */
  token: string
  messages: SimMessage[]
  inactive: Set<string>
  /** The simulator's clock, for the retention. */
  now: () => number
  /** What Postmark would POST to a webhook address with these credentials. */
  webhookRequest(event: Record<string, unknown>, basic: string): { headers: Record<string, string>; body: string }
}
export const RETENTION_MS = 45 * 86_400_000
export const TEST_TOKEN = 'POSTMARK_API_TEST'
export const abilities: Abilities = {
  lookupByReference: true, idempotency: { supported: false, windowMs: null }, refunds: false, partFills: false, webhooks: true, statements: false, retentionMs: RETENTION_MS,
  source: [
    { url: 'https://postmarkapp.com/developer/api/email-api', readOn: '2026-12-10' },
    { url: 'https://postmarkapp.com/developer/api/messages-api', readOn: '2026-12-10' },
    { url: 'https://postmarkapp.com/developer/webhooks/webhooks-overview', readOn: '2026-12-10' },
  ],
}

const json = (status: number, o: unknown): SimResponse => ({ status, headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify(o) })
const err = (status: number, code: number, message: string): SimResponse => json(status, { ErrorCode: code, Message: message })

export function simulator(o: { token?: string; now?: () => number } = {}): PostmarkSim {
  const s: PostmarkSim = {
    id: 'postmark', abilities, token: o.token ?? 'simulated-token-0001', messages: [], inactive: new Set(), now: o.now ?? Date.now,
    webhookRequest: (event, basic) => ({ headers: { authorization: `Basic ${Buffer.from(basic, 'utf8').toString('base64')}`, 'content-type': 'application/json' }, body: JSON.stringify(event) }),
    reset() { s.messages.length = 0; s.inactive.clear() },
    handle(req: SimRequest): SimResponse {
      const tok = req.headers['x-postmark-server-token']
      const test = tok === TEST_TOKEN
      if (req.method === 'POST' && req.path === '/email') {
        if (tok !== s.token && !test) return err(401, 10, 'No Account or Server API tokens were supplied or they were invalid.')
        let j: Record<string, unknown>
        try { j = JSON.parse(req.body.toString('utf8')) as Record<string, unknown> } catch { return err(422, 402, 'Error parsing JSON.') }
        const str = (k: string): string => (typeof j[k] === 'string' ? (j[k] as string) : '')
        if (!str('From') || !/^[^@\s]+@[^@\s]+$/.test(str('To')) || !str('Subject') || !str('TextBody')) return err(422, 300, 'Invalid email request.')
        if (s.inactive.has(str('To').toLowerCase())) return err(422, 406, 'You tried to send to a recipient that has been marked as inactive.')
        const messageId = `${(s.messages.length + 1).toString(16).padStart(8, '0')}-0000-4000-8000-${(test ? 'a' : 'b').repeat(12)}`
        const md: Record<string, string> = {}
        if (typeof j.Metadata === 'object' && j.Metadata !== null) for (const [k, v] of Object.entries(j.Metadata as Record<string, unknown>)) if (typeof v === 'string') md[k] = v
        // the documented test token validates and delivers nothing: it is not kept, so a lookup never finds it
        if (!test) s.messages.push({ messageId, at: s.now(), to: str('To'), from: str('From'), subject: str('Subject'), textBody: str('TextBody'), metadata: md, status: 'Sent' })
        return json(200, { To: str('To'), SubmittedAt: new Date(s.now()).toISOString(), MessageID: messageId, ErrorCode: 0, Message: 'OK' })
      }
      if (req.method === 'GET' && req.path === '/messages/outbound') {
        if (tok !== s.token && !test) return err(401, 10, 'No Account or Server API tokens were supplied or they were invalid.')
        const count = Number(req.query.get('count')), offset = Number(req.query.get('offset'))
        if (!Number.isInteger(count) || count < 1 || count > 500 || !Number.isInteger(offset) || offset < 0 || count + offset > 10_000) return err(422, 300, 'Invalid count or offset.')
        const filters = [...req.query.entries()].filter(([k]) => k.startsWith('metadata_'))
        if (filters.length > 1) return err(422, 300, 'You can currently only search by a single metadata field at a time.')
        const live = s.messages.filter((m) => s.now() - m.at <= RETENTION_MS && filters.every(([k, v]) => m.metadata[k.slice('metadata_'.length)] === v))
        const page = live.slice(offset, offset + count)
        return json(200, { TotalCount: live.length, Messages: page.map((m) => ({ MessageID: m.messageId, To: [{ Email: m.to }], Subject: m.subject, Status: m.status, ReceivedAt: new Date(m.at).toISOString(), Metadata: m.metadata })) })
      }
      return err(404, 0, 'Not found.')
    },
  }
  return s
}
