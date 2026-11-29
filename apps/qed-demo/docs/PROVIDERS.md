# Price providers and the price boundary (R15, 28 Nov 2026)

Every price that reaches a screen, a chart, a cache, an export or the judge page passes one boundary, which carries the provider's
licence, source, source time, receipt time, coverage and freshness, and says what QED may do with the price, one answer per use.

- The register is `shared/price-rights.ts` (data; the client and the server read the same one).
- The wrapper is `server/price-boundary.ts` (`envelope`, `registryView`). The market view (`GET /api/market`: `rights` once, and on every
  quote `known`, `synthetic`, `attribution` beside its provider, times and freshness), the price history (`GET /api/market/history`:
  `sources` and `providers`) and the live stream (`/api/events` quotes: the provider is the sixth element) use it.
- `server/price-boundary-scan.test.ts` fails when a server file outside its list reads `quotes`, `quote_history` or `daily_values`, so a
  new reader of prices is a reviewed change. `server/price-boundary.test.ts` fails when a provider the code can write a price for has no
  register entry with a licence, a source, a coverage and all five uses.
- Reading rule: `known: false` is not "permitted". A provider QED has no record of is reported unknown and nothing is allowed for it.
  `restricted` and `unverified` are allowed only for the owner's own review, never for a third party. Access to one market from one
  provider establishes nothing for another market or another provider: Finnhub for the six US names says nothing about India.

The rights below are QED's reading of terms it could read (research `docs/research/qed-fin-infra-compliance/20261118-live-data-entitlements.md`,
Finnhub's terms read 26 Nov 2026, EV-113). They are not legal advice and not a licence. **NOT VERIFIED** means the terms were not read or
do not say. No network call was made for this document.

## Per provider and per use

