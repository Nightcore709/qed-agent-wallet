/**
 * R17, ADR-5 ("The capability table against the matrix"): the parts table (server/parts-table.ts) against the parity matrix that
 * was read from the code, docs/handoff/r17/parity-code.json (97 rows by 11 home currencies, read at revision 5adab99d and never
 * run). The matrix is one reader's account of the code AND of the screens; the table is the server's own. Neither is corrected to
 * fit the other here: every part names the rows of the matrix it corresponds to, every cell is compared, and each disagreement is
 * written down below with what settles it. The comparison fails if a disagreement appears that is not written down, or if one
 * that is written down has gone.
 *
 * How a cell is compared. The matrix says OPEN, CLOSED, READ-ONLY (reads answer, every change is refused), PARTIAL (part of it
 * works) or N/A; the table says open or closed.
 *   - OPEN: the part is open. CLOSED: the part is closed.
 *   - READ-ONLY: a part that is the row's reads is open; a part that is its changes is closed.
 *   - PARTIAL: of all the parts that name the row, at least one is open and at least one is closed.
 *   - JPY and BHD: the matrix says every row is closed at set-up, and what the row would be for a household that had the currency
 *     ("behind"). The table says the first in one row (`household.home-currency`, compared with the cell as written) and the second
 *     in every other row (compared with "behind").
 *
 * The matrix lives outside the application folder, so the part of it these tests read is kept INSIDE it: docs/parity-code.rows.json
 * names its source and the SHA-256 of the source, and carries its own digest. The tests never skip. Where the source is there (the
 * workspace) the fixture is held equal to it, row by row and cell by cell; where it is not (an image that holds the application only)
 * the fixture's own digest is checked, so a hand edit of it is seen.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PARTS } from './parts-table.ts'
import { type Currency, PAPER_CURRENCIES } from '../shared/currency.ts'

const APP = join(import.meta.dirname, '..')
const SOURCE = join(APP, '..', '..', 'docs', 'handoff', 'r17', 'parity-code.json')
const FIXTURE = join(APP, 'docs', 'parity-code.rows.json')
interface Fixture { source: string; sourceSha256: string; rowsSha256: string; currencies: string[]; rows: MatrixRow[] }
const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Fixture
const sha = (x: string | Buffer): string => createHash('sha256').update(x).digest('hex')
type State = 'OPEN' | 'CLOSED' | 'READ-ONLY' | 'PARTIAL' | 'N/A'
interface MatrixRow { id: string; name: string; route: string | null; cells: Record<string, { state: State; behind?: State; gate?: string | null }> }

/**
 * For each part: the rows of the matrix it corresponds to. "row:reads" and "row:changes" say which side of a READ-ONLY row the part
 * is. A part with no row of the matrix says why in words.
 */
