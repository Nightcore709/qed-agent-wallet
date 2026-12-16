# QED

**An autonomous money agent that can only do what its owner has signed for.**

QED looks after a household's money: it pays bills, saves, invests, earns and protects. Every action it takes is checked by
fixed rules against limits the owner approved with a passkey (in the labelled example household, with the example's own
approval, refused for every other account), and every action leaves a receipt that anyone can re-verify. A model may
propose; it can never approve, send or change anything. The rules decide, and the owner's signature is the only authority.

QED runs today in **paper mode**: practice money (paper balances and valueless test tokens on a local chain). Every price
is labelled with its source and time. The owner's own installation prices from live market data; a public address shows a
market's live prices only once its owner has recorded that provider's permission, and until then, as on the hosted preview,
QED generates the prices on the installation and says so. It is the complete product, running end to end, with the engine, the checks and the receipts real; the
money in it is practice money. Hosted preview: https://qedwallet.tech/

## Who it is for

Households and freelancers with irregular income and fixed obligations: the person whose client pays on the 20th and whose
rent is due on Friday. QED answers the question they actually have ("after I pay Friday's rent, how much can I invest?")
from their own books, with the working shown, and then acts on the answer within the limits they set.

## What it does

| Pillar | What QED does |
|---|---|
| **Spend** | Pays bills and payees by the exact terms you approve. Names a look-alike payee before it is added. Holds a new payee's first large payment for a day, with the money set aside and cancellable. |
| **Save** | Keeps a floor in the bank with your bills and instalments counted against it: QED's rules accept no step that would take your worst case below it unless you knowingly accept it. Shows the hardest day ahead and the most your instructions could ever take. |
| **Grow** | Invests in funds and digital assets inside a signed limit, with every price shown with its source and age. Can hold a dollar reserve and keep it topped up by a standing policy. |
| **Earn** | Tracks work paid in milestones, with escrow on the on-chain wallet between two households. |
| **Protect** | One place for everything QED may do, each with its own pause; your passkeys, recovery contacts and sessions; and a single control that pauses QED, resumed only with your passkey. |
| **Ask** | A plain-language assistant that cites the records behind each figure it gives. Its proposals are drafts: they become instructions only when you sign them, after the same checks as one you wrote. |

Everything QED does is written to an append-only double-entry ledger, reconciled against the venue's own books, and
sealed in a hash-chained receipt. Closing the browser does not stop the engine; what fell due while it was not running is
recorded as missed and never executed late.

## How it is built

- **The verification kernel** (`shared/kernel/`, `KERNEL.md`) is a set of pure rules: no clock, no database, no network, no
  model. It decides whether money may move, and every caller reaches it through one entry point.
- **The engine** (`server/`) takes one action from asked to receipted: authority check, the household's own safety rules,
  execution, reconciliation, receipt. Money is exact fixed-point integers throughout.
- **Authority** is a passkey signature over the exact terms of each approval: outside the labelled example household, only
  your passkey approves. The example's own approval covers its paper payments, orders and rules, is recorded as the
  example's, and is refused for every other account. The server never holds a key that can approve.
  The signature is verified when the API accepts it and again by the engine before anything moves.
- **The money mode** is one setting with one table (`server/mode.ts`): `paper` (the default and today's mode), `sandbox`
  and `live`. A flow with no adapter for a mode is closed in that mode.
- **The on-chain wallet** (`chain/`) is a vault whose owner is an account whose signers are the household's passkeys,
  with a spending mandate the owner signs, a delay on anything that weakens protection, and a co-signer that checks each
  payment against its budget.
- **The interface** (`src/`, `DESIGN.md`) is built for phones and desktops, light and dark, with keyboard-only paths and
  a measured accessibility pass.

### The connection layer

QED reaches the outside world through 17 ports written in QED's own words (bank link, statement, payments, mandate, card,
identity, screening, broker, exchange, cross-border, escrow, market data, message, key custody, travel rule, paid services,
calendar). Behind them sit 23 adapters, each built to the provider's published API and cited to the page and the day it was
read:

| Area | Adapters |
|---|---|
| Banks and account data | Setu's Account Aggregator gateway (India), Plaid (US), Column (ACH and FedNow), GoCardless (Bacs and SEPA Direct Debit), Razorpay (UPI Autopay and payouts) |
| Brokers and markets | Upstox (India), Alpaca Broker and Alpaca Market Data (US), the ECB's euro reference rates |
| Payments across borders | Airwallex, Wise Platform |
| Identity and cards | Setu (DigiLocker and PAN), Persona, Sumsub, Lithic |
| Screening | OFAC, EU, UK and UN sanctions lists screened by QED's own engine; Sumsub for PEP and adverse media; a travel-rule contract |
| Keys and messages | AWS KMS, web push, Postmark |

Every adapter has a **conforming simulator** (`sim/`) that serves the same paths, payloads, status codes, signature schemes and
webhooks the adapter uses, and a contract test that runs against it, including the faults a provider can have: a timeout,
a connection cut after the provider acted, a missing idempotency window, out-of-order and duplicate events.

The design makes the connection layer safe to attach to money:

- **A call that moves money is a row in an outbox**, written in the same transaction as the ledger entry, and made by a
  worker process of its own. The worker re-proves each row (hash, key, mode, authority, amount) before every call.
- **One approval pays once.** The idempotency key is derived from the approval; a standing authority is spent one
  execution at a time.
- **When an answer is in doubt, QED asks and never re-sends.** It looks the payment up by its reference or waits for the
  statement.
