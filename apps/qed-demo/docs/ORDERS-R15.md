# Resting orders on the Indian paper desks (R15, orders lane)

The paper exchange (shares and ETFs) and the paper government-securities desk (a Treasury bill and a bond) now take two kinds of order: a
market order (fills at the displayed price now, or is refused) and a limit order, which rests until it fills, expires or is cancelled and may
fill in parts. Both desks are simulations on this installation. The prices are generated here (`DATA_LABEL` in `server/securities.ts`); no
exchange, broker or the Reserve Bank is contacted, and nothing here was executed by one.

## What an order does

- **Placing.** The sheet (`server/owner.ts` `securityOrder`) shows the terms; the owner approves them once with the passkey: instrument, side,
  amount (a purchase) or quantity (a sale), limit price, how long it stands, and the most it can cost with every charge (a purchase's amount
  is an all-in budget). They are in the signed document's parameters; no later fill can exceed them (`server/in-resting.test.ts`, "no fill
  exceeds the signed terms").
- **One copy of every rule.** The sheet shows a refusal only because the engine's `decide()` (`server/policy.ts`) refused the order at preview
  (`engineRefusal`); the checks `in-order-type`, `in-limit-price`, `resting-owner-only`, `in-buy-by-amount`, `market-open`, `funds-available`,
  `holding-available`, the floor and the reserve are the engine's.
- **What is set aside.** A purchase sets aside its whole amount in the bank; a sale sets aside the units. Both are holds on the ledger
  (`placeHold`), so they leave "free to use", count in the same floor, reserve and capacity checks as the US desk's (the money still sits in
  the balance, and every check reads what is *free*), and `GET /api/capacity` reads free money, so it stays true while an order rests. Each
  fill uses up exactly its own cash (price plus its charges) or its own units; what is left is released to the paisa when the order ends for
  any reason (filled, cancelled, expired, matured bill, refused). A sale's unused units are released at once even while the money of an
  earlier part is still on its way (T+1): found by the property test, fixed in `server/execute.ts` `settleOrder`.
- **At every fill** (`PaperSecuritiesDesk.work`): the instrument is still tradable; the desk is open by its calendar; the price is fresh
  (`execMaxAgeMs`, 15 s) and usable (`priceUnusable`: present, not published once a day, above zero, bid not above ask, not held for
  checking); the limit is met by the displayed price (ask at or below a buy's limit, bid at or above a sale's); the desk's own book still holds
  the units for a sale. A resting order that cannot fill stays resting with its reason in its note ("Waiting for the exchange to open.",
  "Waiting for a fresh price.", "The price is not usable for a fill now (Crossed): ...", "Waiting for the price to reach your limit of ..."). It
  never fills on an old price.