const NAMES: Record<string, readonly string[] | { none: string }> = {
  // ---- the gate's parts that close to a household outside the rupee
  'fx.goals': ['save.fxgoals', 'save.page'],
  'fx.exchange': ['accounts.exchange', 'accounts.page'],
  'abroad.pay': ['spend.abroad', 'spend.page'],
  'abroad.payees': ['spend.payees.international'],
  'abroad.records': ['spend.abroad'],
  desk: ['business.desk', 'business.page'],
  'vault.guardian-answers': ['protect.guardian'],
  'vault.read': ['protect.page'],
  'vault.change': ['protect.vault', 'protect.walletsigners', 'spend.onchain', 'save.reserve.chain', 'grow.chain', 'protect.page'],
  'earn.read': ['earn.freelance:reads', 'earn.escrow:reads', 'earn.findwork:reads', 'earn.listings:reads', 'earn.page'],
  'earn.change': ['earn.freelance:changes', 'earn.escrow:changes', 'earn.findwork:changes', 'earn.listings:changes', 'earn.page'],
  bounties: ['earn.bounties'],
  'chain-books': ['business.chainbooks'],
  commerce: ['business.commerce', 'business.page'],
  ideas: ['grow.idea', 'ask.kind.idea', 'grow.page'],
  lab: ['grow.lab', 'grow.stress', 'grow.page'],
  'wallet-proposals.read': { none: 'no route today: the row keeps the old list as it was (reads under /api/wallet-proposals were never closed)' },
  'wallet-proposals.change': ['protect.walletproposals'],
  'revocations.read': ['protect.revocation'],
  'revocations.change': ['protect.revocation'],
  'money.read': ['accounts.balances', 'accounts.page'],
  'money.change': { none: 'no route today: the row keeps the old list as it was (changes under /api/money were never closed)' },
  // ---- about the person, or asked with no session
  auth: ['protect.recovery'],
  security: ['protect.security', 'protect.passkeys', 'protect.recovery'],
  session: { none: 'the session itself: not a row of the matrix' },
  metrics: { none: 'operations metrics, answered to the operator\'s token or loopback and never to a household: not a row of the matrix' },
  workspaces: ['business.workspace'],
  data: ['protect.yourdata'],
  records: { none: 'purging records past their retention: not a row of the matrix' },
  dev: { none: 'a test installation\'s outbox: not a row of the matrix' },
  adviser: { none: 'the adviser\'s review queue: not a row of the matrix' },
  ops: { none: 'the operator console (R17 OPS): operators only, never a household\'s, so not a row of the matrix' },
  operators: { none: 'the operators of a live installation (the list, and enrolling): they belong to no household currency and no row of the matrix; the same for every currency and country (R17 mode lane)' },
  'operators.permits': { none: 'signing a launch permit as an operator: it belongs to no household currency and no row of the matrix, and exists only in a live installation, so it is closed in paper and sandbox (R17 mode lane)' },
  judge: { none: 'the judges\' demonstration: not a row of the matrix' },
  // ---- for a household, open at the gate
  household: ['setup.home'],
  profile: ['accounts.household'],
  home: ['home.page', 'accounts.page', 'accounts.bank', 'accounts.cards', 'accounts.loans', 'accounts.deposits', 'save.page', 'grow.page'],
  accounts: { none: 'the list of the ledger\'s accounts: not a row of the matrix (its "My accounts" rows are drawn from GET /api/home)' },
  ledger: { none: 'the ledger: not a row of the matrix' },
  passbook: ['activity.passbook', 'activity.statements'],
  spending: ['spend.spending'],
  liquidity: ['save.reserve.bank', 'save.page'],
  goals: ['save.goals', 'save.page'],
  payees: ['spend.payees.domestic', 'spend.page'],
  bills: ['spend.bills', 'spend.page'],
  subscriptions: ['spend.subscriptions', 'spend.page'],
  'money-in': ['earn.income', 'earn.page'],
  actions: ['spend.pay', 'spend.page', 'activity.record', 'activity.disputepack'],
  approvals: { none: 'approvals: not a row of the matrix' },
  programs: ['protect.rules', 'protect.revocation'],
  runs: { none: 'a run of an instruction: not a row of the matrix' },
  market: ['grow.pricerecord', 'grow.page'],
  capacity: { none: 'the largest order that could be placed: not a row of the matrix' },
  cards: { none: 'the card programme (R17 CARDS), new after the matrix was taken: not a row of the matrix' },
  watchlist: ['grow.watching'],
  grow: ['grow.compare', 'grow.usreturns'],
  cnhk: ['grow.cnhk:reads'],
  tax: ['activity.tax'],
  receipts: ['activity.receipts'],
  activity: ['activity.history'],
  evidence: ['activity.evidence'],
  since: { none: 'what happened since the last visit: not a row of the matrix' },
  'needs-you': { none: 'what needs you: not a row of the matrix' },
  notices: ['notifications'],
  notify: ['notifications'],
  stop: ['protect.pause'],
  'dispute-pauses': { none: 'releasing a dispute\'s pause: not a row of the matrix' },
  workspace: ['business.workspace', 'business.page'],
  institutions: ['business.institutions'],
  clearing: ['business.settle'],
  ask: ['ask.page'],
  conversations: ['ask.page'],
  proposals: ['ask.kind.pay', 'ask.kind.addpayee', 'ask.page'],
  engine: { none: 'whether the engine runs: not a row of the matrix' },
  incidents: { none: 'incidents: not a row of the matrix' },
  system: { none: 'the system page: not a row of the matrix' },
  readiness: { none: 'the readiness page: not a row of the matrix' },
  legal: { none: 'the table of jurisdictions: not a row of the matrix' },
  // ---- closures made inside handlers
  'household.home-currency': ['setup.home'],
  'programs.kind.invest': ['kind.invest', 'grow.regular', 'protect.rules', 'ask.page'],
  'programs.kind.sweep': ['kind.sweep', 'save.auto', 'protect.rules'],
  'programs.kind.swp': ['kind.swp', 'protect.rules'],
  'programs.kind.paydown': ['kind.paydown', 'save.auto', 'protect.rules'],
  'programs.kind.bills': ['kind.bills', 'spend.repeat', 'protect.rules'],
  'programs.kind.exit': ['kind.exit', 'protect.rules'],
  'programs.kind.floor': ['kind.floor', 'protect.rules'],
  'programs.kind.rebalance': ['kind.rebalance', 'protect.rules'],
  'programs.kind.split': ['kind.split', 'protect.rules'],
  'programs.kind.goal': ['kind.goal', 'save.goals', 'save.auto', 'protect.rules'],
  'actions.order.funds': ['grow.indian', 'grow.trade', 'grow.page'],
  'actions.order.government-securities': ['grow.indian', 'grow.trade', 'grow.page'],
  'actions.order.shares': ['grow.indian', 'grow.trade', 'grow.page'],
  'actions.order.coins': ['grow.indian', 'grow.trade', 'grow.page'],
  'actions.order.us-shares': ['grow.usshares', 'grow.trade', 'grow.page'],
  'actions.order.in-cny-cnh-hkd': ['grow.order.cnyhkd'],
  'actions.pay.india-rails': ['spend.page'],
  'cnhk.listings.cnh': ['grow.cnhk:changes'],
  'cnhk.listings.cny': { none: 'the matrix has no row for a listing settled in onshore renminbi: its only route (mainland China\'s domestic one) is closed to every household by cnhk.mainland-route, so no household can place such an order' },
  'cnhk.listings.hkd': ['grow.cnhk:changes'],
  'cnhk.mainland-route': ['grow.cnhk.domestic'],
  'ask.order': ['ask.kind.order', 'ask.page'],
  'lab.stress-test': ['grow.stress'],
  'desk.netting-books': ['business.desk'],
}
/** The one part compared with a JPY or BHD cell as written (closed at set-up); every other part is compared with "behind". */
const SET_UP = 'household.home-currency'

