/** The simulator of OFAC's legacy SDN CSV files (NOT VERIFIED against OFAC's schema; see server/adapters/sanctions-ofac): GET /api/PublicationPreview/exports/SDN.CSV and ALT.CSV, invented names. */
import { OFAC_ALT_CSV, OFAC_SDN_CSV } from '../sanctions-fixtures.ts'
import type { Abilities } from '../../server/ports/common.ts'
import type { SimProvider, SimRequest, SimResponse } from '../host.ts'

export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: true, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: false, retentionMs: null,
  source: [{ url: 'https://sanctionslist.ofac.treas.gov/Home/SdnList', readOn: '2026-12-10' }],
}
export interface OfacSim extends SimProvider { sdn: string; alt: string; /** the Last-Modified header the files are served with; null serves none */ lastModified: string | null }
export function simulator(): OfacSim {
  const s: OfacSim = {
    id: 'sanctions-ofac', abilities, sdn: OFAC_SDN_CSV, alt: OFAC_ALT_CSV, lastModified: 'Wed, 09 Dec 2026 06:00:00 GMT',
    reset() { s.sdn = OFAC_SDN_CSV; s.alt = OFAC_ALT_CSV; s.lastModified = 'Wed, 09 Dec 2026 06:00:00 GMT' },
    handle(req: SimRequest): SimResponse {
      if (req.method === 'GET' && (req.path === '/api/PublicationPreview/exports/SDN.CSV' || req.path === '/api/PublicationPreview/exports/ALT.CSV')) return { status: 200, headers: { 'content-type': 'text/csv; charset=utf-8', ...(s.lastModified ? { 'last-modified': s.lastModified } : {}) }, body: req.path.endsWith('/SDN.CSV') ? s.sdn : s.alt }
      return { status: 404, body: 'not found' }
    },
  }
  return s
}
