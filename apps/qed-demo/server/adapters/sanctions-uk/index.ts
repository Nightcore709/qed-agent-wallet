/**
 * The UK Sanctions List behind the Screening port, screened by the LOCAL engine (server/screening/engine.ts). No provider, no account, no key: the file is a
 * public government publication.
 *
 * Read 10 Dec 2026:
 *   https://www.gov.uk/government/publications/the-uk-sanctions-list (the list is "the only source for all UK sanctions designations"; the OFSI Consolidated
 *     List closed 28 January 2026; formats ODT, ODS, XML, HTML, TXT, CSV, PDF; the CSV is at https://sanctionslist.fcdo.gov.uk/docs/UK-Sanctions-List.csv)
 *   https://www.gov.uk/guidance/format-guide-for-the-uk-sanctions-list (the field headings the parser reads)
 * Not read: the Crown copyright terms of reuse beyond the publication page's own licence line; the file's real size. Not verified: the real file against the
 * parser (no real file was fetched; invented fixtures in the documented format stand in), and the CSV's exact title lines.
 * Closing, by the study (UK-002): parse the list, re-screen on update, record frozen assets and report to OFSI: the report is the partner's, the re-screen is
 * the caller's on each new `listsVersion`.
 */
import { CallFailure, type Abilities } from '../../ports/common.ts'
import { parseUkList } from '../../screening/engine.ts'
import { listGuards, localScreening } from '../../screening/local-port.ts'
import { transportFailure } from '../http.ts'
import type { AdapterModule } from '../types.ts'

export const UK_ORIGIN = 'https://sanctionslist.fcdo.gov.uk'
export const UK_FILE_PATH = '/docs/UK-Sanctions-List.csv'
export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: true, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: false, retentionMs: null,
  source: [
    { url: 'https://www.gov.uk/government/publications/the-uk-sanctions-list', readOn: '2026-12-10' },
    { url: 'https://www.gov.uk/guidance/format-guide-for-the-uk-sanctions-list', readOn: '2026-12-10' },
  ],
}
export const adapter: AdapterModule = {
  id: 'sanctions-uk', name: 'UK Sanctions List (local screening engine)', ports: ['screening'], abilities,
  flavours: { simulator: { path: '/sanctions-uk' }, 'test-environment': null, live: { baseUrl: UK_ORIGIN, hosts: ['sanctionslist.fcdo.gov.uk'], credential: 'none' } },
  create: (ctx) => ({
    ports: {
      screening: localScreening({
        cacheKey: `uk:${ctx.baseUrl}`, now: ctx.now, settings: ctx.settings, ...listGuards(ctx.settings, ctx.baseUrl, {}),
        async load() {
          let res: Response
          try { res = await ctx.transport(`${ctx.baseUrl}${UK_FILE_PATH}`, { method: 'GET', headers: { Accept: 'text/csv' } }) } catch (e) { throw transportFailure(e, 'The UK Sanctions List') }
          if (res.status !== 200) throw new CallFailure('refused', `The UK Sanctions List answered HTTP ${res.status}.`, { status: res.status })
          if (Number(res.headers.get('content-length') ?? 0) > 40_000_000) throw new CallFailure('refused', 'The UK Sanctions List file is far larger than it should be.')
          return parseUkList(await res.text(), ctx.now())
        },
      }),
    },
  }),
}