/** Rows of the matrix that no part names, each with why. */
const NOT_NAMED: Record<string, string> = {
  'setup.zone': 'not about what a household may use: which time zone its days are counted in (asked at set-up since the matrix was read)',
  'grow.portfolio': 'a screen drawn from GET /api/home: the server has no rule of its own for it',
  'grow.orders': 'a list on the Trade screen: no route of its own',
  'grow.local': 'nothing exists to open or close: no instrument is quoted in those currencies',
  'protect.safeguards': 'a screen drawn from the session and GET /api/home: the matrix names no route for it',
}

/**
 * EVERY disagreement between the table and the matrix, each with what settles it. `part` and `row` name the pair; `table` is what
 * the table says and `matrix` what the matrix says, for the listed home currencies.
 */
const TEN: Currency[] = ['USD', 'EUR', 'GBP', 'AED', 'SGD', 'JPY', 'BHD', 'CNY', 'CNH', 'HKD']
const NINE: Currency[] = TEN.filter((c) => c !== 'USD')
interface Disagreement { part: string; row: string; table: 'open' | 'closed' | 'every part open'; matrix: State; currencies: Currency[]; settledBy: string }
const DISAGREEMENTS: Disagreement[] = [
  { part: 'vault.guardian-answers', row: 'protect.guardian', table: 'open', matrix: 'CLOSED', currencies: TEN,
    settledBy: 'server/api.ts:1702 at ca35a11e (R17 DF-6, merged as 309cb13f after the matrix was read at 5adab99d): the guardian\'s answers were exempted from the gate; now the row vault.guardian-answers. Proved over HTTP by server/guardian-api.r17-faults.test.ts and by the differential.' },
  { part: 'grow', row: 'grow.compare', table: 'open', matrix: 'CLOSED', currencies: TEN,
    settledBy: 'server/api.ts, route GET /api/grow/compare: no check of the home currency, and \'grow\' was in neither list (server/home-currency.ts:164-165 at ca35a11e). The screen closes it (src/screens/Holdings.tsx), as the matrix\'s own note says.' },
  { part: 'grow', row: 'grow.usreturns', table: 'open', matrix: 'CLOSED', currencies: NINE,
    settledBy: 'server/api.ts, route GET /api/grow/us-returns: answers every household; the matrix\'s note says so ("answers 200 with nothing held"). Closed only in that such a household can hold no US share (the row actions.order.us-shares).' },
  { part: 'market', row: 'grow.pricerecord', table: 'open', matrix: 'CLOSED', currencies: NINE,
    settledBy: 'server/api.ts, route GET /api/market/history: answers for any instrument, to any household. The screen charts only the markets open to the household.' },
  { part: 'market', row: 'grow.pricerecord', table: 'every part open', matrix: 'PARTIAL', currencies: ['USD'],
    settledBy: 'the same route: the server refuses a US-dollar household nothing here; the screen charts US shares only.' },
  { part: 'watchlist', row: 'grow.watching', table: 'every part open', matrix: 'PARTIAL', currencies: TEN,
    settledBy: 'server/api.ts, routes GET and POST /api/watchlist: no check of the home currency. The screen leaves out the rows quoted in a market closed to the household.' },
  { part: 'clearing', row: 'business.settle', table: 'open', matrix: 'CLOSED', currencies: TEN,
    settledBy: '\'clearing\' was in neither list (server/home-currency.ts:164-165 at ca35a11e) and server/clearing.ts asks no home currency: it answers by whether the household has a wallet, which such a household cannot set up (the row vault.change). The screen closes the page.' },
  { part: 'tax', row: 'activity.tax', table: 'every part open', matrix: 'PARTIAL', currencies: TEN,
    settledBy: 'server/api.ts, route GET /api/tax: no check; India\'s statement is answered to every household (the matrix: "not closed, and not true for this household"). ADR-5 decision 13 closes it outside India in a later step.' },
  { part: 'fx.exchange', row: 'accounts.exchange', table: 'open', matrix: 'CLOSED', currencies: TEN,
    settledBy: 'R17 EXCHANGE, 11 Dec (ADR-5 decisions 3 and 5, the lead\'s instruction): the matrix was read while the exchange was the rupee desk\'s alone. POST /api/fx/quote and /api/fx/convert now go to server/exchange.ts for every home but the rupee (quoteForHome, convertForHome), at the pair table\'s rates, in format 3. The row\'s country column is unchanged (India only). Proved by server/exchange-wiring.r17-exchange.test.ts.' },
  { part: 'actions', row: 'activity.disputepack', table: 'every part open', matrix: 'PARTIAL', currencies: TEN,
    settledBy: 'server/dispute-pack.ts: the pack is answered to every household, with the deadlines of the country its profile declares; nothing is closed.' },
]

