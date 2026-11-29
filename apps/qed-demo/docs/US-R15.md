# US shares and ETFs, R15 design note (28 Nov 2026)

Branch `claude/r15-us`. Merged unchanged: `claude/r14-us-fix` (7f8a6c42, containing r14-us-equities) and `claude/r14-us-returns` (05593d42): no
conflicts. Neither branch touched `server/core.ts`, `schema-fixture.ts` or `records.ts`: the US work adds no table or column (it uses the
ledger, `pv_orders`/`pv_fills`, `fx_fills` and `meta`), so there is no schema step of mine and no part to move out of an old step. Production
stays at schema 10.

**The "blank sell page" of 26 Nov.** Not reproduced as a blank page. On an isolated stack `/holdings?sell=xus:SPY#ticket` draws in full (ticket,
Sell chosen, the holding stated). The spec waited for a field "How many shares", but the ticket named it "How many units" for an ETF, so it
hung for 240 s; and Playwright's failure screenshot of this app is a white 1280x860 PNG whenever a test fails (a second, never-navigated page
overwrites the real one: found on a trivial failing spec). Both were taken for a blank page. Fixed: a US ETF is "shares" in the ticket and
the sheet; the spec asserts the sell page's content, the preset and the absence of uncaught page errors. NOT VERIFIED: why the white file is made.

**Also found and fixed on the way.** (1) The chart said "price buyers offer" but drew the last (mid) price for every share, ETF and bill, so
the chart and the quote disagreed by half the spread; it now draws the bid. (2) An idea ("Test an idea") could pick a US ETF and size a dollar
order with rupees (a rupee 10,000 became USD 10,000); US names are no longer offered to the idea tester. (3) A Finnhub quote with no feed-status row
made `usPriceState` throw and so the whole market view; it now reads Unavailable. (4) A synthetic US price the generator stopped publishing read
Synthetic and approvable; it now reads Stale and the sheet cannot be approved.

**Built.** One order-state vocabulary in the sheet ("Order status": Pending, then what follows, or what ends it). The Finnhub attribution as a link
in the sheet and on Grow's idea page, from one register. Five US-dollar cash figures kept apart (settled, set aside, buying power, unsettled
proceeds, withdrawable) in Grow's US portfolio. The provider boundary (`docs/PROVIDERS.md`). Test-stack-only switches `QED_TEST_SYNTHETIC_FREEZE_FILE`
(republish prices unchanged, fresh) and `QED_TEST_SYNTHETIC_PAUSE_FILE` for the securities feed, ignored without `QED_TEST_STACK=1`.

**Tests.** `server/us-journey.test.ts` (exact figures with the hand working in comments), `browser/tests/us-journey.spec.ts` (the whole journey in
Chrome), `browser/tests/in-journey.spec.ts` (the Indian ETF), `us-returns.spec.ts` and `us-equities.spec.ts` (now run and pass).

## The pattern for a resting order (R15-FA-14; the China and Hong Kong lane copies it)
1. Decide once, enforce at every step: the engine's decide() judges an order when it is made and on every pass until it fills; the sheet runs the same decide() at preview (owner.ts engineRefusal), never a second copy.
2. A resting order fills only on a price whose state is usable for filling at that moment: the desk reads the kernel's own price state (venues.ts priceUnusable, us-prices.ts usPriceState). Held, stale, unavailable or delayed prices never fill; the exchange must be open.
3. The order then stays resting with the reason in its note (shown on its record), or is cancelled with the reason; it is never filled.
4. What was checked at decision and can change while it rests is checked again by the engine's code at the fill: the limit, the settled dollars held for it (the hold), the floor, an instruction's authority (an owner's hand order has no instruction to lapse and is not stopped by QED's pause, which stops only what QED does on its own).
5. The Indian exchange takes no resting order, and the fund desk fills at the NAV of the order's own day; neither can rest on a held price. server/resting-fill.test.ts covers the US cases and the Indian refusal.
6. Provider data a deployment may not use never reaches a price the desk decides or fills on (docs/PROVIDERS.md).

## Follow-ups (28 Nov, later)
- **Sheet and engine are one implementation:** the preview runs the engine's decide() on the order about to be signed (owner.ts engineRefusal); a refusal is shown with the engine's reason and the approve control is disabled, for every desk. What an owner may accept knowingly (the floor, the bank's reserve) is still accepted through the signed document and the password, as at execution: the $1,700 case is not refused, it is signed as "below the floor" (server/sheet-engine.test.ts). The execution decides again.
- **How much can go in** (server/capacity.ts, GET /api/capacity, the ticket's line): the largest amount the engine accepts without that knowing acceptance, by search over the sheet builder and decide(); property tested (server/capacity.test.ts).
- **Net position:** US dollars, dollar sale proceeds and US shares count at the dollar's dated reference rate in the net position (valuation.ts foreignInNet), as the financial-fix lane decided; the floor still counts US shares as zero (D-189). Nothing here assumes the old "leave both out" rule.
- **One rate rule:** `rateUnusable` (us-money.ts) for the dollar: for this currency, observed at or before the instant, not synthetic, not lapsed (R15-FA-15).
- **RISK-046:** server/deployment.ts decides what a public address may fetch, store, read and show; see docs/PROVIDERS.md.

## Round 7 (28 Nov): the crypto venue's book, and what a browser showed
- **A denied provider's book is not fetched** (synthetic.ts `bookFetcher`, used by the API's previews and the engine's fills): where this installation may not use a provider (`Market.allows`), or in presentation mode, the crypto venue prices and fills against the generated book; otherwise against the provider's own. Found by reading the order sheet in a browser on a public-by-proxy stack (`QED_TRUST_PROXY_HOPS=1`, which still answers on localhost): every provider denied, yet the sheet said "CoinDCX's order book ... live price", because the venue's own fetch did not ask the register. Test: server/book-source.test.ts; browser: browser/tests/generated-words.spec.ts.
- **Not changed, named:** the venue's rule refresh (`refreshCoindcxRules`, step sizes and minimum order, not prices) still contacts CoinDCX on such an installation.
- **Cost of the part sold** (browser/tests/us-journey.spec.ts, us-returns.spec.ts): the specs now state the ledger's own rule, floor(cost x sold / bought), the lot still held keeping the remainder (server/ledger.ts costSold and openLotCost).
- **Desk fills record the provider of the price they fill at** (server/d252-desks.test.ts): the US desk against a Finnhub price (a stand-in fetch), and the China and Hong Kong desk against a feed whose provider is a real one; each fill's own snapshot names that provider, and a public start refuses it without relabelling.
