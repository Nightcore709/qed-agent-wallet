/**
 * OFAC's Specially Designated Nationals list behind the Screening port, screened by the LOCAL engine. No provider, no account, no key: a public list.
 *
 * Read 10 Dec 2026: the research lane's note docs/research/qed-research-intel/20261210-r17-sanctions-list-sources.md section 1 (the SLS pages read in a browser): the
 * download base https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/<FILE> with SDN.CSV, ALT.CSV, ADD.CSV and SDN_COMMENTS.CSV (legacy CSV), and the
 * schemas ADVANCED_XML.xsd, ENHANCED_XML.xsd, XML.xsd and DAT_SPEC.TXT. The note verified the file NAMES and the XML schema, not the CSV's columns (DAT_SPEC.TXT was not
 * opened), so the CSV parser stays NOT VERIFIED against OFAC's specification and is strict. The base REDIRECTS to a time-limited S3 address, which the one transport refuses
 * (a redirect is an error and a destination is one origin), so there is NO live flavour: closed in `live` until the egress door can follow a documented redirect.
 * Reuse terms: none stated: needs legal review before live use. No real file is kept here; the simulator serves invented names. Delta files are not used.
 */
import { CallFailure, type Abilities } from '../../ports/common.ts'
import { parseOfacList } from '../../screening/engine.ts'
import { listGuards, localScreening } from '../../screening/local-port.ts'
import { transportFailure } from '../http.ts'
import type { AdapterModule } from '../types.ts'

export const OFAC_SDN_PATH = '/api/PublicationPreview/exports/SDN.CSV'
export const OFAC_ALT_PATH = '/api/PublicationPreview/exports/ALT.CSV'
export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: true, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: false, retentionMs: null,
  source: [{ url: 'https://sanctionslist.ofac.treas.gov/Home/SdnList', readOn: '2026-12-10' }],
}
export const adapter: AdapterModule = {
  id: 'sanctions-ofac', name: 'OFAC SDN list (local screening engine)', ports: ['screening'], abilities,
  flavours: { simulator: { path: '/sanctions-ofac' }, 'test-environment': null, live: null },
  create: (ctx) => ({
    ports: {
      screening: localScreening({
        cacheKey: `ofac:${ctx.baseUrl}`, now: ctx.now, settings: ctx.settings, ...listGuards(ctx.settings, ctx.baseUrl, {}),
        async load() {
          const stamps: number[] = []
          const get = async (path: string): Promise<string> => {
            let res: Response
            try { res = await ctx.transport(`${ctx.baseUrl}${path}`, { method: 'GET', headers: { Accept: 'text/csv' } }) } catch (e) { throw transportFailure(e, 'The OFAC list') }
            if (res.status !== 200) throw new CallFailure('refused', `The OFAC list answered HTTP ${res.status}.`, { status: res.status })
            if (Number(res.headers.get('content-length') ?? 0) > 40_000_000) throw new CallFailure('refused', 'The OFAC file is far larger than it should be.')
            // the legacy files carry no date: the publisher's own Last-Modified is the list's date, and without one the file is not taken
            const t = Date.parse(res.headers.get('last-modified') ?? '')
            if (!Number.isFinite(t)) throw new CallFailure('refused', 'The OFAC file came with no Last-Modified date, so its publication date is unknown: it is not taken.')
            stamps.push(t)
            return res.text()
          }
          const sdn = await get(OFAC_SDN_PATH), alt = await get(OFAC_ALT_PATH)
          return parseOfacList(sdn, alt, ctx.now(), Math.min(...stamps))
        },
      }),
    },
  }),
}
