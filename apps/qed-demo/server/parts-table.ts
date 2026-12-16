/**
 * The parts table (R17; docs/handoff/r17/ADR-5-currency-parity.md, decision 14 with amendments A9 and A7): ONE table of what a
 * household may use. A row is a PART of QED, the word the refusal itself uses ("This part of QED works in rupees only"). The table
 * says, for each part: who it is open to by HOME CURRENCY (all eleven, each open or closed with the reason), in which COUNTRIES it
 * is offered, per MONEY MODE, and whether it exists because of an Indian rule (`ruleSource`).
 *
 * This step (step 3 of the ADR's order of work) opens nothing and closes nothing: every cell is what the code did at revision
 * ca35a11e. Later steps change what a household may use by editing a row here, and nowhere else.
 *
 * Two sorts of row, told apart by `by`:
 *   - 'gate'     Every route of the API belongs to exactly one such part (`partOfRoute`, the one place that says which). The
 *                dispatcher (server/api.ts) asks `gate` after the role check and before the handler; a closed cell is refused there.
 *                A route that belongs to no part is refused whoever asks: nothing is reachable that this table does not name.
 *   - 'handler'  A closure made inside a handler, on WHAT a request asks for: the kind of an instruction, an instrument's market,
 *                a listing's settlement currency, the currency chosen at set-up. The handler still refuses, in its own file; the
 *                row describes it, and server/parts-handlers.r17-access.test.ts calls each handler and compares. No route is
 *                given a handler part.
 *
 * What the gate reads: the home currency and the COUNTRY of the household the request acts in (round 2: a row's countries are enforced
 * here, and again by the offers of server/eligibility.ts, which read the same row), and the money mode. For any mode that is not paper the
 * gate ALWAYS asks the money mode from OUTSIDE the table (server/mode.ts and server/door.ts are the only places that know a mode's
 * rules; `gate`'s last argument); with no such answer `gate` throws. A sandbox or live column of a row here can only CLOSE (a country
 * must be in the paper column AND in the mode's); nothing the table or the mode says can open what the other closes.
 *
 * WHICH PART A ROUTE BELONGS TO is declared, one line per route, in server/route-parts.ts; `confirmedPart` keeps the declaration only if
 * the derivation below (`partOfRoute`, by area, method and role) agrees, so a new route is given no part by its area. The guards that
 * live in handlers (the kinds of instruction, US shares, the China and Hong Kong desk, India's rails, an offer's countries, an order by
 * hand, the stress test, netting) READ THEIR ROW (`kindOpenTo`, `listingOpenTo`, `requireOpen`, `offeredInOf` ...): editing a row changes what
 * the server enforces. Where an approved action is carried out, server/parts-effect.ts `assertPart` asks the same row for the
 * approval's own household.
 *
 * A route that acts for the signed-in PERSON and not for a household (sign-in, security, the guardian's answers) may only belong to
 * a part that is the same for every currency and every country: server/parts-table.r17-access.test.ts holds every route to that.
 *
 * Generated from this file: docs/PARTS.md (scripts/parts.ts) and the "Part" column of docs/PERMISSIONS.md.
 */
import { type Currency, nameWithCode, PAPER_CURRENCIES } from '../shared/currency.ts'
import { ROUTES as DESK_ROUTES } from '../shared/cnhk/identity.ts'
import { homeRefusal, INR_ONLY_REASON, requireRupeeHome } from './home-currency.ts'
import { AppError } from './core.ts'
import { LEGAL_JURISDICTIONS } from './legal.ts'
import { listOf, nameOf } from './jurisdiction-names.ts'

// ------------------------------------------------------------------------------------------------ the shape of a row

/** The three money modes (ADR-1). This table only keys its columns by their names; what a mode means is server/mode.ts's alone. */
export type MoneyMode = 'paper' | 'sandbox' | 'live'
/** The mode every household runs in today, and the one column this table fills. */
export const PAPER = 'paper' satisfies MoneyMode

export type Cell = { readonly open: true } | { readonly open: false; readonly reason: ReasonId }
export type Homes = Readonly<Record<Currency, Cell>>
/** The countries whose households a part is offered to: every one, or the list (the codes of server/legal.ts LEGAL_JURISDICTIONS). */
export type Countries = 'all' | readonly string[]
export interface ModeColumn { readonly countries: Countries }
/** One column per money mode. Only `paper` is filled: an empty column is answered from outside the table (see `gate`). */
export interface Modes { readonly paper: ModeColumn; readonly sandbox?: ModeColumn; readonly live?: ModeColumn }

/** Which of an area's routes a gate part takes. With neither `under` nor `shaped` it takes the rest of the area. */
interface Takes {
  /** Only reads (GET) or only changes (every other method); absent: both. */
  readonly does?: 'read' | 'change'
  /** Only paths at or under one of these. */
  readonly under?: readonly string[]
  /** Only paths of exactly this shape. */
  readonly shaped?: RegExp
  /** Only a route registered for the person ('person' as its least role), never one that acts for a household. */
  readonly forPerson?: true
}

