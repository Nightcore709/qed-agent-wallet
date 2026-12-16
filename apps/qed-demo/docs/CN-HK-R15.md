# China and Hong Kong paper desk, R15 design note (28 Nov 2026)

Branch `claude/r15-cnhk`. Paper only: no exchange, broker or bank is contacted, nothing real is fetched, and every price is generated
here and labelled synthetic (provider `synthetic-cnhk`, licence "none; synthetic", registered in `shared/price-rights.ts`). No schema
change: orders and fills are `pv_orders` and `pv_fills` (venue `paper-cnhk`), money is the ledger, state is `meta`. Production stays at schema 10.

## What it is

| Part | Where |
|---|---|
| Identities: security, listing, exchange, board, currency, access route as separate ids; eligibility on listing x route x investor with the date of the list it was read from | `shared/cnhk/identity.ts` |
| The rules table: every rule with its source and status (Verified, Hypothesis, Conflict), the configurable values for the unverified ones, the list of what is not modelled | `shared/cnhk/rules.ts` |
| Calendars, sessions and phases (what may be entered and cancelled in each), settlement dates, the T+1 resale date | `shared/cnhk/calendar.ts` |
| Lots, ticks, price limits, the continuous-auction band, order types and the admission check | `shared/cnhk/market-rules.ts` |
| Taxes, levies, fees and the desk's own commission, in integer minor units, each line with rate, side, rounding, source, status | `shared/cnhk/costs.ts` |
| Synthetic prices, the price guard (present, not held, not stale, inside the limit), the boundary record | `server/cn-hk-prices.ts` |
| The venue and accounting: sheet and approval, placing, working orders, part fills, cancel, day expiry, quota, T+1, settlement by route, five cash figures, evidence record, reconciliation | `server/cn-hk-desk.ts` |
| The views and routes (`GET /api/cnhk`, `POST /api/cnhk/sheet`, `/order`, `/orders/:id/cancel`) | `server/cn-hk-api.ts`, small additions in `server/api.ts` |
| The screen, at `/holdings?market=china-hk` (a link on Grow) | `src/screens/ChinaHk.tsx`, `src/styles/screens/cnhk.css` |

## Routes and what a household can do

- Northbound Shanghai Connect and Shenzhen Connect, settled in CNH. Hong Kong listings on HKEX in HKD; the RMB counter 80016 in CNH.
- Mainland domestic access (CNY) is a route with its own identity, refused for every household with the reason: it is for investors
  resident in mainland China and QED opens no such household.
- The route is on every quote, sheet, order, record and receipt. The same share by two routes is two orders with different rules.
- A balance in CNH or HKD alone makes nothing tradable: the route and the listing's eligibility do. Orders are paid only from a settled
  balance in the settlement currency; a rupee household first converts at the paper FX desk. With no rate recorded the conversion is refused
  and so is the order (`no-fx`).

## One check, at placement and at every fill

`CnhkDesk.blockerAt` is the only place conditions are decided. It runs when a sheet is prepared, when an order is placed and at every
fill. A resting order fills only when every condition holds at that moment: the approval is still in force, the household is not paused,
eligibility on the Stock Connect list in force that day, the session is in a phase that matches orders, the price is present, not held for
checking, not stale and inside the daily limit, the limit is reached, the order is inside the band, the day's quota covers a buy, the T+1
rule releases the shares for a sale, the settled money set aside is there, a rate exists for the currency, the order is inside QED's cap,
and the household's floor (the engine's own `worstCase` and `countedValue`) still holds. An order that cannot fill stays resting with the
reason (code and words) recorded on it and shown, until its day expiry or a cancel. It is never filled. A test per condition changes it
between placement and fill (`server/cn-hk-desk.test.ts`, "a resting order fills only when every condition still holds at the fill").

## What is real rule, Hypothesis, synthetic, not modelled

