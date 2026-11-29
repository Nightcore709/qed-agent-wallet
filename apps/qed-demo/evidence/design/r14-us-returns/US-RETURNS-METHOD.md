# US shares returns: how the figures are worked out (R14, 26 Nov 2026)

Code: `server/us-returns.ts` (pure arithmetic), `server/us-returns-data.ts` (reads the books), `src/screens/UsReturns.tsx` (Grow).
Tests: `server/us-returns.test.ts`, `server/us-returns-data.test.ts`, `browser/tests/us-returns.spec.ts`.

All of it is practice: practice trades with simulated dollars, simulated remittance tracking and paper performance. None of it is a
brokerage holding, a remittance or a taxable event.

## Material assumptions

1. **FIFO.** Each US instrument keeps lots from the household's own fills. A lot costs its amount plus its commission. A sale takes the oldest
   lots first; realised gain = amount less commission less the cost of the shares taken. A part-sold lot keeps the rest of its cost exactly
   (R15-FA-19: the part taken is costed as the ledger costs it, by shares sold so far, rounded down, `openLotCost`; until 28 Nov
   2026 it rounded half up, which could differ from the record by a cent), so no cent is made or lost and the figures equal the ledger's. A sale of more shares than the fills show
   marks that instrument "incomplete" and no figure is shown for it.
2. **Pool-average rupee cost.** The US-dollar balance is a pool of dollars with the rupees paid for it (rate and fee, from `fx_fills`). A purchase
   or a conversion back takes the pool's average. Sale money and dividends return at the pool's own average (so a sale never reprices dollars
   still in the pool); with an empty pool they return at the rupee rate of the lots sold. A purchase the pool cannot cover gets no rupee cost
   ("no recorded conversion") and the rupee view is withheld; nothing is guessed.
3. **Reference rate.** Rupee value = dollars x the FBIL reference rate (labelled with its date and source), rounded down, as Grow's headline is.
   A reference rate is not a price anyone can trade at. Synthetic, stale or missing rates give no rupee figure. The rupee gain splits into the
   security effect (dollar gain x average rate paid, to the nearest paisa) and the exchange-rate effect (the rest); they add up exactly.
4. **One-year rule.** The money-weighted annual rate (XIRR, in dollars, actual/365) is shown only when the first cash flow is at least 365
   days old and exactly one rate solves it. Otherwise: "Annualised: not shown, held N days (needs a full year)", or the reason (several rates
   fit, none fits, value not available now).
5. **Rounding.** All money is whole cents or paise. Dividend = shares x per-share amount, rounded half up once on the payment. Rupee values round
   down; the rate is shown to four places.
6. **Corporate actions.** An event list applied by New York date (a fill on the day is after it). The list is empty: there is no verified source,
   so the screen says "No dividends or splits recorded for your holding period" and none is assumed. A split leaving a fraction of a share is
   refused. Withholding tax is not modelled.
7. **Prices.** Holdings are valued at the price the desk shows, with its label (Live, Synthetic). A stale, missing or held-for-checking price
   makes the value, the gain, the total and the rupee figure "not available now", never a stale number presented as current.
8. **Portfolio.** Shares + dollar cash (`bank:USD`) + sale money on its way (`recv:USD`), in US cents; the rupee figure is that total
   translated once. Dollars and paise are never added.

NOT VERIFIED here: the labels Delayed and Last close (not in this branch's price feed); the browser spec had not passed at the time of writing.

## R15 additions

9. **Basis of the headline percentage.** The total-return percentage divides by every dollar ever bought, so dollars recycled through a sale and a
   re-purchase count each time (buy 100, sell 110, buy 110, sell 121 shows 10%, though the money grew 21%). The headline says so in its own line
   ("on $X bought in all, money put in again counted each time"); the yearly rate (money-weighted) is the figure for growth once a year has passed.
10. **The dollar pool** holds only conversions into the US-dollar balance (purpose 'conversion'). Dollars bought for a payment abroad go to the
    in-transit account and never enter it (R15-FA-13).