export interface Part {
  readonly id: string
  /** What it is, in plain words. */
  readonly title: string
  /** The first segment of its /api path. The id is the area, or the area and a name after a dot. */
  readonly area: string
  /** 'IN' when the part exists because of an Indian rule (ADR-5 A7); otherwise null. */
  readonly ruleSource: 'IN' | null
  readonly homes: Homes
  readonly modes: Modes
  /** A part that exists only in these money modes: closed in every other, whatever the household (R17 mode lane: the operators exist only in a live installation). */
  readonly openOnlyIn?: readonly MoneyMode[]
  /** The refusal's code and plain words where `openOnlyIn` closes it. */
  readonly closedElsewhere?: { readonly code: string; readonly words: string }
  /** Who refuses a closed cell today: the dispatcher's gate, or a handler that this row describes. */
  readonly by: 'gate' | 'handler'
  /** A gate part: its routes. */
  readonly takes?: Takes
  /** A gate part that no route has, today: nothing is declared to it, the area gives it no route, and the gate refuses whoever asks. */
  readonly noRoute?: true
  /**
   * 'handler': a REQUEST to this part is not refused by country at the gate, because the refusal is worded by what the request names (a payment
   * abroad is offered by the route of its payee, server/abroad.ts) and the handler asks `assertOffered` of the same row, in that offer's words, as
   * it always did. Where the effect happens (`assertPart`) the country is asked all the same.
   */
  readonly countryBy?: 'handler'
  /** A handler part: the function that refuses. A gate part whose countries a handler enforces: that function. */
  readonly where?: string
  /** What the refusal's sentence names as closed, where the sentence takes a subject. */
  readonly subject?: string
  /** A handler part of server/programs.ts: the kind of instruction. */
  readonly instructionKind?: string
  /** A handler part of server/owner.ts: the venue of the instrument an order names, and the currency it is quoted in. */
  readonly venue?: string
  readonly quote?: 'INR' | 'USD'
  /** A handler part of the China and Hong Kong desk: the currency its listings settle in. */
  readonly settlement?: 'CNH' | 'HKD' | 'CNY'
}

// ------------------------------------------------------------------------------------------------ the reasons, in today's words

/** The subject of the gate's sentence: server/api.ts wrote exactly this before the table existed. */
const GATE_SUBJECT = 'This part of QED'

interface Reason {
  /** What the server answers when it refuses for this reason. null: nothing is refused over HTTP (the words are inside a 200 answer, or nothing is said). */
  readonly status: number | null
  readonly code: string | null
  /** The sentence a household is given, or null where it depends on what was asked for (an instrument, a route) or nothing is said. */
  readonly words: (home: Currency, part: Part) => string | null
}
const REASON_TABLE = {
  /** 409 from the gate, and from the handlers that call requireRupeeHome with their own subject (server/home-currency.ts). */
  'rupees-only': { status: 409, code: 'rupees_only', words: (home, part) => INR_ONLY_REASON(home, part.subject ?? GATE_SUBJECT) },
  /** server/us-money.ts US_HOME_REASON, word for word: it names the bare code. */
  'us-dollars-only': { status: 409, code: 'us_home_currency', words: (home) => `US shares are bought with US dollars, and your home currency is ${home}. QED never converts one foreign currency into another, so it keeps your money in your own currency.` },
  /** server/cn-hk-desk.ts deskClosedWhy, word for word. The order sheet answers 200 and carries the refusal inside, with this code. */
  'settles-in-another-currency': { status: null, code: 'home-currency', words: (home, part) => `This market settles in ${part.settlement}, and your home currency is ${home}. QED never converts one foreign currency into another, so it keeps your money in your own currency.` },
  /** Set-up: 400 invalid, with these words in fields.homeCurrency (server/household.ts validateProfile). The cell is the currency being chosen. */
  'not-a-home-currency': { status: 400, code: 'invalid', words: (home) => homeRefusal(home) },
  /** shared/currency.ts marketAccessRefusal: the sentence names the order's own currency, so the table holds none. */
  'no-market-in-that-currency': { status: 409, code: 'no_market_access', words: () => null },
  /** shared/cnhk/identity.ts: the route's own refusal, inside the desk's 200 answer. */
  'mainland-residents-only': { status: null, code: 'route-not-allowed', words: () => DESK_ROUTES['cn-domestic'].refusal },
  /** server/venues.ts chooseRail: nothing is refused and nothing is said; whatever rail was asked for, the payment goes by the one simulated bank transfer. */
  'one-bank-transfer': { status: null, code: null, words: () => null },
  /** The card programme (R17 CARDS): a US card in US dollars, for a US-dollar household; the country is the row's US column. */
  'us-dollar-card': { status: 409, code: 'card_us_home', words: (home) => `The card programme is a US card in US dollars, and your home currency is ${nameWithCode(home)}: it is offered only to a household whose home currency is the US dollar.` },
} as const satisfies Record<string, Reason>
export type ReasonId = keyof typeof REASON_TABLE
export const REASONS: Readonly<Record<ReasonId, Reason>> = REASON_TABLE
/** The country's refusal (server/eligibility.ts assertOffered): its sentence names the instrument or the route, so the table holds none. */
export const COUNTRY_REFUSAL = { status: 403, code: 'not_offered_here' } as const

// ------------------------------------------------------------------------------------------------ how a row is written

const OPEN: Cell = { open: true }
const eachHome = (cell: (c: Currency) => Cell): Homes => Object.fromEntries(PAPER_CURRENCIES.map((c) => [c, cell(c)])) as Record<Currency, Cell>
/** Open to every home currency. */
const EVERY_HOME: Homes = eachHome(() => OPEN)
/** Open to the listed home currencies; closed to the others with the reason. To open a part to another currency, add it to its list. */
const openTo = (list: readonly Currency[], reason: ReasonId): Homes => eachHome((c) => (list.includes(c) ? OPEN : { open: false, reason }))
/** Closed to the listed home currencies with the reason; open to the others. */
const closedTo = (list: readonly Currency[], reason: ReasonId): Homes => eachHome((c) => (list.includes(c) ? { open: false, reason } : OPEN))
const RUPEE_HOME: Homes = openTo(['INR'], 'rupees-only')