- **Part fills.** A resting order fills at most `IN_PART_FILL_PAISE` (Rs 50,000) of value per pass, in whole lots (at least one lot). Each part
  is a fill: its own price (the displayed price at that pass), its own brokerage, statutory charges and stamp duty from the terms table, its own
  settlement date (a sale's money arrives T+1 at 10:00 India time, both desks), its own ledger entry and its own cost lot
  (`openLot`, valued by the shared `openLotCost`). A purchase is complete when the budget cannot buy another lot at the order's own limit price;
  the remainder is released. A sale is complete when every unit is sold.
- **Standing.** "Until I cancel it", "Until the close of today's session" (the desk's own closing time, India time) or a date and time within 90
  days (India time). At that time what has not filled is cancelled and what was set aside is free again (`OrderVenue.expire`; the same code as the
  US desk).
- **Cancel.** The owner can cancel a resting order at any time, from its record or from "Your fills" on Grow. It needs no approval, because it
  only releases what the owner set aside (`cancelAction`, the same path as the US and crypto desks). What has filled stays filled.
- **Instructions.** An instruction does not place resting orders in this release: the engine refuses it (`resting-owner-only`) and the
  instruction-writing page says so (Compose, "Buy").
- **Stop orders: not offered.** The crypto stop order watches a coin's order book and sells at the book when its trigger is seen; the US desk has
  none. These desks have one displayed price and no book, and a trigger must be watched at every price including ones that are held, stale or
  delayed to the same standard as a fill. That is a second mechanism, not a reuse, so it is not built; a stop is refused at the sheet, by the
  engine (`in-order-type`) and by the desk.

## Signed terms, and the days money arrives

- **Every fill is held to the signed terms** (`server/execute.ts` `fillOutsideTerms`, in `settleOrder`): a purchase's price may not be above the
  signed limit, nor its cost with every charge, over all its fills, above the signed amount; a sale's price may not be below the signed limit, nor
  its units over the signed quantity. A fill outside them is not booked: the desk's order is ended, what it set aside is freed, the action fails
  with the reason and the audit log says so. The engine also checks the approval itself (passkey proof, and that the action equals the document)
  before the order rests, so an order on an altered or unsigned approval never rests (`server/in-resting.test.ts`, "the signed terms bind every fill").
- **Each desk marks only its own fills settled** (`OrderVenue.markCashDue`): before, one desk's pass marked every venue's fills as due.
- **R15-FA-18, chosen (a) for 2026, an estimate after it.** The exchange desk's settlement calendar skips weekends and the exchange's CLEARING
  holidays for 2026 (`IN_CLEARING_HOLIDAYS_2026` in `server/securities.ts`; 20 dates, read first-hand on the exchange's own page on 28 Nov 2026,
  which prints no "as on" date and may be amended; `docs/research/lead/20261128-india-holidays-first-hand.md`; `server/in-calendar.test.ts` checks the
  table equals that note's rows). Four clearing holidays are trading days (19 Feb, 19 Mar, 1 Apr, 26 Aug 2026): trading on them is allowed and
  nothing settles. The trading-holiday list (the lead's note holds the 16 dates; since done: the exchange desk now uses it, see "Trading holidays"). Any settlement day after 31 Dec 2026 is labelled an estimate counting weekdays only, because the exchange had published no 2027
  list; no 2027 date is called a holiday. The government-securities desk estimates the same way (its RBI and CCIL lists were not read: NOT VERIFIED).
  Every place that shows an Indian arrival day carries that sentence (`settlementBasis`): the order sheet, the fill's note, the sale record and
  "Sale money on its way". The reviewer's 26 Jan 2027 test expects 27 Jan, which would state a 2027 holiday: it stays failing and is to be restated.

## Charges on an order filled in parts, and trading holidays (R15-FA-22, FA-23)

- **Charges.** Every line (brokerage, exchange and SEBI charges, GST, STT, stamp duty) is its formula applied to the order's cumulative value,
  less what its earlier fills already paid for that line (`securityCostsFor`), so an order costs what one fill of the whole would, to the paisa,
  whatever the split; the brokerage cap "at most Rs 20 an order" holds for the order. The depository charge (Rs 15.34) is "per security per day":
  the first sale of a security on an India day pays it, whichever order it is in; a second order in the same security the same day pays none; an
  order whose parts fill on two days pays it on each day. The signed amount still covers a purchase's most (each fill's price and incremental
  charges fit inside what is left of it), and a sale sets aside units, not money. Proof: `server/in-charges.test.ts` (random splits for the
  exchange desk and the government desk, line by line) and the reviewer's FA-22 test. The sheet's estimate for a sale still shows the one-fill
  figure with the depository charge, an upper bound.
- **Trading holidays.** The exchange desk is shut on the 16 trading holidays of 2026 (`IN_TRADING_HOLIDAYS_2026`, the exchange's page read 28 Nov 2026,
  BSE agreeing; a test checks the table equals the lead's note). A resting order over a holiday keeps resting, with "The exchange is shut today
  for a trading holiday (Christmas). Waiting for it to open." Nothing is known after 31 Dec 2026: later weekdays are treated as open, and the sheet
  and the closed-market text say the list ends there. The Muhurat session of Sunday 8 Nov 2026 is not modelled. The government-securities desk's
  holiday lists were not read (NOT VERIFIED): it keeps weekends only, and says so.

## What is modelled, and where each number comes from

| Item | Value | Source and status |
| --- | --- | --- |
| Exchange hours | 09:15 to 15:30 India time, Monday to Friday | Terms row `rule.exchange.hours` (NSE circular read 24 Nov 2026, status in the terms table). Pre-open, the closing auction and the Muhurat session are not modelled; trading holidays: see above. |
| Government desk hours | 09:00 to 17:00 | QED's own choice for a paper desk (terms row `rule.gsec.hours`); not an exchange or RBI rule. |
| Settlement | T+1, money from a sale at 10:00 India time | Terms row `rule.exchange.settlement`; the 10:00 hour is QED's choice. The bond and bill use the same one day (`settlementDays`), on a weekday-only estimate. Holidays: see FA-18 above. |
| Brokerage, exchange charge, SEBI fee, GST, STT, depository charge, stamp duty | per the terms table at the time of each fill | Each row carries its own status; brokerage and the depository charge are modelled prices, GST on the exchange's charges is NOT VERIFIED (see the rows). Nothing here re-verified them. |
| Part fill size | Rs 50,000 of value per pass | QED's modelling choice (`IN_PART_FILL_PAISE`), so that a resting order can fill in parts on a desk that shows one price and no depth. Not an exchange rule. |
| Limit price unit | rupees and paise (two decimals) | QED's choice. The real tick size of each instrument: NOT VERIFIED, not modelled. |
| Time to fill | each pass of the desk (about once a second while the engine runs) | Not an exchange rule. |

## What is NOT modelled (and no screen says otherwise)

Price bands and circuit limits; real tick sizes; order matching against other participants, queue priority and depth (the paper desk fills at
its displayed price, so a limit order is filled at the price shown, which may be better than the limit, never worse); pre-open and closing
auctions; market holidays; order types beyond market and limit (no stop, stop-limit, immediate-or-cancel variants, iceberg); real order
validity rules (QED's three durations are its own); minimum order values; trade-to-trade segments; whether a real broker would accept an
order out of hours; any price of a real security (all prices are synthetic).

NOT VERIFIED against an official source in this lane: tick sizes, price bands, the exchange's rules on order validity and modification, and
the settlement time of day. Everything in the table above that carries a source is a source the registry already names; nothing was newly read.

## Tests

`server/in-resting.test.ts` (rules, with hand figures, and the conservation property over eight seeded random sequences of place, part fill,
cancel and expiry: ledger, holds, positions and the desk's own book reconcile after every step), `server/resting-fill.test.ts`,
`browser/tests/in-limit-orders.spec.ts` (the journey in Chrome), `browser/tests/in-a11y.spec.ts` (axe, keyboard, widths, both themes).

## A sheet that is open when its price goes stale (R15 follow-up)

When the price an open sheet was built on can no longer be used (its estimate lapsed, or the engine refused it because the price is not fresh),
the sheet says so and offers one control, "Get a current price", which builds the estimate again at current prices (`stalePrice`, Holdings.tsx).
Nothing is re-quoted by itself, and approval stays disabled until the new figures are on the screen.
