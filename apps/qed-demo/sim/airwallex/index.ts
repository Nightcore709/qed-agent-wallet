/**
 * The simulator of Airwallex's sandbox for the subset server/adapters/airwallex uses: POST /api/v1/authentication/login (x-client-id and x-api-key; answer token and
 * expires_at), POST /api/v1/fx/quotes/create, POST /api/v1/conversions/create, GET /api/v1/conversions/{id}. Documented rules applied: a bearer token is required (401); a
 * quote states sell_amount OR buy_amount and a validity from the documented list; a conversion that names a quote must match its currencies and amount, and an expired
 * quote is `expired_quote`; a request_id already used is REJECTED (400 `duplicate_request`: the real code for it was not on the pages read, so the code is an assumption
 * the adapter does not depend on); a request_id over 64 characters is refused. It offers exactly the abilities its adapter declares: idempotency by rejection, no lookup.
 *
 * The rates and ids are made up. The clock is the test's: `now` can be moved to expire a quote.
 */
import type { Abilities } from '../../server/ports/common.ts'
import type { SimProvider, SimRequest, SimResponse } from '../host.ts'
import { bodyJson, header, reply } from '../markets-util.ts'

export const SIM_CLIENT = 'simulator-client', SIM_KEY = 'simulator-key'
export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: true, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: false, retentionMs: null,
  source: [
    { url: 'https://www.airwallex.com/docs/transactional-fx/get-started/create-a-conversion', readOn: '2026-12-10' },
    { url: 'https://www.airwallex.com/docs/api/transactional_fx/quotes/create', readOn: '2026-12-10' },
    { url: 'https://www.airwallex.com/docs/api/transactional_fx/conversion/create', readOn: '2026-12-10' },
    { url: 'https://www.airwallex.com/docs/transactional-fx/get-started/create-a-conversion/conversion-statuses', readOn: '2026-12-10' },
    { url: 'https://www.airwallex.com/docs/api/authentication/api_access_token/login', readOn: '2026-12-10' },
    { url: 'https://www.airwallex.com/docs/developer-tools/sandbox-environment', readOn: '2026-12-10' },
  ],
}
export const VALIDITY_MS: Readonly<Record<string, number>> = { MIN_1: 60_000, MIN_15: 900_000, MIN_30: 1_800_000, HR_1: 3_600_000, HR_4: 14_400_000, HR_8: 28_800_000, HR_24: 86_400_000 }
export interface SimQuote { quote_id: string; sell_currency: string; buy_currency: string; sell_amount: number; buy_amount: number; client_rate: number; mid_rate: number; awx_rate: number; valid_to_ms: number; used: boolean }
export interface SimConversion { conversion_id: string; request_id: string; quote_id: string | null; sell_currency: string; buy_currency: string; sell_amount: number; buy_amount: number; client_rate: number; status: string; created_ms: number }
export interface AirwallexSim extends SimProvider { /** fields of the next replies overwritten (a provider that answers something other than was asked) */ skew: Record<string, number | string> | null; usage: string; /** the client rate as a share of the mid rate (below 1: the partner's margin; above 1: better than the reference) */ markup: number; /** fields left out of the next conversion replies */ omit: string[]; now: number; mid: Record<string, number>; quotes: SimQuote[]; conversions: SimConversion[]; logins: number }
const err = (status: number, code: string, message: string): SimResponse => reply(status, { code, message, source: '' })
const drop = (o: Record<string, unknown>, keys: string[]): Record<string, unknown> => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)))
const iso = (ms: number): string => new Date(ms).toISOString().replace('Z', '+0000')

