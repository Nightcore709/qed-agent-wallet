# Every-control coverage report

Generated 2026-11-28T10:46:43.155Z by `browser/coverage/report.ts` from `controls.json` (inventory run 2026-11-28T10:23:59.008Z on http://localhost:6760, passkey sessions, widths 1440 and 390 px) and 1419 recorded events from 8 journeys (<repo>/apps/qed-demo/browser/results/coverage).
**The "exercised" figures are only as wide as the journeys that were run with recording on** (QED_COVERAGE=1 for an existing spec; the r15-walk specs always record). This report does not claim a control is untested because no recorded journey reached it: it says no recorded journey did.

## Counts

| | |
|---|---|
| Accounts inventoried | 9 (returning, dollar, shared.owner, shared.member, business.owner, business.operator, business.viewer, freelance.worker, separate) plus the signed-out pages |
| Routes inventoried (patterns) | 46 (59 dynamic route visits had no record to open on some account) |
| Page visits | 738 |
| Distinct controls (identical repeated rows counted once; shell controls once under `*`) | **1566** |
| Exercised by a recorded journey | **272** |
| Not exercised by any recorded journey | **1294** |
| With no accessible name | **0** |
| Dead (enabled, visible, no handler, link or native behaviour) | **0** |
| Pages with sideways scroll | 0 |
| Pages with a script error, console error or HTTP 5xx/4xx (other than 401, 404, 409) | 4 |
| Touch targets under 24 x 24 px at 390 px (WCAG 2.2 SC 2.5.8 minimum, links inside text excluded) | 70 |
| Further targets under 44 x 44 px at 390 px (the design guidance, not a failure of 2.5.8) | 823 |

### Journeys that were recorded

- r15-walk dollar (7 events)
- r15-walk first-time (26 events)
- r15-walk returning (120 events)
- r15-walk shared.admin (9 events)
- r15-walk sweep business.owner (320 events)
- r15-walk sweep freelance.worker (306 events)
- r15-walk sweep returning (308 events)
- r15-walk sweep shared.owner (323 events)

## States reached per route

`M` = a journey marked it (reachedState); `a` = the page's text matched the state's words in the inventory (a heuristic: read the match in controls.json before relying on it); `.` = not reached. "normal" means the page drew its heading.

| Route | normal | empty | pending | refused | expired | interrupted | failed | recoverable |
|---|---|---|---|---|---|---|---|---|
| `/` | M | M | a | a | a | . | . | a |
| `/ (sign-in)` | a | . | . | . | . | . | . | a |
| `/ (sign-up)` | a | . | . | . | . | . | . | a |
| `/activity` | a | M | M | M | M | a | M | M |
| `/ask` | a | M | a | M | . | . | . | a |
| `/auth/google/callback` | a | . | . | . | . | . | . | . |
| `/dev/outbox` | a | . | . | . | . | . | . | . |
| `/earn` | a | M | M | . | M | . | . | M |
| `/earn/bounties` | a | a | a | a | . | . | . | a |
| `/evidence` | a | a | . | a | . | a | a | . |
| `/evidence/:id` | a | . | a | a | . | a | a | . |
| `/holdings` | a | a | a | a | . | . | . | . |
| `/holdings/idea` | a | a | . | . | . | . | . | . |
| `/holdings/lab` | a | a | . | . | . | . | . | . |
| `/instructions` | a | a | a | . | . | a | . | a |
| `/instructions/:id` | a | a | a | a | . | a | a | a |
| `/instructions/:id/amend` | a | a | a | a | . | . | . | a |
| `/instructions/new` | a | . | a | . | . | . | . | a |
| `/judge` | a | a | a | a | . | . | a | a |
| `/more` | a | . | . | . | . | . | . | a |
| `/no-such-page` | a | . | . | . | . | . | . | a |
| `/notifications` | a | a | a | a | a | . | a | a |
| `/passbook` | a | M | . | . | . | . | a | . |
| `/pay` | a | a | a | a | . | . | . | a |
| `/protect` | a | a | a | a | . | a | . | a |
| `/readiness` | a | a | a | a | . | . | a | a |
| `/receipts/:id` | a | . | a | . | . | . | . | . |
| `/record/:id` | a | M | a | . | . | . | . | a |
| `/record/:id/pack` | a | . | a | . | . | a | a | a |
| `/recover` | a | . | . | . | . | . | . | . |
| `/reset-password` | a | . | . | . | . | . | . | . |
| `/safeguards` | a | a | a | a | . | . | . | a |
| `/save` | a | a | a | . | . | . | . | . |
| `/security` | a | . | a | . | a | . | . | a |
| `/tax` | a | a | . | a | . | . | . | . |
| `/vault` | a | a | a | . | . | a | . | a |
| `/vault/convert` | a | a | . | . | . | . | . | a |
| `/vault/lab` | a | a | . | a | . | . | . | a |
| `/vault/mandate` | a | a | . | . | . | a | . | a |
| `/vault/policy` | a | a | . | a | . | a | . | a |
| `/vault/records` | a | a | . | a | . | . | . | a |
| `/vault/runs` | a | a | a | . | . | . | . | a |
| `/vault/treasury` | a | a | a | . | . | a | . | a |
| `/verify-email` | a | . | a | . | . | . | . | . |
| `/workspace` | a | a | M | M | . | . | . | a |
| `/workspace/desk` | a | a | . | . | . | a | . | a |

Routes reaching each state (of 46): normal 46 (1 marked); empty 32 (6 marked); pending 27 (3 marked); refused 20 (3 marked); expired 5 (2 marked); interrupted 12 (0 marked); failed 9 (1 marked); recoverable 32 (2 marked).

States **not reached on any route**: none.

### Routes with nothing to open

- returning: /holdings/idea/:id
- returning: /vault/job/:id
- dollar: /receipts/:id
- dollar: /holdings/idea/:id
- dollar: /vault/job/:id
- shared.owner: /instructions/:id
- shared.owner: /instructions/:id/amend
- shared.owner: /record/:id
- shared.owner: /record/:id/pack
- shared.owner: /receipts/:id
- shared.owner: /evidence/:id
- shared.owner: /holdings/idea/:id
- shared.owner: /vault/job/:id
- shared.member: /instructions/:id
- shared.member: /instructions/:id/amend
- shared.member: /record/:id
- shared.member: /record/:id/pack
- shared.member: /receipts/:id
- shared.member: /evidence/:id
- shared.member: /holdings/idea/:id
- shared.member: /vault/job/:id
- business.owner: /instructions/:id
- business.owner: /instructions/:id/amend
- business.owner: /record/:id
- business.owner: /record/:id/pack
- business.owner: /receipts/:id
- business.owner: /evidence/:id
- business.owner: /holdings/idea/:id
- business.owner: /vault/job/:id
- business.operator: /instructions/:id
- business.operator: /instructions/:id/amend
- business.operator: /record/:id
- business.operator: /record/:id/pack
- business.operator: /receipts/:id
- business.operator: /evidence/:id
- business.operator: /holdings/idea/:id
- business.operator: /vault/job/:id
- business.viewer: /instructions/:id
- business.viewer: /instructions/:id/amend
- business.viewer: /record/:id
- business.viewer: /record/:id/pack
- business.viewer: /receipts/:id
- business.viewer: /evidence/:id
- business.viewer: /holdings/idea/:id
- business.viewer: /vault/job/:id
- freelance.worker: /instructions/:id
- freelance.worker: /instructions/:id/amend
- freelance.worker: /record/:id
- freelance.worker: /record/:id/pack
- freelance.worker: /holdings/idea/:id
- freelance.worker: /vault/job/:id
- separate: /instructions/:id
- separate: /instructions/:id/amend
- separate: /record/:id
- separate: /record/:id/pack
- separate: /receipts/:id
- separate: /evidence/:id
- separate: /holdings/idea/:id
- separate: /vault/job/:id


## Where the gaps are (distinct controls not exercised, by route)

| Route | Distinct | Exercised | Not |
|---|---|---|---|
| `/judge` | 70 | 0 | 70 |
| `/save` | 74 | 5 | 69 |
| `/holdings` | 78 | 12 | 66 |
| `/` | 79 | 15 | 64 |
| `/security` | 75 | 12 | 63 |
| `/safeguards` | 66 | 12 | 54 |
| `/protect` | 64 | 12 | 52 |
| `/pay` | 56 | 7 | 49 |
| `/vault/treasury` | 59 | 12 | 47 |
| `/vault` | 55 | 12 | 43 |
| `/instructions/:id/amend` | 43 | 0 | 43 |
| `/vault/runs` | 41 | 0 | 41 |
| `/earn` | 60 | 20 | 40 |
| `/vault/lab` | 38 | 0 | 38 |
| `/activity` | 48 | 11 | 37 |
| `/evidence/:id` | 36 | 0 | 36 |
| `/earn/bounties` | 35 | 0 | 35 |
| `/evidence` | 46 | 11 | 35 |
| `/vault/policy` | 46 | 12 | 34 |
| `/workspace` | 44 | 11 | 33 |
| `/instructions/:id` | 32 | 0 | 32 |
| `/holdings/lab` | 30 | 0 | 30 |
| `/readiness` | 41 | 11 | 30 |
| `/vault/mandate` | 42 | 12 | 30 |
| `*` | 39 | 10 | 29 |
| `/vault/convert` | 41 | 12 | 29 |
| `/vault/records` | 41 | 12 | 29 |
| `/workspace/desk` | 33 | 12 | 21 |
| `/instructions/new` | 16 | 0 | 16 |
| `/record/:id` | 11 | 0 | 11 |
| `/no-such-page` | 9 | 0 | 9 |
| `/ (sign-up)` | 9 | 0 | 9 |
| `/ (sign-in)` | 9 | 0 | 9 |
| `/receipts/:id` | 9 | 0 | 9 |
| `/passbook` | 15 | 7 | 8 |
| `/record/:id/pack` | 8 | 0 | 8 |
| `/holdings/idea` | 7 | 0 | 7 |
| `/notifications` | 17 | 11 | 6 |
| `/ask` | 10 | 4 | 6 |
| `/more` | 5 | 0 | 5 |

## Controls not exercised by any recorded journey

### `/judge` (70)

- `/judge` link "Activity" [activity pages; returning, dollar, shared.owner]
- `/judge` link "Statement" [activity pages; returning, dollar, shared.owner]
- `/judge` link "Tax statement" [activity pages; returning, dollar, shared.owner]
- `/judge` link "Evidence" [activity pages; returning, dollar, shared.owner]
- `/judge` link "All evidence" [from objective to evidence; returning, dollar, shared.owner]
- `/judge` disclosure "Expert detail" [what you want, and the authority you already signed; returning, dollar, shared.owner]
- `/judge` link "Open its evidence case" [what you want, and the authority you already signed; returning]
- `/judge` textbox "Your objective, in your words" [form; returning, dollar, shared.owner]
- `/judge` button "Ask QED's model" [form; returning, dollar, shared.owner]
- `/judge` button "Ask to pay 3 test rupees" [the same request, one input changed; returning, dollar, shared.owner]
- `/judge` button "Paste the bill into Ask" [a refusal: an instruction hidden in a bill; returning, dollar, shared.owner]
- `/judge` button "End the policy with your passkey" [revocation: ending the standing policy; returning, dollar, shared.owner]
- `/judge` button "Ask for a tick anyway" [revocation: ending the standing policy; returning, dollar, shared.owner]
- `/judge` button "Send one tick request twice, with one key" [recovery: a lost answer, and authority restored; returning, dollar, shared.owner]
- `/judge` button "Sign the policy again" [recovery: a lost answer, and authority restored; returning, dollar, shared.owner]
- `/judge` disclosure "Other refusals on record (8)" [change an input, refuse, revoke, recover; returning]
- `/judge` link "Its case" [change an input, refuse, revoke, recover; returning]
- `/judge` button "Check this recorded case here" [run #-judge-live; returning, dollar, shared.owner]
- `/judge` disclosure "What this run cannot prove" [run #-judge-live; returning, dollar, shared.owner]
- `/judge` button "Check this recorded case here" [run #-judge-journey-live; returning, dollar, shared.owner]
- `/judge` disclosure "What this run cannot prove" [run #-judge-journey-live; returning, dollar, shared.owner]
- `/judge` disclosure "Each failure, and what else the re-run showed" [the live re-run; returning, dollar, shared.owner]
- `/judge` link "Read them under Evidence" [historical testnet; returning, dollar, shared.owner]
- `/judge` link "See L4 on the explorer" [historical testnet; returning, dollar, shared.owner]
- `/judge` link "See N6" [historical testnet; returning, dollar, shared.owner]
- ... and 45 more (all in controls.json)

### `/save` (69)

- `/save` link "Park idle cash" [save; returning, dollar, shared.owner]
- `/save` link "Try a harder month" [save; returning, dollar, shared.owner]
- `/save` link "Change it" [what it allows for; returning, dollar, shared.owner]
- `/save` link "Save for another goal" [saving for goals; returning, dollar, shared.owner]
- `/save` button "Sign ₹17,143 a month for School fees" [school fees; returning]
- `/save` link "Change it: School fees" [school fees; returning]
- `/save` link "Change it: Holiday in Goa" [holiday in goa; returning]
- `/save` button "Release money set aside for Holiday in Goa" [holiday in goa; returning]
- `/save` disclosure "Where each rate comes from" [balances by currency; returning]
- `/save` combobox "From" [form; returning, shared.owner, shared.member]
- `/save` button "Pay" [the amount is what you; returning, shared.owner, shared.member]
- `/save` textbox "Amount in USD" [form; returning, shared.owner, shared.member]
- `/save` button "Get a quote" [form; returning, shared.owner, shared.member]
- `/save` disclosure "Conversions so far (2)" [change money between currencies; returning]
- `/save` button "Add a goal in another currency" [a goal in another currency; returning, shared.owner, shared.member]
- `/save` button "Stop this goal: Trip to Boston" [a goal in another currency; returning]
- `/save` button "30 days" [days shown; returning, dollar, shared.owner]
- `/save` button "Chart" [show as; returning, dollar, shared.owner]
- `/save` button "Statement" [show as; returning, dollar, shared.owner]
- `/save` img "Bank balance at worst, day by day for 60 days, from ₹6,58,089.58 today" [your bank balance, day by day, at worst; returning, shared.owner, shared.member]
- `/save` link "Invest ₹200 in Bitcoin in rupees" [your bank balance, day by day, at worst; returning, dollar]
- `/save` link "Pay from your on-chain wallet" [your bank balance, day by day, at worst; returning]
- `/save` textbox "You spend this today" [what if; returning, dollar, shared.owner]
- `/save` combobox "The salary due 1 Jan 2027 comes" [what if; returning, dollar, shared.owner]
- `/save` combobox "A bill or instalment is larger" [what if; returning, dollar, shared.owner]
- ... and 44 more (all in controls.json)

### `/holdings` (66)

- `/holdings` link "Buy or sell" [do something yourself; returning, dollar, shared.owner]
- `/holdings` link "Invest regularly" [do something yourself; returning, dollar, shared.owner]
- `/holdings` button "illustrative, not calibrated" [what you hold; returning]
- `/holdings` disclosure "Why it changed: Tether in rupees" [what you hold; returning]
- `/holdings` link "Buy more Tether in rupees" [act on tether in rupees; returning]
- `/holdings` button "Price history: Tether in rupees" [act on tether in rupees; returning]
- `/holdings` link "Protect it with an instruction that sells Tether in rupees if its pric" [act on tether in rupees; returning]
- `/holdings` link "Buy more Bitcoin in rupees" [act on bitcoin in rupees; returning]
- `/holdings` button "Price history: Bitcoin in rupees" [act on bitcoin in rupees; returning]
- `/holdings` link "Protect it with an instruction that sells Bitcoin in rupees if its pri" [act on bitcoin in rupees; returning]
- `/holdings` link "Buy ₹5,000 of Parag Parikh Flexi Cap Fund (Direct, Growth)" [what you hold; returning]
- `/holdings` combobox "Add a name to watch" [form; returning, dollar, shared.owner]
- `/holdings` button "Add" [form; returning, dollar, shared.owner]
- `/holdings` disclosure "Method, window and what it covers" [against a benchmark; returning, dollar, shared.owner]
- `/holdings` combobox "Instrument to chartBitcoin in rupeesEther in rupeesTether in rupeesHDF" [page; returning, dollar, shared.owner]
- `/holdings` button "7 days" [period; returning, dollar, shared.owner]
- `/holdings` combobox "What" [buy or sell by hand; returning, dollar, shared.owner]
- `/holdings` button "Buy" [buy or sell; returning, dollar, shared.owner]
- `/holdings` button "Redeem" [buy or sell; returning, dollar, shared.owner]
- `/holdings` textbox "With how much" [buy or sell by hand; returning, dollar, shared.owner]
- `/holdings` button "See what this would do" [buy or sell by hand; returning, dollar, shared.owner]
- `/holdings` link "Buy ₹60,000 of Tether in rupees" [your fills; returning]
- `/holdings` link "Every order and payment, with the checks behind each" [your fills; returning, dollar, shared.owner]
- `/holdings` button "Bitcoin in rupees" [digital asset prices; scroll sideways on a narrow screen; returning, dollar, shared.owner]
- `/holdings` button "HDFC Overnight Fund (Direct, Growth)" [fund navs; scroll sideways on a narrow screen; returning, dollar, shared.owner]
- ... and 41 more (all in controls.json)

### `/` (64)

- `/` button "Sign in" [sign in or create an account; signed-out]
- `/` textbox "Email or handle" [form; signed-out]
- `/` button "Show the password" [form; signed-out]
- `/` button "Sign in with your password" [form; signed-out]
- `/` button "Sign in with your fingerprint, Face ID or device PIN" [page; signed-out]
- `/` button "Reset your password" [page; signed-out]
- `/` button "Recover your account" [page; signed-out]
- `/` link "Pay someone" [do something yourself; returning, dollar, shared.owner]
- `/` link "Buy or sell" [do something yourself; returning, dollar, shared.owner]
- `/` link "New instruction" [do something yourself; returning, dollar, shared.owner]
- `/` link "Pay this bill" [city power: # is due; returning]
- `/` link "See how to catch up" [school fees is behind; returning]
- `/` link "The instruction" [school fees is behind; returning]
- `/` button "Show all of it" [your on-chain wallet's standing policy keeps being refused; returning]
- `/` button "Show all of it" [not acknowledged for # minutes: removing a bill that your bank reserve counts is scheduled; returning]
- `/` link "Security and recovery" [not acknowledged for # minutes: removing a bill that your bank reserve counts is scheduled; returning]
- `/` button "Show all of it" [not acknowledged for # minutes: a bill that your bank reserve counted was removed; returning]
- `/` link "Security and recovery" [not acknowledged for # minutes: a bill that your bank reserve counted was removed; returning]
- `/` button "Show all of it" [not acknowledged for # minutes: your on-chain wallet's standing policy keeps being refused; returning]
- `/` link "Security and recovery" [not acknowledged for # minutes: your on-chain wallet's standing policy keeps being refused; returning]
- `/` button "Show all of it" [a bill that your bank reserve counted was removed; returning]
- `/` link "Security and recovery" [a bill that your bank reserve counted was removed; returning]
- `/` button "Show all of it" [removing a bill that your bank reserve counts is scheduled; returning]
- `/` link "Security and recovery" [removing a bill that your bank reserve counts is scheduled; returning]
- `/` link "Security and recovery" [not acknowledged for # minutes: a passkey was added to your account; returning]
- ... and 39 more (all in controls.json)

### `/security` (63)

- `/security` link "Signing in10 sessionsWith a passkey or the password; a password approv" [the account's state; returning, dollar, shared.owner]
- `/security` link "Passkeys that approve2On more than one device" [the account's state; returning]
- `/security` link "If you lose every deviceRecoverableA saved code and your second proof," [the account's state; returning, dollar, shared.owner]
- `/security` link "Changes waiting0Nothing is waiting to take effect" [the account's state; returning, dollar, shared.owner]
- `/security` button "Send a confirmation" [email and google; returning, dollar, shared.owner]
- `/security` button "End it (A program, not a browser, opened 28 Nov, 15:41)" [where you are signed in; returning, dollar, shared.owner]
- `/security` button "End every session" [where you are signed in; returning, dollar, shared.owner]
- `/security` button "Remove password" [password; returning, dollar, shared.owner]
- `/security` button "Remove “Demo software passkey”" [passkeys; returning]
- `/security` textbox "A saved recovery code, to suspend" [passkeys; returning]
- `/security` textbox "Name it, if you like" [add a passkey; returning]
- `/security` button "Add a passkey" [add a passkey; returning]
- `/security` link "Workspace and members" [approving payments; returning, dollar, shared.owner]
- `/security` link "What QED may do" [approving payments; returning, dollar, shared.owner]
- `/security` button "End every session" [if something is wrong; returning, dollar, shared.owner]
- `/security` link "Your passkeys" [if something is wrong; returning, dollar, shared.owner]
- `/security` link "simulated outbox" [email and text messages; returning, dollar, shared.owner]
- `/security` textbox "Code sent to demo-returning@example.in" [form; returning]
- `/security` button "Confirm" [form; returning, dollar, shared.owner]
- `/security` button "Withdraw demo-returning@example.in" [email and text messages; returning]
- `/security` textbox "Add an email address" [form; returning, dollar, shared.owner]
- `/security` button "Send a confirmation" [form; returning, dollar, shared.owner]
- `/security` textbox "Add a phone number for security notices" [form; returning, dollar, shared.owner]
- `/security` button "Send a code" [form; returning, dollar, shared.owner]
- `/security` textbox "A saved recovery code, for new codes" [if you lose every passkey; returning, dollar, shared.owner]
- ... and 38 more (all in controls.json)

### `/safeguards` (54)

- `/safeguards` link "Your floorSet by youAbove it₹2,17,899.77 above" [how each safeguard stands now; returning, business.owner, business.operator]
- `/safeguards` link "The engineWatchedRunningHeartbeat just now" [how each safeguard stands now; returning, dollar, shared.owner]
- `/safeguards` link "PricesWatchedAll live2 of 2 sources" [how each safeguard stands now; returning, dollar, shared.owner]
- `/safeguards` link "RecordsWatchedConsistent17 receipts, chain intact" [how each safeguard stands now; returning, dollar, shared.owner]
- `/safeguards` button "if limits hold" [if markets fell to your limits; returning, dollar, shared.owner]
- `/safeguards` button "Change your floor" [if markets fell to your limits; returning, dollar, shared.owner]
- `/safeguards` disclosure "The 7 lines that add up to ₹1,57,667.61, everything due to 6 Jan 2027" [what the figure pays for; returning, shared.owner, shared.member]
- `/safeguards` button "Change what it allows for" [what it allows for; returning, dollar, shared.owner]
- `/safeguards` link "Change it" [what it allows for; returning, dollar, shared.owner]
- `/safeguards` disclosure "What it does not count" [what it allows for; returning, dollar, shared.owner]
- `/safeguards` link "Each day, with every bill and instalment, on Save" [what must stay in the bank; returning, dollar, shared.owner]
- `/safeguards` link "Pay bills from 2 payees up to ₹3,000 each" [the most your instructions could take; scroll sideways on a narrow screen; returning, dollar]
- `/safeguards` link "Sell all of Bitcoin in rupees if it falls 4% from its highWatching the" [what acts to protect you; returning, dollar, shared.owner]
- `/safeguards` button "Change the amount or the wait" [payments to new payees; returning, dollar, shared.owner]
- `/safeguards` button "Change these figures" [your household figures; returning, dollar, shared.owner]
- `/safeguards` disclosure "Each gap, newest first (1)" [the engine; returning, dollar, shared.owner]
- `/safeguards` disclosure "Show all 26" [rates and rules qed relies on; returning, dollar, shared.owner]
- `/safeguards` link "NSE circular NSE/FA/73061 of 27 Feb 2026, table: cash market, revised " [rates and rules; scroll sideways on a narrow screen; returning, dollar, shared.owner]
- `/safeguards` button "Check every receipt in this browser" [the records, and how to check them; returning, dollar, shared.owner]
- `/safeguards` disclosure "The latest 6 receipts, with their fingerprints" [the records, and how to check them; returning, shared.owner, shared.member]
- `/safeguards` link "No. 17: Pay City Power ₹761.3728 Nov, 15:25, fingerprint 65ed2647 fe7d" [the records, and how to check them; returning, shared.owner, shared.member]
- `/safeguards` button "End every session" [where you are signed in; returning, dollar, shared.owner]
- `/safeguards` link "Workspace and members" (opened: button SECTION) [header; returning, dollar, shared.owner]
- `/safeguards` link "Institutional desk" (opened: button SECTION) [header; returning, dollar, shared.owner]
- `/safeguards` link "Safeguards and records" (opened: button SECTION) [header; returning, dollar, shared.owner]
- ... and 29 more (all in controls.json)

### `/protect` (52)

- `/protect` link "New instruction" [protect; returning, dollar, shared.owner]
- `/protect` link "Add a recovery key to your on-chain wallet" [what needs you on this page; returning]
- `/protect` link "What is enforced, and by whom" [even if qed fails; returning, dollar, shared.owner]
- `/protect` link "Your passkeys" [watched; returning, dollar, shared.owner]
- `/protect` link "All instructions, 1 ended" [set by you; returning]
- `/protect` link "Invest ₹200 in Bitcoin in rupees" [set by you; returning, dollar, shared.owner]
- `/protect` button "Pause “Invest ₹200 in Bitcoin in rupees”" [set by you; returning]
- `/protect` link "Your payees, in Spend" [set by you; returning, dollar, shared.owner]
- `/protect` link "Change it in Grow" [enforced; returning, freelance.worker]
- `/protect` button "Change these limits" [enforced; returning, freelance.worker]
- `/protect` button "Show all 68" [your data; returning, dollar, shared.owner]
- `/protect` textbox "Type delete my account to confirm" [your data; returning, dollar, shared.owner]
- `/protect` button "Delete my account" [your data; returning, dollar, shared.owner]
- `/protect` disclosure "Retention schedule: what deleting does to each table" [your data; returning, dollar, shared.owner]
- `/protect` link "Workspace and members" (opened: button SECTION) [header; returning, dollar, shared.owner]
- `/protect` link "Institutional desk" (opened: button SECTION) [header; returning, dollar, shared.owner]
- `/protect` link "Safeguards and records" (opened: button SECTION) [header; returning, dollar, shared.owner]
- `/protect` link "What this build is" (opened: button SECTION) [header; returning, dollar, shared.owner]
- `/protect` button "System" (opened: button SECTION) [appearance; returning, dollar, shared.owner]
- `/protect` button "Day" (opened: button SECTION) [appearance; returning, dollar, shared.owner]
- `/protect` button "Night" (opened: button SECTION) [appearance; returning, dollar, shared.owner]
- `/protect` combobox "Glass and moving lightAutomaticOnOff (plain)" (opened: button SECTION) [header; returning, dollar, shared.owner]
- `/protect` button "Sign out" (opened: button SECTION) [header; returning, dollar, shared.owner]
- `/protect` disclosure "What it is and if it goes wrong" [watched; returning, dollar, shared.owner]
- `/protect` disclosure "What it is, what enforces it, name check, look-alikes, new payees and " [set by you; returning, dollar, shared.owner]
- ... and 27 more (all in controls.json)

### `/pay` (49)

- `/pay` link "Set up a repeating payment" [spend; returning, dollar, shared.owner]
- `/pay` button "Bank account₹7,09,289.58 in it, ₹5,00,421.97 free to use" [pay from; returning, dollar, shared.owner]
- `/pay` button "A payee" [paying; returning, dollar, shared.owner]
- `/pay` searchbox "Search payees and bills" [pay someone; returning, dollar, shared.owner]
- `/pay` radio "City Power (citypower@upi)" [pay someone; returning, dollar, shared.owner]
- `/pay` button "Add a payee" [pay someone; returning, dollar, shared.owner]
- `/pay` disclosure "Payees that test a failure" [pay someone; returning, dollar, shared.owner]
- `/pay` textbox "Note for your records" [how much; returning, dollar, shared.owner]
- `/pay` combobox "Send by" [how much; returning, dollar, shared.owner]
- `/pay` link "Pay bills from 2 payees up to ₹3,000 each" [bills on record; returning]
- `/pay` link "Pay it now: Fibre Broadband, ₹999.00" [bills on record; returning, dollar]
- `/pay` button "Remove the bill: Fibre Broadband, ₹999.00" [bills on record; returning, dollar]
- `/pay` radio "Anita RaoUnited States, USD, •••• 6789" [who; returning]
- `/pay` button "Add a payee abroad" [who; returning, shared.owner, shared.member]
- `/pay` disclosure "How QED counts this, tax collected at source, and a repeated payment" [the route, and this year's limit; returning, shared.owner, shared.member]
- `/pay` disclosure "Payments abroad (1)" [pay someone abroad; returning]
- `/pay` textbox "Most for one purchase" [services qed may buy from; returning, shared.owner, shared.member]
- `/pay` textbox "Most in one month" [services qed may buy from; returning, shared.owner, shared.member]
- `/pay` spinbutton "Lasts (days)" [services qed may buy from; returning, shared.owner, shared.member]
- `/pay` checkbox "Alpha Digest (simulated) (alpha-digest@simservice)" [services qed may buy from; returning, shared.owner, shared.member]
- `/pay` checkbox "Beta Briefs (simulated) (beta-briefs@simservice)" [services qed may buy from; returning, shared.owner, shared.member]
- `/pay` button "Review the mandate and sign" [services qed may buy from; returning, shared.owner, shared.member]
- `/pay` combobox "Product" [services qed can buy for you; returning, shared.owner, shared.member]
- `/pay` button "Compare the two quotes" [services qed can buy for you; returning, shared.owner, shared.member]
- `/pay` link "All activity" [payments so far; returning, dollar, shared.owner]
- ... and 24 more (all in controls.json)

### `/vault/treasury` (47)

- `/vault/treasury` link "Pay and set aside" [on-chain wallet sections; returning, freelance.worker]
- `/vault/treasury` link "Convert" [on-chain wallet sections; returning, freelance.worker]
- `/vault/treasury` link "Automatic conversions" [on-chain wallet sections; returning, freelance.worker]
- `/vault/treasury` link "Records" [on-chain wallet sections; returning, freelance.worker]
- `/vault/treasury` link "Test lab" [on-chain wallet sections; returning, freelance.worker]
- `/vault/treasury` textbox "How much, in test rupees" [it must fit both of these; returning, freelance.worker]
- `/vault/treasury` textbox "Pay it in this many days" [it must fit both of these; returning, freelance.worker]
- `/vault/treasury` disclosure "How the budget is worked out" [it must fit both of these; returning]
- `/vault/treasury` disclosure "What these figures do not say" [it must fit both of these; returning]
- `/vault/treasury` button "See the exact terms" [it must fit both of these; returning, freelance.worker]
- `/vault/treasury` textbox "How much to hold, in test rupees" [form; returning, freelance.worker]
- `/vault/treasury` textbox "Due in this many days" [form; returning, freelance.worker]
- `/vault/treasury` button "See the exact terms" [form; returning, freelance.worker]
- `/vault/treasury` textbox "How much, in test rupees" [form; returning, freelance.worker]
- `/vault/treasury` button "See the exact grant" [form; returning]
- `/vault/treasury` textbox "In any 30 days, at most (test rupees)" [form; returning]
- `/vault/treasury` textbox "From any one payer, at most (test rupees)" [form; returning]
- `/vault/treasury` button "See the exact caps" [form; returning]
- `/vault/treasury` button "Deposit" [form; returning, freelance.worker]
- `/vault/treasury` button "Withdraw" [form; returning, freelance.worker]
- `/vault/treasury` button "Copy the address" [receive; returning, freelance.worker]
- `/vault/treasury` textbox "Check an address you were given" [receive; returning, freelance.worker]
- `/vault/treasury` checkbox "Rupees and dollars, 0.30% fee, deepNamed now" [pools to name; returning, freelance.worker]
- `/vault/treasury` checkbox "Rupees and dollars, 0.05% fee, thinNamed now" [pools to name; returning, freelance.worker]
- `/vault/treasury` checkbox "Rupees and euros, 0.30% feeNamed now" [pools to name; returning, freelance.worker]
- ... and 22 more (all in controls.json)

### `/vault` (43)

- `/vault` link "Pay and set aside" [on-chain wallet sections; returning, freelance.worker]
- `/vault` link "Convert" [on-chain wallet sections; returning, freelance.worker]
- `/vault` link "Automatic conversions" [on-chain wallet sections; returning, freelance.worker]
- `/vault` link "Records" [on-chain wallet sections; returning, freelance.worker]
- `/vault` link "Test lab" [on-chain wallet sections; returning, freelance.worker]
- `/vault` link "Set up a recovery key" [no recovery key; returning, freelance.worker]
- `/vault` link "Read the mandate" [what qed may do with it; returning]
- `/vault` link "Automatic conversions" [what qed may do with it; returning]
- `/vault` disclosure "What this figure covers" [what qed may do with it; returning, freelance.worker]
- `/vault` link "Change who signs, or set up a recovery key, in Security" [who owns it; returning, freelance.worker]
- `/vault` button "Pause the wallet" [stop or change it; returning, freelance.worker]
- `/vault` link "Change the limits" [stop or change it; returning, freelance.worker]
- `/vault` disclosure "If a key may be compromised" [stop or change it; returning, freelance.worker]
- `/vault` combobox "Which key to replace" [stop or change it; returning, freelance.worker]
- `/vault` link "Pay, set aside or pay a promise" [set aside, and for whom; returning, freelance.worker]
- `/vault` button "Transfer this wallet to another household" [ownership, and money owed to you; returning, freelance.worker]
- `/vault` button "Set money aside for a household" [ownership, and money owed to you; returning, freelance.worker]
- `/vault` disclosure "Who controls it, in technical terms" [records; returning, freelance.worker]
- `/vault` link "Open the records" [records; returning, freelance.worker]
- `/vault` link "Workspace and members" (opened: disclosure) [header; returning, dollar, freelance.worker]
- `/vault` link "Institutional desk" (opened: disclosure) [header; returning, dollar, freelance.worker]
- `/vault` link "Safeguards and records" (opened: disclosure) [header; returning, dollar, freelance.worker]
- `/vault` link "What this build is" (opened: disclosure) [header; returning, dollar, freelance.worker]
- `/vault` button "System" (opened: disclosure) [appearance; returning, dollar, freelance.worker]
- `/vault` button "Day" (opened: disclosure) [appearance; returning, dollar, freelance.worker]
- ... and 18 more (all in controls.json)

### `/instructions/:id/amend` (43)

- `/instructions/:id/amend` link "Overview" [protect pages; returning, dollar]
- `/instructions/:id/amend` link "Instructions" [protect pages; returning, dollar]
- `/instructions/:id/amend` link "On-chain wallet" [protect pages; returning, dollar]
- `/instructions/:id/amend` link "Security and recovery" [protect pages; returning, dollar]
- `/instructions/:id/amend` link "Workspace" [protect pages; returning, dollar]
- `/instructions/:id/amend` link "Desk" [protect pages; returning, dollar]
- `/instructions/:id/amend` link "Safeguards" [protect pages; returning, dollar]
- `/instructions/:id/amend` link "Notifications" [protect pages; returning, dollar]
- `/instructions/:id/amend` link "This build" [protect pages; returning, dollar]
- `/instructions/:id/amend` link "The instruction" [breadcrumb; returning, dollar]
- `/instructions/:id/amend` combobox "Buy" [what it does; returning]
- `/instructions/:id/amend` textbox "With this much each time" [what it does; returning]
- `/instructions/:id/amend` combobox "How often" [when it runs; returning]
- `/instructions/:id/amend` spinbutton "Minutes between runs" [when it runs; returning]
- `/instructions/:id/amend` textbox "Most in one run" [its bound; returning]
- `/instructions/:id/amend` textbox "Most in one month" [its bound; returning]
- `/instructions/:id/amend` textbox "Authority ends on" [its bound; returning]
- `/instructions/:id/amend` combobox "Worst price it may accept" [its bound; returning]
- `/instructions/:id/amend` radio "Ask me each timeIt prepares each run and does nothing until you approv" [how it acts; returning, dollar]
- `/instructions/:id/amend` radio "Tell me first, then run unless I objectYou get notice before every run" [how it acts; returning, dollar]
- `/instructions/:id/amend` radio "On its ownIt runs inside the limits above without asking. You still se" [how it acts; returning, dollar]
- `/instructions/:id/amend` button "from your records" [what follows, and signing; returning, dollar]
- `/instructions/:id/amend` button "if limits hold" [what follows, and signing; returning]
- `/instructions/:id/amend` button "an estimate" [what follows, and signing; returning]
- `/instructions/:id/amend` disclosure "The document you would signEvery clause as it stands now, word for wor" [what follows, and signing; returning, dollar]
- ... and 18 more (all in controls.json)

### `/vault/runs` (41)

- `/vault/runs` link "Overview" [protect pages; returning, dollar, shared.owner]
- `/vault/runs` link "Instructions" [protect pages; returning, dollar, shared.owner]
- `/vault/runs` link "On-chain wallet" [protect pages; returning, dollar, shared.owner]
- `/vault/runs` link "Security and recovery" [protect pages; returning, dollar, shared.owner]
- `/vault/runs` link "Workspace" [protect pages; returning, dollar, shared.owner]
- `/vault/runs` link "Desk" [protect pages; returning, dollar, shared.owner]
- `/vault/runs` link "Safeguards" [protect pages; returning, dollar, shared.owner]
- `/vault/runs` link "Notifications" [protect pages; returning, dollar, shared.owner]
- `/vault/runs` link "This build" [protect pages; returning, dollar, shared.owner]
- `/vault/runs` link "Overview" [on-chain wallet sections; returning, freelance.worker]
- `/vault/runs` link "Mandate" [on-chain wallet sections; returning, freelance.worker]
- `/vault/runs` link "Pay and set aside" [on-chain wallet sections; returning, freelance.worker]
- `/vault/runs` link "Convert" [on-chain wallet sections; returning, freelance.worker]
- `/vault/runs` link "Automatic conversions" [on-chain wallet sections; returning, freelance.worker]
- `/vault/runs` link "Records" [on-chain wallet sections; returning, freelance.worker]
- `/vault/runs` link "Test lab" [on-chain wallet sections; returning, freelance.worker]
- `/vault/runs` link "Attack tests" [test lab sections; returning, freelance.worker]
- `/vault/runs` link "Scenarios" [test lab sections; returning, freelance.worker]
- `/vault/runs` textbox "Instruction for the agent in the script" [scripted economies; returning, freelance.worker]
- `/vault/runs` button "Run it" [scripted economies; returning, freelance.worker]
- `/vault/runs` textbox "Its parameters" [scenarios you set up yourself; returning, freelance.worker]
- `/vault/runs` button "See the terms and run it" [scenarios you set up yourself; returning, freelance.worker]
- `/vault/runs` disclosure "Test tokens: test rupees, test dollars and test euros, the usual ones" [set up your wallet; dollar, separate]
- `/vault/runs` combobox "The treasury holds" [set up your wallet; dollar, separate]
- `/vault/runs` combobox "The reserve holds" [set up your wallet; dollar, separate]
- ... and 16 more (all in controls.json)

### `/earn` (40)

- `/earn` link "You, as the paper client:Accept the work or dispute itBooks closed for" [who acts next; returning, freelance.worker]
- `/earn` disclosure "Technical details" [quarterly accounts for lakeview studio; returning]
- `/earn` button "Client accepts and releases" [the client's part for books closed for the quarter, played by you; returning]
- `/earn` button "Submit the work" [quarterly accounts for lakeview studio; returning]
- `/earn` button "Client asks for the money back" [the client's part for filing prepared, played by you; returning]
- `/earn` link "Write one" [money in; returning, dollar, shared.owner]
- `/earn` link "Security and recovery" (opened: disclosure) [header; returning, freelance.worker]
- `/earn` link "Workspace and members" (opened: disclosure) [header; returning, freelance.worker]
- `/earn` link "Institutional desk" (opened: disclosure) [header; returning, freelance.worker]
- `/earn` link "Safeguards and records" (opened: disclosure) [header; returning, freelance.worker]
- `/earn` link "What this build is" (opened: disclosure) [header; returning, freelance.worker]
- `/earn` button "System" (opened: disclosure) [appearance; returning, freelance.worker]
- `/earn` button "Day" (opened: disclosure) [appearance; returning, freelance.worker]
- `/earn` button "Night" (opened: disclosure) [appearance; returning, freelance.worker]
- `/earn` combobox "Glass and moving lightAutomaticOnOff (plain)" (opened: disclosure) [header; returning, freelance.worker]
- `/earn` button "Sign out" (opened: disclosure) [header; returning, freelance.worker]
- `/earn` link "See that work" [held in escrow for you; freelance.worker]
- `/earn` link "Vikram Rao:Funds it from their walletRebalancing note, in Lowest-risk " [who acts next; freelance.worker]
- `/earn` disclosure "The terms of this job, in full" [brand guidelines for rao foods; freelance.worker]
- `/earn` link "See the receipt" [brand guidelines for rao foods; freelance.worker]
- `/earn` button "Submit the work" [brand guidelines for rao foods; freelance.worker]
- `/earn` button "Client asks for the money back" [the client's part for guidelines document, played by you; freelance.worker]
- `/earn` disclosure "The terms of this job, in full" [product photographs; freelance.worker]
- `/earn` button "Offer a settlement" [product photographs; freelance.worker]
- `/earn` button "Client accepts and releases" [the client's part for retouched set, played by you; freelance.worker]
- ... and 15 more (all in controls.json)

### `/vault/lab` (38)

- `/vault/lab` link "Overview" [protect pages; returning, dollar, shared.owner]
- `/vault/lab` link "Instructions" [protect pages; returning, dollar, shared.owner]
- `/vault/lab` link "On-chain wallet" [protect pages; returning, dollar, shared.owner]
- `/vault/lab` link "Security and recovery" [protect pages; returning, dollar, shared.owner]
- `/vault/lab` link "Workspace" [protect pages; returning, dollar, shared.owner]
- `/vault/lab` link "Desk" [protect pages; returning, dollar, shared.owner]
- `/vault/lab` link "Safeguards" [protect pages; returning, dollar, shared.owner]
- `/vault/lab` link "Notifications" [protect pages; returning, dollar, shared.owner]
- `/vault/lab` link "This build" [protect pages; returning, dollar, shared.owner]
- `/vault/lab` link "Overview" [on-chain wallet sections; returning, freelance.worker]
- `/vault/lab` link "Mandate" [on-chain wallet sections; returning, freelance.worker]
- `/vault/lab` link "Pay and set aside" [on-chain wallet sections; returning, freelance.worker]
- `/vault/lab` link "Convert" [on-chain wallet sections; returning, freelance.worker]
- `/vault/lab` link "Automatic conversions" [on-chain wallet sections; returning, freelance.worker]
- `/vault/lab` link "Records" [on-chain wallet sections; returning, freelance.worker]
- `/vault/lab` link "Test lab" [on-chain wallet sections; returning, freelance.worker]
- `/vault/lab` link "Attack tests" [test lab sections; returning, freelance.worker]
- `/vault/lab` link "Scenarios" [test lab sections; returning, freelance.worker]
- `/vault/lab` button "Run this attack" [attack tests; returning, freelance.worker]
- `/vault/lab` disclosure "Test tokens: test rupees, test dollars and test euros, the usual ones" [set up your wallet; dollar, separate]
- `/vault/lab` combobox "The treasury holds" [set up your wallet; dollar, separate]
- `/vault/lab` combobox "The reserve holds" [set up your wallet; dollar, separate]
- `/vault/lab` combobox "Conversions may pass through" [set up your wallet; dollar, separate]
- `/vault/lab` checkbox "Time-lock withdrawals and resuming: withdrawing, setting money aside f" [set up your wallet; dollar, separate]
- `/vault/lab` button "Confirm with your passkey and set it up" [set up your wallet; dollar, separate]
- ... and 13 more (all in controls.json)

### `/activity` (37)

- `/activity` button "Folders" [show the records as; returning, dollar, shared.owner]
- `/activity` button "List" [show the records as; returning, dollar, shared.owner]
- `/activity` button "Receipts17 keptChain intact" [your records, filed; returning, dollar, shared.owner]
- `/activity` link "Check the whole receipt chain" [your records, filed; returning, dollar, shared.owner]
- `/activity` link "Security and recovery" (opened: button Find in the day book) [header; returning, dollar, shared.owner]
- `/activity` link "Workspace and members" (opened: button Find in the day book) [header; returning, dollar, shared.owner]
- `/activity` link "Institutional desk" (opened: button Find in the day book) [header; returning, dollar, shared.owner]
- `/activity` link "Safeguards and records" (opened: button Find in the day book) [header; returning, dollar, shared.owner]
- `/activity` link "What this build is" (opened: button Find in the day book) [header; returning, dollar, shared.owner]
- `/activity` button "System" (opened: button Find in the day book) [appearance; returning, dollar, shared.owner]
- `/activity` button "Day" (opened: button Find in the day book) [appearance; returning, dollar, shared.owner]
- `/activity` button "Night" (opened: button Find in the day book) [appearance; returning, dollar, shared.owner]
- `/activity` combobox "Glass and moving lightAutomaticOnOff (plain)" (opened: button Find in the day book) [header; returning, dollar, shared.owner]
- `/activity` button "Sign out" (opened: button Find in the day book) [header; returning, dollar, shared.owner]
- `/activity` link "Security and recovery" (opened: button SECTION) [header; returning, dollar, shared.owner]
- `/activity` link "Workspace and members" (opened: button SECTION) [header; returning, dollar, shared.owner]
- `/activity` link "Institutional desk" (opened: button SECTION) [header; returning, dollar, shared.owner]
- `/activity` link "Safeguards and records" (opened: button SECTION) [header; returning, dollar, shared.owner]
- `/activity` link "What this build is" (opened: button SECTION) [header; returning, dollar, shared.owner]
- `/activity` button "System" (opened: button SECTION) [appearance; returning, dollar, shared.owner]
- `/activity` button "Day" (opened: button SECTION) [appearance; returning, dollar, shared.owner]
- `/activity` button "Night" (opened: button SECTION) [appearance; returning, dollar, shared.owner]
- `/activity` combobox "Glass and moving lightAutomaticOnOff (plain)" (opened: button SECTION) [header; returning, dollar, shared.owner]
- `/activity` button "Sign out" (opened: button SECTION) [header; returning, dollar, shared.owner]
- `/activity` link "Invest ₹500 in SBI Gold FundRevoked, version 1, signed 28 Nov" (opened: button SECTION) [your records, filed; returning, dollar]
- ... and 12 more (all in controls.json)

### `/evidence/:id` (36)

- `/evidence/:id` link "Activity" [activity pages; returning, dollar, freelance.worker]
- `/evidence/:id` link "Statement" [activity pages; returning, dollar, freelance.worker]
- `/evidence/:id` link "Tax statement" [activity pages; returning, dollar, freelance.worker]
- `/evidence/:id` link "Evidence" [activity pages; returning, dollar, freelance.worker]
- `/evidence/:id` link "All evidence" [breadcrumb; returning, dollar, freelance.worker]
- `/evidence/:id` button "Check its hashes here" [check it yourself; returning, dollar, freelance.worker]
- `/evidence/:id` link "Download this case" [check it yourself; returning, dollar, freelance.worker]
- `/evidence/:id` disclosure "Verify it yourself, offline" [check it yourself; returning, dollar, freelance.worker]
- `/evidence/:id` disclosure "The exact text that was signed" [the record, section by section; returning]
- `/evidence/:id` disclosure "Technical detail for section 1" [the record, section by section; returning, dollar, freelance.worker]
- `/evidence/:id` button "Show all of it" [the record, section by section; returning]
- `/evidence/:id` button "Show the other 12 checks" [the record, section by section; returning]
- `/evidence/:id` link "The latest case" [the record, section by section; returning]
- `/evidence/:id` button "Show each of the 21" [the record, section by section; returning]
- `/evidence/:id` link "Security and recovery" (opened: disclosure) [header; returning, dollar, freelance.worker]
- `/evidence/:id` link "Workspace and members" (opened: disclosure) [header; returning, dollar, freelance.worker]
- `/evidence/:id` link "Institutional desk" (opened: disclosure) [header; returning, dollar, freelance.worker]
- `/evidence/:id` link "Safeguards and records" (opened: disclosure) [header; returning, dollar, freelance.worker]
- `/evidence/:id` link "What this build is" (opened: disclosure) [header; returning, dollar, freelance.worker]
- `/evidence/:id` button "System" (opened: disclosure) [appearance; returning, dollar, freelance.worker]
- `/evidence/:id` button "Day" (opened: disclosure) [appearance; returning, dollar, freelance.worker]
- `/evidence/:id` button "Night" (opened: disclosure) [appearance; returning, dollar, freelance.worker]
- `/evidence/:id` combobox "Glass and moving lightAutomaticOnOff (plain)" (opened: disclosure) [header; returning, dollar, freelance.worker]
- `/evidence/:id` button "Sign out" (opened: disclosure) [header; returning, dollar, freelance.worker]
- `/evidence/:id` link "Security and recovery" (opened: button SECTION) [header; returning]
- ... and 11 more (all in controls.json)

### `/earn/bounties` (35)

- `/earn/bounties` link "Earn" [breadcrumb; returning, dollar, shared.owner]
- `/earn/bounties` disclosure "The exact test, in the contract's integers" [optimalitybounty; returning, shared.owner, shared.member]
- `/earn/bounties` button "Claim bounty 1" [optimalitybounty; returning, freelance.worker]
- `/earn/bounties` disclosure "The exact test, in the contract's integers" [maximalitybounty; returning, shared.owner, shared.member]
- `/earn/bounties` button "Claim bounty 2" [maximalitybounty; returning, freelance.worker]
- `/earn/bounties` radio "Bounty 1: OptimalityBountyOpen, 1,000.00 tUSD in the pool" [which bounty; returning, freelance.worker]
- `/earn/bounties` radio "Bounty 2: MaximalityBountyOpen, 1,000.00 tUSD in the pool" [which bounty; returning, freelance.worker]
- `/earn/bounties` textbox "The claim" [which bounty; returning, freelance.worker]
- `/earn/bounties` radio "Your reserve vaultThe wallet's test-dollar vault, 0xBc1A…b041" [if it wins, the pool goes to; returning]
- `/earn/bounties` radio "Your owner accountThe account your passkeys sign for, 0xEC7F…32Af" [if it wins, the pool goes to; returning]
- `/earn/bounties` button "Check with the judge" [which bounty; returning, freelance.worker]
- `/earn/bounties` button "Commit the claim" [which bounty; returning, freelance.worker]
- `/earn/bounties` disclosure "What a claim looks like" [make a claim; returning, freelance.worker]
- `/earn/bounties` button "Read the chain again" [on this qed installation's chain; returning, freelance.worker]
- `/earn/bounties` button "Claim bounty 1" [on this qed installation's chain; returning, freelance.worker]
- `/earn/bounties` disclosure "As the chain sees it" [on this qed installation's chain; returning, freelance.worker]
- `/earn/bounties` link "Security and recovery" (opened: disclosure) [header; returning, shared.owner, shared.member]
- `/earn/bounties` link "Workspace and members" (opened: disclosure) [header; returning, shared.owner, shared.member]
- `/earn/bounties` link "Institutional desk" (opened: disclosure) [header; returning, shared.owner, shared.member]
- `/earn/bounties` link "Safeguards and records" (opened: disclosure) [header; returning, shared.owner, shared.member]
- `/earn/bounties` link "What this build is" (opened: disclosure) [header; returning, shared.owner, shared.member]
- `/earn/bounties` button "System" (opened: disclosure) [appearance; returning, shared.owner, shared.member]
- `/earn/bounties` button "Day" (opened: disclosure) [appearance; returning, shared.owner, shared.member]
- `/earn/bounties` button "Night" (opened: disclosure) [appearance; returning, shared.owner, shared.member]
- `/earn/bounties` combobox "Glass and moving lightAutomaticOnOff (plain)" (opened: disclosure) [header; returning, shared.owner, shared.member]
- ... and 10 more (all in controls.json)

### `/evidence` (35)

- `/evidence` link "Follow one decision, end to end" [evidence; returning, dollar, shared.owner]
- `/evidence` button "Local test chain29casesExecuted by this build on a chain on this QED i" [kinds of evidence; returning, dollar, freelance.worker]
- `/evidence` link "Historical196transactionsRecorded on a public test network on 19 and 2" [kinds of evidence; returning, dollar, freelance.worker]
- `/evidence` button "Other" [how it ended; returning, dollar, freelance.worker]
- `/evidence` link "Co-signer refused: C12 not met: Authority budget: this conversion's co" [cases; returning, dollar, freelance.worker]
- `/evidence` button "Show each of the 22" [cases; returning]
- `/evidence` disclosure "Run 1 · authorised payments, escrow, attacks, honeypot: 40 transaction" [recorded before this build: # and # october; returning, dollar, shared.owner]
- `/evidence` link "0x209da4 71dea29b" [recorded before this build: # and # october; returning, dollar, shared.owner]
- `/evidence` disclosure "Run 2 · certified clearing: 30 transactions, 7 reverted" [recorded before this build: # and # october; returning, dollar, shared.owner]
- `/evidence` link "Security and recovery" (opened: button SECTION) [header; returning, dollar]
- `/evidence` link "Workspace and members" (opened: button SECTION) [header; returning, dollar]
- `/evidence` link "Institutional desk" (opened: button SECTION) [header; returning, dollar]
- `/evidence` link "Safeguards and records" (opened: button SECTION) [header; returning, dollar]
- `/evidence` link "What this build is" (opened: button SECTION) [header; returning, dollar]
- `/evidence` button "System" (opened: button SECTION) [appearance; returning, dollar]
- `/evidence` button "Day" (opened: button SECTION) [appearance; returning, dollar]
- `/evidence` button "Night" (opened: button SECTION) [appearance; returning, dollar]
- `/evidence` combobox "Glass and moving lightAutomaticOnOff (plain)" (opened: button SECTION) [header; returning, dollar]
- `/evidence` button "Sign out" (opened: button SECTION) [header; returning, dollar]
- `/evidence` link "Security and recovery" (opened: disclosure) [header; returning, dollar, shared.owner]
- `/evidence` link "Workspace and members" (opened: disclosure) [header; returning, dollar, shared.owner]
- `/evidence` link "Institutional desk" (opened: disclosure) [header; returning, dollar, shared.owner]
- `/evidence` link "Safeguards and records" (opened: disclosure) [header; returning, dollar, shared.owner]
- `/evidence` link "What this build is" (opened: disclosure) [header; returning, dollar, shared.owner]
- `/evidence` button "System" (opened: disclosure) [appearance; returning, dollar, shared.owner]
- ... and 10 more (all in controls.json)

### `/vault/policy` (34)

- `/vault/policy` link "Pay and set aside" [on-chain wallet sections; returning, freelance.worker]
- `/vault/policy` link "Convert" [on-chain wallet sections; returning, freelance.worker]
- `/vault/policy` link "Automatic conversions" [on-chain wallet sections; returning, freelance.worker]
- `/vault/policy` link "Records" [on-chain wallet sections; returning, freelance.worker]
- `/vault/policy` link "Test lab" [on-chain wallet sections; returning, freelance.worker]
- `/vault/policy` disclosure "Technical record" [standing policy; returning]
- `/vault/policy` button "Tick once now" [standing policy; returning]
- `/vault/policy` button "Run until the target is met" [standing policy; returning]
- `/vault/policy` button "End the policy" [standing policy; returning]
- `/vault/policy` disclosure "Sign a different policy It replaces the one in force; the old one is r" [page; returning]
- `/vault/policy` textbox "Keep this much free in the reserve, in test dollars" [enforced by; returning, freelance.worker]
- `/vault/policy` radio "The co-signerIt refuses any tranche the policy does not call for. Dire" [enforced by; returning, freelance.worker]
- `/vault/policy` radio "A contract on the chainThe chain itself refuses anything else. It take" [enforced by; returning, freelance.worker]
- `/vault/policy` button "See the exact policy" [enforced by; returning, freelance.worker]
- `/vault/policy` disclosure "What it weighed, and each tick" [every tick, with what it weighed; returning]
- `/vault/policy` link "Tick 22, 28 Nov, 15:30" [every tick, with what it weighed; returning]
- `/vault/policy` link "Workspace and members" (opened: disclosure) [header; returning, dollar, separate]
- `/vault/policy` link "Institutional desk" (opened: disclosure) [header; returning, dollar, separate]
- `/vault/policy` link "Safeguards and records" (opened: disclosure) [header; returning, dollar, separate]
- `/vault/policy` link "What this build is" (opened: disclosure) [header; returning, dollar, separate]
- `/vault/policy` button "System" (opened: disclosure) [appearance; returning, dollar, separate]
- `/vault/policy` button "Day" (opened: disclosure) [appearance; returning, dollar, separate]
- `/vault/policy` button "Night" (opened: disclosure) [appearance; returning, dollar, separate]
- `/vault/policy` combobox "Glass and moving lightAutomaticOnOff (plain)" (opened: disclosure) [header; returning, dollar, separate]
- `/vault/policy` button "Sign out" (opened: disclosure) [header; returning, dollar, separate]
- ... and 9 more (all in controls.json)

### `/workspace` (33)

- `/workspace` textbox "Business name" [form; returning, dollar, shared.owner]
- `/workspace` button "Create" [form; returning, dollar, shared.owner]
- `/workspace` textbox "Signatures for every request" [change who must sign; shared.owner, business.owner]
- `/workspace` textbox "From this amount" [change who must sign; shared.owner, business.owner]
- `/workspace` textbox "Signatures from that amount" [change who must sign; shared.owner, business.owner]
- `/workspace` button "Add a band" [amount bands; shared.owner, business.owner]
- `/workspace` textbox "Kavya Menon (@demo.shared), owner" [each member's limit; shared.owner]
- `/workspace` textbox "Rohit Menon (@demo.shared.admin), admin" [each member's limit; shared.owner]
- `/workspace` textbox "Tara Menon (@demo.shared.member), operator" [each member's limit; shared.owner]
- `/workspace` checkbox "Whoever prepares a request cannot sign it (maker-checker)" [change who must sign; shared.owner, business.owner]
- `/workspace` button "Save who must sign" [change who must sign; shared.owner, business.owner]
- `/workspace` button "Change role of Kavya Menon" [members; shared.owner, business.owner]
- `/workspace` combobox "What Rohit Menon may do" [members; shared.owner]
- `/workspace` combobox "What Tara Menon may do" [members; shared.owner]
- `/workspace` textbox "Their handle" [add a member; shared.owner, business.owner]
- `/workspace` combobox "Role" [add a member; shared.owner, business.owner]
- `/workspace` button "Add member" [add a member; shared.owner, business.owner]
- `/workspace` button "Switch to it (Personal)" [your workspaces; shared.owner, shared.member, business.owner]
- `/workspace` button "Review and sign" [requests waiting for signatures; business.owner]
- `/workspace` textbox "Band 1: from this amount" [amount bands; business.owner]
- `/workspace` textbox "Band 1: signatures" [amount bands; business.owner]
- `/workspace` button "Remove band 1" [amount bands; business.owner]
- `/workspace` textbox "Sanjay Kulkarni (@demo.business), owner" [each member's limit; business.owner]
- `/workspace` textbox "Kabir Nair (@demo.business.kabir), viewer" [each member's limit; business.owner]
- `/workspace` textbox "Priya Desai (@demo.business.priya), approver" [each member's limit; business.owner]
- ... and 8 more (all in controls.json)

### `/instructions/:id` (32)

- `/instructions/:id` link "Overview" [protect pages; returning, dollar]
- `/instructions/:id` link "Instructions" [protect pages; returning, dollar]
- `/instructions/:id` link "On-chain wallet" [protect pages; returning, dollar]
- `/instructions/:id` link "Security and recovery" [protect pages; returning, dollar]
- `/instructions/:id` link "Workspace" [protect pages; returning, dollar]
- `/instructions/:id` link "Desk" [protect pages; returning, dollar]
- `/instructions/:id` link "Safeguards" [protect pages; returning, dollar]
- `/instructions/:id` link "Notifications" [protect pages; returning, dollar]
- `/instructions/:id` link "This build" [protect pages; returning, dollar]
- `/instructions/:id` link "Instructions" [breadcrumb; returning, dollar]
- `/instructions/:id` button "Pause" [invest # in bitcoin in rupees; returning]
- `/instructions/:id` link "Amend" [invest # in bitcoin in rupees; returning]
- `/instructions/:id` button "Revoke" [invest # in bitcoin in rupees; returning]
- `/instructions/:id` button "from your records" [what follows from it; returning, dollar]
- `/instructions/:id` button "if limits hold" [what follows from it; returning]
- `/instructions/:id` button "an estimate" [what follows from it; returning]
- `/instructions/:id` link "Buy ₹200 of Bitcoin in rupees" [what it has done; returning]
- `/instructions/:id` disclosure "Its document's fingerprint" [its history; returning, dollar]
- `/instructions/:id` link "Security and recovery" (opened: button SECTION) [header; returning, dollar]
- `/instructions/:id` link "Workspace and members" (opened: button SECTION) [header; returning, dollar]
- `/instructions/:id` link "Institutional desk" (opened: button SECTION) [header; returning, dollar]
- `/instructions/:id` link "Safeguards and records" (opened: button SECTION) [header; returning, dollar]
- `/instructions/:id` link "What this build is" (opened: button SECTION) [header; returning, dollar]
- `/instructions/:id` button "System" (opened: button SECTION) [appearance; returning, dollar]
- `/instructions/:id` button "Day" (opened: button SECTION) [appearance; returning, dollar]
- ... and 7 more (all in controls.json)

### `/holdings/lab` (30)

- `/holdings/lab` button "Download the report" [lab actions; returning, dollar, shared.owner]
- `/holdings/lab` link "Back to Grow" [lab actions; returning, dollar, shared.owner]
- `/holdings/lab` combobox "How the shares are chosen" [your mix; returning, shared.owner, shared.member]
- `/holdings/lab` button "Propose this mix as an instruction" [your mix; returning]
- `/holdings/lab` checkbox "Every fee and tax I owe in the next 30 days is among my bills. Your bo" [what qed can promise about your money; returning, shared.owner, shared.member]
- `/holdings/lab` disclosure "The exact request and its fingerprint" [everything due in the next # days, covered by construction; returning, shared.owner, shared.member]
- `/holdings/lab` disclosure "The exact request and its fingerprint" [everything due in the next # days, from money already in your bank; returning, shared.owner, shared.member]
- `/holdings/lab` disclosure "The exact request and its fingerprint" [does a model put the average of your worst months under a #% loss? (#% cvar: an estimate, ; returning]
- `/holdings/lab` disclosure "The exact request and its fingerprint" [what you have invested today is still there in three years (#-#-#), before tax; returning]
- `/holdings/lab` disclosure "The exact request and its fingerprint" [the same promise, if a government floor were bought (illustration); returning]
- `/holdings/lab` disclosure "Where every research figure comes from (18 files, 10 data sources)" [the #-year study: nothing beat equal weight net of costs; returning, shared.owner, shared.member]
- `/holdings/lab` textbox "Dollars owed" [form; returning, shared.owner, shared.member]
- `/holdings/lab` textbox "Due on" [form; returning, shared.owner, shared.member]
- `/holdings/lab` button "See the risk and the hedge" [form; returning, shared.owner, shared.member]
- `/holdings/lab` link "Security and recovery" (opened: disclosure) [header; returning, shared.owner, shared.member]
- `/holdings/lab` link "Workspace and members" (opened: disclosure) [header; returning, shared.owner, shared.member]
- `/holdings/lab` link "Institutional desk" (opened: disclosure) [header; returning, shared.owner, shared.member]
- `/holdings/lab` link "Safeguards and records" (opened: disclosure) [header; returning, shared.owner, shared.member]
- `/holdings/lab` link "What this build is" (opened: disclosure) [header; returning, shared.owner, shared.member]
- `/holdings/lab` button "System" (opened: disclosure) [appearance; returning, shared.owner, shared.member]
- `/holdings/lab` button "Day" (opened: disclosure) [appearance; returning, shared.owner, shared.member]
- `/holdings/lab` button "Night" (opened: disclosure) [appearance; returning, shared.owner, shared.member]
- `/holdings/lab` combobox "Glass and moving lightAutomaticOnOff (plain)" (opened: disclosure) [header; returning, shared.owner, shared.member]
- `/holdings/lab` button "Sign out" (opened: disclosure) [header; returning, shared.owner, shared.member]
- `/holdings/lab` link "Buy or sell on Grow" [your mix; shared.owner, shared.member, business.owner]
- ... and 5 more (all in controls.json)

### `/readiness` (30)

- `/readiness` disclosure "The manifest's fingerprint" [this build; returning, dollar, shared.owner]
- `/readiness` disclosure "Each run, with its steps" [evidence on record; returning, dollar, shared.owner]
- `/readiness` disclosure "Not met or blocked (16)" [requirements not yet met; returning, dollar, shared.owner]
- `/readiness` disclosure "Met in part (105)" [requirements not yet met; returning, dollar, shared.owner]
- `/readiness` disclosure "Waiting for the owner’s decision (3)" [requirements not yet met; returning, dollar, shared.owner]
- `/readiness` disclosure "Register entry" [signing and who can act; returning, dollar, shared.owner]
- `/readiness` disclosure "Register entry" [what the protections promise; returning, dollar, shared.owner]
- `/readiness` disclosure "Register entry" [when qed cannot act; returning, dollar, shared.owner]
- `/readiness` disclosure "Register entry" [the on-chain wallet's earned limits; returning, dollar, shared.owner]
- `/readiness` disclosure "Register entry" [how it was checked; returning, dollar, shared.owner]
- `/readiness` disclosure "Register entry" [payments, law and licences; returning, dollar, shared.owner]
- `/readiness` disclosure "Register entry" [what this build is; returning, dollar, shared.owner]
- `/readiness` disclosure "Open risks of lower severity (45); they do not block on their own" [open risks, critical and high; returning, dollar, shared.owner]
- `/readiness` disclosure "Register entry" [privacy and ask; returning, dollar, shared.owner]
- `/readiness` disclosure "Register entry" [records and statements; returning, dollar, shared.owner]
- `/readiness` disclosure "What each one needs, in the research's words" [where qed could move real money; returning, dollar, shared.owner]
- `/readiness` link "Workspace and members" (opened: disclosure) [header; returning, dollar, shared.owner]
- `/readiness` link "Institutional desk" (opened: disclosure) [header; returning, dollar, shared.owner]
- `/readiness` link "Safeguards and records" (opened: disclosure) [header; returning, dollar, shared.owner]
- `/readiness` link "What this build is" (opened: disclosure) [header; returning, dollar, shared.owner]
- `/readiness` button "System" (opened: disclosure) [appearance; returning, dollar, shared.owner]
- `/readiness` button "Day" (opened: disclosure) [appearance; returning, dollar, shared.owner]
- `/readiness` button "Night" (opened: disclosure) [appearance; returning, dollar, shared.owner]
- `/readiness` combobox "Glass and moving lightAutomaticOnOff (plain)" (opened: disclosure) [header; returning, dollar, shared.owner]
- `/readiness` button "Sign out" (opened: disclosure) [header; returning, dollar, shared.owner]
- ... and 5 more (all in controls.json)

### `/vault/mandate` (30)

- `/vault/mandate` link "Pay and set aside" [on-chain wallet sections; returning, freelance.worker]
- `/vault/mandate` link "Convert" [on-chain wallet sections; returning, freelance.worker]
- `/vault/mandate` link "Automatic conversions" [on-chain wallet sections; returning, freelance.worker]
- `/vault/mandate` link "Records" [on-chain wallet sections; returning, freelance.worker]
- `/vault/mandate` link "Test lab" [on-chain wallet sections; returning, freelance.worker]
- `/vault/mandate` disclosure "Technical record" [mandate version #; returning]
- `/vault/mandate` button "Revoke the mandate" [revoke it; returning]
- `/vault/mandate` textbox "Most in one payment, in test rupees" [form; returning, freelance.worker]
- `/vault/mandate` textbox "Most in a day, in test rupees" [form; returning, freelance.worker]
- `/vault/mandate` textbox "Most over its whole life, in test rupees" [form; returning, freelance.worker]
- `/vault/mandate` textbox "Valid for how many days" [form; returning, freelance.worker]
- `/vault/mandate` button "See the exact mandate" [form; returning, freelance.worker]
- `/vault/mandate` disclosure "Test tokens: test rupees, test dollars and test euros, the usual ones" [set up your wallet; dollar, separate]
- `/vault/mandate` combobox "The treasury holds" [set up your wallet; dollar, separate]
- `/vault/mandate` combobox "The reserve holds" [set up your wallet; dollar, separate]
- `/vault/mandate` combobox "Conversions may pass through" [set up your wallet; dollar, separate]
- `/vault/mandate` checkbox "Time-lock withdrawals and resuming: withdrawing, setting money aside f" [set up your wallet; dollar, separate]
- `/vault/mandate` button "Confirm with your passkey and set it up" [set up your wallet; dollar, separate]
- `/vault/mandate` link "Workspace and members" (opened: disclosure) [header; dollar, separate]
- `/vault/mandate` link "Institutional desk" (opened: disclosure) [header; dollar, separate]
- `/vault/mandate` link "Safeguards and records" (opened: disclosure) [header; dollar, separate]
- `/vault/mandate` link "What this build is" (opened: disclosure) [header; dollar, separate]
- `/vault/mandate` button "System" (opened: disclosure) [appearance; dollar, separate]
- `/vault/mandate` button "Day" (opened: disclosure) [appearance; dollar, separate]
- `/vault/mandate` button "Night" (opened: disclosure) [appearance; dollar, separate]
- ... and 5 more (all in controls.json)

### `*` (29)

- `*` link "Skip to the page" [page; returning, dollar, shared.owner]
- `*` textbox "Ask QED" [ask qed; returning, dollar, shared.owner]
- `*` button "QED activePause" [header; returning, dollar, shared.owner]
- `*` button "Meera Iyer @demo.returning, account menu" [header; returning]
- `*` link "Save" [sections; returning, dollar, shared.owner]
- `*` link "Workspace and members" (opened: button HEADER) [header; returning, dollar, shared.owner]
- `*` link "Institutional desk" (opened: button HEADER) [header; returning, dollar, shared.owner]
- `*` link "Safeguards and records" (opened: button HEADER) [header; returning, dollar, shared.owner]
- `*` link "What this build is" (opened: button HEADER) [header; returning, dollar, shared.owner]
- `*` button "System" (opened: button HEADER) [appearance; returning, dollar, shared.owner]
- `*` button "Day" (opened: button HEADER) [appearance; returning, dollar, shared.owner]
- `*` button "Night" (opened: button HEADER) [appearance; returning, dollar, shared.owner]
- `*` combobox "Glass and moving lightAutomaticOnOff (plain)" (opened: button HEADER) [header; returning, dollar, shared.owner]
- `*` button "Sign out" (opened: button HEADER) [header; returning, dollar, shared.owner]
- `*` link "Ask" [sections; returning, dollar, shared.owner]
- `*` link "More" [sections; returning, dollar, shared.owner]
- `*` button "Dylan Brooks @demo.dollar, account menu" [header; dollar]
- `*` button "Kavya Menon Menon family home, owner, account menu" [header; shared.owner]
- `*` combobox "WorkspacePersonalMenon family home (owner)" (opened: button HEADER) [header; shared.owner]
- `*` button "Tara Menon Menon family home, operator, account menu" [header; shared.member]
- `*` combobox "WorkspacePersonalMenon family home (operator)" (opened: button HEADER) [header; shared.member]
- `*` button "Sanjay Kulkarni Lakeview Traders, owner, account menu" [header; business.owner]
- `*` combobox "WorkspacePersonalLakeview Traders (owner)" (opened: button HEADER) [header; business.owner]
- `*` button "Neha Patil Lakeview Traders, operator, account menu" [header; business.operator]
- `*` combobox "WorkspacePersonalLakeview Traders (operator)" (opened: button HEADER) [header; business.operator]
- ... and 4 more (all in controls.json)

## Controls with no accessible name

none

## Dead controls

none found by the inventory (it reads each element's React handlers and its ancestors', links and native behaviour; it does not click)

## Touch targets under 24 px at 390 px

- `/` button "Reset your password": 119.8 x 18.8 px [page; signed-out]
- `/` button "Recover your account": 124.6 x 18.8 px [page; signed-out]
- `/no-such-page` button "Reset your password": 119.8 x 18.8 px [page; signed-out]
- `/no-such-page` button "Recover your account": 124.6 x 18.8 px [page; signed-out]
- `/ (sign-up)` button "Reset your password": 119.8 x 18.8 px [page; signed-out]
- `/ (sign-up)` button "Recover your account": 124.6 x 18.8 px [page; signed-out]
- `/ (sign-in)` button "Reset your password": 119.8 x 18.8 px [page; signed-out]
- `/ (sign-in)` button "Recover your account": 124.6 x 18.8 px [page; signed-out]
- `/` button "Show all of it": 71.5 x 19.5 px [your on-chain wallet's standing policy keeps being refused; returning]
- `/` button "Show all of it": 71.5 x 19.5 px [not acknowledged for # minutes: removing a bill that your bank reserve counts is scheduled; returning]
- `/` button "Show all of it": 71.5 x 19.5 px [not acknowledged for # minutes: a bill that your bank reserve counted was removed; returning]
- `/` button "Show all of it": 71.5 x 19.5 px [not acknowledged for # minutes: your on-chain wallet's standing policy keeps being refused; returning]
- `/` button "Show all of it": 71.5 x 19.5 px [a bill that your bank reserve counted was removed; returning]
- `/` button "Show all of it": 71.5 x 19.5 px [removing a bill that your bank reserve counts is scheduled; returning]
- `/` button "Show all of it": 71.5 x 19.5 px [not acknowledged for # minutes: a passkey was added to your account; returning]
- `/` button "Show all of it": 71.5 x 19.5 px [not acknowledged for # minutes: your payment to reverse test co came back; returning]
- `/` button "Show all of it": 71.5 x 19.5 px [a passkey was added to your account; returning]
- `/` link "How what is kept is worked out": 188.9 x 19.5 px [your bank balance, at worst; returning, dollar]
- `/` link "Review all": 54.3 x 18.8 px [what qed may do; returning, dollar]
- `/` link "Invest ₹200 in Bitcoin in rupees": 171.3 x 17.5 px [what qed may do; returning, dollar]
- `/` link "Invest ₹200 in Bitcoin in rupees": 167.8 x 22.5 px [coming up and what happened; returning, dollar]
- `/` link "Fibre Broadband": 167.8 x 22.5 px [coming up and what happened; returning, dollar]
- `/` link "To City Power": 176.7 x 22.5 px [coming up and what happened; returning, shared.owner]
- `/` link "All activity, with the checks behind each": 219.6 x 19.5 px [coming up and what happened; returning, dollar]
- `/` button "Show less": 57.8 x 19.5 px [a passkey was added to your account; returning]
- `/pay` radio "City Power (citypower@upi)": 1 x 1 px [pay someone; returning, dollar]
- `/pay` radio "Anita RaoUnited States, USD, •••• 6789": 18 x 18 px [who; returning]
- `/pay` checkbox "Alpha Digest (simulated) (alpha-digest@simservice)": 18 x 18 px [services qed may buy from; returning, shared.owner]
- `/pay` checkbox "Beta Briefs (simulated) (beta-briefs@simservice)": 18 x 18 px [services qed may buy from; returning, shared.owner]
- `/holdings` link "Every order and payment, with the checks behind each": 302 x 19.5 px [your fills; returning, dollar]
- `/holdings/lab` checkbox "Every fee and tax I owe in the next 30 days is among my bills. Your bo": 20 x 20 px [what qed can promise about your money; returning, shared.owner]
- `/earn/bounties` radio "Bounty 1: OptimalityBountyOpen, 1,000.00 tUSD in the pool": 18 x 18 px [which bounty; returning, freelance.worker]
- `/earn/bounties` radio "Bounty 2: MaximalityBountyOpen, 1,000.00 tUSD in the pool": 18 x 18 px [which bounty; returning, freelance.worker]
- `/earn/bounties` radio "Your reserve vaultThe wallet's test-dollar vault, 0xBc1A…b041": 18 x 18 px [if it wins, the pool goes to; returning]
- `/earn/bounties` radio "Your owner accountThe account your passkeys sign for, 0xEC7F…32Af": 18 x 18 px [if it wins, the pool goes to; returning]
- `/safeguards` link "Sell all of Bitcoin in rupees if it falls 4% from its highWatching the": 106.2 x 19 px [what acts to protect you; returning, dollar]
- `/vault/treasury` checkbox "Rupees and dollars, 0.30% fee, deepNamed now": 18 x 18 px [pools to name; returning, freelance.worker]
- `/vault/treasury` checkbox "Rupees and dollars, 0.05% fee, thinNamed now": 18 x 18 px [pools to name; returning, freelance.worker]
- `/vault/treasury` checkbox "Rupees and euros, 0.30% feeNamed now": 18 x 18 px [pools to name; returning, freelance.worker]
- `/vault/treasury` checkbox "Dollars and euros, 0.30% fee, deep (the release's pool)Named now": 18 x 18 px [pools to name; returning, freelance.worker]
- `/vault/treasury` checkbox "Rupees and dollars, 1.00% fee, off-marketNamed now": 18 x 18 px [pools to name; returning, freelance.worker]
- `/vault/convert` link "Its record": 59.7 x 22.5 px [the last conversion; returning]
- `/vault/policy` radio "The co-signerIt refuses any tranche the policy does not call for. Dire": 18 x 18 px [enforced by; returning, freelance.worker]
- `/vault/policy` radio "A contract on the chainThe chain itself refuses anything else. It take": 18 x 18 px [enforced by; returning, freelance.worker]
- `/instructions/:id/amend` radio "Ask me each timeIt prepares each run and does nothing until you approv": 18 x 18 px [how it acts; returning, dollar]
- `/instructions/:id/amend` radio "Tell me first, then run unless I objectYou get notice before every run": 18 x 18 px [how it acts; returning, dollar]
- `/instructions/:id/amend` radio "On its ownIt runs inside the limits above without asking. You still se": 18 x 18 px [how it acts; returning, dollar]
- `/record/:id/pack` link "Open": 286 x 22.5 px [receipts; returning]
- `/` button "Show all of it": 71.5 x 19.5 px [not acknowledged for # minutes: a passkey was added to your account; dollar, freelance.worker]
- `/` button "Show all of it": 71.5 x 19.5 px [a passkey was added to your account; dollar, freelance.worker]
- `/vault` checkbox "Time-lock withdrawals and resuming: withdrawing, setting money aside f": 18 x 18 px [set up your wallet; dollar, separate]
- `/vault/mandate` checkbox "Time-lock withdrawals and resuming: withdrawing, setting money aside f": 18 x 18 px [set up your wallet; dollar, separate]
- `/vault/treasury` checkbox "Time-lock withdrawals and resuming: withdrawing, setting money aside f": 18 x 18 px [set up your wallet; dollar, separate]
- `/vault/convert` checkbox "Time-lock withdrawals and resuming: withdrawing, setting money aside f": 18 x 18 px [set up your wallet; dollar, separate]
- `/vault/policy` checkbox "Time-lock withdrawals and resuming: withdrawing, setting money aside f": 18 x 18 px [set up your wallet; dollar, separate]
- `/vault/records` checkbox "Time-lock withdrawals and resuming: withdrawing, setting money aside f": 18 x 18 px [set up your wallet; dollar, separate]
- `/vault/lab` checkbox "Time-lock withdrawals and resuming: withdrawing, setting money aside f": 18 x 18 px [set up your wallet; dollar, separate]
- `/vault/runs` checkbox "Time-lock withdrawals and resuming: withdrawing, setting money aside f": 18 x 18 px [set up your wallet; dollar, separate]
- `/workspace` checkbox "Whoever prepares a request cannot sign it (maker-checker)": 18 x 18 px [change who must sign; shared.owner, business.owner]
- `/vault` checkbox "Time-lock withdrawals and resuming: withdrawing, setting money aside f": 18 x 18 px [set up this workspace's wallet; shared.owner, business.owner]
- `/vault/mandate` checkbox "Time-lock withdrawals and resuming: withdrawing, setting money aside f": 18 x 18 px [set up this workspace's wallet; shared.owner, business.owner]
- `/vault/treasury` checkbox "Time-lock withdrawals and resuming: withdrawing, setting money aside f": 18 x 18 px [set up this workspace's wallet; shared.owner, business.owner]
- `/vault/convert` checkbox "Time-lock withdrawals and resuming: withdrawing, setting money aside f": 18 x 18 px [set up this workspace's wallet; shared.owner, business.owner]
- `/vault/policy` checkbox "Time-lock withdrawals and resuming: withdrawing, setting money aside f": 18 x 18 px [set up this workspace's wallet; shared.owner, business.owner]
- `/vault/records` checkbox "Time-lock withdrawals and resuming: withdrawing, setting money aside f": 18 x 18 px [set up this workspace's wallet; shared.owner, business.owner]
- `/vault/lab` checkbox "Time-lock withdrawals and resuming: withdrawing, setting money aside f": 18 x 18 px [set up this workspace's wallet; shared.owner, business.owner]
- `/vault/runs` checkbox "Time-lock withdrawals and resuming: withdrawing, setting money aside f": 18 x 18 px [set up this workspace's wallet; shared.owner, business.owner]
- `/` button "Show all of it": 71.5 x 19.5 px [not acknowledged for # minutes: the client disputes "product pages"; freelance.worker]
- `/earn/bounties` radio "Your reserve vaultThe wallet's test-dollar vault, 0x2Ce5…955C": 18 x 18 px [if it wins, the pool goes to; freelance.worker]
- `/earn/bounties` radio "Your owner accountThe account your passkeys sign for, 0x042B…1c4C": 18 x 18 px [if it wins, the pool goes to; freelance.worker]

## Pages that scroll sideways

none

## Pages with script errors, console errors or HTTP errors

- signed-out `/reset-password` at 1440 px: HTTP 410 /api/auth/password/reset/state
- signed-out `/recover` at 1440 px: HTTP 410 /api/auth/recovery/link/state
- signed-out `/reset-password` at 390 px: HTTP 410 /api/auth/password/reset/state
- signed-out `/recover` at 390 px: HTTP 410 /api/auth/recovery/link/state
