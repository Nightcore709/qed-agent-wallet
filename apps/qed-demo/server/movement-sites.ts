/**
 * R17 LEDGER lane: every site that posts to the ledger, classified for the movement register (ADR-2 decision 1, A1, A15's
 * scan). A site that reaches outside the household or passes value between households writes its register step in the
 * same `post` call (its `movement` field); every other site is exempt here, with its reason. The scan test
 * (server/movement-sites.r17-ledger.test.ts) reads every production file and fails when a site is missing from this
 * table, when a site the table says moves money has no `movement`, or when an exempt site writes one.
 *
 * Measured 10 Dec 2026: 36 production sites in 13 files (the money inventory's own list names 36, though its sentence
 * says 34), one more for the house books' projection, and 14 in four test-fixture files.
 */
import type { MovementKind, Source } from './movements.ts'

export type SiteStep = 'opened' | 'booked' | 'compensate' | 'exempt'
export interface SiteClass { step: SiteStep; movement: MovementKind | null; source: Source | null; counterparty: string | null; why: string }
const s = (step: SiteStep, movement: MovementKind | null, source: Source | null, counterparty: string | null, why: string): SiteClass => ({ step, movement, source, counterparty, why })
const fixture = (why: string): SiteClass => s('exempt', null, null, null, `a test fixture that builds a household's books for a test; it never runs in the application (${why})`)

