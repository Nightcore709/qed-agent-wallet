/**
 * The UN Security Council consolidated list behind the Screening port, screened by the LOCAL engine.
 *
 * Read 10 Dec 2026 (the research lane's note, docs/research/qed-research-intel/20261210-r17-sanctions-list-sources.md sections 3 and 5.3): the list page
 * https://main.un.org/securitycouncil/en/content/un-sc-consolidated-list, the XML at https://scsanctions.un.org/resources/xml/en/name/consolidated.xml, and the XSD
 * https://scsanctions.un.org/sc-sanctions.xsd (INDIVIDUAL and ENTITY elements; the entity sub-element list is medium confidence). The XML address redirects to a time-limited Azure
 * blob, which the one transport refuses, so there is NO live flavour: closed in `live` until the egress door can follow a documented redirect. Reuse terms: the UN's general
 * terms allow personal, non-commercial use and forbid redistribution, and whether they cover scsanctions.un.org is unconfirmed: needs legal review before live use.
 * No real file is kept here; the simulator serves invented names.
 */
import { CallFailure, type Abilities } from '../../ports/common.ts'
import { parseUnList } from '../../screening/engine.ts'
import { listGuards, localScreening } from '../../screening/local-port.ts'
import { transportFailure } from '../http.ts'
import type { AdapterModule } from '../types.ts'

/** The research note observed 733 individuals and 274 entities on 10 Dec 2026 (1,007 records, section 3). The floor is 60 per cent of that: a judgement, named, below any real change in size. */
export const UN_OBSERVED_RECORDS = 1007
export const UN_FLOOR = Math.floor(UN_OBSERVED_RECORDS * 0.6)
export const UN_FILE_PATH = '/resources/xml/en/name/consolidated.xml'
export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: true, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: false, retentionMs: null,
  source: [{ url: 'https://main.un.org/securitycouncil/en/content/un-sc-consolidated-list', readOn: '2026-12-10' }],
}
export const adapter: AdapterModule = {
  id: 'sanctions-un', name: 'UN Security Council consolidated list (local screening engine)', ports: ['screening'], abilities,
  flavours: { simulator: { path: '/sanctions-un' }, 'test-environment': null, live: null },
  create: (ctx) => ({
    ports: {
      screening: localScreening({
        cacheKey: `un:${ctx.baseUrl}`, now: ctx.now, settings: ctx.settings, ...listGuards(ctx.settings, ctx.baseUrl, { defaultFloor: UN_FLOOR }),
        async load() {
          let res: Response
          try { res = await ctx.transport(`${ctx.baseUrl}${UN_FILE_PATH}`, { method: 'GET', headers: { Accept: 'application/xml' } }) } catch (e) { throw transportFailure(e, 'The UN sanctions list') }
          if (res.status !== 200) throw new CallFailure('refused', `The UN sanctions list answered HTTP ${res.status}.`, { status: res.status })
          if (Number(res.headers.get('content-length') ?? 0) > 40_000_000) throw new CallFailure('refused', 'The UN sanctions file is far larger than it should be.')
          return parseUnList(await res.text(), ctx.now())
        },
      }),
    },
  }),
}
