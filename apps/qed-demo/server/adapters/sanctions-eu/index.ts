/**
 * The EU consolidated financial sanctions list behind the Screening port, screened by the LOCAL engine. No account, no key of QED's own.
 *
 * Read 10 Dec 2026 (the research lane's note, docs/research/qed-research-intel/20261210-r17-sanctions-list-sources.md sections 2 and 5.2): the files at
 * https://webgate.ec.europa.eu/fsd/fsf/public/files/xmlFullSanctionsList_1_1/content?token=<token>, where the token is published, identical, in the official dataset page's and RSS
 * feed's own links ("Accrual Periodicity: daily"). Whether the token is a per-user credential or may change is NOT VERIFIED, so it is a SETTING (`token`), not a constant.
 * The XSD is behind EU Login and was not read (no sign-in): the parser reads only the elements the note saw in the instance file and refuses the whole file on any other, so a
 * real file with more in it refuses until those elements are read. Reuse terms: a disclaimer, no licence: needs legal review before live use. No real file is kept here.
 */
import { CallFailure, type Abilities } from '../../ports/common.ts'
import { parseEuList } from '../../screening/engine.ts'
import { listGuards, localScreening } from '../../screening/local-port.ts'
import { transportFailure } from '../http.ts'
import type { AdapterModule } from '../types.ts'

export const EU_ORIGIN = 'https://webgate.ec.europa.eu'
export const EU_FILE_PATH = '/fsd/fsf/public/files/xmlFullSanctionsList_1_1/content'
export const EU_PUBLISHED_TOKEN = 'dG9rZW4tMjAxNw'
export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: true, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: false, retentionMs: null,
  source: [{ url: 'https://data.europa.eu/data/datasets/consolidated-list-of-persons-groups-and-entities-subject-to-eu-financial-sanctions', readOn: '2026-12-10' }],
}
export const adapter: AdapterModule = {
  id: 'sanctions-eu', name: 'EU consolidated sanctions list (local screening engine)', ports: ['screening'], abilities,
  flavours: { simulator: { path: '/sanctions-eu' }, 'test-environment': null, live: { baseUrl: EU_ORIGIN, hosts: ['webgate.ec.europa.eu'], credential: 'none' } },
  create: (ctx) => ({
    ports: {
      screening: localScreening({
        cacheKey: `eu:${ctx.baseUrl}`, now: ctx.now, settings: ctx.settings, ...listGuards(ctx.settings, ctx.baseUrl, {}),
        async load() {
          let res: Response
          try { res = await ctx.transport(`${ctx.baseUrl}${EU_FILE_PATH}?token=${encodeURIComponent(ctx.settings.token ?? EU_PUBLISHED_TOKEN)}`, { method: 'GET', headers: { Accept: 'application/xml' } }) } catch (e) { throw transportFailure(e, 'The EU sanctions list') }
          if (res.status !== 200) throw new CallFailure('refused', `The EU sanctions list answered HTTP ${res.status}.`, { status: res.status })
          if (Number(res.headers.get('content-length') ?? 0) > 40_000_000) throw new CallFailure('refused', 'The EU sanctions file is far larger than it should be.')
          return parseEuList(await res.text(), ctx.now())
        },
      }),
    },
  }),
}