/** On paper, offered to households in every country: nothing in the code asks. */
const EVERY_COUNTRY: Modes = { paper: { countries: 'all' } }
/** On paper, offered to households in India only, as server/eligibility.ts says of the offer (`offeredIn`). */
const INDIA_ONLY: Modes = { paper: { countries: ['IN'] } }

type More = Partial<Pick<Part, 'ruleSource' | 'noRoute' | 'countryBy' | 'homes' | 'modes' | 'openOnlyIn' | 'closedElsewhere' | 'takes' | 'where' | 'subject' | 'instructionKind' | 'venue' | 'quote' | 'settlement'>>
const row = (by: Part['by'], id: string, title: string, more: More): Part => ({ id, title, area: id.split('.')[0]!, ruleSource: null, homes: EVERY_HOME, modes: EVERY_COUNTRY, by, ...more })
/** A part of the gate. With no `takes` it is the whole of its area. */
const gatePart = (id: string, title: string, more: More = {}): Part => row('gate', id, title, { takes: {}, ...more })
/** A closure a handler makes, described. */
const handlerPart = (id: string, title: string, where: string, more: More): Part => row('handler', id, title, { where, ...more })

const READS: Takes = { does: 'read' }
const CHANGES: Takes = { does: 'change' }
/** The guardian's answers to another household's wallet recovery (R17 DF-6): the list, and co-sign, decline and withdraw on one request. */
const GUARDIAN_ANSWERS = /^\/api\/vault\/guardian\/requests(\/[^/]+\/(cosign(\/begin)?|decline|withdraw(\/begin)?))?$/
const ORDERS_SUBJECT = 'Buying and selling funds, shares and coins'
const kind = (k: string, label: string, open: boolean): Part =>
  handlerPart(`programs.kind.${k}`, `Instructions of the kind "${k}": ${label}`, 'server/programs.ts buildDraft', { instructionKind: k, ...(open ? {} : { homes: RUPEE_HOME, subject: `An instruction of the kind "${k}"` }) })
const order = (name: string, title: string, venue: string, more: More = {}): Part =>
  handlerPart(`actions.order.${name}`, title, 'server/owner.ts buildOrder', { venue, quote: 'INR', homes: RUPEE_HOME, subject: ORDERS_SUBJECT, modes: INDIA_ONLY, ...more })

// ------------------------------------------------------------------------------------------------ THE TABLE

