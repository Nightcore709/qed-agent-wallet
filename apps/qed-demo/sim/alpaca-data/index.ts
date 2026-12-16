/**
 * The simulator of Alpaca's market data API for the subset server/adapters/alpaca-data uses: GET /v2/stocks/{symbol}/trades/latest and GET /v2/stocks/{symbol}/bars,
 * both with the `feed` parameter (only `iex` is served; `sip` is 403, as on the free plan). The key and secret headers are required (401). Bars page by
 * `next_page_token`. The prices are made up. It offers exactly the abilities its adapter declares: a read only.
 */
import type { Abilities } from '../../server/ports/common.ts'
import type { SimProvider, SimRequest, SimResponse } from '../host.ts'
import { header, reply } from '../markets-util.ts'

export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: false, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: false, retentionMs: null,
  source: [
    { url: 'https://docs.alpaca.markets/us/reference/stocklatesttradesingle-1', readOn: '2026-12-10' },
    { url: 'https://docs.alpaca.markets/us/reference/stockbarsingle-1', readOn: '2026-12-10' },
    { url: 'https://docs.alpaca.markets/us/docs/about-market-data-api', readOn: '2026-12-10' },
  ],
}
export interface SimBar { c: number; h: number; l: number; n: number; o: number; t: string; v: number; vw: number }
export interface AlpacaDataSim extends SimProvider { trades: Record<string, { p: number; t: string }>; bars: Record<string, SimBar[]>; pageSize: number }
const err = (status: number, message: string): SimResponse => reply(status, { code: status * 100, message })

export function simulator(): AlpacaDataSim {
  const fresh = (): Pick<AlpacaDataSim, 'trades' | 'bars'> => ({
    trades: { AAPL: { p: 172.6, t: '2026-12-09T20:59:58.845580544Z' }, SIRI: { p: 0.1234, t: '2026-12-09T20:59:00Z' } },
    bars: { AAPL: [0, 1, 2, 3].map((i) => ({ o: 170 + i, h: 173 + i, l: 169.5 + i, c: 172 + i, n: 1000 + i, t: `2026-12-0${i + 1}T05:00:00Z`, v: 50_000_000, vw: 171.5 + i })) },
  })
  const s: AlpacaDataSim = {
    id: 'alpaca-data', abilities, ...fresh(), pageSize: 1000,
    reset() { Object.assign(s, fresh(), { pageSize: 1000 }) },
    handle(req: SimRequest): SimResponse {
      if (!header(req, 'apca-api-key-id') || !header(req, 'apca-api-secret-key')) return err(401, 'forbidden.')
      const m = /^\/v2\/stocks\/([A-Z][A-Z0-9.]*)\/(trades\/latest|bars)$/.exec(req.path)
      if (req.method !== 'GET' || !m) return err(404, 'not found')
      if (req.query.get('feed') && req.query.get('feed') !== 'iex') return err(403, 'subscription does not permit querying recent SIP data')
      const sym = m[1]!
      if (m[2] === 'trades/latest') { const t = s.trades[sym]; return t ? reply(200, { symbol: sym, trade: { c: ['@'], i: 1, p: t.p, s: 100, t: t.t, x: 'V', z: 'C' } }) : err(404, 'no trade') }
      if (!req.query.get('timeframe')) return err(400, 'timeframe is required')
      const from = req.query.get('start') ?? '', to = req.query.get('end') ?? ''
      const all = (s.bars[sym] ?? []).filter((b) => b.t.slice(0, 10) >= from && b.t.slice(0, 10) <= to)
      const at = Number(req.query.get('page_token') ? Buffer.from(req.query.get('page_token')!, 'base64').toString() : 0)
      const page = all.slice(at, at + s.pageSize)
      return reply(200, { bars: page, next_page_token: at + s.pageSize < all.length ? Buffer.from(String(at + s.pageSize)).toString('base64') : null, symbol: sym })
    },
  }
  return s
}
