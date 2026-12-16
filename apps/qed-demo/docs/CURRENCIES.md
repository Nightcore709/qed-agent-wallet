# Currencies across QED's workflows (R15, 28 Nov 2026)

Column (a) is the eight currencies before R15 (INR, USD, EUR, GBP, AED, SGD, JPY, BHD). Column (b) is CNY, CNH and HKD now.
CNY and HKD are ISO 4217 currencies. CNH is the market convention for renminbi deliverable offshore: its own money
(`convention:CNH`), never added to, converted into or priced from CNY. A balance in any currency confers no market access.

Each cell says **works** (with the test or spec that shows it), **refused** (by a stated rule, with the reason the product gives)
or **rupees only** (the same rule, the same refusal). Test files: `U` = server/currencies-cn-hk.test.ts, `C` = chain/test/currencies-cn-hk.test.ts,
`B` = browser/tests/currencies-cn-hk.spec.ts.

**State of the three rates (recorded 28 Nov 2026, server/fx-rates.ts).**
- HKD: the Hong Kong Monetary Authority's 7.8455 Hong Kong dollars to the US dollar (end of day 31 Oct 2026, HKMA Open API, read 28 Nov 2026) crossed at run time with the US dollar's reference in force, as the dinar is built from its peg. Label `historical`, observed at the older of the two dates, shown as published and attributed to the HKMA, with QED's cross labelled QED's own calculation. Terms of use are in README.md (provider notes).
- CNY and CNH: synthetic, each on its own figure (6.65 and 6.66 to the dollar), exactly as AED and SGD are. The official sources are licensed (CFETS central parity; TMA's USD/CNY(HK) via LSEG) or ambiguous (the HKMA "cny" row), so QED does not use them.
- "No reference rate recorded" is still a first-class state, but no currency ships in it. Tests put a currency there with `useRecordedReferences({ CNY: noneRecorded('CNY') })`; the reason the product then gives is:
> "The paper desk gives no quote in CNY: No reference rate for CNY has been recorded. QED does not make one up, derive it from
> another currency's, or route a conversion through a third currency. Until it is, nothing is converted into or out of …; the
> balance itself is held and shown as it is."

**How a synthetic rate is treated, decided by reading how AED and SGD are treated, applied identically to CNY and CNH.**
- Home currency: allowed (AED and SGD are offered; CNY and CNH are too, with the starting figures labelled synthetic). HKD likewise.
- Rupee total: a synthetic line is priced into the total and labelled synthetic on its row (`pricedTotal` does not exclude it).
- Worst case: a synthetic rate counts for nothing ("its rate is synthetic, not a published one"). HKD counts at its rate less the 10% haircut, as the dinar does.
- Desk spread: 75 bps, as the existing crossed or synthetic currencies.

| Workflow | (a) the eight before R15 | (b) CNY, CNH, HKD now |
|---|---|---|
| Personal paper bank: balances by currency, holdings, total in rupees | Works (fx.test.ts, money-api.test.ts). A total needs a rate for every line. | Works (U "side by side", B "Save"): each in its own code, a total in rupees naming each rate and its label. With a rate removed the total is withheld: "No total is given: no reference rate recorded for CNY; …. Currencies are never added without a priced conversion." (U) |
| Receiving and paying within the bank | Works as a conversion into a balance, then payments abroad from it. | Same; receiving is by conversion (U walk). |
| FX desk (rupees to one currency and back) | Works (fx.test.ts). Desk never crosses a third currency. | Works at the shipped rates (B: CNH quotes with its synthetic label on the sheet; U walk with fixture rates: both ways, once each, balanced per currency). With no rate (removed in a test) refused, `no_reference`, above (U). CNY to CNH and every other cross: refused, `pair_not_offered`, "never routes through a third currency" (U). |
| Payees and payments abroad | Works (abroad.test.ts): route, fee, value date, LRS count, in transit then credited. | Works: CNY to mainland China, CNH and HKD to Hong Kong (U "payments abroad"). Refused with no rate (same reason, U). No route pays one in place of another: `route_not_offered` (U). |
| Goals in a foreign currency | Works (fx-goals.test.ts). | Works: counted from the balance; the rupee estimate is replaced by "No estimate in rupees is given for this goal: …" while no rate is recorded (U). |
| Home currency at set-up | USD, EUR, GBP, AED, SGD offered (two places and a recorded rate). JPY, BHD refused: "its smallest unit is not one hundredth". | Offered (two places and a rate, as AED and SGD): CNY, CNH, HKD (U). Refused with no rate: "… cannot be a home currency yet: No reference rate …" (U). |
| Shared workspace (members, roles) | Works: balances are per workspace (workspaces.test.ts). | Works (U "a shared household's foreign balances are its own"). |
| Business workspace: amount bands, member limits, approvals | Works in the home currency; limits and bands are one stated currency (workspaces.test.ts). Fx conversions are bound to the rupee size. | Works (U, three tests, one per currency): a small conversion needs one signature, a large one two; a member over their limit cannot sign ("above your limit of ₹20,000"); the approval names the currency of every figure. As a home currency: bands and limits written in that code (U), once a rate is recorded. |
| Netting between workspaces (paper) | Rupees only. `/api/desk/*` is closed to a household whose home currency is another: `rupees_only`. | Rupees only, same rule. A claim is a rupee figure in paise. |
| Freelance and Earn on paper (escrow, bounties, directory, commerce) | Rupees only, same `rupees_only` route rule (`RUPEE_ONLY` in api.ts). | Rupees only, same rule. |
| Earn on the local chain (proof escrow) | Works in the workspace's treasury token (tINR default). Not tested for the other seven before R15. | Works (C): priced and paid in tCNY, 250.51 at two places; an outside client earns authority in tCNY up to the per-job cap carried from tINR (never more than the default); a client sharing the provider's passkey earns none. |
| On-chain wallet: treasury, reserve, route; set-up by POST /api/vault/currencies/begin | Works for the eight (chain/test/currencies.test.ts, vault-currencies.spec.ts). | Works (C, B): tCNY, tCNH, tHKD, three distinct tokens (distinct addresses and symbols), two places each; deployed on a running chain on first choice; a workspace that exists keeps its addresses and balances (C, including a restart on the same data folder). Pay, convert CNY to CNH, set aside (ring-fence) all at two places (C). |
| On-chain business-style wallet (two members) | Works (threshold signing, owner-options tests). | Works in tHKD: one member cannot approve, both can (C). |
| Limits | Rupee limits; the Liberalised Remittance Scheme ceiling is stated in USD and counted at a USD equivalent. Chain limits in the treasury token. | Same. The ceiling count needs the currency's rate and the dollar's: refused without one (`no_reference`, U). Chain caps are carried from tINR at the genesis ratio, rounded down (C, chain-assets.test.ts). |
| Approvals | Document names the currency of every figure by instrument id. | Same, plus `sizeInstrument` (U walk, business test). |
| Ask | Rupee context only: the model is told "amounts are in rupees" (`ai.ts`). Ask works in rupees. | Rupees only (Ask lane). `resolveWrittenCurrency` and `signCanMean` are available to it. |
| Charts | No chart plots a foreign-currency series. | Same. Compact text "CNH 48k" tested; no axis exists to test. |
| Statements | The statement is the rupee account: a conversion shows its foreign code in its line. No per-currency statement. | Same, with CNY/CNH/HKD codes (U walk, B "passbook"). |
| Receipts | Fill card and the paper fill record, with the currency of each side. | Same (U walk, B "receipt-jpy"). |
| Exports | Person export; amounts in the smallest unit of the currency each record names (note reworded in R15). | Same (U walk reads `fx_fills`). |
| Reload | Works. | Works (U: VACUUM copy re-opened; U: version-10 file; C: restart). |
| Orders in the currency (market access) | None offered in any currency. | An order naming CNY, CNH or HKD is refused: `no_market_access`, "No securities market is offered in …, and holding a balance in it gives no access to one." (U). |
| China and Hong Kong shares and ETFs (R15, lane CNHK) | None (INR, USD, EUR, GBP, AED, SGD, JPY, BHD hold no route into these markets). | Works as a desk of its own, never as access by balance: a Northbound order settles in CNH, a Hong Kong dollar counter in HKD, the RMB counter 80016 in CNH, each paid from a settled balance obtained at the paper FX desk (a rupee household converts first; with no rate the conversion and the order are refused, `no_reference` and `no-fx`: `server/cn-hk-desk.test.ts` "unavailable FX"). Five cash figures per currency (settled, set aside, buying power, unsettled proceeds, withdrawable) and the cash settlement of a sale (Northbound T+1, Hong Kong T+2). CNY (mainland domestic access) is a route with its own identity and is refused for every household: `route-not-allowed`. A balance in CNY, CNH or HKD alone still places no order (`no_market_access`, above). Tests: `server/cn-hk-desk.test.ts`, `server/cn-hk-api.test.ts`, `shared/cnhk/cnhk-rules.test.ts`, `browser/tests/cnhk-journey.spec.ts`. Outside the desk: returns and FX attribution (they wait for the US lane's generalised returns module), dividends, corporate actions. |

## What was closed in R15 phase two

- On-chain wallet currencies (gap): `CHAIN_CURRENCIES` has eleven; tokens deploy lazily on first choice
  (`rail/deploy.ts` `ensureCurrencyMarket`, which already did this for the five added in S5). Nothing about a chain that is
  already running, or a workspace on it, changes.
- Business and shared workspaces: tested, no code change needed beyond the currencies themselves.

## Left open, by a stated rule

- Netting, paper Earn, bounties, directory, commerce: rupees only for every currency.
- Ask: rupee context only.
- Genesis ratios of the three test tokens (7.10, 7.10, 7.80 per tUSD) are synthetic pool seeds, labelled in `shared/chain-assets.ts`;
  they are not reference rates and nothing reads them as one.