export const PARTS: readonly Part[] = [
  // ---- closed today to a household whose home currency is not the rupee, at the gate. In the order the old lists had
  // (server/home-currency.ts RUPEE_ONLY_AREAS, then 'money'): the session's `features.closed` is read off these rows in this order.
  gatePart('fx.goals', 'Saving toward a goal in another currency', { takes: { under: ['/api/fx/goals'] }, homes: RUPEE_HOME }),
  gatePart('fx.exchange', 'Changing money between currencies at the practice desk', { modes: INDIA_ONLY, where: 'server/exchange.ts quoteForHome; server/fx.ts prepareConversion (home INR)', ruleSource: 'IN' }), // counts India's remittance ceiling (ADR-5 A8, server/fx.ts)
  gatePart('abroad.pay', 'Paying someone abroad', { takes: { under: ['/api/abroad/prepare', '/api/abroad/pay'] }, homes: RUPEE_HOME, modes: INDIA_ONLY, where: 'server/abroad.ts prepareAbroad', ruleSource: 'IN', countryBy: 'handler' }),
  gatePart('abroad.payees', 'Payees abroad', { takes: { under: ['/api/abroad/payees'] }, homes: RUPEE_HOME }),
  gatePart('abroad.records', 'Payments abroad: the page and each payment\'s record', { homes: RUPEE_HOME }),
  gatePart('desk', 'The institutional desk: netting, requests for quotes, model portfolios and client reports', { homes: RUPEE_HOME }),
  gatePart('vault.guardian-answers', 'Answering another household\'s wallet recovery as its guardian', { takes: { shaped: GUARDIAN_ANSWERS, forPerson: true } }),
  gatePart('vault.read', 'Reading the blockchain wallet', { takes: READS }),
  gatePart('vault.change', 'Setting up and using the blockchain wallet', { takes: CHANGES, homes: RUPEE_HOME }),
  gatePart('earn.read', 'Reading your work, its escrow and the directory', { takes: READS }),
  gatePart('earn.change', 'Working and hiring through escrow, and the directory\'s listings and quotes', { takes: CHANGES, homes: RUPEE_HOME }),
  gatePart('bounties', 'Refutation bounties', { homes: RUPEE_HOME }),
  gatePart('chain-books', 'The wallet\'s tokens in the books', { homes: RUPEE_HOME }),
  gatePart('commerce', 'Services QED can buy under a signed mandate', { homes: RUPEE_HOME }),
  gatePart('ideas', 'Testing an idea', { homes: RUPEE_HOME }),
  gatePart('lab', 'The Portfolio lab and the household stress test', { homes: RUPEE_HOME }),
  gatePart('wallet-proposals.read', 'Reading a wallet action that Ask proposed (no such route today)', { takes: READS, noRoute: true }),
  gatePart('wallet-proposals.change', 'Drafting a wallet action that Ask proposed', { takes: CHANGES, homes: RUPEE_HOME }),
  gatePart('revocations.read', 'Reading where an instruction\'s authority has been revoked', { takes: READS }),
  gatePart('revocations.change', 'Revoking an instruction\'s authority on the blockchain wallet', { takes: CHANGES, homes: RUPEE_HOME }),
  gatePart('money.read', 'Balances by currency', { takes: READS, homes: RUPEE_HOME }),
  gatePart('money.change', 'Changing balances by currency (no such route today)', { takes: CHANGES, noRoute: true }),

  // ---- about the person, or asked with no session: the same for every currency and every country
  gatePart('auth', 'Signing up, signing in, signing out and recovering an account'),
  gatePart('security', 'Passkeys, passwords, recovery, sessions and addresses'),
  gatePart('session', 'The session: who is signed in, and what their household may use'),
  gatePart('workspaces', 'Your workspaces: listing them, opening a business one, switching'),
  gatePart('data', 'Your data: export, deletion and the access log'),
  gatePart('records', 'Purging records that are past their retention'),
  gatePart('dev', 'The developer outbox of a test installation'),
  gatePart('adviser', 'The adviser\'s review queue'),
  gatePart('ops', 'The operator console: open only to QED\'s enrolled, identity-checked operators, never to a household (R17 OPS; the same for every currency and country)'),
  // R17 mode lane. The permit routes come FIRST so that the derivation takes them before the rest of the area: permits exist only in a live installation; the list and enrolment are open in every mode
  gatePart('operators.permits', 'Signing a launch permit as an operator (the same for every currency and country)', { takes: { under: ['/api/operators/permits'] }, openOnlyIn: ['live'], closedElsewhere: { code: 'permits_live_only', words: 'Permits exist only in a live installation.' } }),
  gatePart('operators', 'The list of operators and enrolling as one, only for the person ids the owner lists in QED_OPERATORS (the same for every currency and country)'),
  gatePart('judge', 'The judges\' demonstration'),

  // ---- for a household, open to every home currency at the gate
  gatePart('household', 'Setting up a household'),
  gatePart('profile', 'Household details and safeguards'),
  gatePart('home', 'Home: balances, worth, the floor and what waits'),
  gatePart('accounts', 'The list of accounts'),
  gatePart('cards', 'The card programme', { homes: openTo(['USD'], 'us-dollar-card'), modes: { paper: { countries: ['US'] } } }),
  gatePart('ledger', 'The ledger'),
  gatePart('passbook', 'The passbook and statements'),
  gatePart('spending', 'Spending: this month, the forecast and the example history'),
  gatePart('liquidity', 'The reserve that must stay in the bank'),
  gatePart('goals', 'Goals, and releasing what was set aside'),
  gatePart('payees', 'Payees'),
  gatePart('bills', 'Bills'),
  gatePart('subscriptions', 'Subscriptions'),
  gatePart('money-in', 'Money in: recording income and top-ups'),
  gatePart('actions', 'Payments and orders by hand, their records and dispute packs'),
  gatePart('approvals', 'Approvals: reading, signing with a passkey, cancelling and renewing'),
  gatePart('programs', 'Instructions: writing, approving, pausing, resuming and revoking'),
  gatePart('runs', 'A run of an instruction: approving and cancelling'),
  gatePart('market', 'Prices and price history'),
  gatePart('capacity', 'The largest order that could be placed now'),
  gatePart('watchlist', 'The watchlist'),
  gatePart('grow', 'Comparisons and returns of holdings'),
  gatePart('cnhk', 'The China and Hong Kong desk: its page, order sheets and orders'),
  gatePart('tax', 'The capital-gains statement', { ruleSource: 'IN' }), // India's Income-tax Act statement (server/tax.ts); what that closes is a later step's
  gatePart('receipts', 'Receipts'),
  gatePart('activity', 'History'),
  gatePart('evidence', 'Evidence cases'),
  gatePart('since', 'What happened since you were last here'),
  gatePart('needs-you', 'What needs you'),
  gatePart('notices', 'Notices: read, dismiss, acknowledge'),
  gatePart('notify', 'Notifications and their settings'),
  gatePart('stop', 'Pausing QED and resuming'),
  gatePart('dispute-pauses', 'Releasing a pause made for a dispute'),
  gatePart('workspace', 'The workspace: members, roles and signing policy'),
  gatePart('institutions', 'Simulated institutions'),
  gatePart('clearing', 'Settling up between households'),
  gatePart('ask', 'Asking QED'),
  gatePart('conversations', 'Conversations with Ask'),
  gatePart('proposals', 'What Ask proposed: opening, confirming and dismissing'),
  gatePart('engine', 'Whether the engine is running'),
  gatePart('incidents', 'Incidents'),
  gatePart('system', 'The system page'),
  // R17 platform: operations metrics. Not a household's feature: it answers the operator (a token) or this computer (a local build), the same for every currency and country; closed under no home currency, no country.
  gatePart('metrics', 'Operations metrics (the operator\'s token, or loopback on a local build)'),
  gatePart('readiness', 'The readiness page'),
  gatePart('legal', 'The table of jurisdictions'),

  // ---- closures made inside handlers, described (the handler refuses; a test calls it and compares)
  handlerPart('household.home-currency', 'Opening a household in this home currency', 'server/household.ts validateProfile (server/home-currency.ts homeRefusal)', { homes: closedTo(['JPY', 'BHD'], 'not-a-home-currency') }),
  // the ten kinds, in the catalogue's order (server/programs.ts KINDS): the session's `features.kinds` is read off these rows in this order
  kind('invest', 'invest regularly', false),
  kind('sweep', 'park idle cash', false),
  kind('swp', 'withdraw regularly', false),
  kind('paydown', 'pay down debt', false),
  kind('bills', 'pay registered bills', true),
  kind('exit', 'sell if the price falls', false),
  kind('floor', 'hold the floor', false),
  kind('rebalance', 'keep a mix in balance', false),
  kind('split', 'split income when it arrives', false),
  kind('goal', 'save for a goal', true),
  // an order by hand, by the venue of what it names (server/registry.ts); each instrument is offered to households in India only (server/eligibility.ts instrumentOffer)
  order('funds', 'Buying and selling mutual funds at the NAVs AMFI publishes', 'paper-mf', { ruleSource: 'IN' }),
  order('government-securities', 'Buying and selling Treasury bills and government bonds', 'paper-gsec', { ruleSource: 'IN' }),
  order('shares', 'Buying and selling Indian shares and exchange-traded funds', 'paper-exchange'),
  order('coins', 'Buying and selling digital assets', 'paper-crypto'),
  handlerPart('actions.order.us-shares', 'Buying and selling US shares and exchange-traded funds', 'server/owner.ts buildOrder; server/us-order.ts; server/policy.ts (server/us-money.ts usHomeOk)', { venue: 'paper-us-exchange', quote: 'USD', homes: openTo(['INR', 'USD'], 'us-dollars-only'), modes: INDIA_ONLY }),
  handlerPart('actions.order.in-cny-cnh-hkd', 'An order of the general ticket stated in CNY, CNH or HKD', 'server/owner.ts buildOrder (shared/currency.ts marketAccessRefusal)', { homes: openTo([], 'no-market-in-that-currency') }),
  handlerPart('actions.pay.india-rails', 'Paying by India\'s rails: UPI, IMPS, NEFT and RTGS', 'server/venues.ts PaperRail.chooseRail', { homes: openTo(['INR'], 'one-bank-transfer'), ruleSource: 'IN' }),
  handlerPart('cnhk.listings.cnh', 'China and Hong Kong desk: listings settled in offshore renminbi (Northbound and the RMB counter)', 'server/cn-hk-desk.ts blockerAt (deskOpenTo)', { settlement: 'CNH', homes: openTo(['INR', 'CNH'], 'settles-in-another-currency') }),
  handlerPart('cnhk.listings.cny', 'China and Hong Kong desk: listings settled in onshore renminbi (the mainland\'s domestic route, which its own row closes to every household)', 'server/cn-hk-desk.ts blockerAt (deskOpenTo)', { settlement: 'CNY', homes: openTo(['INR', 'CNY'], 'settles-in-another-currency') }),
  handlerPart('cnhk.listings.hkd', 'China and Hong Kong desk: listings settled in Hong Kong dollars', 'server/cn-hk-desk.ts blockerAt (deskOpenTo)', { settlement: 'HKD', homes: openTo(['INR', 'HKD'], 'settles-in-another-currency') }),
  handlerPart('cnhk.mainland-route', 'China and Hong Kong desk: mainland China\'s domestic route', 'shared/cnhk/identity.ts routeAccess', { homes: openTo([], 'mainland-residents-only') }),
  handlerPart('ask.order', 'Ask proposing an order', 'server/ai.ts unavailableKinds', { homes: RUPEE_HOME, subject: ORDERS_SUBJECT }),
  handlerPart('lab.stress-test', 'The household stress test, by its own module', 'server/stress.ts stressView', { homes: RUPEE_HOME, subject: 'The household stress test' }),
  handlerPart('desk.netting-books', 'Netting: the books of every workspace a claim or a cycle names', 'server/netting.ts rupeeBooks', { homes: RUPEE_HOME, subject: 'Netting between workspaces' }),
]

