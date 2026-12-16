/**
 * The price boundary's register (R15): for every provider whose figure can reach a screen, a chart, a cache, an export or the
 * judge page, its licence as QED read it, its source, its coverage, the attribution it asks for, and what QED may do with its
 * prices, one answer per use. It is data, not behaviour; server/price-boundary.ts wraps a stored price in it and
 * server/price-boundary-scan.test.ts fails when code outside the boundary reads a price table.
 *
 * Rights are stated as QED's reading of terms it could read (docs/research/qed-fin-infra-compliance/
 * 20261118-live-data-entitlements.md, Finnhub's terms read 26 Nov 2026, EV-113), never as a lawyer's opinion and never as a licence.
 * 'unverified' means the terms were not read or do not say: QED treats it as no permission for anything but the owner's own local
 * review. Access to one market from one provider establishes nothing for another market or another provider.
 *
 * Statuses
 *   permitted    the terms, as read, allow it
 *   conditional  allowed only when `condition` holds (the owner's written approval, an attribution shown)
 *   restricted   the terms, as read, forbid it for third parties; allowed only to the owner's own local review
 *   unverified   not established (NOT VERIFIED)
 *   none         the data is generated here (synthetic): there is no third party's right to infringe, and nothing is market data
 */
/**
 * The uses a right is stated for, each one CHECKED by the code: display (the views, the stream, the history), storage (the store and the pollers), derived
 * (the stored-price readers behind every derived figure) and export (the reports, which read through the same guard). There is no "judge" use: the
 * judge pages serve committed files with no database handle and carry no live price (server/judge-public.test.ts), so there is nothing to check or to claim.
 */
export type PriceUse = 'display' | 'storage' | 'derived' | 'export'
export const PRICE_USES: readonly PriceUse[] = ['display', 'storage', 'derived', 'export']
export type RightStatus = 'permitted' | 'conditional' | 'restricted' | 'unverified' | 'none'
export interface UseRight { status: RightStatus; basis: string; condition?: string }
export type ProviderClass = 'observed' | 'published' | 'synthetic' | 'recorded' | 'test'
export interface ProviderRecord {
  id: string
  name: string
  class: ProviderClass
  /** The licence as QED read it: one plain sentence, with where it was read. */
  licence: string
  sourceUrl: string
  /** What it covers, and so what it says nothing about. */
  coverage: string
  /** How often it publishes, and the delay QED knows of. */
  cadence: string
  attribution: { text: string; url: string } | null
  rights: Record<PriceUse, UseRight>
}

const SYN = 'Generated on this QED installation: not market data, and no third party\'s data.'
const synthetic = (id: string, name: string, coverage: string): ProviderRecord => ({
  id, name, class: 'synthetic', licence: SYN, sourceUrl: 'this QED installation', coverage, cadence: 'Generated continuously or daily on this installation', attribution: null,
  rights: Object.fromEntries(PRICE_USES.map((u) => [u, { status: 'none', basis: `${SYN} It is always labelled synthetic.` }])) as Record<PriceUse, UseRight>,
})
const ONLY_OWNER = (basis: string): UseRight => ({ status: 'restricted', basis })
const UNV = (basis: string): UseRight => ({ status: 'unverified', basis })