describe('the parts table against the parity matrix (docs/parity-code.rows.json, from docs/handoff/r17/parity-code.json)', () => {
  const matrix = fixture
  const rows = new Map(matrix.rows.map((r) => [r.id, r]))
  const pairs = PARTS.flatMap((p) => { const n = NAMES[p.id]; return Array.isArray(n) ? n.map((x: string) => { const [row, side] = x.split(':'); return { part: p, row: row!, side: (side ?? 'all') as 'all' | 'reads' | 'changes' } }) : [] })
  /** What the matrix says of a row for a household of this currency, as this part is to be compared with it. */
  const says = (partId: string, r: MatrixRow, c: Currency): State => { const cell = r.cells[c]!; return partId === SET_UP ? cell.state : cell.behind ?? cell.state }

  it('the fixture is what it says it is: its digest is its own, and, where the source is present, the source is the one it was taken from and the rows are equal', () => {
    // sorted keys, as the digest was made
    const canon = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x))
    expect(fixture.source).toBe('docs/handoff/r17/parity-code.json')
    expect(fixture.sourceSha256).toMatch(/^[0-9a-f]{64}$/)
    expect(sha(canon({ currencies: fixture.currencies, rows: fixture.rows }))).toBe(fixture.rowsSha256)
    if (existsSync(SOURCE)) {
      const raw = readFileSync(SOURCE)
      expect(sha(raw)).toBe(fixture.sourceSha256)
      const src = JSON.parse(raw.toString('utf8')) as { currencies: string[]; rows: (MatrixRow & { cells: Record<string, Record<string, unknown>> })[] }
      const keep = (c: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(['state', 'behind', 'gate'].filter((k) => k in c).map((k) => [k, c[k]]))
      expect(src.currencies).toEqual(fixture.currencies)
      expect(src.rows.map((r) => ({ id: r.id, name: r.name, route: r.route ?? null, cells: Object.fromEntries(Object.entries(r.cells).map(([c, v]) => [c, keep(v)])) }))).toEqual(fixture.rows)
    }
  })

  it('the matrix is the one the comparison was written against: 97 rows by the eleven currencies, JPY and BHD closed at set-up in every row', () => {
    expect(matrix.rows).toHaveLength(97)
    expect(matrix.currencies).toEqual([...PAPER_CURRENCIES])
    for (const r of matrix.rows) for (const c of PAPER_CURRENCIES) {
      const cell = r.cells[c]!
      const atSetUp = c === 'JPY' || c === 'BHD'
      expect([r.id, c, cell.behind !== undefined]).toEqual([r.id, c, atSetUp])
      if (atSetUp) expect([r.id, c, cell.state, cell.gate]).toEqual([r.id, c, 'CLOSED', 'server/home-currency.ts:82'])
    }
    // which is exactly what the table's set-up row says
    expect(PAPER_CURRENCIES.filter((c) => !PARTS.find((p) => p.id === SET_UP)!.homes[c].open)).toEqual(['JPY', 'BHD'])
  })

  it('every part names its rows of the matrix, or says why it has none; every row named exists', () => {
    expect(Object.keys(NAMES).sort()).toEqual(PARTS.map((p) => p.id).sort())
    for (const { part, row } of pairs) expect(rows.has(row), `${part.id} names ${row}`).toBe(true)
    for (const [id, n] of Object.entries(NAMES)) if (!Array.isArray(n)) expect((n as { none: string }).none.length, id).toBeGreaterThan(10)
  })

  it('every row of the matrix is named by a part, or is one of the five that are not about what the server opens or closes', () => {
    const named = new Set(pairs.map((x) => x.row))
    expect(matrix.rows.map((r) => r.id).filter((id) => !named.has(id)).sort()).toEqual(Object.keys(NOT_NAMED).sort())
    for (const id of Object.keys(NOT_NAMED)) expect(named.has(id), id).toBe(false)
  })

  it('every cell is compared, and the disagreements are exactly the ones written down', () => {
    const found = new Map<string, Currency[]>()
    const note = (part: string, row: string, table: string, m: State, c: Currency): void => { const k = `${part} ~ ${row}: table ${table}, matrix ${m}`; found.set(k, [...(found.get(k) ?? []), c]) }
    let cells = 0, agreed = 0
    // each pair, where the matrix gives one answer
    for (const { part, row, side } of pairs) for (const c of PAPER_CURRENCIES) {
      const m = says(part.id, rows.get(row)!, c), open = part.homes[c].open
      if (m === 'N/A' || m === 'PARTIAL') continue
      cells++
      const want = m === 'OPEN' ? true : m === 'CLOSED' ? false : side === 'reads' ? true : side === 'changes' ? false : null
      if (want === open) agreed++
      else note(part.id, row, open ? 'open' : 'closed', m, c)
    }
    // each row the matrix calls PARTIAL: of the parts that name it, some open and some closed
    for (const r of matrix.rows) for (const c of PAPER_CURRENCIES) {
      const naming = pairs.filter((x) => x.row === r.id)
      if (!naming.length) continue
      const partial = naming.some((x) => says(x.part.id, r, c) === 'PARTIAL')
      if (!partial) continue
      cells++
      const opens = naming.filter((x) => x.part.homes[c].open).length
      if (opens > 0 && opens < naming.length) agreed++
      else note(naming.map((x) => x.part.id).join('+'), r.id, opens ? 'every part open' : 'every part closed', 'PARTIAL', c)
    }
    const written = new Map(DISAGREEMENTS.map((d) => [`${d.part} ~ ${d.row}: table ${d.table}, matrix ${d.matrix}`, d.currencies]))
    expect(Object.fromEntries(found)).toEqual(Object.fromEntries(written))
    expect(cells - agreed).toBe(DISAGREEMENTS.reduce((n, d) => n + d.currencies.length, 0))
    console.log(`parts table against the matrix: ${pairs.length} pairs of a part and a matrix row; ${cells} cells compared, ${agreed} agree, ${cells - agreed} disagree in ${DISAGREEMENTS.length} written-down disagreements`)
  })

  it('each disagreement says what settles it, and the files it cites exist', () => {
    for (const d of DISAGREEMENTS) {
      expect(d.settledBy.length, d.row).toBeGreaterThan(40)
      for (const f of d.settledBy.match(/(?:server|src)\/[\w./-]+\.(?:tsx?)/g) ?? []) expect(existsSync(join(APP, f)), `${d.row}: ${f}`).toBe(true)
    }
  })
})