/** By file, then by the ledger entry kind each site posts. `count` is the number of `post(` calls in the file. */
export const MOVEMENT_SITES: Readonly<Record<string, { count: number; kinds: Readonly<Record<string, SiteClass>> }>> = {
  'server/execute.ts': { count: 14, kinds: {
    'fund-purchase-paid': s('opened', 'fund-purchase', 'action', 'paper-mf', 'the purchase money leaves the bank for the fund house (opened; filled at submit with the registrar\'s reference)'),
    'payment-sent': s('opened', 'payment', 'action', 'paper-rail', 'a payment\'s money set aside onto the rail (opened; filled at submit with the rail\'s reference, or in doubt)'),
    'fund-units-allotted': s('booked', 'fund-purchase', 'action', 'paper-mf', 'the fund house allots units: the purchase is booked'),
    buy: s('booked', 'fill', 'action', 'a venue', 'a fill: units in from the venue, money out of the bank'),
    sell: s('booked', 'fill', 'action', 'a venue', 'a fill: units out to the venue, money (or a sum the venue owes) in'),
    'fund-units-redeemed': s('booked', 'fill', 'action', 'paper-mf', 'a redemption: units out, a sum the fund house owes in'),
    'fund-redemption-paid': s('booked', 'sale-settlement', 'action', 'paper-mf', 'the fund house pays a redemption'),
    'sale-settled': s('booked', 'sale-settlement', 'action', 'a venue', 'a sale settles: money in, the sum owed out'),
    'fund-purchase-returned': s('compensate', 'fund-purchase-returned', 'action', 'paper-mf', 'typed compensation of the fund purchase'),
    'payment-settled': s('booked', 'payment', 'action', 'paper-rail', 'the rail settles the payment: booked'),
    'payment-returned': s('compensate', 'payment-returned', 'action', 'paper-rail', 'typed compensation: the rail returned the payment before it settled'),
  } },
  'server/recon.ts': { count: 1, kinds: { 'payment-reversed': s('compensate', 'payment-reversed', 'engine:recon', 'paper-rail', 'typed compensation: reconciliation books a reversal the rail made') } },
  'server/owner.ts': { count: 2, kinds: {
    'income-earn': s('booked', 'money-in', 'route:money-in', 'paper-bank', 'money in by hand, recorded as earnings (paper only)'),
    'paper-topup': s('booked', 'money-in', 'route:money-in', 'paper-bank', 'money in by hand (paper only)'),
    'dispute-refund': s('compensate', 'dispute-refund', 'engine:dispute', 'paper-rail', 'typed compensation: a payee refunds after a dispute'),
  } },
  'server/bank.ts': { count: 4, kinds: {
    'income-salary': s('booked', 'salary', 'engine:bank', 'paper-bank', 'the paper bank pays a salary in'),
    'loan-instalment': s('booked', 'instalment', 'engine:bank', 'paper-bank', 'the paper bank takes an instalment'),
    'card-interest': s('booked', 'card-interest', 'engine:bank', 'paper-bank', 'the card issuer charges interest: no holding changes, the debt grows; the row records the movement'),
    'savings-interest': s('booked', 'savings-interest', 'engine:bank', 'paper-bank', 'the paper bank pays interest'),
  } },
  'server/securities-books.ts': { count: 1, kinds: { coupon: s('booked', 'coupon', 'engine:securities', 'paper-gsec', 'an issuer pays a coupon') } },
  'server/household.ts': { count: 1, kinds: { opening: s('booked', 'opening', 'route:household', 'paper-bank', 'typed opening balances on paper: the household\'s baseline at its holders') } },
  'server/escrow.ts': { count: 1, kinds: { 'income-earn': s('booked', 'escrow-earning', 'escrow', 'paper-escrow', 'the paper escrow pays the earner') } },
  'server/netting.ts': { count: 1, kinds: { netting: s('booked', 'netting', 'route:netting', 'household', 'each workspace\'s side of a cycle, one group per cycle (decision 5)') } },
  'server/fx.ts': { count: 1, kinds: {
    'fx-conversion': s('booked', 'conversion', 'desk:fx', 'paper-fx-desk', 'the exchange desk converts'),
    'xb-payment': s('opened', 'abroad-payment', 'desk:abroad', 'paper-abroad', 'a payment abroad funded by a conversion (the same site, called by the abroad flow)'),
  } },
  'server/exchange.ts': { count: 1, kinds: { 'fx-conversion': s('booked', 'conversion', 'desk:fx', 'paper-fx-desk', 'the exchange for every home converts (R17 EXCHANGE): the same register row as fx.ts bookConversion writes') } },
  'server/abroad.ts': { count: 2, kinds: {
    'xb-payment': s('opened', 'abroad-payment', 'desk:abroad', 'paper-abroad', 'a payment abroad from a foreign balance'),
    'xb-credited': s('booked', 'abroad-payment', 'desk:abroad', 'paper-abroad', 'credited on its value date: booked'),
  } },
  'server/goals.ts': { count: 1, kinds: { 'goal-release': s('exempt', null, null, null, 'own: from the household\'s set-aside to its bank account, both held at the paper bank; nothing reaches outside the household') } },
  'server/cn-hk-desk.ts': { count: 4, kinds: {
    buy: s('booked', 'cnhk-fill', 'desk:cnhk', 'paper-cnhk', 'a fill at the China and Hong Kong desk'),
    sell: s('booked', 'cnhk-fill', 'desk:cnhk', 'paper-cnhk', 'a fill at the China and Hong Kong desk'),
    'sale-settled': s('booked', 'cnhk-settlement', 'desk:cnhk', 'paper-cnhk', 'a sale\'s money arrives'),
    'fixture-holding': s('booked', 'cnhk-fixture', 'desk:cnhk', 'paper-cnhk', 'a holding the desk\'s test path places: it changes a holding at the venue, so it is registered'),
  } },
  'server/chain-books.ts': { count: 3, kinds: {
    // the chain's booking kinds are chosen in code (booking()); the post itself names b.kind, so the scan reads no literal there
    'chain-reversal': s('compensate', 'chain-reorg', 'chain', 'chain:eip155:31337', 'typed compensation: a reorganisation, by each household\'s books (A2)'),
    'chain-closing': s('booked', 'chain-closing', 'chain', 'chain:eip155:31337', 'the owner-approved closing of a chain that is gone'),
  } },
  // R17 ADAPTERS (merged into claude/r14 at cbb5a084): the outbox's two posting sites, pending the lead's integration of its writer
  // with the ledger's bookOutside (PENDING_INTEGRATION below). Nothing writes outbox rows yet (the adapters' merge note).
  'server/outbox.ts': { count: 2, kinds: {} },
  // R17 K-EXAMPLE: the example household's months before today, written when it opens, each as the site it stands for books it
  'server/example-months.ts': { count: 10, kinds: {
    'income-salary': s('booked', 'salary', 'engine:bank', 'paper-bank', 'the example\'s salary in a past month, as server/bank.ts books it'),
    'loan-instalment': s('booked', 'instalment', 'engine:bank', 'paper-bank', 'the example\'s instalment in a past month, as server/bank.ts books it'),
    'card-interest': s('booked', 'card-interest', 'engine:bank', 'paper-bank', 'the example\'s card interest for a past month, as server/bank.ts books it'),
    'savings-interest': s('booked', 'savings-interest', 'engine:bank', 'paper-bank', 'the example\'s savings interest for a past month, as server/bank.ts books it'),
    'card-purchase': s('booked', 'payment', 'engine:bank', 'paper-bank', 'the example\'s card spending in a past month, as the card issuer (the paper bank) records it: no holding changes, the debt grows'),
    'payment-sent': s('opened', 'payment', 'action', 'paper-rail', 'a past payment\'s money set aside onto the rail, as execute.ts books it'),
    'payment-settled': s('booked', 'payment', 'action', 'paper-rail', 'the rail settled the past payment, as execute.ts books it'),
    'fund-purchase-paid': s('opened', 'fund-purchase', 'action', 'paper-mf', 'a past fund purchase\'s money to the fund house, as execute.ts books it'),
    'fund-units-allotted': s('booked', 'fund-purchase', 'action', 'paper-mf', 'units allotted at the NAV recorded for the past day, as execute.ts books it'),
    buy: s('booked', 'fill', 'action', 'paper-exchange', 'shares bought at the close recorded for the past day, as execute.ts books a fill'),
  } },
  'server/house-books.ts': { count: 1, kinds: { 'house-books': s('exempt', null, null, null, 'the house books\' own entries, projected from the register: they are the register\'s projection, not movements') } },
  // R17 (12 Dec): the backups' fixture is also the load test's seed, whose verify compares the house books with the register: its
  // entries write their steps as the product's do (server/backup-fixture.r17-houses.test.ts)
  'server/backup-fixture.ts': { count: 2, kinds: {
    income: s('booked', 'salary', 'engine:bank', 'paper-bank', 'the fixture\'s salary, paid in by the paper bank as server/bank.ts books it'),
    spend: s('booked', 'payment', 'action', 'paper-bank', 'the fixture\'s spending: a payment the paper bank made from the bank account, booked in one step (no rail record, so nothing reconciles it against the rail)'),
  } },
  'server/spending-fixture.ts': { count: 6, kinds: { 'payment-settled': fixture('spending'), 'dispute-refund': fixture('spending'), spend: fixture('spending'), 'payment-sent': fixture('spending'), 'loan-instalment': fixture('spending') } },
  'server/stress-fixtures.ts': { count: 1, kinds: { buy: fixture('stress') } },
  'server/tax-fixture.ts': { count: 5, kinds: { buy: fixture('tax'), sell: fixture('tax'), transfer: fixture('tax'), 'fund-units-allotted': fixture('tax'), 'fund-units-redeemed': fixture('tax') } },
}