export const PROVIDER_RIGHTS: Readonly<Record<string, ProviderRecord>> = {
  finnhub: {
    id: 'finnhub', name: 'Finnhub (US stocks and ETFs, last trade)', class: 'observed',
    licence: 'Finnhub terms of service (finnhub.io/terms-of-service, read 26 Nov 2026): every plan is personal use unless stated otherwise, and redistributing its data to a third party needs its written approval; attribution is requested.',
    sourceUrl: 'https://finnhub.io/api/v1/quote', coverage: 'US-listed names only, the six QED curates, without bid or ask. Real-time or delayed follows the owner\'s plan. It establishes nothing for any other market.',
    cadence: 'Polled at most every 15 s; a quote\'s own time is used only when plausible',
    attribution: { text: 'Market data: Finnhub', url: 'https://finnhub.io' },
    rights: {
      display: { status: 'conditional', basis: 'Public display is third-party display: it needs Finnhub\'s written approval.', condition: 'QED_FINNHUB_DISPLAY=approved (the owner\'s statement that the approval or plan covers public display) and the attribution shown beside every price and every value derived from it' },
      storage: { status: 'conditional', basis: 'Only the latest quote of each current name is kept, and it is deleted at boot when Finnhub is not the enabled source; no history is built from it.', condition: 'the same approval; latest quote only' },
      derived: { status: 'conditional', basis: 'Values derived from its prices (a holding\'s worth, a return) carry the attribution.', condition: 'the same approval and the attribution' },
      
      export: UNV('Whether Finnhub\'s approval covers a file the owner downloads is not established. QED exports no US price today.'),
    },
  },
  coindcx: {
    id: 'coindcx', name: 'CoinDCX public market data', class: 'observed',
    licence: 'CoinDCX API terms in its docs: a non-exclusive, non-transferable, revocable licence; the user "shall not redistribute, display, or disseminate" the Market Data or data derived from it to any third party (clause 2.3(c)); no fee at present (3.1); no date or version shown (research 20261118 section 2.1).',
    sourceUrl: 'https://api.coindcx.com', coverage: 'Rupee markets for digital assets. Says nothing about shares or funds.', cadence: 'A ticker once a second; the order book on request',
    attribution: null,
    rights: {
      display: ONLY_OWNER('Display to any third party is forbidden as read: usable for the owner\'s own local review only (RISK-046 is open: a public preview shows it to people who sign up).'),
      storage: ONLY_OWNER('The latest quote and a short history are kept in the owner\'s own database; no storage clause was found.'),
      derived: ONLY_OWNER('Charts and values derived from it are "derived works" under clause 2.3(c).'),
      
      export: ONLY_OWNER('Not for a third party.'),
    },
  },
  binance: {
    id: 'binance', name: 'Binance public market stream', class: 'observed',
    licence: 'Binance Vision terms (26 Aug 2026) cover datasets for "computational, educational, and research purposes" under CC BY-NC-SA 4.0 (research 20261118 section 2.1). QED uses Binance\'s prices only for the owner\'s own local review until its terms for the live hosts are on record.',
    sourceUrl: 'https://data-stream.binance.vision', coverage: 'Digital assets in US dollars (a cross-check for the rupee price). Says nothing about any other market.', cadence: 'Real time; best bid and ask carry no source time',
    attribution: null,
    rights: { display: UNV('Terms not read in full.'), storage: UNV('Terms not read in full.'), derived: UNV('Terms not read in full.'), export: UNV('Terms not read in full.') },
  },
  coinbase: {
    id: 'coinbase', name: 'Coinbase Exchange public feed', class: 'observed',
    licence: '"Coinbase Market Data is available without authentication" (docs; research 20261118 section 2.1). QED uses Coinbase\'s prices only for the owner\'s own local review until its Market Data Terms of Use are on record.',
    sourceUrl: 'https://ws-feed.exchange.coinbase.com', coverage: 'Bitcoin in US dollars, a reference price only.', cadence: 'Real time',
    attribution: null,
    rights: { display: UNV('Terms not read.'), storage: UNV('Terms not read.'), derived: UNV('Terms not read.'), export: UNV('Terms not read.') },
  },
  amfi: {
    id: 'amfi', name: 'AMFI daily NAV file', class: 'published',
    licence: 'AMFI terms of use: "for your personal and non-commercial use only"; may not "publicly perform, publicly display, transmit, publish"; may not "store electronically any significant portion" of the site (research 20261118 section 2.2). QED stores only the schemes held or watched.',
    sourceUrl: 'https://www.amfiindia.com/spages/NAVAll.txt', coverage: 'Indian mutual fund and ETF-fund NAVs, one a business day. Says nothing about exchange-traded prices.', cadence: 'One NAV per scheme per business day, a date and no time',
    attribution: null,
    rights: {
      display: ONLY_OWNER('Public display is forbidden as read: owner review only (RISK-046).'),
      storage: { status: 'conditional', basis: 'No significant portion of the file may be stored.', condition: 'only the schemes held or watched' },
      derived: ONLY_OWNER('Not for public display.'), export: ONLY_OWNER('Not for redistribution.'),
    },
  },
  'mfapi-history': {
    id: 'mfapi-history', name: 'mfapi.in (fund NAV history)', class: 'published',
    licence: 'mfapi.in states "No authentication required" and "no rate limiting"; its terms link to "#", the operator is not named and no affiliation with AMFI is claimed (research 20261118 section 2.2). The data originates with AMFI.',
    sourceUrl: 'https://api.mfapi.in', coverage: 'Indian mutual fund NAV history. Says nothing about any other instrument.', cadence: 'Daily',
    attribution: null,
    rights: { display: UNV('No terms found.'), storage: UNV('No terms found.'), derived: UNV('No terms found.'), export: UNV('No terms found.') },
  },
  frankfurter: {
    id: 'frankfurter', name: 'ECB rates, through Frankfurter', class: 'published',
    licence: 'Frankfurter: "You don\'t need an API key"; blended rates are free to use; the ECB asks to be cited and the data reproduced accurately, and says using the rates for transaction purposes is strongly discouraged (research 20261118 section 2.6).',
    sourceUrl: 'https://api.frankfurter.dev', coverage: 'Reference rates for 219 currencies, never a price anyone can trade at.', cadence: 'Once a working day, a date and no time',
    attribution: { text: 'Rates: European Central Bank, through Frankfurter', url: 'https://api.frankfurter.dev' },
    rights: {
      display: { status: 'conditional', basis: 'Free reuse if the ECB is cited and the rates are shown accurately.', condition: 'cited as a reference, not a tradable rate' },
      storage: { status: 'permitted', basis: 'No restriction was found for storing daily reference rates.' },
      derived: { status: 'conditional', basis: 'As display.', condition: 'cited as a reference' },
      export: { status: 'conditional', basis: 'As display.', condition: 'cited as a reference' },
    },
  },
  // R17 ADAPTERS (docs/research/qed-fin-infra-compliance/20261210-r17-reference-rate-sets.md, S1, S4; the terms read again on 10 Dec 2026): the ECB's own daily file,
  // fetched by server/adapters/ecb. It PRICES NOTHING yet (ADR-5 A12 is not in force): this is the record the adapter's entitlement answers from.
  'ecb-eurofxref': {
    id: 'ecb-eurofxref', name: 'ECB euro foreign exchange reference rates (the ECB\'s own daily file)', class: 'published',
    licence: 'ECB, Disclaimer and copyright (ecb.europa.eu/services/using-our-site/disclaimer/html/index.en.html, read 10 Dec 2026): free use of what is obtained from the site if it is reproduced accurately and the ECB is cited as the source, and a change by the user is stated explicitly. The rates page says they are published "for information purposes only" and that "using the rates for transaction purposes is strongly discouraged"; the framework of 23 June 2026 says they are not intended for market transactions. No key; the file is at a stable address and robots.txt (read 10 Dec 2026) does not disallow it.',
    sourceUrl: 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml', coverage: 'The euro against 29 currencies, one date for all (INR, USD, GBP, JPY, HKD, SGD and CNY among them; no AED, BHD or CNH). A rate between two other currencies is QED\'s own calculation from two of them, and is said to be.', cadence: 'Once on each TARGET working day, set around 14:10 CET and published around 16:00 CET; a date and no time',
    attribution: { text: 'Source: European Central Bank, euro foreign exchange reference rates', url: 'https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html' },
    rights: {
      display: { status: 'conditional', basis: 'Free reuse if the ECB is cited as the source and the rates are shown accurately.', condition: 'the attribution shown beside the figure, as a reference and not a tradable rate' },
      storage: { status: 'permitted', basis: 'The terms place no restriction on keeping what is obtained from the site.' },
      derived: { status: 'conditional', basis: 'A figure modified by the user must be stated as modified: a cross rate is QED\'s calculation from two published figures. Whether pricing a conversion from it is a "transaction purpose" needs legal review.', condition: 'labelled as QED\'s calculation from the ECB\'s figures, and not used to price anything until the legal review' },
      export: { status: 'conditional', basis: 'As display.', condition: 'the attribution beside the figure' },
    },
  },
  nyfed: {
    id: 'nyfed', name: 'Federal Reserve Bank of New York (SOFR, EFFR)', class: 'published',
    licence: 'newyorkfed.org: automated access is expressly permitted if it does not disrupt the site (research 20261118 section 1). QED shows the rates themselves only to the owner\'s own local review until a reuse clause for them is on record.',
    sourceUrl: 'https://markets.newyorkfed.org', coverage: 'US overnight reference rates only.', cadence: 'Once a working day',
    attribution: null,
    rights: { display: UNV('Reuse terms not read.'), storage: { status: 'permitted', basis: 'Automated access is permitted by the site.' }, derived: UNV('Reuse terms not read.'), export: UNV('Reuse terms not read.') },
  },
  'fbil-recorded': {
    id: 'fbil-recorded', name: 'FBIL reference rate as shown on the RBI home page (recorded 18 Nov 2026)', class: 'recorded',
    licence: 'RBI disclaimer: "caching and links to, and the framing of this Web Site or any of the contents are prohibited" except as it sets out (research 20261118 section 2.6). QED records one dated figure set, not a feed.',
    sourceUrl: 'https://www.rbi.org.in', coverage: 'USD, GBP, EUR, JPY against the rupee, as at 1.00 pm IST on 18 Nov 2026. History only since 14 Dec 2026 (R17 G-RATES): the European Central Bank\'s euro reference rates of 9 Dec 2026 took its place, and it prices and shows nothing from that set\'s observation on.', cadence: 'One recorded set, superseded',
    attribution: null,
    rights: { display: UNV('FBIL terms unread; the figure is shown as a labelled historical reference.'), storage: UNV('RBI forbids caching of its site\'s contents; this is one recorded figure set.'), derived: UNV('Translations derived from it are labelled reference, never tradable.'), export: UNV('Not established.') },
  },
  'cbb-recorded': {
    id: 'cbb-recorded', name: 'Central Bank of Bahrain: the dinar\'s fixed rate to the US dollar (recorded 24 Nov 2026)', class: 'recorded',
    licence: 'The Central Bank of Bahrain\'s page "Facilities & Interest Rates" (read 24 Nov 2026, robots.txt allows it) lists exchange rates under Decree (48) of 2001, Article 1. QED records the one figure it uses, the dinar\'s peg, with the page and the day it was read.',
    sourceUrl: 'https://www.cbb.gov.bh/facilities-interest-rates/', coverage: 'The Bahraini dinar against the US dollar only (a legal peg), recorded once; says nothing about any other currency.', cadence: 'One recorded figure',
    attribution: null, rights: { display: UNV('Reuse terms not found; shown as a labelled historical figure.'), storage: UNV('Not found.'), derived: UNV('Not found.'), export: UNV('Not found.') },
  },
  'hkma-recorded': {
    id: 'hkma-recorded', name: 'HKMA: the Hong Kong dollar against the US dollar (recorded, end of day)', class: 'recorded',
    licence: 'HKMA\'s terms, read 28 Nov 2026: display with accurate reproduction and attribution (research docs/research/qed-fin-infra-compliance/20261128-china-hk-market-data-rights.md).',
    sourceUrl: 'https://www.hkma.gov.hk', coverage: 'The Hong Kong dollar only. It establishes nothing for any other market.', cadence: 'One recorded end-of-day figure',
    attribution: { text: 'Source: Hong Kong Monetary Authority', url: 'https://www.hkma.gov.hk' },
    rights: { display: { status: 'conditional', basis: 'Display with accurate reproduction and attribution.', condition: 'the figure shown accurately with the HKMA named' }, storage: { status: 'permitted', basis: 'No storage restriction in the terms read.' }, derived: { status: 'conditional', basis: 'As display.', condition: 'attribution' }, export: { status: 'conditional', basis: 'As display.', condition: 'attribution' } },
  },
  'synthetic-crosses': synthetic('synthetic-crosses', 'QED\'s own synthetic CNY and CNH figures', 'The Chinese yuan (onshore and offshore) as a cross of the US dollar\'s reference: generated here, never a published rate'),
  'bis': {
    id: 'bis', name: 'BIS Data Portal (policy rates and consumer prices, source: national central banks)', class: 'published',
    licence: 'QED uses it only for the owner\'s own local review: on a public installation it stays off until its terms are on record or the owner records its written permission (R15, 28 Nov 2026).',
    sourceUrl: 'https://data.bis.org', coverage: 'Indian policy rate and consumer prices as recorded in the R11 study; says nothing about any other series', cadence: 'Published history, recorded once in the R11 study (server/lab-research.json)',
    attribution: null,
    rights: { display: UNV('Terms not read.'), storage: UNV('Terms not read.'), derived: UNV('Terms not read.'), export: UNV('Terms not read.') },
  },
  'fed-h15': {
    id: 'fed-h15', name: 'Board of Governors of the Federal Reserve System, H.15 Selected Interest Rates', class: 'published',
    licence: 'QED uses it only for the owner\'s own local review: on a public installation it stays off until its terms are on record or the owner records its written permission (R15, 28 Nov 2026).',
    sourceUrl: 'https://www.federalreserve.gov/releases/h15/', coverage: 'US interest rates as recorded in the R11 study', cadence: 'Published history, recorded once in the R11 study (server/lab-research.json)',
    attribution: null,
    rights: { display: UNV('Terms not read.'), storage: UNV('Terms not read.'), derived: UNV('Terms not read.'), export: UNV('Terms not read.') },
  },
  'fed-h10': {
    id: 'fed-h10', name: 'Board of Governors of the Federal Reserve System, H.10 Foreign Exchange Rates', class: 'published',
    licence: 'QED uses it only for the owner\'s own local review: on a public installation it stays off until its terms are on record or the owner records its written permission (R15, 28 Nov 2026).',
    sourceUrl: 'https://www.federalreserve.gov/releases/h10/', coverage: 'Dollar exchange rates as recorded in the R11 study', cadence: 'Published history, recorded once in the R11 study (server/lab-research.json)',
    attribution: null,
    rights: { display: UNV('Terms not read.'), storage: UNV('Terms not read.'), derived: UNV('Terms not read.'), export: UNV('Terms not read.') },
  },
  'french-data-library': {
    id: 'french-data-library', name: 'Kenneth R. French Data Library', class: 'published',
    licence: 'QED uses it only for the owner\'s own local review: on a public installation it stays off until its terms are on record or the owner records its written permission (R15, 28 Nov 2026).',
    sourceUrl: 'https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/data_library.html', coverage: 'Industry and factor portfolio returns as recorded in the R11 study', cadence: 'Published history, recorded once in the R11 study (server/lab-research.json)',
    attribution: null,
    rights: { display: UNV('Terms not read.'), storage: UNV('Terms not read.'), derived: UNV('Terms not read.'), export: UNV('Terms not read.') },
  },
  'synthetic-markets': synthetic('synthetic-markets', 'Synthetic prices for shares, ETFs, bills and bonds', 'Indian and US shares, ETFs, bills and bonds on the paper desks'),
  // R15 CNHK: the China and Hong Kong paper desk's prices, generated here. No exchange, vendor or reference-rate source was read or stored.
  'synthetic-cnhk': { ...synthetic('synthetic-cnhk', 'Synthetic China and Hong Kong prices', 'The sixteen Shanghai, Shenzhen and Hong Kong listings on the paper China and Hong Kong desk; says nothing about any real price of them'), licence: `none; synthetic. ${SYN}` },
  // R17 MARKETS: Alpaca's market data API (its adapter). The plans page (read 10 Dec 2026) states what each plan covers (the free plan: IEX only, the latest
  // fifteen minutes withheld from history) and says nothing of display, storage or redistribution: those terms were NOT read, so every use is unverified (needs legal review).
  'alpaca-market-data': {
    id: 'alpaca-market-data', name: 'Alpaca market data (US stocks and ETFs, last trade and daily bars)', class: 'observed',
    licence: 'Alpaca\'s market data plans page (docs.alpaca.markets/us/docs/about-market-data-api, read 10 Dec 2026) states coverage and delay by plan. QED uses Alpaca\'s prices only for the owner\'s own local review until a lawyer has reviewed its terms for display, storage and redistribution.',
    sourceUrl: 'https://docs.alpaca.markets/us/docs/about-market-data-api',
    coverage: 'US-listed stocks and ETFs. The free plan carries the IEX exchange only, and history excludes the latest 15 minutes. It establishes nothing for any other market or provider.',
    cadence: 'On request (REST); each answer carries its own time', attribution: null,
    rights: Object.fromEntries(PRICE_USES.map((u) => [u, UNV('Allowed only for the owner\'s own local review until a lawyer has reviewed Alpaca\'s terms for this use.')])) as Record<PriceUse, UseRight>,
  },
  synthetic: synthetic('synthetic', 'Synthetic values (presentation mode)', 'Every price, book, NAV, rate and history in presentation mode'),
}