// ------------------------------------------------------------------------------------------------ reading the table

const BY_ID = new Map(PARTS.map((p) => [p.id, p]))
if (BY_ID.size !== PARTS.length) throw new Error('The parts table names an id twice.')
export const partById = (id: string): Part | undefined => BY_ID.get(id)
const isOpen = (p: Part, home: Currency): boolean => p.homes[home].open
/** Whether a part closes to some home currency: only for these does the gate read the household's currency at all. Read from the row each time it is asked (a row may be edited). */
const closesAtGate = (p: Part): boolean => PAPER_CURRENCIES.some((c) => !isOpen(p, c))
const limitedTo = (c: Countries | undefined): readonly string[] | null => (c === undefined || c === 'all' ? null : c)

/** Gate parts by area, the ones that name their paths first: a path belongs to the first part that takes it. A part no route has takes none. */
const GATE_PARTS = new Map<string, Part[]>()
for (const p of PARTS.filter((x) => x.by === 'gate' && x.noRoute !== true)) GATE_PARTS.set(p.area, [...(GATE_PARTS.get(p.area) ?? []), p])
const namesItsPaths = (t: Takes): boolean => t.under !== undefined || t.shaped !== undefined
for (const [area, list] of GATE_PARTS) GATE_PARTS.set(area, [...list.filter((p) => namesItsPaths(p.takes!)), ...list.filter((p) => !namesItsPaths(p.takes!))])
const takes = (t: Takes, path: string, changing: boolean, least: string): boolean =>
  (t.does === undefined || (t.does === 'change') === changing)
  && (t.forPerson !== true || least === 'person')
  && (t.shaped === undefined || t.shaped.test(path))
  && (t.under === undefined || t.under.some((u) => path === u || path.startsWith(`${u}/`)))