/** The seven flows that bypass the action engine (money inventory, Path B), and how each reaches the register. */
export const FLOWS_OUTSIDE_THE_ENGINE: readonly { flow: string; where: string; register: string }[] = [
  { flow: 'the exchange desk', where: 'server/fx.ts bookConversion, server/exchange.ts bookExchange', register: 'source desk:fx; one booked conversion per quote; the desk is the counterparty, every cash leg is at the paper bank' },
  { flow: 'payments abroad', where: 'server/abroad.ts payAbroad, abroadTick', register: 'source desk:abroad; opened when paid (the money in transit on the route), booked when credited on the value date' },
  { flow: 'the China and Hong Kong desk', where: 'server/cn-hk-desk.ts bookFill, bookPending, fixtureOpen', register: 'source desk:cnhk; each fill and each settlement booked, keyed by its entry' },
  { flow: 'a goal\'s release', where: 'server/goals.ts releaseSetAside', register: 'exempt: own (set-aside to bank, both at the paper bank)' },
  { flow: 'netting between workspaces', where: 'server/netting.ts settleIfReady', register: 'source route:netting; each workspace\'s side booked, all in the group netting:<cycle>' },
  { flow: 'the paper escrow', where: 'server/escrow.ts settle', register: 'source escrow (a role\'s move or a deadline\'s default); keyed by the milestone' },
  { flow: 'money in by hand', where: 'server/owner.ts recordMoneyIn', register: 'source route:money-in; keyed by the entry (its client key when one is given)' },
]

/** Decision 7: the calls that rightly differ the second time, so that a second call is a second movement, not a replay. */
export const RIGHTLY_DIFFER: readonly { call: string; why: string }[] = [
  { call: 'a new preview (server/owner.ts previewAction)', why: 'each preview mints a new economic id: a second preview is a second request, and its approval is its own' },
  { call: 'sell-all', why: 'its quantity is fixed when it is planned, from what is free then: a second sell-all sells what is free by then' },
  { call: 'money in by hand without a client key (POST /api/money-in, paper only)', why: 'each call has a reference of its own (in:<random>); with a client key (Idempotency-Key) a repeat is one effect' },
]

/**
 * Posting sites the lead integrates with the register in one step (the ledger's bookOutside and the adapters' writeMovement are two
 * meeting points of the entry, its register row and its outbox row): each with what it lacks. Nothing reaches them yet: no outbox
 * row is written by any flow. The site scan holds this list to exactly these sites.
 */
export const PENDING_INTEGRATION: readonly { file: string; fn: string; missing: string }[] = [
  { file: 'server/outbox.ts', fn: 'writeMovement', missing: 'posts the caller\'s entry, so its register step is the caller\'s to state: bookOutside requires it by type (EntryInput & { movement: MovementDirective }); writeMovement does not yet' },
  { file: 'server/outbox.ts', fn: 'reverseCallEntry', missing: 'reverses an unsent call\'s entry by posting its lines negated, with no register step: decision 6 has no "post the opposite"; it wants the call\'s flow\'s typed compensation (for a payment, payment-returned), so the register\'s row does not stay opened while the money is back' },
]