- **Adapters cannot be reached by the engine or the API**: a test loads the real module graph and fails if an adapter
  appears in it. Personal details are kept as deletable records and resolved only at send time.
- **Every outbound call passes one transport** that checks the destination against the provider's constant address.

### Security and verification

- **Passkeys for authority.** A password session can look and set up; outside the labelled example household, only a passkey
  approves (the example's own approval is refused for every other account). A recovery waits 72 hours and
  any of the account's passkeys can cancel it.
- **Encryption.** Backups and migration copies are sealed with AES-256-GCM under a purpose-bound key hierarchy, with a
  rehearsed restore, and per-person keys make an erased person's exported copies unreadable (`docs/ENCRYPTION.md`).
- **Post-quantum protection** (`server/pq.ts`, ADR-6). QED's signatures on stamps and checkpoints are hybrids of ML-DSA-65
  and Ed25519 (RFC 10073), with SLH-DSA beside them on the long-lived records. Key establishment for the hand-off is
  ML-KEM-1024 with P-384. Where QED terminates TLS itself it is TLS 1.3 with the hybrid X25519MLKEM768 group first. Every start first proves the post-quantum primitives
  against known answers. Passkeys and chain signatures follow their own standards.
- **Money rules that hold.** The reserve and floor calculations are backed by exhaustive-search tests and a clean-room second
  implementation.
- **Tested.** Over 800 unit, property and integration test files and 140 browser specs driven in Chrome through the built interface with
  fresh passkey accounts and a virtual authenticator. Scripted adversarial suites exercise forged and replayed approvals,
  cross-site requests, cross-household access and attempts to weaken a protection. A corpus of adversarial prompts shows
  what QED's checks refuse whatever a model proposes.
- **Standards.** Assessed row by row against OWASP ASVS 5.0 (levels 1 and 2, 253 requirements), each met row tied to its code
  and a passing test; software bills of materials and vulnerability scans of the app and the wallet service are in
  `evidence/r17-security/`.
  Accessibility is checked with axe (WCAG 2.2 A and AA), at 200% and 400% zoom, and by keyboard.
- **Evidence you can re-run.** `npm run verify` re-derives every balance from the ledger and re-checks every receipt's
  fingerprint. `evidence/` holds the recorded runs: the engine through a night of sleep, killed mid-payment and recovered,
  twelve minutes unattended with the browser closed, a restore drill, and the vault's end-to-end journey.

## See it

- **The judge path** (`/judge`): a recorded, read-only demonstration with no account. A freelancer's client pays ₹60,000; rent
  is due Friday; after the bills and the protected minimum, QED shows what is available to invest. A permitted ₹10,000 fund
  purchase is accepted and receipted; the same investment at ₹60,000 is refused by one named check; and the browser
  recomputes the receipts' SHA-256 hashes. The agent in the recording is labelled as a scripted double or a real model,
  whichever it was.
- **Create an account** on the first screen: a passkey alone, or a name, an email address and a password (ten characters or
  more) and then a passkey for approvals. Then open a household and set up your own figures beside a live preview of where
  they leave you.

## Run it

Needs Node 26 (26.13.1 or later, below 27) and, for the on-chain wallet, Foundry's `anvil` in `~/.foundry/bin`.

```bash
cd "$(git rev-parse --show-toplevel)/apps/qed-demo"
scripts/review-build.sh restart     # or: start, stop, status
```

Then open **http://localhost:5174** (the name `localhost`: a passkey is bound to the site's name). The script builds the
interface and starts the wallet service with its local chain, the engine and the API together, taking a sealed backup first.

By hand, each command in its own terminal:

```bash
npm ci --ignore-scripts && npm run build
npm run engine
QED_WEB_PORT=5174 npm run api
cd chain && PATH="$HOME/.foundry/bin:$PATH" QED_RAIL_SEAL=1 node serve.ts
```

Other commands: `npm run status`, `npm run verify`, `npm run sim` (the provider simulators), `npm run worker` (the outbox
worker), `npm test`, `npm run typecheck`. Deploying to a container host, with the supervisor and the rehearsed restart,
backup, restore and rollback: `docs/DEPLOY.md`. Tests:

```bash
npm test
npm run build && npx playwright test -c browser/playwright.config.ts
```

## Where things are

| Path | What |
|---|---|
| `server/` | The engine and the API: ledger, execution, policy, instructions and their runs, liquidity, valuation, market data, venues, reconciliation, receipts, the money mode, the outbox |
| `server/ports/`, `server/adapters/`, `sim/` | The connection layer: ports, provider adapters and their simulators. The recipe for a new adapter is `server/adapters/README.md` |
| `shared/` | Arithmetic used by server and interface alike: fixed-point money, the kernel, flow envelopes, hashing |
| `src/` | The interface: screens, the component kit, charts and the signing sheet |
| `chain/` | The vault, its contracts and the wallet service, on a local chain. `chain/README.md` |
| `SECURITY.md`, `docs/` | The security model, permissions, encryption, deployment and operations |
| `evidence/`, `browser/` | Recorded runs and the browser suite |

## Boundaries

QED runs in paper mode: practice money and valueless test tokens. Each market data source is used as `server/deployment.ts`
allows it: a public installation shows a source's live prices only where its terms allow public display or its owner has
recorded written permission, and generates prices on the installation for the rest. Real money, real accounts and public chains
are separate steps that each need the owner's explicit approval, and the money mode is what gates them.