/** Providers that exist only in tests: never in production data, and a price from one is refused by the boundary when strict. */
export const TEST_PROVIDERS: ReadonlySet<string> = new Set(['test'])

/**
 * Other ids the data model writes for a register entry's own data. 'amfi-navall' is the source of AMFI's daily NAV rows in daily_values (market.ts)
 * and 'mfapi' an older name of mfapi.in's history; each is the same provider and carries its rights. Nothing else is aliased: an id that is neither
 * in the register nor here is UNKNOWN, and a public installation uses nothing unknown.
 */
export const PROVIDER_ALIASES: Readonly<Record<string, string>> = { 'amfi-navall': 'amfi', mfapi: 'mfapi-history' }
/** Every id the register answers for: its entries and their aliases. */
export const KNOWN_PROVIDER_IDS: readonly string[] = [...Object.keys(PROVIDER_RIGHTS), ...Object.keys(PROVIDER_ALIASES)]
/**
 * ONE canonical provider id per provider, and ONE function that maps every provider or source string the code writes or reads to it. An unknown
 * string maps to null: unknown, and on a public installation denied for every use. server/price-boundary.test.ts lists every string the writers can write.
 */
export const canonicalProvider = (raw: string | null | undefined): string | null => { if (!raw) return null; const id = PROVIDER_ALIASES[raw] ?? raw; return PROVIDER_RIGHTS[id] ? id : null }
/** The record for a provider id, or null when QED knows nothing about it (which is itself reported: no price from it may be shown as established). */
export const providerRecord = (provider: string | null | undefined): ProviderRecord | null => (PROVIDER_RIGHTS[canonicalProvider(provider) ?? ''] ?? null)