/** Every gate part that would take a route (more than one is a fault of the table; its test holds that there never is). */
export const partsTaking = (method: string, path: string, least: string): Part[] => {
  const area = /^\/api\/([a-z][a-z-]*)(?=\/|$)/.exec(path)?.[1]
  const list = area === undefined ? [] : GATE_PARTS.get(area) ?? []
  const found = list.filter((p) => takes(p.takes!, path, method !== 'GET', least))
  // a part that names its paths is asked before the one that takes the rest of the area
  return found.some((p) => namesItsPaths(p.takes!)) ? found.filter((p) => namesItsPaths(p.takes!)) : found
}
/**
 * The table's DERIVATION of the part of a route, by area, method and role: the SECOND check, never the first. A route's part is
 * DECLARED (server/route-parts.ts); this only says what the area would give it, and `confirmedPart` keeps a declaration only if the
 * two agree. null when no part takes it.
 */
export const partOfRoute = (method: string, path: string, least: string): string | null => partsTaking(method, path, least)[0]?.id ?? null
/** The declared part of a route, if the derivation by area agrees with it and the table holds it; otherwise null, and the dispatcher refuses the route. */
export const confirmedPart = (method: string, path: string, least: string, declared: string | null): string | null =>
  declared !== null && BY_ID.get(declared)?.by === 'gate' && BY_ID.get(declared)?.noRoute !== true && partOfRoute(method, path, least) === declared ? declared : null

// ------------------------------------------------------------------------------------------------ the gate

export interface Refusal { status: number; code: string; message: string }
/** A route with no part: refused whoever asks, signed in or not. */
export const NO_PART: Refusal = { status: 403, code: 'no_part', message: 'This address belongs to no part of QED that the table of what a household may use names, so it is closed.' }
/** What something outside this table says of a part in a money mode that is not paper. */
export type OutsideAnswer = { open: true } | ({ open: false } & Refusal)
export type Outside = (part: Part, mode: MoneyMode) => OutsideAnswer
/** The household a request acts in, read only when a part needs it: its home currency and the country it lives in. */
export interface Household {
  readonly home: () => Currency
  readonly country: () => string
  /** Whether the household said which country it lives in (G-WALK W-15). Absent: it did. False for a household whose home is not the rupee: the refusal claims no country for it (a rupee household with none on record is read as India, as since before R13). */
  readonly countryStated?: () => boolean
  /** The sentence for a country the part is not offered in, where an offer words it (server/parts-effect.ts countryWords: the offer's own, with the research's clause); null: the generic one. */
  readonly words?: (p: Part, country: string) => string | null
  /** True for the dispatcher's question about a request (a part with `countryBy: 'handler'` leaves the country to its handler); absent where an effect is asked. */
  readonly request?: true
}

/** The sentence a household in the wrong country is given by the gate (server/eligibility.ts assertOffered words the offer's own, where an offer is asked). */
const COUNTRY_UNSAID = (p: Part, list: readonly string[]): string => `${p.title} runs, on paper, for households in ${listOf(list)}; this household has no country on record. Everything else in QED works as before.`
const COUNTRY_WORDS = (p: Part, list: readonly string[], country: string): string => `${p.title} is offered, on paper, only to households in ${listOf(list)}; this household is in ${nameOf(country)}.`

/**
 * The dispatcher's question, whole: may this request go on to its handler? null: yes. `partId` is the route's declared and confirmed
 * part (`confirmedPart`, read when the route was registered); `session` is whether the request has one; `who` reads the home currency
 * and the country of the workspace it acts in, each only for a part that needs it; `mode` is the store's money mode.
 *
 *   - No part, a part no route may have, or an id the table does not hold: refused, whoever asks.
 *   - The home currency, for a request with a session: the row's cell, closed with the reason's status, code and words.
 *   - The country, for a request with a session: the row's paper countries, and in a mode that is not paper the mode's column too.
 *   - A mode that is not paper: ALWAYS asked of `outside`, signed in or not; with no answer outside, a fault (thrown). The table's own
 *     column for a mode can only close; the answer from outside can only close; nothing here opens what the row closes.
 */
