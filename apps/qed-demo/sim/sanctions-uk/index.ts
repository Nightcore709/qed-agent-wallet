/** The simulator of the UK Sanctions List's public CSV (read 10 Dec 2026, pages cited in server/adapters/sanctions-uk): GET /docs/UK-Sanctions-List.csv, invented names. */
import { UK_CSV } from '../sanctions-fixtures.ts'
import type { Abilities } from '../../server/ports/common.ts'
import type { SimProvider, SimRequest, SimResponse } from '../host.ts'

export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: true, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: false, retentionMs: null,
  source: [
    { url: 'https://www.gov.uk/government/publications/the-uk-sanctions-list', readOn: '2026-12-10' },
    { url: 'https://www.gov.uk/guidance/format-guide-for-the-uk-sanctions-list', readOn: '2026-12-10' },
  ],
}
export interface UkSim extends SimProvider { csv: string; requests: number }
export function simulator(): UkSim {
  const s: UkSim = {
    id: 'sanctions-uk', abilities, csv: UK_CSV, requests: 0,
    reset() { s.csv = UK_CSV; s.requests = 0 },
    handle(req: SimRequest): SimResponse {
      if (req.method === 'GET' && req.path === '/docs/UK-Sanctions-List.csv') { s.requests++; return { status: 200, headers: { 'content-type': 'text/csv; charset=utf-8' }, body: s.csv } }
      return { status: 404, body: 'not found' }
    },
  }
  return s
}