/**
 * How a figure derived from prices should be labelled: 'generated' when ANY price behind it was generated on this installation (a provider of class synthetic, never a
 * market's), 'unrecorded' when a price's source is not recorded, else 'live'. One rule, from the provider's own class; used wherever a figure says where its price came from.
 */
export const basisFor = (...providers: (string | null | undefined)[]): 'live' | 'generated' | 'unrecorded' => {
  if (providers.some((p) => providerRecord(p)?.class === 'synthetic')) return 'generated'
  // a price whose source is unknown, null or missing is not a market's price: it is not called live (the test harness's own provider stands for a market in tests)
  if (providers.length === 0 || providers.some((p) => !p || (providerRecord(p) === null && !TEST_PROVIDERS.has(p)))) return 'unrecorded'
  return 'live'
}
/** The attribution a provider asks for beside its prices and the values derived from them, or null. */
export const attributionOf = (provider: string | null | undefined): { text: string; url: string } | null => providerRecord(provider)?.attribution ?? null

export interface UseVerdict { allowed: boolean; status: RightStatus | 'unknown'; why: string }
/**
 * Whether a provider's price may be used for one purpose in this deployment.
 *   approved    the owner's statement that a conditional right's condition holds (for Finnhub, QED_FINNHUB_DISPLAY=approved)
 *   permission  the owner has recorded THIS provider's written permission for restricted or unverified uses
 *               (QED_PROVIDER_PERMISSION_<ID>=approved, one per provider)
 *   ownerReview the deployment is the owner's own local review (no public address): restricted and unverified rights are allowed there only
 * On a public address none of the last is set: a provider is used only where its right is permitted, or conditional with the condition met, or
 * explicitly permitted by the owner. Nothing here is a legal opinion.
 */
export function mayUse(provider: string, use: PriceUse, ctx: { approved?: boolean; permission?: boolean; ownerReview?: boolean } = {}): UseVerdict {
  const r = providerRecord(provider)
  if (!r) return { allowed: false, status: 'unknown', why: `QED has no record of the provider "${provider}", so nothing is known of its rights.` }
  const u = r.rights[use]
  switch (u.status) {
    case 'none': case 'permitted': return { allowed: true, status: u.status, why: u.basis }
    case 'conditional': return ctx.approved || ctx.permission ? { allowed: true, status: u.status, why: `${u.basis} Condition met: ${u.condition}.` } : { allowed: false, status: u.status, why: `${u.basis} Condition not met: ${u.condition}.` }
    case 'restricted': case 'unverified':
      if (ctx.permission) return { allowed: true, status: u.status, why: `${u.basis} The owner has recorded this provider's written permission.` }
      return ctx.ownerReview ? { allowed: true, status: u.status, why: `${u.basis} Allowed here only for the owner's own review.` } : { allowed: false, status: u.status, why: u.basis }
  }
}