- **Verified rules, applied as stated:** Northbound limit orders only; sessions and the two no-cancel windows; lots (100; STAR 200 then
  1; odd lots sell only) and maximum quantities; ticks 0.01 and 0.001; daily limits 10% and 20%; the continuous band; T+1 resale for
  A-shares and T+0 in Hong Kong; securities on T and cash on T+1 for Northbound, T+2 in Hong Kong; the net-buy quota of RMB 52 billion per
  Connect; the board rule for STAR and ChiNext; mainland stamp duty 0.05% on the seller (ETFs exempt); the CSRC, China Clear and HKSCC
  fees; Hong Kong stamp duty 0.1% each side rounded up (ETFs exempt), SFC, AFRC and exchange fees; the six Hong Kong board lots and the
  seven Northbound statuses read on 28 Nov 2026 from the lists updated 27 Nov 2026; no 2027 calendar.
- **Hypothesis or Conflict, a named configurable value, carried to the screen as a rule the research could not confirm** (`CONFIG` in `shared/cnhk/rules.ts`): whether 12:00-13:00
  in Hong Kong trades (Conflict; default closed); the sub-times of the Hong Kong pre-opening; the second phase of the Hong Kong spread
  reduction and every band of the spread table outside 10-50 (pre-reform values from memory); the ETP spread table (the equity table is
  used as a placeholder); the 10% risk-warning limit; the ETF handling fee (Conflict; the higher 0.004% is used); the refusal of a buy
  the remaining quota cannot cover; rounding of mainland fee lines and of limit prices to a tick; RMB stamp duty rounding.
- **Synthetic:** every price, the depth at the touch, the remaining daily quota, and the paper desk's commission (0.10%, at least 5.00
  CNH or 10.00 HKD).
- **Not modelled** (refused, or not charged, with those words; the list is `NOT_MODELLED`): dividends, withholding and capital-gains tax,
  corporate actions, the mainland after-hours session, the Hong Kong closing auction session and the volatility control mechanism, Hong Kong
  odd lots, enhanced and special limit orders, market orders, Northbound on a Hong Kong half day, 2027 and Hong Kong closures other than
  25 Dec 2026, the settlement banks' calendar, the HKSCC money-settlement fee, ChiNext price bands, and the uncrossing of call auctions
  (orders in an auction are held and match at the touch once continuous trading begins).

## How it plugs into the shared engine work (merged from claude/r14)

1. **Capacity.** `server/capacity.ts maxOrder` hands `xcn:` and `xhk:` instruments to `cnhkCapacity` (a two-line hook, the only edit there): the largest order the desk's own check accepts, searched in whole lots, with a plain sentence for what binds (money, quota, cap, floor, per-order maximum); a sale is what is free after T+1. Test: `server/cn-hk-api.test.ts`.
2. **Returns and FX attribution.** `server/cn-hk-returns.ts` feeds the shared `computeReturns` the desk's fills in CNH or HKD, the FX desk's conversions as the pool, the bid for the value now and the reference rate only when `rateUnusable` allows it. CNH's rate is synthetic, so a CNH holding is shown in CNH with that reason and is not counted in the worst case or net position; HKD gets a rupee figure with the security and currency effects apart (they add to the gain). Test: `server/cn-hk-returns.test.ts`.
3. **Data rights by deployment.** Prices enter the desk only through `gateFeed` (`server/cn-hk-api.ts`), which withholds a quote whose provider `server/deployment.ts providerMay` does not allow for display, storage and derived use. `synthetic-cnhk` (rights `none`) is registered in `shared/price-rights.ts`, so a public installation needs no change.

## Not integrated, stated

The desk is outside the action engine (`policy.decide`, `execute.ts`, `owner.ts buildOrder`), as the FX desk is. D-215 asks that a desk's rules live in checks the engine runs; here they live in one desk function, `CnhkDesk.blockerAt`, which runs at the sheet, at placement and at every fill (eligibility on the list in force that day, the board's investor rule, session and phase, price state, the limit, the band, lot and tick, quota, T+1, money set aside, the rate, cap, floor, pause and the approval), but it is not the engine's `decide`. The desk applies the household's floor and pause with the engine's own `worstCase` and `countedValue`, and the owner's passkey through the approvals table (purpose `cnhk-order`). Holdings here are not registered instruments, so the rupee Holdings table, tax statement and worst-case holdings list skip them; the CNH and HKD cash they cost counts as foreign balance does. Autonomous instructions cannot trade here.

