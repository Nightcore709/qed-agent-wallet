# The household stress test: method note (R15, stress lane)

Where: Portfolio lab, `/holdings/lab/stress`; entries from the lab's header and from Grow's comparison tab (under "An estimate of a bad day for what you hold"). Server: `GET /api/lab/stress[?custom=shares-in:-25,fx:10]` (read-only, a member's role), `server/stress.ts` (reads the books), `server/stress-model.ts` (pure: classes, scenarios, arithmetic), `shared/shock.ts` (the one rounding rule). Tests: `server/stress.test.ts`, `server/stress.property.test.ts`, `browser/tests/stress.spec.ts`.

**What it is.** "What if" sums from stated shocks, labelled "Modelled: what-if sums from stated shocks, not a forecast". It gives no probability, no forecast, no "safe", and no trade, proposal or instruction. It stores nothing (a test hashes the database before and after).

## What it answers
For each scenario: your net position before and after (what you hold less what you owe, the figure `overview().netWorth` gives, to the paisa); the loss by holding and by kind (they add up exactly); the worst case before and after against the floor (valuation.ts arithmetic on the shocked values); free to use and what is kept for what is due; and one plain sentence.

## Valuation and scope
Everything the net position counts: bank, fixed deposit, set-asides (bank money in the household's own paper bank: unmoved), fund money in transit and payments in progress (cash, unmoved), tax credits (unmoved), holdings (`holdings()`: funds, Indian shares and ETFs, bonds and bills, US shares and ETFs, paper crypto), foreign balances (`foreignInNet`, the one rate rule `rateProblem`), card and loans (unmoved; a rate rise on a floating loan is NOT modelled). A holding with no price, or a currency with no usable rate, is listed "cannot be stressed: <reason>", never counted as zero loss (the net position leaves it out as well). The blockchain wallet's test tokens are left out, as the net position leaves them out. Foreign lines are rounded one by one while the net position rounds their total once: the gap (a paisa or two) is its own line, "Rounding in the foreign total", unmoved, so the start equals the net position exactly.

## Rounding and agreement with what exists
A loss is the value times the fall, truncated toward zero to the paisa, in integer parts per million (`shared/shock.ts`). This is what `worstCase` already does (`counted - (counted * round(fall*1e6)) / 1e6`). `stress()` for one idea (`shared/ideaEval.ts`) differed: it used `Math.round` on a floating-point product, so it could differ by a paisa from the worst case for the same fall on the same holding. It now calls `fallLoss` from `shared/shock.ts`; the worst case's rule won (test: five values, to the paisa). Several shocks on one holding multiply (a US share's price and the rupee-dollar rate), truncated once. Scenario "Each holding falls by its own limit" reproduces the worst case's figure for a one-fund household to the paisa (test). (R15-FA-21) The scenario applies, class by class, exactly what the worst case applies, read from the same figures: a rupee holding its limit (`HoldingView.limit`), a US share all of it (the worst case counts US shares as zero), foreign money the 10% allowance (`FOREIGN_HAIRCUT_BPS`; within under 2 paise of the worst case's figure because the line's value and the worst case round differently). Tests: one fund and one US share equal the worst case's holdings figure exactly.

## The worst case after a scenario
`gHat` moves in two parts only: holdings after their limits (each non-US holding's shocked value, then its limit, the same formula) and foreign money (each rate moved, then `countedValue`, the product's own function with the 10% allowance). US shares stay at zero in it. If a scenario's fall on a holding is smaller than its own limit, the screen says "your floor's worst case already allows for a bigger fall than this on ...". If the worst case itself is not valid today (stale or missing price), the screen says so beside the verdict.

## Free to use and what is due
Worked out from bank money and what is due (`liquidity()`), so no market scenario moves them, and QED sells nothing to pay a bill. The screen says so rather than showing a changed figure; it also shows the due in 30 days against the bank balance.

## The shocks, their sources and dates
| Scenario | Shock | Basis | Context read from the repository (date) |
|---|---|---|---|
| Indian shares fall 20%, 35% | Indian shares, share funds, equity ETFs | Assumption, not a history | Nifty 50 index fund's worst fall over two NAVs in the Covid crash was 12.9% (`experiments/r7/X9-calibration/results/stress_episodes.csv`, row amfi:120716; computed 22 Nov 2026). Two days, not weeks. |
| Rates +2 points | Bonds and bills by modified duration; debt funds by assumed duration | Assumption | No yield history is stored; size not read from one |
| Gold -15% | Gold funds, gold ETF | Assumption | Gold fund's own limit over two NAVs 16.29% (`server/limits.calibrated.json`, 22 Nov 2026); worst two-NAV fall in Covid window 8.7% |
| Rupee weakens / strengthens 10% | The rupee price of each foreign currency x 1.10 / x 0.90 (US$1 at 93.3558 would cost 102.69 / 84.02) | Assumption | Product's own 10% allowance (`server/foreign-worst.ts`); USD/INR two-fixing limit 4.3% (limits file, ecb:USDINR, 22 Nov 2026) |
| Crypto -50% | Paper Bitcoin, Ether | Assumption | BTC worst 24h fall in the Covid crash 46.7% CoinDCX, 50.6% Binance (X9 `stress_episodes.csv`, 12 Mar 2020) |
| Crypto -80% | same | Assumption | Larger than anything measured in the repository |
| US shares -30%, rupee unchanged / weakening 10% | US shares, US ETFs, the rupee S&P 500 fund; and the dollar rate | Assumption | An equal-weight mix of ten US industry portfolios and Treasuries lost 38.3% (Oct 2007 to Mar 2009) and 18.8% (Mar 2000 to Sep 2002): `experiments/r13-strategies/results/stress_windows.csv`, run 24 Nov 2026 (about 91% shares) |
| Everything at once (with and without the rupee) | Indian shares -35%, US shares -30%, gold -15%, crypto -50%, rates +2 points, rupee +10% (or unchanged) | Assumption | Rupee made to weaken because the R11 study found it falls when US shares fall (correlation -0.40, `docs/research/qed-quant-finance/20261124-portfolio-intelligence.md` line 356). **No correlation is estimated**: the combination is stated, not fitted; it is one day's coincidence of the shocks above, not a prediction that they travel together. |
| Each holding falls by its own limit | Each holding's own limit | From the limits file (calibrated, 22 Nov 2026) or QED's illustrative figure | |
| Your own | Percentages per class | Your figures | |

**Honest gap.** I could not source an Indian-share episode of 20% or 35% from anything in the repository (its Indian-share history is two-NAV falls, not multi-week drawdowns), and I fetched no market data. So these are labelled "An assumption, not a history" on the screen, with the nearest in-repository figure beside them. Naming an episode (for example 2008 or March 2020) would need a primary source read and cited: NOT VERIFIED here.

## Classes (one table, `INSTRUMENT_CLASS` in `server/stress-model.ts`)
Every instrument in `server/registry.ts` has a row and a reason (a test fails when one has none). Shares-in: Nifty index funds, flexi-cap (its foreign part is not separated), NIFTYBEES, Reliance, TCS, HDFC Bank. Shares-us: US shares and ETFs and the Motilal S&P 500 fund (rupee NAV follows the dollar). Gold: gold fund, GOLDBEES (priced in rupees: the rupee scenarios add nothing on top). Crypto: BTC, ETH (shocked on their rupee bid; the rupee scenarios add nothing). Stablecoin: USDT follows the dollar and is not hit by a crypto fall (a failed peg is not modelled). Bonds: TB91, GS2036. Short-debt: liquid, overnight, money-market. Hedged-equity: the arbitrage fund (assumed unmoved by a share shock; a failed hedge is not modelled). Reference: prices and rates, not holdable.

## Duration approximation
Loss = value x modified duration x rise in yield (first order). Bond: modified duration from the instrument's *stated start yield* (6.45%), coupon (6.50%, half-yearly) and maturity (15 May 2036) at today's date, cash flows counted back from maturity. Bill: t / (1 + y t). (R15-FA-20) For a rise in rates the estimate errs on the cautious side (it overstates the loss); the screen says so and, for each bond or bill held, gives the estimate and the exact repricing (28 Nov 2026, +2 points: GS2036 13.96% against 12.81%; TB91 0.449% against 0.447%). Left out: convexity (for +2 points on GS2036 the estimate overstates the loss versus exact repricing by about 1.1 percentage points; test), the yield the price now implies (the registry's yields are synthetic round numbers, not market yields), accrued interest, curve shape (parallel shift only), and reinvestment. Debt funds' durations are ASSUMED (overnight 0.003 years, liquid 0.08, money-market 0.5): nothing in the repository states them.

## Failure modes and limits
Prices may be stale or synthetic (presentation mode): the sums are only as good as them. Scenarios are instantaneous: no recovery, no time to sell, no tax, no costs. Correlations are not estimated. Single-company risk, credit risk (a fund or issuer failing), basis risk, and liquidity are not modelled. A scenario can make the worst case look fine even where a worse one exists: these are named scenarios, not the worst possible.

## NOT VERIFIED
The in-repository "context" figures were read from the files named and not recomputed. No external historical figure was checked. Fund durations are assumptions. The screen was checked by axe (WCAG 2.2 AA) at 1440, 1024, 768, 390 and 320 px in both themes and by keyboard in Chrome only; no screen reader was used. Firefox and WebKit were not run.

## Possible defects found in existing code (not fixed)
None found in VaR/ES/worst-case arithmetic. One difference: `worstCase` does not include money on its way abroad or the dollars of a US sale awaiting payment in the same way the net position does (`foreignHeldWorst` counts `bank:<c>` and `recv:USD`; `foreignInNet` also counts `xb:<c>` and `recv:<c>`), so money on its way abroad counts in the net position but not in the worst case. By design in the comments; noted for the reviewer.

## The owner's own scenario: what odd input does
Empty: no own scenario is added. A sign with no number (`gold:-`, `gold:5%`): refused, naming the text. Above 100 or below -100: read, then refused with 400. A third decimal: refused. Two shocks for one class: refused ("gold is given twice"), not silently the last. An unknown class: refused, listing the allowed ones. A rupee move when nothing foreign is held: valid, changes nothing, and says "nothing you hold would change".

## The price boundary and the "for scale" sentences (round 4)
Each "for scale" sentence is data (`SCALES` in `server/stress-model.ts`) that names the canonical provider ids its figures are derived from. `stressView` shows it only when every id passes `providerAllowedHere` (`server/deployment.ts`; always true on the owner's own local installation, fail-closed on a public one, where an id with no row in `shared/price-rights.ts` is never allowed). Otherwise the scenario shows only "An assumption, not a history." A sentence built only from QED's own parameters stays, and its disclosure says "Built from QED's own parameters". Files and runs are behind "Where this figure comes from"; no sentence a person reads names a file (test).
| Sentence | Providers | Public installation |
|---|---|---|
| Nifty 50 fund two-NAV fall; gold fund limit and fall | amfi, mfapi-history | dropped unless the owner has recorded permission for both (register: AMFI history restricted) |
| Bitcoin 46.7% and 50.6% | coindcx, binance | dropped (CoinDCX derived use is owner-only, clause 2.3(c); Binance terms unread) |
| Dollar-rupee 4.3% over two ECB fixings | frankfurter (ECB rates) | dropped unless its register condition is met; I have NOT read the ECB's or Frankfurter's terms beyond the register's row |
| US industry portfolios 38.3% and 18.8% | french-data-library, fed-h15 | dropped: NOT VERIFIED. The French library's page has a copyright notice and no licence text; the Federal Reserve data's terms were read only in part (experiments/r11-portfolio/README.md); neither has a row in the register |
| Rupee falls with US shares (correlation -0.40) | french-data-library, fed-h10, bis | dropped: NOT VERIFIED (BIS statements allow use with citation, but it has no register row) |
| The 10% allowance, the rate size, crypto -80%, "own limit" | none (QED's own parameters) | stays |
The limits your worst case already shows with each holding (`server/limits.calibrated.json`) are not new displays: the "own limit" scenario applies the same figures the product already shows, and states them as QED's own limits. The tests run both a public and a local environment (`stress.test.ts`).
