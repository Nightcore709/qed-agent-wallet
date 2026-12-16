# Spending: one definition (R15, lane SPENDING)

Code: `shared/spending.ts` (pure arithmetic and words), `server/spending.ts` (reads the ledger), `server/spending-history.ts`
(history kept apart from the ledger), `src/screens/Spending.tsx` and `src/ui/spending.tsx` (the block at the top of Spend).
API: `GET /api/spending`, `GET /api/spending/forecast`, `POST /api/spending/example-history/remove`; `POST /api/household` takes
`exampleHistory: true` (below). Schema v11 part (c): table `spending_history`.

## The definition

Spending in a period is money that left the household for goods, services and costs, counted once, on the date the expense took
effect (the entry's effective time), in the household's home currency, in the household's time zone. It is built from the chart of
accounts, never from entry titles: **spending is the net of postings to accounts of kind `expense`** (`accounts.kind`), because the
ledger is double entry and an expense is booked once, as a debit to an expense account. Whatever settles it never touches one.

| Account code | Kind | In spending? | Why |
|---|---|---|---|
| `exp:spend` | expense | yes | payments, bills, purchases, netting payments, escrow released to the other party |
| `exp:fees` | expense | yes | fees, commissions, conversion fees, abroad-payment fees |
| `exp:interest` | expense | yes | the interest part of a loan instalment; card interest |
| `exp:stamp` | expense | yes | stamp duty on a fund purchase |
| `exp:abroad:<CUR>` | expense (foreign) | yes, at the payment's recorded home amount | see Foreign currency |
| `exp:<token>` (chain test tokens) | expense (other asset) | no, listed apart | valueless test tokens have no home value |
| `bank`, `fd`, `recv:mf`, `tds`, `tcs`, `bank:<CUR>` | asset | no | own money; tax already deducted is a credit |
| `card`, `loan:personal`, `loan:home` | liability | no | repaying a card or a loan's principal settles a debt already counted (or never spending) |
| `clear:pay`, `clear:mf`, `xb:<CUR>`, escrow clearing | clearing | no | money in flight: a payment pending, scheduled or refused has not been spent |
| `goal:*` set-asides, `pos:*`, `trade:*`, `fx:*` | asset / trading | no | own accounts, investments, currency exchange |
| `inc:*`, `eq:opening` | income / equity | no | money in; opening position |

## How each ledger entry kind maps

| Entry kind (where posted) | Postings | Spending |
|---|---|---|
| `payment-sent` (execute.ts) | bank to `clear:pay` | none: pending |
| `payment-settled` (execute.ts) | `clear:pay` to destination (+ `exp:fees` for a charge) | `exp:spend` on the settling date when the purpose is a spend or a bill; none when it repays `card`, prepays a loan, funds `fd` or a goal; the charge is its own fee line |
| `payment-returned`, `payment-reversed` | reverse the above | a reversal after settling is a negative line on the day it arrives |
| `dispute-refund` (owner.ts) | bank to `exp:spend` credit | negative line (refund), its own line |
| `spend` (card purchase, other) | `exp:spend` to `card` or bank | counted on the purchase date; the repayment is a `card` debit, not spending |
| `loan-instalment` (bank.ts) | loan principal, `exp:interest`, bank | the interest only; if the entry has no interest and principal record it is listed apart, never guessed |
| `card-interest` | `exp:interest` to `card` | yes |
| `buy`, `sell`, `fund-units-allotted`, `fund-units-redeemed`, `fund-purchase-*`, `sale-settled`, `fund-redemption-paid` | holdings, `trade:*`, bank, `exp:fees`, `exp:stamp` | fees and stamp duty only; the purchase and sale are not |
| `fx-conversion` | `fx:*`, bank balances, `exp:fees` | the fee; the exchange itself moves own money between currencies |
| `xb-payment` (abroad.ts) | bank (and `bank:<CUR>`) to `xb:<CUR>`, `exp:fees` | fee on the payment date; the payment is in flight |
| `xb-credited` | `xb:<CUR>` to `exp:abroad:<CUR>` | counted on the value date, at the home amount recorded for that payment |
| `netting` | bank, `exp:spend` / `inc:other` | the paying workspace's `exp:spend`; the receiving workspace's side is income |
| `income-salary`, `income-earn`, `paper-topup`, `savings-interest`, `coupon`, `opening` | income / equity | none |
| `goal-release` | goal set-aside to bank | none |
| `chain-*` (chain-books.ts), `chain-closing` | test-token accounts | none in the home currency; any expense posting in a test token is listed apart |

Escrow: the paper escrow books only the earner's side in the household ledger (`income-earn` on release); the on-chain escrow is in test
tokens. A client's money locked in escrow therefore never reaches an expense account until released (`exp:spend`).

Foreign currency: a foreign expense counts at the home amount in the payment's own record (`xb_payments.debit_text`, the rupees that left
at the quote), never at today's rate, and the list shows the original currency and amount beside it. A payment funded from a held foreign
balance records no home amount: it is listed apart and not counted.