export function simulator(): AirwallexSim {
  const s: AirwallexSim = {
    id: 'airwallex', abilities, now: Date.parse('2026-12-10T09:00:00Z'), mid: { 'USD/EUR': 0.9, 'EUR/USD': 1.1, 'USD/GBP': 0.8 }, quotes: [], conversions: [], logins: 0, skew: null, usage: 'SINGLE_USE', markup: 0.995, omit: [],
    reset() { s.omit = []; s.markup = 0.995; s.skew = null; s.usage = 'SINGLE_USE'; s.now = Date.parse('2026-12-10T09:00:00Z'); s.quotes.length = 0; s.conversions.length = 0; s.logins = 0 },
    handle(req: SimRequest): SimResponse {
      if (req.method === 'POST' && req.path === '/api/v1/authentication/login') {
        if (header(req, 'x-client-id') !== SIM_CLIENT || header(req, 'x-api-key') !== SIM_KEY) return err(401, 'credentials_invalid', 'Invalid credentials')
        s.logins++
        return reply(201, { token: `tok-${s.logins}`, expires_at: iso(s.now + 30 * 60_000) })
      }
      if (!/^Bearer tok-\d+$/.test(header(req, 'authorization') ?? '')) return err(401, 'unauthorized', 'Unauthorized')
      if (req.method === 'POST' && req.path === '/api/v1/fx/quotes/create') {
        const b = bodyJson(req)
        if (!b || typeof b.sell_currency !== 'string' || typeof b.buy_currency !== 'string') return err(400, 'field_required', 'sell_currency and buy_currency are required')
        if ((b.sell_amount === undefined) === (b.buy_amount === undefined)) return err(400, 'invalid_argument', 'Specify sell_amount or buy_amount, not both')
        if (typeof b.validity !== 'string' || !(b.validity in VALIDITY_MS)) return err(400, 'invalid_argument', 'validity is not one of the documented values')
        const mid = s.mid[`${b.sell_currency}/${b.buy_currency}`]
        if (mid === undefined) return err(400, 'unsupported_currency', 'This currency pair is not supported')
        const client = Number((mid * s.markup).toFixed(6)), awx = Number((mid * 0.998).toFixed(6))
        const sell = typeof b.sell_amount === 'number' ? b.sell_amount : Number((Number(b.buy_amount) / client).toFixed(2))
        const buy = typeof b.buy_amount === 'number' ? b.buy_amount : Number((sell * client).toFixed(2))
        const q: SimQuote = { quote_id: `q-${s.quotes.length + 1}-d9af1614-a6a1-4d45-aae7`, sell_currency: b.sell_currency, buy_currency: b.buy_currency, sell_amount: sell, buy_amount: buy, client_rate: client, mid_rate: mid, awx_rate: awx, valid_to_ms: s.now + VALIDITY_MS[b.validity]!, used: false }
        s.quotes.push(q)
        return reply(201, { quote_id: q.quote_id, buy_currency: q.buy_currency, sell_currency: q.sell_currency, buy_amount: q.buy_amount, sell_amount: q.sell_amount, client_rate: q.client_rate, awx_rate: q.awx_rate, mid_rate: q.mid_rate, valid_from_at: iso(s.now), valid_to_at: iso(q.valid_to_ms), validity: b.validity, usage: s.usage, conversion_date: '2026-12-11', ...(s.skew ?? {}) })
      }
      if (req.method === 'POST' && req.path === '/api/v1/conversions/create') {
        const b = bodyJson(req)
        if (!b || typeof b.request_id !== 'string' || typeof b.sell_currency !== 'string' || typeof b.buy_currency !== 'string') return err(400, 'field_required', 'request_id, sell_currency and buy_currency are required')
        if (b.request_id.length > 64) return err(400, 'invalid_argument', 'request_id supports a maximum of 64 characters')
        if (s.conversions.some((c) => c.request_id === b.request_id)) return err(400, 'duplicate_request', 'Conversion requests with the same request_id are rejected')
        let q: SimQuote | undefined
        if (b.quote_id !== undefined) {
          q = s.quotes.find((x) => x.quote_id === b.quote_id)
          if (!q) return err(400, 'invalid_quote_id', 'The quote id is not valid')
          if (s.now > q.valid_to_ms) return err(400, 'expired_quote', 'The quote has expired')
          if (q.used) return err(400, 'invalid_quote_id', 'A single-use quote has been used')
          if (q.sell_currency !== b.sell_currency || q.buy_currency !== b.buy_currency || q.sell_amount !== b.sell_amount) return err(400, 'invalid_argument', 'The request does not match the quote')
          q.used = true
        }
        if (!q) return err(400, 'field_required', 'This simulator books against a quote only')
        const c: SimConversion = { conversion_id: `cv-${s.conversions.length + 1}-b3a2c1d0-9f8e-4d7c-a6b5`, request_id: b.request_id, quote_id: q.quote_id, sell_currency: q.sell_currency, buy_currency: q.buy_currency, sell_amount: q.sell_amount, buy_amount: q.buy_amount, client_rate: q.client_rate, status: 'SCHEDULED', created_ms: s.now }
        s.conversions.push(c)
        return reply(201, drop({ conversion_id: c.conversion_id, request_id: c.request_id, quote_id: c.quote_id, buy_currency: c.buy_currency, sell_currency: c.sell_currency, buy_amount: c.buy_amount, sell_amount: c.sell_amount, client_rate: c.client_rate, created_at: iso(c.created_ms), status: c.status, ...(s.skew ?? {}) }, s.omit))
      }
      const one = /^\/api\/v1\/conversions\/([^/]+)$/.exec(req.path)
      if (req.method === 'GET' && one) {
        const c = s.conversions.find((x) => x.conversion_id === one[1])
        if (!c) return err(404, 'resource_not_found', 'No such conversion')
        return reply(200, { conversion_id: c.conversion_id, request_id: c.request_id, quote_id: c.quote_id, buy_currency: c.buy_currency, sell_currency: c.sell_currency, buy_amount: c.buy_amount, sell_amount: c.sell_amount, client_rate: c.client_rate, created_at: iso(c.created_ms), status: c.status })
      }
      return err(404, 'invalid_endpoint', 'Not found')
    },
  }
  return s
}
