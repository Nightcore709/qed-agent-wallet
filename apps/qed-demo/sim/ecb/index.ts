/**
 * The simulator of the ECB's daily reference-rates file (the documented subset server/adapters/ecb uses): `GET /stats/eurofxref/eurofxref-daily.xml`
 * answers 200 with the file's documented structure (a gesmes:Envelope with one dated Cube of currency and rate lines). Anything else is 404, as at
 * the ECB. It offers exactly what the adapter declares: no lookup, no idempotency, no webhook, no statement.
 *
 * The FIGURES are made up for tests (round numbers, a fixed past date); they are not the ECB's, and a test says so by checking `FIXTURE_NOTE`. A
 * test can set the file's text to anything (a malformed file, a second date, an entity) to check the adapter refuses it.
 */
import type { Abilities } from '../../server/ports/common.ts'
import type { SimProvider, SimRequest, SimResponse } from '../host.ts'

export const FIXTURE_NOTE = 'Made-up figures in the ECB file\'s documented structure; not the ECB\'s data.'
export const FIXTURE_DATE = '2026-01-02'
export const FIXTURE_RATES: Readonly<Record<string, string>> = { USD: '1.2000', JPY: '150.00', GBP: '0.85000', HKD: '9.3000', SGD: '1.5000', CNY: '7.5000', INR: '100.0000' }

export const fileText = (date: string, rates: Readonly<Record<string, string>>): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">\n\t<gesmes:subject>Reference rates</gesmes:subject>\n\t<gesmes:Sender>\n\t\t<gesmes:name>European Central Bank</gesmes:name>\n\t</gesmes:Sender>\n\t<Cube>\n\t\t<Cube time='${date}'>\n${Object.entries(rates).map(([c, r]) => `\t\t\t<Cube currency='${c}' rate='${r}'/>`).join('\n')}\n\t\t</Cube>\n\t</Cube>\n</gesmes:Envelope>`

export interface EcbSim extends SimProvider { /** The text the next requests are answered with; null: the fixture. */ body: string | null }

export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: false, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: false, retentionMs: null,
  source: [
    { url: 'https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html', readOn: '2026-12-10' },
    { url: 'https://www.ecb.europa.eu/services/using-our-site/disclaimer/html/index.en.html', readOn: '2026-12-10' },
  ],
}

export function simulator(): EcbSim {
  const s: EcbSim = {
    id: 'ecb', abilities, body: null,
    handle(req: SimRequest): SimResponse {
      if (req.method !== 'GET' || req.path !== '/stats/eurofxref/eurofxref-daily.xml') return { status: 404, headers: { 'content-type': 'text/html' }, body: '<html><body>Not found</body></html>' }
      return { status: 200, headers: { 'content-type': 'text/xml' }, body: s.body ?? fileText(FIXTURE_DATE, FIXTURE_RATES) }
    },
    reset() { s.body = null },
  }
  return s
}
