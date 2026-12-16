/** The simulator of the UN list's public XML file (research note 20261210-r17-sanctions-list-sources.md): GET /resources/xml/en/name/consolidated.xml, invented names, never a real list. */
import { UN_XML } from '../sanctions-fixtures.ts'
import type { Abilities } from '../../server/ports/common.ts'
import type { SimProvider, SimRequest, SimResponse } from '../host.ts'

export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: true, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: false, retentionMs: null,
  source: [{ url: 'https://main.un.org/securitycouncil/en/content/un-sc-consolidated-list', readOn: '2026-12-10' }],
}
export interface UnSim extends SimProvider { xml: string; requests: number }
export function simulator(): UnSim {
  const s: UnSim = {
    id: 'sanctions-un', abilities, xml: UN_XML, requests: 0,
    reset() { s.xml = UN_XML; s.requests = 0 },
    handle(req: SimRequest): SimResponse {
      if (req.method === 'GET' && req.path === '/resources/xml/en/name/consolidated.xml') { s.requests++; return { status: 200, headers: { 'content-type': 'application/xml; charset=utf-8' }, body: s.xml } }
      return { status: 404, body: 'not found' }
    },
  }
  return s
}