export function gate(partId: string | null, session: boolean, who: Household, mode: MoneyMode = PAPER, outside?: Outside): Refusal | null {
  const p = partId === null ? undefined : BY_ID.get(partId)
  if (!p || p.by !== 'gate' || p.noRoute === true) return NO_PART
  if (session) {
    // a part that exists only in some money modes is closed in the others, with its own words, for a request with a session (the operators: a person signed in). The table's per-home
    // answers (`answerOf`, `partsFor`) are keyed by home currency in the paper mode and are unchanged: the closure is the gate's.
    if (p.openOnlyIn && !p.openOnlyIn.includes(mode)) return { status: 409, code: p.closedElsewhere?.code ?? 'part_closed_in_mode', message: p.closedElsewhere?.words ?? `${p.title} exists only in the ${p.openOnlyIn.join(' and ')} money mode.` }
    if (closesAtGate(p)) {
      const h = who.home()
      const cell = p.homes[h]
      if (!cell.open) {
        const r = REASONS[cell.reason], message = r.words(h, p)
        if (r.status === null || r.code === null || message === null) throw new Error(`The parts table closes "${p.id}" at the gate for a reason ("${cell.reason}") that has no refusal of its own.`)
        return { status: r.status, code: r.code, message }
      }
    }
    // the country must be in the paper column and, in another mode, in that mode's column too: a column can only close
    for (const column of p.countryBy === 'handler' && who.request === true ? [] : mode === PAPER ? [p.modes.paper] : [p.modes.paper, p.modes[mode]]) {
      const list = limitedTo(column?.countries)
      if (list === null) continue
      const country = who.country()
      if (!list.includes(country)) return { status: COUNTRY_REFUSAL.status, code: COUNTRY_REFUSAL.code, message: who.countryStated?.() === false && who.home() !== 'INR' ? COUNTRY_UNSAID(p, list) : (column === p.modes.paper ? who.words?.(p, country) : null) ?? COUNTRY_WORDS(p, list, country) }
    }
  }
  if (mode !== PAPER) {
    if (!outside) throw new Error(`The parts table says nothing of "${p.id}" in the money mode "${mode}" (the money mode answers for it), and nothing outside it was asked.`)
    const said = outside(p, mode)
    if (!said.open) return { status: said.status, code: said.code, message: said.message }
  }
  return null
}

// ------------------------------------------------------------------------------------------------ what the guards in handlers read

/** The countries a part is offered in, on paper, as a list ('all' is every country a household can declare). */
export const offeredInOf = (id: string): readonly string[] => { const p = BY_ID.get(id); const c = p?.modes.paper.countries; return c === undefined ? [] : c === 'all' ? LEGAL_JURISDICTIONS : c }
/** The countries an instrument of a venue is offered in: the row of an order by hand at that venue; none for a venue the table has no row for (default deny). */
export const offeredInByVenue = (venue: string): readonly string[] => { const p = PARTS.find((x) => x.venue === venue); return p === undefined ? [] : offeredInOf(p.id) }
/** Whether an instruction of this kind is open to this home currency: the kind's row. A kind the table has no row for is closed. */
export const kindOpenTo = (kind: string, home: Currency): boolean => BY_ID.get(`programs.kind.${kind}`)?.homes[home]?.open === true
/** Whether the listings that settle in this currency are open to this home currency: the row of those listings. A settlement the table has no row for is closed. */
export const listingOpenTo = (settlement: string, home: string): boolean => {
  const p = settlement === 'CNH' ? BY_ID.get('cnhk.listings.cnh') : settlement === 'HKD' ? BY_ID.get('cnhk.listings.hkd') : settlement === 'CNY' ? BY_ID.get('cnhk.listings.cny') : undefined
  return p?.homes[home as Currency]?.open === true
}
/** Whom the desk can size an order for: the sizing arithmetic (server/cn-hk-desk.ts homeSize) works in the listing's own currency and in rupees. A row opened to another currency opens nothing until that arithmetic exists. */
export const deskSizesIn = (settlement: string, home: string): boolean => home === 'INR' || home === settlement
/** What the desk says where it cannot size an order for a household (as homeSize always said it). */
export const DESK_SIZING_WORDS = (settlement: string, home: string): string => `The paper China and Hong Kong desk sizes orders in rupees or in ${settlement}; your home currency is ${home}.` // rupee-ok: says plainly that this desk sizes an order in rupees or in the listing's currency
/** The refusal the desk's sheet makes of it (server/cn-hk-desk.ts, where it sizes an order: the sizing words after a lead-in). */
export const DESK_CANNOT_SIZE = (settlement: string, home: string): string => `This cannot be sized or funded: ${DESK_SIZING_WORDS(settlement, home)}`
/** Whether a payment may go by India's rails, whatever the household asked for: the row of those rails. */
export const indiaRailsOpenTo = (home: string): boolean => BY_ID.get('actions.pay.india-rails')?.homes[home as Currency]?.open === true
/** Whether US shares may be held by a household of this home currency: the row of US shares. */
export const usSharesOpenTo = (home: Currency): boolean => BY_ID.get('actions.order.us-shares')!.homes[home].open
/**
 * Refuses a household a handler-level part is closed to, with the row's own status, code and words (the same words the guard used before
 * the table held them). An id the table does not hold is a fault.
 */
export function requireOpen(partId: string, home: Currency): void {
  const p = BY_ID.get(partId)
  if (!p) throw new Error(`The parts table has no such row as "${partId}".`)
  const cell = p.homes[home]
  if (cell === undefined || cell.open) return
  const r = REASONS[cell.reason], message = r.words(home, p)
  if (r.status === null || r.code === null || message === null) throw new Error(`The parts table closes "${p.id}" for a reason ("${cell.reason}") that has no refusal of its own.`)
  throw new AppError(r.status, r.code, message)
}
/** The order-by-hand guard: the row of the venue of the instrument; an instrument at a venue the table has no row for (or none) is rupees only, as it was. */
export function requireOrderOpen(venue: string | undefined, home: Currency): void {
  const p = venue === undefined ? undefined : PARTS.find((x) => x.venue === venue)
  if (p) requireOpen(p.id, home)
  else requireRupeeHome(home, ORDERS_SUBJECT)
}

// ------------------------------------------------------------------------------------------------ what the session is told

