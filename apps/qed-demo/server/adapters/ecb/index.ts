/**
 * The ECB's euro foreign exchange reference rates, behind the Market data port (R17, ADR-3; research
 * docs/research/qed-fin-infra-compliance/20261210-r17-reference-rate-sets.md, S1 to S5).
 *
 * Read on 10 Dec 2026 (no key, no account; one public file, fetched once to read its structure):
 *   - the file and its format: https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml (a gesmes:Envelope, one `<Cube time='YYYY-MM-DD'>`
 *     of `<Cube currency='USD' rate='1.0880'/>`, units of the currency per one euro; the file lists the euro as the base, which it does not list itself)
 *   - the rates page: https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html ("published for
 *     information purposes only"; "using the rates for transaction purposes is strongly discouraged"; set around 14:10 CET, updated around 16:00 CET
 *     every working day except TARGET closing days)
 *   - the terms: https://www.ecb.europa.eu/services/using-our-site/disclaimer/html/index.en.html, "Copyright": free use of what is obtained
 *     from the site when it is reproduced accurately and the ECB is cited as the source; a figure the user modifies is stated as modified;
 *     where the information is incorporated in something sold, buyers are told before paying and at each access that it is free on the ECB's
 *     site; a link from a business site opens the ECB's site in the whole window. The attribution returned with every set is that citation.
 *   - robots.txt: https://www.ecb.europa.eu/robots.txt: the path /stats/eurofxref/ is not disallowed.
 *
 * What this adapter does NOT do: it prices nothing. ADR-5 amendment A12 (a recorded set may be replaced by a published one) is not in force,
 * so the recorded set still prices every conversion; nothing reads this adapter's answer except tests and the worker's own report. Whether
 * pricing a paper conversion from these rates is a "transaction purpose" is the question the research marks "needs legal review".
 *
 * It is parsed strictly (one date, three-letter codes, positive decimals kept as TEXT, a size limit, no DOCTYPE), because a published
 * figure that is wrong or half-read must refuse, not guess.
 */
import { PROVIDER_RIGHTS } from '../../../shared/price-rights.ts'
import { CallFailure, type Abilities } from '../../ports/common.ts'
import { statusFailure } from '../http.ts'
import type { MarketDataPort, ReferenceRateSet } from '../../ports/market-data.ts'
import type { AdapterInstance, AdapterModule } from '../types.ts'

export const ECB_REGISTER_ID = 'ecb-eurofxref'
export const ECB_FILE_PATH = '/stats/eurofxref/eurofxref-daily.xml'
/** The file is about 1.5 KB; anything near this is not the file. */
export const ECB_MAX_BYTES = 100_000
const ECB_ORIGIN = 'https://www.ecb.europa.eu'
const ATTRIBUTION = { text: 'Source: European Central Bank, euro foreign exchange reference rates', url: 'https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html' } as const

/**
 * From the pages above. A static public file: nothing to look up by QED's reference, no idempotency (a read changes nothing), no refunds, no part fills, no
 * webhooks, no statements. The ECB keeps the file at its address and publishes history files, so retention is not a concern of a lookup (null).
 */
export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: false, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: false, retentionMs: null,
  source: [
    { url: 'https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html', readOn: '2026-12-10' },
    { url: 'https://www.ecb.europa.eu/services/using-our-site/disclaimer/html/index.en.html', readOn: '2026-12-10' },
  ],
}

const fail = (why: string): never => { throw new CallFailure('refused', `The ECB's file was not read: ${why}.`) }

/** Parse the file. Throws CallFailure('refused') for anything that is not exactly the documented shape. */
export function parseEcbFile(xml: string): ReferenceRateSet {
  if (xml.length > ECB_MAX_BYTES) fail('it is far larger than the file is')
  if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(xml)) fail('it declares a document type or an entity')
  if (!/<gesmes:name>European Central Bank<\/gesmes:name>/.test(xml)) fail('it does not name the European Central Bank as its sender')
  const dates = [...xml.matchAll(/<Cube time='(\d{4}-\d{2}-\d{2})'>/g)]
  if (dates.length !== 1) fail(`it holds ${dates.length} dates, not one`)
  const date = dates[0]![1]!
  const t = Date.parse(`${date}T00:00:00Z`)
  if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== date) fail('its date is not a calendar date')
  const rates: Record<string, string> = {}
  for (const m of xml.matchAll(/<Cube currency='([A-Z]{3})' rate='([^']*)'\/>/g)) {
    const [, code, rate] = m as unknown as [string, string, string]
    if (!/^\d{1,9}(\.\d{1,8})?$/.test(rate) || !/[1-9]/.test(rate)) fail(`the rate for ${code} is not a positive decimal`)
    if (Object.hasOwn(rates, code)) fail(`${code} appears twice`)
    if (code === 'EUR') fail('it lists the euro against itself')
    rates[code] = rate
  }
  const declared = [...xml.matchAll(/<Cube currency=/g)].length
  if (declared !== Object.keys(rates).length) fail('a rate line is not in the documented form')
  if (declared < 1) fail('it holds no rates')
  return { provider: ECB_REGISTER_ID, base: 'EUR', date, rates, attribution: ATTRIBUTION }
}

export function createEcb(baseUrl: string, transport: typeof fetch): MarketDataPort {
  const notOffered = (what: string) => async (): Promise<never> => { throw new CallFailure('refused', `The ECB publishes reference rates only: it offers no ${what}.`) }
  return {
    quote: notOffered('quote'),
    bars: notOffered('bars'),
    async referenceRates(): Promise<ReferenceRateSet> {
      // a failure of the call is the shared transport's to classify: it propagates as it is
      const res = await transport(`${baseUrl}${ECB_FILE_PATH}`, { method: 'GET', headers: { Accept: 'text/xml, application/xml' } })
      if (res.status !== 200) throw statusFailure(res.status, 'The ECB')
      const len = Number(res.headers.get('content-length') ?? 0)
      if (len > ECB_MAX_BYTES) fail('it is far larger than the file is')
      return parseEcbFile(await res.text())
    },
    async entitlement(use) {
      const r = PROVIDER_RIGHTS[ECB_REGISTER_ID]!.rights[use]
      return { status: r.status === 'permitted' ? 'permitted' : r.status === 'conditional' ? 'conditional' : r.status === 'unverified' ? 'unknown' : 'forbidden', condition: r.condition ?? null }
    },
  }
}

export const adapter: AdapterModule = {
  id: 'ecb', name: 'European Central Bank (euro foreign exchange reference rates)', ports: ['market-data'], abilities,
  flavours: { simulator: { path: '/ecb' }, 'test-environment': null, live: { baseUrl: ECB_ORIGIN, hosts: ['www.ecb.europa.eu'], credential: 'none' } },
  create: (ctx): AdapterInstance => ({ ports: { 'market-data': createEcb(ctx.baseUrl, ctx.transport) } }),
}
