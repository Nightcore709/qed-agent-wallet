/** The simulator of the EU list's public XML file (research note 20261210-r17-sanctions-list-sources.md): GET /fsd/fsf/public/files/xmlFullSanctionsList_1_1/content, invented names, never a real list. */
import { EU_XML } from '../sanctions-fixtures.ts'
import type { Abilities } from '../../server/ports/common.ts'
import type { SimProvider, SimRequest, SimResponse } from '../host.ts'

export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: true, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: false, retentionMs: null,
  source: [{ url: 'https://data.europa.eu/data/datasets/consolidated-list-of-persons-groups-and-entities-subject-to-eu-financial-sanctions', readOn: '2026-12-10' }],
}
export interface EuSim extends SimProvider { xml: string; requests: number }
export function simulator(): EuSim {
  const s: EuSim = {
    id: 'sanctions-eu', abilities, xml: EU_XML, requests: 0,
    reset() { s.xml = EU_XML; s.requests = 0 },
    handle(req: SimRequest): SimResponse {
      if (req.method === 'GET' && req.path === '/fsd/fsf/public/files/xmlFullSanctionsList_1_1/content') { s.requests++; return { status: 200, headers: { 'content-type': 'application/xml; charset=utf-8' }, body: s.xml } }
      return { status: 404, body: 'not found' }
    },
  }
  return s
}