Workspaces: every ledger record is keyed by the workspace (`user_id`), so a shared or business workspace's expense is in that
workspace's own spending and never in a member's personal total.

### Entry kinds or postings that could NOT be classified into the home-currency total

1. Expense postings in a non-home asset with no payment record (the chain's test tokens: `exp:tETH` and kin): listed apart, reason given.
2. Foreign expenses funded from a foreign balance (no home amount recorded): listed apart.
3. Loan instalments with no recorded principal/interest split: listed apart; principal is never counted, never guessed.
4. The spread inside a conversion's rate is not booked as an expense, so it is not counted (the fee is). `meta.spreadBps` records it; not used.
5. Anything paid by means QED does not execute and the paper bank does not record (an everyday card or cash purchase) is not in the ledger and cannot be counted: the block says what it counts, from when, wherever the total appears.

## The comparison

"This month so far" is the 1st through today; "the same period last month" is the 1st through the same day number of the previous
month, capped at that month's length (the 31st is compared with 1 to 30). The record covers the whole day on which it begins. If the
earlier period is not fully on record there is no second bar and no zero: the amount, the date the record begins and what is missing are
said. No gaps are recorded by the ledger, so none are ever reported (a gap list exists in `Coverage` for sources that can say). A budget
is shown only if the owner entered one; QED holds none (the profile's spending figure is a planning assumption), so none is shown.

## The forecast (secondary, closed by default)

Scheduled obligations for next month (bills on record due then, the interest part of loan instalments estimated from what is owed now,
subscriptions found in the payment history) are shown apart from estimated everyday spending. History is split by line: bills paid from a
bill, instalment interest and detected subscriptions are scheduled; everything else is everyday. With fewer than three full months the
commitments are used alone and it says so. Otherwise: the median of the last up to six full months with their lowest and highest as the
range, a held-out check on each month that has three before it against last month carried forward, with both mean errors reported.

## History kept apart from the ledger (schema v11 part (c), table `spending_history`)

Dated lines from outside QED's own execution (`source` `example` or `import`). They never post to the ledger and no balance, hold, limit,
planner, certificate, receipt or `recordedSpending` (the RISK-036 comparison) reads them; they feed only the comparison, its list and the
forecast, through the same classification: each line becomes the postings the ledger would have held (`historyPostings`) and what lands on
`exp:` is spending. Every place that shows one says where it came from.

- **Example history.** `POST /api/household` with `exampleHistory: true`, only with the example figures (otherwise 409 `not_example`,
  before anything is opened). `generateExampleHistory` (`server/spending-history.ts`) is the one function the demo seeding calls. It makes
  deterministic practice lines from the first of the month two months before opening up to the opening moment (so the days of the opening
  month before it are covered and the comparison has no hole). It reconciles with the opening position (`reconcileHistory`): the bank, card,
  deposit and both loans, walked forward from the position the history implies, close exactly on the opening position and never go below zero;
  instalments are the profile's figures with principal plus interest equal to them (interest on the balance after the instalment: practice
  convention, not bank.ts's balance-before). It stores nothing if it would not reconcile. Cases: card purchase and its later repayment, refund,
  own-account transfer (fixed deposit to bank), loan instalment with split, fee, foreign-currency purchase with its dated rate, salary
  (kind `income`, not spending, so the bank balance walks). Labelled "example history" in the coverage line, the list and the text alternative.
  `POST /api/spending/example-history/remove` removes it in one step.
- **Import.** The table, `checkHistoryRow` and `addHistoryRow` accept source `import`. The screen is a next step; it would need a file or form
  that maps each line to a kind, a declared covered-from date (coverage for an import starts at its first line today), the original
  currency, rate and rate date on foreign lines, an idempotent reference per line, a preview before anything is stored, and a removal step.