The securities desks' tick (`PaperSecuritiesDesk.tick`) sets `pv_fills.cash_done` on every venue's fills once their time has come. This desk therefore decides settlement by the ledger entry `cnhk:cash:<fill>`; any future desk that relies on `cash_done` has the same hazard.

## Every check the engine's `decide()` makes (server/policy.ts), and where this desk makes it

The desk is outside the action engine (D-215 rule 1). One copy of every rule runs at the sheet, at placement and at every fill, in `CnhkDesk.blockerAt` (server/cn-hk-desk.ts, line numbers as of the commit that wrote this table). `server/cn-hk-policy-table.test.ts` fails when `policy.ts` gains a check this table does not list.

| Engine check | Here |
|---|---|
| `authority-in-date` | Not applicable: an instruction's, payment's or commerce purchase's check; no such order can reach this desk |
| `authority-on-record` | Not applicable: an instruction's, payment's or commerce purchase's check; no such order can reach this desk |
| `authority-signed` | Not applicable: an instruction's, payment's or commerce purchase's check; no such order can reach this desk |
| `book-can-fill` | Not applicable: a crypto purchase's check (the order book must be able to fill it); no crypto order reaches this desk |
| `commerce-is-a-spend` | Not applicable: an instruction's, payment's or commerce purchase's check; no such order can reach this desk |
| `duplicate-payment` | Not applicable: payments only; a duplicate order is the same approval, which `place` returns as the same order |
| `figures-exact` | `decide()` `figuresExact` (R17 LEDGER: a purchase is decided on exact figures or refused, in plain words, before any figure is computed; a sale is never asked) |
| `floor-can-be-evaluated` | Not applicable: an instruction's, payment's or commerce purchase's check; no such order can reach this desk |
| `funds-available` | `blockerAt` L270 (settled balance in the settlement currency, less what is set aside, plus this order's own hold) |
| `holding-available` | `blockerAt` L250-258 (`sellable`: held, less T+1-locked lots, less what other open sales set aside) |
| `in-buy-by-amount` | Not applicable: a check of the Indian paper desks' order form (a buy there states a rupee amount). Chinese and Hong Kong orders are by quantity in whole lots; `admit` L241 enforces the lot rules |
| `in-limit-price` | `blockerAt` L241 `admit` (tick, daily limit, band, 5x rule) and L247 `marketable`: this desk's counterpart of the Indian desks' check that a limit price is stated to the paisa |
| `in-order-type` | `blockerAt` L241 `admit` (Northbound limit only; Hong Kong limit, at-auction limit, at-auction; others `not-modelled`): this desk's counterpart of the Indian desks' check of market or limit |
| `instrument-in-scope` | Not applicable: an instruction's, payment's or commerce purchase's check; no such order can reach this desk |
| `instrument-tradable` | `blockerAt` L231 `routeAccess` (listing on this route, on the Stock Connect list of that day, board rule, sell-only) |
| `market-open` | `blockerAt` L238 and `admit` L241 (session, phase, entry and cancel windows, calendar, 2027 refused) |
| `nav-on-record` | Not applicable: funds only |
| `new-payee-wait` | Not applicable: an instruction's, payment's or commerce purchase's check; no such order can reach this desk |
| `not-more-than-owed` | Not applicable: an instruction's, payment's or commerce purchase's check; no such order can reach this desk |
| `not-stopped` | `blockerAt` L229 (`stop_at`), at the sheet, placement and every fill |
| `owner-approved` | `blockerAt` L225 `approvalProblem` (the engine's `approvalProof`, the signed terms equal the order, the stand-until time) and `place` (`approvalProof` first, then `consumeApproval`) |
| `payee-as-signed` | Not applicable: an instruction's, payment's or commerce purchase's check; no such order can reach this desk |
| `payee-in-scope` | Not applicable: an instruction's, payment's or commerce purchase's check; no such order can reach this desk |
| `price-agrees-with-independent-source` | Not applicable: the synthetic series has no second independent source to compare with |
| `price-fresh` | `blockerAt` L235 `priceState` (present, not held, not older than 15 s, inside the daily limit) |
| `program-active` | Not applicable: an instruction's, payment's or commerce purchase's check; no such order can reach this desk |
| `purchase-on-record` | Not applicable: an instruction's, payment's or commerce purchase's check; no such order can reach this desk |
| `reference-rate-usable` | `blockerAt` L263 `homeSize` through `rateUnusable` (fx-rates.ts), a buy only |
| `resting-owner-only` | Not applicable: it stops an instruction's order from resting on the Indian desks; no instruction's order can reach this desk at all (every order here is the owner's, placed on a passkey approval: `place`) |
| `run-approved` | Not applicable: an instruction's, payment's or commerce purchase's check; no such order can reach this desk |
| `set-aside-is-the-goals` | Not applicable: an instruction's, payment's or commerce purchase's check; no such order can reach this desk |
| `size-known` | `blockerAt` L262-263 (a buy cannot be sized without a price and a rate) |
| `started-in-time` | Not applicable: an instruction's, payment's or commerce purchase's check; no such order can reach this desk |
| `stays-liquid` | `blockerAt` (`reserveAt`, the engine's own `staysLiquid`) when the household's own bank account pays, which is when its home currency is the settlement currency: at placement on the sum set aside, at every fill on the order's own money counted back and then spent; refusal code `reserve` (R17, the floor lane: until then a Hong Kong dollar household's buy was held only to the balance). Not applicable when the order is paid from a CNH or HKD balance held beside the bank account: that balance is not what the reserve protects |
| `swp-needed-by` | Not applicable: systematic withdrawal plans only |
| `swp-reserve` | Not applicable: systematic withdrawal plans only |
| `us-buy-by-amount` | Not applicable: Chinese and Hong Kong orders are by quantity in whole lots; `admit` L241 enforces the lot rules |
| `us-home-currency` | `blockerAt` L263 `homeSize` (rupee or settlement-currency home only; others refused `home-currency`) |
| `us-instrument-in-scope` | `blockerAt` L231 (the sixteen listings only; `routeAccess` refuses any other route or listing) |
| `us-limit-price` | `blockerAt` L241 `admit` (tick, daily limit, band, 5x rule) and L247 `marketable` |
| `us-order-in-dollars` | `blockerAt` L225: the order carried out must equal the signed terms, which state the currency (`canonical(doc.terms) === canonical(t)`), and L231 `settlementCurrency` |
| `us-order-type` | `blockerAt` L241 `admit` (Northbound limit only; Hong Kong limit, at-auction limit, at-auction; others `not-modelled`) |
| `us-order-within-cap` | `blockerAt` L265 `orderCapMinor` |
| `us-owner-only` | Not applicable as a check: the desk has no instruction or purchase path; only `place` on an approval can create an order |
| `us-price-live` | `blockerAt` L235 (the same `priceState`; Synthetic is the desk's only provider) |
| `version-live` | Not applicable: an instruction's, payment's or commerce purchase's check; no such order can reach this desk |
| `within-day-limit` | Not applicable: an instruction's, payment's or commerce purchase's check; no such order can reach this desk |
| `within-month-limit` | Not applicable: an instruction's, payment's or commerce purchase's check; no such order can reach this desk |
| `within-run-count` | Not applicable: an instruction's, payment's or commerce purchase's check; no such order can reach this desk |
| `within-run-limit` | Not applicable: an instruction's, payment's or commerce purchase's check; no such order can reach this desk |
| `worst-case-stays-above-floor` | `blockerAt` L271 `worstCase` and `countedValue` (the engine's own) |
| `worst-case-stays-above-floor-with-later-dues` | `blockerAt`: at placement the same comparison less `dueLater` (what is on record to fall due after the worst case's 30 days and inside the 150 days the reserve looks at); at every fill `floorLaterVerdict` (the engine's own). The owner's acceptance of going below the floor covers both figures (R17, the floor lane) |

## Commission and the set-aside, stated

- **Commission.** QED's own modelled figure; no exchange, clearing or rules source states a broker commission, so it has no source status (it is labelled "modelled", never Verified). The minimum is **per order**: the order's total commission is the larger of the minimum (5.00 CNH, 10.00 HKD) and 0.10% of everything it filled. Each part fill is charged the difference between that figure on the cumulative value and what earlier parts paid (never negative), and the same cumulative-difference rule applies to every other charge, so an order costs the same filled in any split (`server/cn-hk-parts.test.ts`, a property over random splits, and the review's CNH 100,000.00 example: 100.00 of commission, not 104.90). Each fill's record carries the amount charged on that part and the cumulative figure. The sheet states the rule on the commission line.
- **The set aside.** A buy sets aside the most it could cost at the limit price with every charge, plus one minor unit for each whole lot (for rounding each part fill's value up). The sheet shows the figure ("Set aside for this order") and says it can be more than the order will cost. It is also the most signed: no fill goes beyond it. Every end (filled at once or in parts, cancelled before or after a part fill, expired, or cancelled while one of the twelve fill conditions blocks it) releases the rest exactly, tested to the minor unit in CNH and HKD with the other currency untouched.

## One rule for sale proceeds on their way, and money on its way abroad (worst case)

Written once, in `server/foreign-worst.ts` (`foreignHeldWorst`), and tested in `server/worst-proceeds.test.ts` with a household holding proceeds in USD, HKD and CNH together:

- Sale proceeds on their way (`recv:<currency>`: US dollars, Hong Kong dollars, CNH) are added to that currency's balance and counted with it, by the one rate rule (`rateUnusable`): rupees = held x the reference rate, floored; then the 10% haircut, floored. A currency whose rate is unusable or synthetic adds nothing and its line is listed with the reason (CNH's is always synthetic, so CNH proceeds and CNH cash are both "not counted").
- Money on its way abroad (`xb:<currency>`) is NOT counted, the cautious side, as a rupee payment in progress is. The worst case names it: one line per currency, "Money on its way abroad in <currency>: not counted", with the amount.
- The worst case counts China and Hong Kong shares as zero and says so; the net position counts a holding with the money beside it by the same rule (`server/cn-hk-net.test.ts`).

## Final round (29 Nov): the journey, households and the desk's scope

**Outside the desk, in one line (also on the page):** dividends, company actions (splits, rights, suspensions), mainland domestic access (a route that is refused for every household), Hong Kong odd lots, enhanced and special limit orders, market orders, the mainland after-hours session and the Hong Kong closing auction. This is a simulated desk: prices are generated on this installation, nothing is sent to an exchange or a broker, and no real money moves. Hong Kong's 12:00-13:00 hour is carried to the page as a rule the research could not confirm, where it bears on an order (the refusal and the session card quote it) and under "How this market works".

**Households.** A rupee household may use every market (it changes rupees at the paper FX desk first). A household whose home currency is HKD may use the Hong Kong dollar listings, and one whose home is CNH the listings settled in CNH, each paid from its own bank account in its own currency with no rupee figure. USD, CNY and every other home currency have no market open, because QED never converts one foreign currency into another; the page says so once and shows no ticket. No figure is written with a bare yen sign: CNH and CNY are named by their codes. Rounding is the currency's own (`server/cn-hk-households.test.ts`).

**Journey, step by step** (`server/cn-hk-journey.test.ts`, one test per step, for Shanghai, Shenzhen and Hong Kong): instrument identity and board; investor eligibility; buy against sell-only; sessions and holidays; lot sizes; tick sizes; price limits; order restrictions; partial fills; cancellation; the T+1 resale restriction; settlement and when cash is available; costs and fees; the FX attribution; evidence and reconciliation. The Chrome specs `cnhk-journey.spec.ts` and `cnhk-households.spec.ts` drive the page.

**For Home (not edited here):** one sentence, and the figures it should show, for a rupee household that holds China or Hong Kong shares. Sentence: "China and Hong Kong shares: worth about ₹X at today's reference rate; shares in CNH are listed, not counted." Figures: `GET /api/cnhk` `holdings[]` gives, for each holding, `homeValue` (paise, null when the currency has no usable rate: CNH today) and `why`; the net position already includes the HKD holdings through `foreignInNet`.