/** The table's answer for one part: open, or closed with the refusal's code and words; and the countries, where it is not offered in every one. */
export type PartAnswer = { open: true; offeredIn?: readonly string[] } | { open: false; code: string | null; why: string | null; offeredIn?: readonly string[] }
export function answerOf(p: Part, home: Currency, mode: MoneyMode = PAPER): PartAnswer {
  // a part that exists only in some money modes is reported closed in the others, with its own code and words: exactly as its route answers (R17 mode lane, the permits)
  if (p.openOnlyIn && !p.openOnlyIn.includes(mode)) return { open: false, code: p.closedElsewhere?.code ?? 'part_closed_in_mode', why: p.closedElsewhere?.words ?? `${p.title} exists only in the ${p.openOnlyIn.join(' and ')} money mode.` }
  const countries = p.modes[mode]?.countries
  const offered = countries === undefined || countries === 'all' ? {} : { offeredIn: countries }
  const cell = p.homes[home]
  if (cell.open) return { open: true, ...offered }
  const r = REASONS[cell.reason]
  return { open: false, code: r.code, why: r.words(home, p), ...offered }
}
/** Every part's answer for a household of this home currency, by part id: what the session carries (server/features.ts). */
export const partsFor = (home: Currency, mode: MoneyMode = PAPER): Record<string, PartAnswer> => Object.fromEntries(PARTS.map((p) => [p.id, answerOf(p, home, mode)]))
/**
 * What the session carries (server/features.ts), as a screen needs it to hide a part of the gate: not the whole table (98 parts, about
 * 7 KB for a dollar household, of which no screen reads one), but the PARTS OF THE GATE that are not simply open to this household:
 *   - `closed`: part id to the refusal's code, for each part the gate closes to this home currency;
 *   - `words`: the refusal's sentence for each of those codes, once (every part of the gate that closes for a home currency closes with
 *     the same sentence; if two ever differ for one code the table is wrong and this throws, so a test over every currency fails);
 *   - `offeredIn`: the countries of a part that is offered in some countries only.
 * A part of the gate that is not named is open to a household of this home currency in every country. The closures made inside handlers
 * (the kinds of instruction, the markets, the desk) are told by the fields the screens have always read (`kinds`, `rupeeInstruments`,
 * `usShares`, the desk's own page), which are derived from the same rows.
 */
/** `words` is by the refusal's code for a part of the gate, and by the part's own id for a part of the China and Hong Kong desk (`cnhk.*`): read `words[id] ?? words[code]`. */
export interface PartsTold { closed: Record<string, string>; words: Record<string, string>; offeredIn: Record<string, readonly string[]> }
export function partsToldTo(home: Currency, mode: MoneyMode = PAPER): PartsTold {
  const told: PartsTold = { closed: {}, words: {}, offeredIn: {} }
  for (const p of PARTS.filter((x) => x.by === 'gate' && x.noRoute !== true)) {
    const a = answerOf(p, home, mode)
    if (a.offeredIn !== undefined) told.offeredIn[p.id] = a.offeredIn
    if (a.open) continue
    if (a.code === null || a.why === null) throw new Error(`The parts table closes "${p.id}" at the gate with no code or words to tell.`)
    told.closed[p.id] = a.code
    if (told.words[a.code] !== undefined && told.words[a.code] !== a.why) throw new Error(`Two parts of the gate close for "${a.code}" in different words.`)
    told.words[a.code] = a.why
  }
  // The China and Hong Kong desk closes its listings one by one inside the desk (server/cn-hk-desk.ts blockerAt), by rows of this table that its own
  // guard reads (deskOpenTo, listingOpenTo): told the same way, closed by default. A desk row's words name its listings (the currency each settles in),
  // so they are told under the part's own id, not under the code.
  for (const p of PARTS.filter((x) => x.by === 'handler' && x.id.startsWith('cnhk.'))) {
    const a = answerOf(p, home, mode)
    if (a.open) {
      // open by its row, but the desk's sizing arithmetic cannot serve this household (homeSize): the desk refuses, so it is told closed, in the desk's words
      if (p.settlement !== undefined && !deskSizesIn(p.settlement, home)) { told.closed[p.id] = 'home-currency'; told.words[p.id] = DESK_CANNOT_SIZE(p.settlement, home) }
      continue
    }
    if (a.code === null || a.why === null) throw new Error(`The parts table closes "${p.id}" with no code or words to tell.`)
    told.closed[p.id] = a.code
    told.words[p.id] = a.why
  }
  return told
}

/** The /api areas with a part the gate closes to this home currency, in the table's order. */
export const gateClosedAreas = (home: Currency): string[] => [...new Set(PARTS.filter((p) => p.by === 'gate' && !isOpen(p, home)).map((p) => p.area))]
/** Whether every part the gate has in an area is open to this home currency. */
export const areaOpen = (area: string, home: Currency): boolean => PARTS.filter((p) => p.by === 'gate' && p.area === area).every((p) => isOpen(p, home))
/** The kinds of instruction open to this home currency, in the table's order; null when every kind is. */
export function kindsOpen(home: Currency): string[] | null {
  const kinds = PARTS.filter((p) => p.instructionKind !== undefined)
  return kinds.every((p) => isOpen(p, home)) ? null : kinds.filter((p) => isOpen(p, home)).map((p) => p.instructionKind!)
}
/** Whether an order by hand for instruments quoted in this currency is open to this home currency, at every venue that quotes in it. */
export const ordersOpen = (quote: 'INR' | 'USD', home: Currency): boolean => PARTS.filter((p) => p.venue !== undefined && p.quote === quote).every((p) => isOpen(p, home))