Statuses: permitted, conditional (the condition is named), restricted (owner's own review only), unverified (NOT VERIFIED), none (synthetic:
generated here, no third party's data).

| Provider (id) | Covers | Display | Storage or cache | Derived charts and values | Exports |
|---|---|---|---|---|---|
| Finnhub (`finnhub`) | US-listed names, the six QED curates; last trade only, no bid or ask; real-time or delayed depends on the owner's plan: NOT VERIFIED | conditional: `QED_FINNHUB_DISPLAY=approved` (Finnhub's written approval, the owner's statement) and the attribution "Market data: Finnhub" beside every price | conditional: the same approval; only the latest quote of each current name is kept and it is deleted at boot when Finnhub is not the enabled source | conditional: the same approval and the attribution | NOT VERIFIED (QED exports no US price today) |
| CoinDCX (`coindcx`) | Rupee markets for digital assets | restricted: its API terms forbid display to a third party (clause 2.3(c)); RISK-046 is open | restricted: the owner's own database | restricted: "derived works" are covered by the same clause | restricted |
| AMFI (`amfi`) | Indian mutual fund and ETF-fund NAVs, once a business day | restricted: "personal and non-commercial use only"; no public display (RISK-046) | conditional: no "significant portion" of the file; only the schemes held or watched | restricted | restricted |
| mfapi.in (`mfapi-history`) | NAV history of Indian funds | NOT VERIFIED (no terms found; operator not named) | NOT VERIFIED | NOT VERIFIED | NOT VERIFIED |
| Binance (`binance`) | Digital assets in US dollars; a cross-check | NOT VERIFIED (main terms not retrievable) | NOT VERIFIED | NOT VERIFIED | NOT VERIFIED |
| Coinbase (`coinbase`) | Bitcoin in US dollars; a reference | NOT VERIFIED (terms returned 403) | NOT VERIFIED | NOT VERIFIED | NOT VERIFIED |
| ECB rates through Frankfurter (`frankfurter`) | Reference rates, once a working day | conditional: the ECB cited, the data shown accurately, as a reference not a tradable rate | permitted (no restriction found) | conditional: as display | conditional |
| NY Fed (`nyfed`) | SOFR and EFFR, once a working day | NOT VERIFIED (reuse terms not read) | permitted (automated access is allowed by the site) | NOT VERIFIED | NOT VERIFIED |
| FBIL rate as shown on the RBI home page (`fbil-recorded`) | USD, GBP, EUR, JPY against the rupee, as at 1.00 pm IST on 18 Nov 2026, valid a year | NOT VERIFIED (shown as a labelled historical reference) | NOT VERIFIED (RBI forbids caching of its site; this is one recorded set) | NOT VERIFIED | NOT VERIFIED |
| Synthetic (`synthetic-markets`, `synthetic`) | Shares, ETFs, bills, bonds, and presentation-mode everything: generated on this installation | none: always labelled synthetic | none | none | none |

Not in the register, on purpose: `test` (the test harness's provider; a price from it is never in production data). The US prices of this
lane are synthetic unless the owner sets both `QED_FINNHUB_KEY` and `QED_FINNHUB_DISPLAY=approved` (or `QED_US_PRICE_PROVIDER=finnhub`), and,
on a public address, also records Finnhub's written permission as `QED_PROVIDER_PERMISSION_FINNHUB=approved` (since `0f098b59`, PF-1). Without
that permission on a public address the adapter is never Finnhub (`server/us-prices.ts` `observedUsPrices`, `usPriceAdapter`): Finnhub is not
asked, nothing derived from it is stored (its guard baseline included), and the desk shows the generator's price labelled Synthetic; with
`QED_US_PRICE_PROVIDER=finnhub` named outright, US prices show Unavailable with the reason (`server/public-denied-us-prices.test.ts`).
The live Finnhub endpoint was never called from QED or in this work: fakes only.

## What reaches the user, by surface

- **Screens (Grow prices, holdings, watchlist, ticket, order sheet, record):** the quote's provider, source time and freshness come from
  the market view; the Finnhub attribution is a link beside every observed US price and every value derived from one (the price table, the
  holding's price line, the watchlist, the order sheet's "Market data" row, and the idea evidence's "Prices" line when a series has an
  attribution).
- **Charts:** `/api/market/history` carries `sources` and, per source, its licence, coverage and uses.
- **Caches and storage:** the `quotes` table (latest) and `quote_history` (sampled every 15 s, never for Finnhub). `purgeFinnhubData` deletes
  Finnhub's rows when it is not the enabled source.
- **Judge page:** serves recorded files only; it shows no live price from any provider.
- **Exports:** the tax and institutional reports read `daily_values` and leave US shares out (their figures are in dollars). No export
  carries a live price.

## A public address, and the owner's own review (RISK-046, enforced; R15)

A deployment declares what it is. With `QED_PUBLIC_ORIGIN` set (the configuration's public origin) it is a **public address**; without it, it is the
owner's **own local review**. The decision is one function, `server/deployment.ts` (`providerMay`, `deniedProviders`, `allowedSql`), used by the
fetchers, the store, the readers, the views and the stream.

- **Local review:** nothing is denied; the existing gates stand (Finnhub still needs its key and `QED_FINNHUB_DISPLAY=approved`).
  On a public address Finnhub needs, in addition, `QED_PROVIDER_PERMISSION_FINNHUB=approved` (below); without it the US price adapter is
  never Finnhub (`server/us-prices.ts`).
- **Public address:** a provider is fetched, stored, read and shown only if its right for that use (display, storage, derived, judge, export)
  is recorded as permitted in the register, or conditional with its condition met, or the owner has recorded that provider's written permission
  in `QED_PROVIDER_PERMISSION_<ID>=approved` (one per provider; the id upper-cased with "-" as "_": `COINDCX`, `AMFI`, `MFAPI_HISTORY`, `BINANCE`,
  `COINBASE`, `FRANKFURTER`, `NYFED`, `FINNHUB`). Only the word `approved` counts. A provider whose display or storage is not allowed is
  **denied**: its poller or stream is not started (so it is never contacted), `Market.update` stores nothing from it, `Market.get` and `book`
  do not return a stored tick of it, the market view, the price history, the live stream and the stored-price readers leave its rows out, and
  its market is generated by the synthetic feed (`SyntheticProvider({ only })`), whose prices carry the provider `synthetic` and say Synthetic on
  every screen (the Grow price headings say that this address may not show the provider's data).
- **Derived values:** the readers that compute from stored prices (`lab`, `ideas`, `programs`, `institutional`, `benchmark`, `venues`) read
  `daily_values` through `allowedSql('source')`, so they compute from no denied provider; a fund whose only record is a denied provider's has no
  record to judge by. `valuation` (today's change in a holding, added 29 Nov 2026) reads the earlier price from `quote_history` through
  `allowedSql('provider')` and a fund's NAV of the day before from `daily_values` through `allowedSql('source')`, and asks the store's own rule
  (`Market.allows`) of each row as well; a holding with no permitted earlier price shows no figure for today, with the reason. Their output states its source in prose; the envelope carries the rights for the views, history and stream.
- **Judge pages and exports:** the judge page serves committed files; the tax and institutional reports read `daily_values` through the same
  guard. No export carries a live price.
- **Not gated, stated:** the recorded FBIL reference rate (one dated figure set in code, labelled historical; its terms are unread, NOT VERIFIED).
  Without it a US purchase could not be sized in rupees, so it is not switched off by this boundary.

**Stored data from before.** A database that ran as a local review or as release 12 holds quotes, sampled history and daily values from providers a
public address may not use. `scripts/purge-denied-provider-data.ts` lists what is there (default; changes nothing) and with `--apply` deletes it in
one transaction; it never touches the ledger, receipts, orders or fills. Run it on a copy first, with the same environment as the deployment. It
is not run by the build, the application or this work. Until it is run, the readers above already ignore those rows on a public address.

Tests: `server/public-deployment.test.ts` (each provider and use on public and local stacks; the fetchers; the store; the views; the history; a
derived reader).


## The register's rows, canonical ids and what is not gated (R15, review P-1 to P-8)

- **One canonical id per provider, one mapping.** `shared/price-rights.ts` `canonicalProvider(string)` maps every provider or source string the code writes
  to its canonical id (`amfi-navall`, the source of AMFI's daily NAV rows, and the older `mfapi`, are aliases); any other string is **unknown**, and on a
  public installation unknown is denied for every use. Every fetch, store, read, show and compute asks the same positive question,
  `providerAllowedHere` (server/deployment.ts): the id is canonical and every use the code checks (display, storage, derived, export) is permitted, or
  conditional with its condition met, or covered by the owner's recorded permission. `allowedSql` is an allow-list over the stored strings that map to
  allowed ids, and is never true when the list is empty. `server/price-boundary.test.ts` lists every string the writers can write and fails if one has no mapping.
- **Uses.** The register states four uses, each checked by code: display, storage, derived, export. It no longer states a "judge" right: the judge pages
  serve committed files with no database handle and carry no live price (server/judge-public.test.ts), so there is nothing to check.
- **Recorded references** (one dated figure set each, in code, not fetched): FBIL (`fbil-recorded`: terms unread, NOT VERIFIED), the Central Bank of
  Bahrain's peg (`cbb-recorded`: no reuse clause found, NOT VERIFIED), HKMA's Hong Kong dollar figure (`hkma-recorded`: terms read 28 Nov 2026, display with
  accurate reproduction and attribution), the ECB's rates (through Frankfurter), the New York Fed's rates (`nyfed`), and QED's own synthetic CNY and CNH
  figures (`synthetic-crosses`: generated here, not a published rate). **None of the recorded references is gated by the boundary**: they are constants in
  code and are shown on a public installation as labelled historical references; removing them would stop a US purchase being sized in rupees. What follows
  from "unverified" for them is that a public installation shows them on QED's own reading, not on a permission; the owner decides (Q-111 covers the
  past records; the recorded figures themselves are an open question for the owner).
- **A synthetic series reads only synthetic rows** (P-1): a stand-in for a denied provider's market starts from its own seed (100.0000 for a fund, plainly not
  a market figure) and never from a stored value of another source (`server/price-rights.r15-review.test.ts` PR3).
- **A public start over data of a denied provider is refused** (nothing is served): the engine and the API stop with one message saying how many rows of
  which providers are stored and naming the purge command. A local review start is unchanged.
- **The purge** (`scripts/purge-denied-provider-data.ts`) uses the same mapping, removes quotes, daily_values and quote_history (every sample whose provider is denied or, made before v11, unknown),
  refuses a database path that does not exist, lists by default, and with `--apply <backup manifest path>` (REQUIRED; it must exist) removes them in one transaction and
  writes an audit row (`provider-data.purged`: by table and provider, with the manifest named). It also refuses to run while an engine or an API holds the database: each
  records its process id in `meta` (`deployment.api`, `deployment.engine`) when it starts, and a process that still exists holds it (EPERM from `kill(pid, 0)` counts as
  existing: it is another user's process; only ESRCH means gone). The same detection makes the engine and the API refuse to start as different modes.
- **Records the purge does not touch (the owner decides, Q-111):** these hold prices that came from a denied provider and are a person's own past records.
  On a public installation today they show what they showed: order-book `snapshots` (CoinDCX book bodies that priced the fills, read for costs); receipts and
  evidence cases (a fill's price, costs and the source named); `pv_orders`/`pv_fills` prices; dispute packs and exports of a person's own trades; Ask's
  stored turns (`ai_calls.sent_json`, which carry the figures sent then); the Record and Activity pages of those trades. The readers behind every price-derived figure read only through the allow-list, and (B-1) the screens that recompute a cost, a "bought at" price, a change or a rate from such a fill are listed below.
- **The mode** is one rule (server/deployment.ts `deploymentMode`): the owner's local review is only a provably local installation, no `QED_PUBLIC_ORIGIN`
  and the API bound to a loopback address (`QED_HOST`, default 127.0.0.1); anything else is public. The mode, why, and the allowed and denied provider ids are
  logged once at start by the engine and the API and shown on the readiness page; the two refuse to start if the other, still running, computed a different
  mode.


### B-1: what shows or computes from a fill's price on a public installation

A fill's price comes from the book or NAV of a provider, recorded in the snapshot the fill points to. On a public installation the screens do not recompute a cost
basis, a "bought at" price, a change or a yearly rate from a fill priced by a provider the installation may not display (or whose snapshot names none): the quantity and
the date stay, and the screen says "not shown: priced by a source this installation may not display". Never a zero, never a stand-in. Local review: nothing changes.
Mechanism: `server/fill-provenance.ts` (`holdingPricedByDenied`), `costHidden` on the holding.

| Reader | Changed? | What it does now, or why it is unaffected |
|---|---|---|
| `fill-provenance.ts` `instrumentsPricedByDenied` | the ONE decision | the instruments of this household with a fill whose snapshot names a provider this installation may not display, or names none (unknown: denied). Every view below asks it; none restates the rule. Local review: empty |
| `valuation.ts` `holdings()` (Home, Grow rows, `/api/home`) | changed | `costHidden`; no cost basis or gain; left out of what was paid and the total change |
| `performance.ts` `withStories` (purchase story, "bought at", why it changed, yearly rate) | changed | replaced by the reason; nothing is worked out |
| `Holdings.tsx` (rows, cards, Worth totals, "Since bought") | changed | shows the reason; totals skip the holding |
| `ai.ts` (the figures sent to the model) | changed | the cost is null with a note |
| `lab.ts` (holdings, lots, tax what-if, realised-this-year exemption) | changed | the holding is not in the lab; its realised gains are not counted toward the exemption; `books.notShown` names it and says totals leave it out |
| `institutional.ts` (client report: holdings, cost, gain, attribution by holding) | changed | the holding and its realised gains are left out; `notShown` says so |
| `tax.ts` `taxStatement` (statement lines, realised gains, charges, tax deducted at source) | changed | the sale's line, its charges and its deduction are left out; the statement's assumptions say "Not shown: ..." and that totals leave them out |
| `tax.ts` `reconcileTax` | changed | compares the shown rows, the lots shown, and the accounts less the entries not shown |
| the `realised` and `lots` tables | read only through the views above | each filters by the one decision |
| `benchmark.ts` `compare` (a benchmark comparison replays the household's fills) | changed | the fills of such an instrument are not replayed; `comparison.notShown` names it; Grow says so |
| `benchmark.ts` `riskEstimate` | examined, unaffected | reads each holding's value and its daily price history (through `allowedSql`); no fill price and no cost |
| `us-returns-data.ts` (US and Indian returns) | changed | such fills are not worked into a return; `notShown` names the instrument. A US fill priced by the synthetic feed, or by Finnhub where it is allowed, is shown as before |
| `programs.ts`, `ideas.ts` | examined, unaffected | read prices only from `daily_values` through `allowedSql`, and quotes through `Market` (which does not return a denied provider's tick); neither reads a fill's price or a cost basis |
| `recon.ts` (the venue's record against the ledger) | examined, unaffected | an integrity check that shows no price: it compares fills with ledger entries |
| `venues.ts`, `execute.ts` (execution) | examined, unaffected | decide and fill on the live market, which a denied provider never reaches; they do not display a past fill's price |
| `/api/data/export`, receipts, evidence, snapshots, dispute packs, Ask turns, the stream's replayed payloads | examined, left: Q-112 | a person's stored records as they were made, and their own export |

**Q-112 (replaces Q-111), complete list for the owner** (a person's own past trade records that show a denied provider's price on a public installation today): order-book `snapshots`;
receipts and evidence cases; `pv_orders` and `pv_fills` prices; dispute packs; `/api/data/export` (carries each fill's price); Ask's stored turns; the Record and Activity pages
of those trades; **Home's and Grow's holding story, cost basis and "bought at" price before this change (now hidden on a public installation, B-1; the underlying ledger
lots remain)**; the lab's tax what-if and the institutional report's cost and gain (still computed from the lots: not hidden); and **the replayed payloads of past events on
the live stream** (an event replayed to a reader carries the figures it carried then).

### B-2: a request through a proxy or tunnel to an installation that thinks it is local

An installation that computes itself as the owner's local review refuses (HTTP 421, code `proxied_local`) any request carrying `X-Forwarded-For`, `Forwarded`, `X-Real-IP` or
`CF-Connecting-IP`, with the cause and the remedy (run it as a public installation, set `QED_PUBLIC_ORIGIN`). Observed before choosing: the owner's review build path
(Vite on 5174 proxying `/api` to 5175, `changeOrigin: false`, no `xfwd`) sends none of the four (an echo server behind a Vite proxy on a scratch port printed none), and the Playwright
stacks reach the API directly from Chrome, which adds none. A public installation is unaffected (it trusts `QED_TRUST_PROXY_HOPS` as before).


### Committed figures derived from providers' histories (not gated; Q-115)

The allow-list sees stored provider rows. It cannot see figures that were worked out from a provider's history and then committed to the repository:
- `server/limits.calibrated.json` holds each instrument's limit (the fall not exceeded in 99.99% of the stated windows of its own history), calibrated by experiment X9 on
  AMFI NAVs (through mfapi), CoinDCX and Binance prices. The limits are shown and used everywhere: "Could fall" on Grow's holdings, the worst case and the floor, the order sheets,
  the capacity line ("QED counts 25% of this fund as at risk"), and the ideas' stress lines. A public installation shows and uses them as on a local review.
- The stress view's "for scale" sentences quote statistics from the same histories (the stress lane is removing its provider-derived sentences on a public installation).
Whether a provider's terms reach such derived parameters is the owner's question (Q-115). They are NOT gated here.

### A household that already holds such an instrument (D-241; `server/stand-in.test.ts`, `server/public-deployment.test.ts`)

Found by test: after the purge and a public start, a holding bought at a denied provider's price was valued at the generator's stand-in price, which has no relation to what it was bought at
(₹3,00,000 of Bitcoin bought at ₹66,01,000 became ₹2,35,378.66 at a synthetic bid of ₹52,09,797.80; the worst case fell from ₹12,912 above the floor to ₹29,294 below it, and the household's own
floor instruction then sold part of it against the generated book; the reviewer's release-12 store showed minus 34% and minus 37% overnight on two holdings).

**Decision (D-241): a stand-in price is never put under a holding bought at a real one.**
(a) A public start is REFUSED, by the engine and the API, while any household holds an instrument with a fill priced by a provider this installation may not use, or by none recorded (BR1: the same decision as `instrumentsPricedByDenied`, one function, `fillKinds` in `deployment.ts`; a holding whose every fill names the generator's stand-in is a practice trade made here and is counted by nobody, so an installation that started empty restarts). One instrument with BOTH kinds of fill in one household can only arise if a permission was recorded and later withdrawn: the start is refused and the message says so (one message: how many households, which instruments,
the ways forward). The purge never touches holdings. The ways forward are the provider's recorded permission (`QED_PROVIDER_PERMISSION_<ID>=approved`, after which nothing is denied and no stand-in
exists for that market) or the owner's decision, which is not built. An empty database starts.
(b) A stand-in's price is labelled synthetic wherever it is shown, stored or sent: a quote's freshness label is "Synthetic", never "Live" (`freshness()` in market.ts); on a public installation that
started empty it fills practice orders placed against it, and nothing else.
(c) Carrying such households on a public installation ("not priced on this installation", outside every total, zero toward the floor, not tradable by an instruction) is NOT built in R15: it goes
to the owner with RISK-046 as Q-116. `stand-in.test.ts` keeps the recorded behaviour of the generator over a holding as the evidence for that question.

### D-252: the refusal is about what is held now
The refusal over holdings (`deniedHoldingsReport`) judges only the fills behind the PRESENT holding: those since the household's position in that instrument was last nil (a running quantity over the fills in time order; earlier fills are closed dealings and count for nothing). Where the running quantity does not reproduce the ledger's balance, the whole history is judged. A held position with no fill recorded is judged by its instrument's own provider. Within the present holding any denied fill refuses it, and a mix of both kinds is refused with the sentence about a permission recorded and later withdrawn (true there).
The screens' marking (`instrumentsPricedByDenied`) stays over the WHOLE history for now: it hides more than it must, never less. A present holding bought wholly here therefore shows "not shown" for its instrument's past dealings if any of them was priced by a source this installation may not display.

### LIVE-1: a generated price never reads as live
`basisFor(...providers)` (`shared/price-rights.ts`) gives a figure's basis from its price's own provider class: "generated" if any price behind it was generated here, else "live" (order sheets, instruction analyses; shown as "generated here: A price generated on this installation, not received from a market"). The static sentences that say where prices come from ("... and live market prices", "holdings at live prices") are built from `pricesStatement` (`deployment.ts`), sent once with the session: presentation mode says generated, a public address that may not show some providers says real where shown and generated elsewhere, the owner's review says live.

### Not sent, and the rest (R3 review)
- **A figure that may not be shown is not sent.** For a holding priced by a denied source, `/api/home` omits `cost` and `nativeCost` from the holding (`performance.ts` `withStories`), not only hides them on the screen;
  the lab, the institutional report, the tax statement and the benchmark comparison leave the holding out of their bodies (tests assert on the response body).
- **Headers (R3-3).** One list in `server/api.ts` (`FORWARDING_HEADERS`): X-Forwarded-For, Forwarded, X-Real-IP, CF-Connecting-IP, Via, X-Forwarded-Proto, X-Forwarded-Host, X-Forwarded-Port, True-Client-IP, X-Client-IP, Fastly-Client-IP
  (an empty value counts). A local installation refuses any of them (421). **No header check can see a raw TCP tunnel** (it adds none): the rule is that a local installation is one nobody else can reach.
- **The purge (R3-4)** checks for a running engine or API from a read-only open (opening for writing migrates the database), before anything is written. `--apply <manifest>` takes only the manifest of a verified backup of THIS database:
  a regular file that parses as the sealed-backup manifest format (`server/sealed.ts`: format, id, purpose, algorithm, sizes and digests), whose named backup file (`<id>.qedbak`, in the manifest's folder) exists with the recorded size and
  SHA-256, whose `source` is this database's file name and whose `schemaVersion` is the schema this database records. Nothing is decrypted. A directory, an empty file, another database's manifest or a tampered backup is refused.
- **The recorded study (R3-5).** `server/lab-research.json` (served at `/api/lab/research`, quoted in the lab's evidence line) rests on the BIS Data Portal (`bis`), the Federal Reserve H.10 and H.15 (`fed-h10`, `fed-h15`) and the Kenneth R. French Data Library
  (`french-data-library`). Each has a rights row; their terms were not read for QED: NOT VERIFIED, so not allowed on a public installation. The route answers 403 `research_not_shown` there and the lab's study line says the study is not shown; with
  each source's permission recorded (`QED_PROVIDER_PERMISSION_BIS=approved` and so on) it is shown.

## What this does not establish

- Whether any provider's terms permit QED's public preview to show its prices (RISK-046 stays open for CoinDCX and AMFI).
- Whether Finnhub's written approval covers display, derived values and storage in the form the owner holds it. The owner's statement
  `QED_FINNHUB_DISPLAY=approved` is trusted; it is not checked.
- Any market other than the six US names: China and Hong Kong, and every other market, have no entry and nothing is allowed for them.
