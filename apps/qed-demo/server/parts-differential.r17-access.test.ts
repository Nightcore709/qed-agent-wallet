/**
 * R17, ADR-5 decision 14 and amendment A9 (step 3 of the order of work): THE DIFFERENTIAL for the parts table (server/parts-table.ts).
 * Step 3 opens nothing and closes nothing, so the gate that reads the table must answer exactly as the gate that read the path did,
 * and the session must be told exactly what it was told, plus the table's own answer.
 *
 * FROZEN below, copied from revision ca35a11e and never imported: the two lists of /api areas, the pattern made from them, the
 * guardian's exemption, the refusal's words and featuresOf (server/home-currency.ts:102-103, 164-166; server/api.ts:126-129,
 * 1702-1703; server/features.ts:30-38; server/programs.ts:1293, 1326; server/us-money.ts:22). They are the old decision. The new
 * decision is the table's.
 *
 *   1. The decision itself, with nothing left out: every route's path, as a read and as a change, registered for the person and
 *      for a household, with and without a session, for each of the eleven home currencies, with every shape of value its
 *      parameters may take. The old answer and the new are equal, body included.
 *   2. The session: for each of the eleven currencies featuresOf is what it was, key for key and byte for byte, and one key more.
 *   3. Over HTTP, against the real server: every route but the ones that make or end the session, for a household in each of the
 *      eleven home currencies. Where the old gate refused, the answer is the old status and the old bytes; where it let the request
 *      through, the answer is not the gate's. This part passed on ca35a11e BEFORE the gate was changed (3,333 requests, 1,190
 *      refused): that run is the proof that the frozen copy is the old gate. The session read over HTTP carries, for each currency,
 *      the old features and the table's answer.
 *
 * This file is the oracle of step 3 only. The first later step that changes a row on purpose retires the cases it changes, and
 * names its decision when it does (RETIRED, below).
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { authenticatorFor, signUp } from '../scripts/lib/passkey-client.ts'
import { routeTable, startApi } from './api.ts'
import { loadConfig } from './core.ts'
import { featuresOf } from './features.ts'
import { householdHome } from './home-currency.ts'
import { gate, partById, partOfRoute, partsToldTo } from './parts-table.ts'
import { declaredPart } from './route-parts.ts'
import { assertOffered } from './eligibility.ts'
import { type AppError } from './core.ts'
import { countryWords } from './parts-effect.ts'
import { HOME_KINDS, kindCatalogue } from './programs.ts'
import { freePort } from './r15-review-ports.ts'
import { usHomeOk } from './us-money.ts'
import { nameWithCode, PAPER_CURRENCIES } from '../shared/currency.ts'
import { exampleSetup } from './household.ts' // R17 G-SETUP: set-up takes every field

// ------------------------------------------------------------------------------------------------ FROZEN at ca35a11e
const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'JPY', 'BHD', 'CNY', 'CNH', 'HKD'] as const
type Cur = (typeof CURRENCIES)[number]
/** server/home-currency.ts:164 and :165. */
const FROZEN_AREAS = ['fx', 'abroad', 'desk', 'vault', 'earn', 'bounties', 'chain-books', 'commerce', 'ideas', 'lab', 'wallet-proposals', 'revocations']
const FROZEN_READ_AREAS = ['fx', 'money', 'abroad', 'desk', 'bounties', 'chain-books', 'commerce', 'ideas', 'lab']
/** server/home-currency.ts:166. */
const frozenPattern = (areas: readonly string[]): RegExp => new RegExp(`^/api/(${areas.join('|')})(/|$)`)
/** server/api.ts:126, :128 and :129. */
const FROZEN_RUPEE_ONLY = frozenPattern(FROZEN_AREAS)
const FROZEN_RUPEE_ONLY_READS = frozenPattern(FROZEN_READ_AREAS)
const FROZEN_GUARDIAN_ANSWERS = /^\/api\/vault\/guardian\/requests(\/[^/]+\/(cosign(\/begin)?|decline|withdraw(\/begin)?))?$/
/** shared/currency.ts nameWithCode, written out. */
const FROZEN_NAMES: Record<Cur, string> = {
  INR: 'Indian rupee (INR)', USD: 'US dollar (USD)', EUR: 'Euro (EUR)', GBP: 'Pound sterling (GBP)', AED: 'UAE dirham (AED)', SGD: 'Singapore dollar (SGD)', JPY: 'Japanese yen (JPY)', BHD: 'Bahraini dinar (BHD)',
  CNY: 'Chinese renminbi, onshore (CNY)', CNH: 'Chinese renminbi, offshore (CNH)', HKD: 'Hong Kong dollar (HKD)',
}
/** server/home-currency.ts:102-103. */
const frozenReason = (home: Cur, what: string): string => `${what} works in rupees only, and your home currency is ${FROZEN_NAMES[home]}. QED keeps your money in your own currency rather than convert it without asking.`
interface Answer { status: number; body: { error: { code: string; message: string } } }
/** server/api.ts:1702-1703: what the dispatcher answered before the handler, or null when it let the request through. */
function frozenGate(q: { pathname: string; changing: boolean; need: string; session: boolean; home: Cur }): Answer | null {
  const guardianAnswer = q.need === 'person' && FROZEN_GUARDIAN_ANSWERS.test(q.pathname)
  if (q.session && !guardianAnswer && (q.changing ? FROZEN_RUPEE_ONLY : FROZEN_RUPEE_ONLY_READS).test(q.pathname)) { if (q.home !== 'INR') return { status: 409, body: { error: { code: 'rupees_only', message: frozenReason(q.home, 'This part of QED') } } } }
  return null
}
/** server/programs.ts:1293 (the order of Object.values(KINDS)), :1326 (HOME_KINDS); server/us-money.ts:22 (usHomeOk). */
const FROZEN_KIND_ORDER = ['invest', 'sweep', 'swp', 'paydown', 'bills', 'exit', 'floor', 'rebalance', 'split', 'goal']
const FROZEN_HOME_KINDS: ReadonlySet<string> = new Set(['goal', 'bills'])
const frozenUsHomeOk = (home: Cur): boolean => home === 'INR' || home === 'USD'
/** server/features.ts:30-38. */
function frozenFeaturesOf(home: Cur) {
  const rupee = home === 'INR'
  const closed = rupee ? [] : [...new Set([...FROZEN_AREAS, ...FROZEN_READ_AREAS])]
  return {
    home, homeName: FROZEN_NAMES[home], rupeeHome: rupee, closed,
    kinds: rupee ? null : FROZEN_KIND_ORDER.filter((k) => FROZEN_HOME_KINDS.has(k)),
    rupeeInstruments: rupee, usShares: frozenUsHomeOk(home), ideas: rupee, lab: rupee,
  }
}

/**
 * RETIRED: the rows a later step changed on purpose, each with its decision (the header's rule). Their routes are not compared with the old gate here,
 * and the session's list of closed areas is compared without their areas; the decision's own tests hold the new answer.
 */
const RETIRED: Readonly<Record<string, string>> = {
  cards: 'R17 CARDS, the review of 10 Dec (M4): the card programme opens only to a US-dollar household in the United States (server/cards.test.ts, features.test.ts)',
}
const retiredRoute = (r: { method: string; path: string }): boolean => Object.hasOwn(RETIRED, declaredPart(r.method, r.path) ?? '')
const RETIRED_AREAS = Object.keys(RETIRED).map((id) => partById(id)!.area)
/** The session's features as the old gate would have told them: the retired areas taken out of `closed`, every key in its place. */
const withoutRetired = <T extends { closed: readonly string[] }>(f: T): T => ({ ...f, closed: f.closed.filter((a) => !RETIRED_AREAS.includes(a)) })

/** A route's path with a value in place of each parameter. */
const fill = (path: string, value: string): string => path.replace(/:[a-z]+/gi, value)
/**
 * FROZEN (round 3, M-A): who was refused by COUNTRY before the table, and in what words. The old gate never asked a country. The exchange's quote asked the
 * household's country in its handler (server/fx.ts prepareConversion: assertOffered(FX_DESK_OFFER, ...)) and answered the OFFER'S OWN sentence, the
 * real-money clause included; a payment abroad asked it in its handler too, by the route's own offer, after the payee was found (so no gate answers for it).
 * The offer is written out here as it was (offered in India only); assertOffered is the one function that words a refusal.
 */
const COUNTRIES = ['IN', 'US', 'UK', 'EU', 'SG', 'AE'] as const
type Country = (typeof COUNTRIES)[number]
const FROZEN_FX_OFFER = { id: 'paper-fx-desk', name: 'The paper FX desk', capability: 'C4', offeredIn: ['IN'], basedIn: 'IN', integration: { status: 'paper' as const, dependency: 'frozen' } }
const FROZEN_FX_PATHS = /^\/api\/fx\/(quote|convert|exchange)$/
/**
 * RETIRED BY A LATER STEP (R17 EXCHANGE, 11 Dec: ADR-5 decisions 3 and 5, the lead's instruction to route the exchange for every home):
 * the row `fx.exchange` is open to every home currency, so for a household outside the rupee the two exchange routes are answered as for
 * a rupee household (the country column, India only, is unchanged). The old answer for those cases is the old gate's answer for the rupee.
 * R17 FIX-X (11 Dec): GET /api/fx/exchange, the exchange's desk entry, did not exist when the gate was frozen. It is the exchange's own
 * read, in the same row, so it is answered as the two routes are: open to every home, offered in India only, in the offer's words.
 */
const exchangeOpened = (pathname: string, home: Cur): boolean => home !== 'INR' && FROZEN_FX_PATHS.test(pathname)
function frozenCountry(q: { pathname: string; session: boolean; country: Country }): Answer | null {
  if (!q.session || !FROZEN_FX_PATHS.test(q.pathname)) return null
  try { assertOffered(FROZEN_FX_OFFER, q.country); return null } catch (e) { const x = e as AppError; return { status: x.status, body: { error: { code: x.code, message: x.message } } } }
}
/** What the dispatcher sends for the new gate's answer (server/api.ts: `{ error: { code, message } }`). `part`: the part the route declares (server/route-parts.ts); where a case names a request no route has, the table's derivation by area. */
const newGate = (q: { method: string; path: string; need: string; session: boolean; home: Cur; country?: Country; part?: string | null }): Answer | null => {
  const no = gate(q.part !== undefined ? q.part : partOfRoute(q.method, q.path, q.need), q.session, { home: () => q.home, country: () => q.country ?? 'IN', words: countryWords, request: true })
  return no ? { status: no.status, body: { error: { code: no.code, message: no.message } } } : null
}

/**
 * INTENDED CHANGES: a route the old gate let through and the new one answers, on purpose, with its own refusal; each with its reason. The test still fails on any OTHER difference.
 * R17 mode lane: the permit routes did not exist when the old gate was frozen. Permits exist only in a live installation, so in paper and sandbox the gate answers 409 permits_live_only.
 */
const INTENDED: { method: string; re: RegExp; code: string; reason: string }[] = [
  { method: 'POST', re: /^\/api\/operators\/permits\/[^/]+\/sign\/begin$/, code: 'permits_live_only', reason: 'permits exist only in a live installation: closed in paper and sandbox by the operators.permits part (R17 mode lane)' },
  { method: 'POST', re: /^\/api\/operators\/permits\/[^/]+\/sign$/, code: 'permits_live_only', reason: 'permits exist only in a live installation: closed in paper and sandbox by the operators.permits part (R17 mode lane)' },
]
/** The intended change, if this answer is one: the old gate let the request through and the new one answers with the code its reason names. */
const intendedOf = (method: string, pathname: string, now: Answer | null): (typeof INTENDED)[number] | undefined => (now ? INTENDED.find((i) => i.method === method && i.re.test(pathname) && now.status === 409 && now.body.error.code === i.code) : undefined)
describe('the frozen copy is of today\'s code', () => {
  it('the eleven currencies and their names are the ones the code has', () => {
    expect([...PAPER_CURRENCIES]).toEqual([...CURRENCIES])
    for (const c of CURRENCIES) expect(nameWithCode(c)).toBe(FROZEN_NAMES[c])
  })
  it('the kinds, the two a household outside the rupee may write, and who may hold US shares are what the handlers still enforce', () => {
    expect(kindCatalogue().map((k) => k.kind as string)).toEqual(FROZEN_KIND_ORDER)
    expect([...HOME_KINDS].sort()).toEqual([...FROZEN_HOME_KINDS].sort())
    for (const c of CURRENCIES) expect(usHomeOk(c), c).toBe(frozenUsHomeOk(c))
  })
})

// ------------------------------------------------------------------------------------------------ 1. the decision
describe('1. the gate: the old decision and the new are equal, for everything a request can be', () => {
  // every shape a parameter may take by the route's own pattern ([A-Za-z0-9_.:@#-]+), the guardian pattern's own words among them
  const VALUES = ['x1', 'cosign', 'begin', 'decline', 'withdraw', 'requests', 'guardian', 'a.b', 'x:y@z#-', '0']
  it('every route\'s path, as a read and as a change, for the person and for a household, with and without a session, in each home currency', () => {
    expect(routeTable().filter(retiredRoute).map((r) => `${r.method} ${r.path}`)).toEqual(['GET /api/cards'])
    const routes = routeTable().filter((r) => !retiredRoute(r))
    const different: string[] = []
    let cases = 0, asRegistered = 0, refused = 0, refusedAsRegistered = 0, refusedAsRegisteredIn = 0
    for (const r of routes) {
      const own = new RegExp(`^${r.path.replace(/:[a-z]+/gi, '([A-Za-z0-9_.:@#-]+)')}$`)
      const pathnames = [...new Set(VALUES.map((v) => fill(r.path, v)))]
      for (const pathname of pathnames) expect(own.test(pathname), pathname).toBe(true)
      // only the method and the least role the route is registered with: a method that is not registered on the path is answered 404 before any gate (round 2: the part is the route's declared one)
      for (const method of [r.method]) for (const need of [r.least]) for (const session of [true, false]) for (const home of CURRENCIES) for (const country of COUNTRIES) {
        // the old gate read the address that was asked for; the new one reads the route's part, which the route was given by its path as registered
        const now = newGate({ method, path: r.path, need, session, home, country, part: declaredPart(method, r.path) })
        expect(declaredPart(method, r.path), `${method} ${r.path} ${need}`).not.toBeNull()
        const real = method === r.method && need === r.least && session === !r.public
        for (const pathname of pathnames) {
          const old = frozenGate({ pathname, changing: method !== 'GET', need, session, home: exchangeOpened(pathname, home) ? 'INR' : home }) ?? frozenCountry({ pathname, session, country })
          cases++
          if (old) refused++
          if (!old && intendedOf(method, pathname, now)) continue // an intended change, with its reason (INTENDED); any other difference still fails
          if (JSON.stringify(old) !== JSON.stringify(now)) different.push(`${method} ${pathname} need=${need} session=${session} ${home}: old ${JSON.stringify(old)} new ${JSON.stringify(now)}`)
        }
        if (real) { asRegistered++; if (now && !intendedOf(method, fill(r.path, 'x1'), now)) refusedAsRegistered++; if (now && country === 'IN' && !intendedOf(method, fill(r.path, 'x1'), now)) refusedAsRegisteredIn++ }
      }
    }
    expect(different.slice(0, 20)).toEqual([])
    expect(different).toHaveLength(0)
    // the routes as they are registered, each with its own method, its own least role and a session unless it is public: every route by eleven currencies
    expect(asRegistered).toBe(routes.length * CURRENCIES.length * COUNTRIES.length)
    expect(refused).toBeGreaterThan(5_000)
    expect(refusedAsRegisteredIn).toBe(routes.filter((r) => !FROZEN_FX_PATHS.test(r.path) && frozenGate({ pathname: fill(r.path, 'x1'), changing: r.method !== 'GET', need: r.least, session: !r.public, home: 'USD' })).length * 10)
    console.log(`parts differential, the decision: ${routes.length} routes; ${cases} cases compared over ${COUNTRIES.length} countries (${refused} refused by both), 0 different. As registered: ${asRegistered} cases (${routes.length} routes by ${CURRENCIES.length} home currencies by ${COUNTRIES.length} countries), ${refusedAsRegistered} refused by both`)
  })
  it('the comparison can fail: one area more in the old list, one word different in the refusal, the exemption taken from the guardian, and each is seen', () => {
    const seen = (old: Answer | null, q: Parameters<typeof newGate>[0]): boolean => JSON.stringify(old) !== JSON.stringify(newGate(q))
    // an area the old gate closed that the table leaves open
    expect(seen({ status: 409, body: { error: { code: 'rupees_only', message: frozenReason('USD', 'This part of QED') } } }, { method: 'GET', path: '/api/home', need: 'viewer', session: true, home: 'USD' })).toBe(true)
    // the same refusal with one word changed
    expect(seen({ status: 409, body: { error: { code: 'rupees_only', message: frozenReason('USD', 'This part of QED').replace('rather', 'instead') } } }, { method: 'POST', path: '/api/fx/quote', need: 'operator', session: true, home: 'USD' })).toBe(true)
    // the guardian's answer, were it refused as the rest of the wallet is
    expect(seen(frozenGate({ pathname: '/api/vault/guardian/requests/x1/cosign', changing: true, need: 'operator', session: true, home: 'HKD' }), { method: 'POST', path: '/api/vault/guardian/requests/:id/cosign', need: 'person', session: true, home: 'HKD' })).toBe(true)
    // and the true pairs are not seen as different
    expect(seen(frozenGate({ pathname: '/api/fx/goals', changing: true, need: 'operator', session: true, home: 'USD' }), { method: 'POST', path: '/api/fx/goals', need: 'operator', session: true, home: 'USD' })).toBe(false)
  })
})

// ------------------------------------------------------------------------------------------------ 2. the session
describe('2. the session: featuresOf is what it was for each of the eleven home currencies, and one key more', () => {
  it.each(CURRENCIES)('%s: the old keys are equal, in the same order, byte for byte; the one new key is the table\'s answer', (c) => {
    const { parts, ...was } = featuresOf(c)
    const frozen = frozenFeaturesOf(c)
    expect(withoutRetired(was)).toEqual(frozen)
    expect(JSON.stringify(withoutRetired(was))).toBe(JSON.stringify(frozen))
    expect(Object.keys(featuresOf(c))).toEqual([...Object.keys(frozen), 'parts'])
    expect(parts).toEqual(partsToldTo(c))
  })
  it('the comparison can fail: it is not blind to order or to one value', () => {
    const f = frozenFeaturesOf('USD')
    expect(JSON.stringify({ ...f, closed: [...f.closed].reverse() })).not.toBe(JSON.stringify(f))
    expect(JSON.stringify({ ...f, usShares: false })).not.toBe(JSON.stringify(f))
    expect(f.closed).toEqual(['fx', 'abroad', 'desk', 'vault', 'earn', 'bounties', 'chain-books', 'commerce', 'ideas', 'lab', 'wallet-proposals', 'revocations', 'money'])
    expect(f.kinds).toEqual(['bills', 'goal'])
  })
})

// ------------------------------------------------------------------------------------------------ 3. over HTTP
type J = Record<string, any>
function withEnv<T>(vars: Record<string, string>, fn: () => T): T {
  const was = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]))
  Object.assign(process.env, vars)
  try { return fn() } finally { for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v }
}
/** Routes the sweep does not call, each with why. Part 1 compares every one of them; the table's own test holds each to a part that is the same for every household. */
const LEFT_OUT: [RegExp, string][] = [
  [/^\/api\/auth\//, 'signing up, in and out and the passkey ceremonies: they make or end the session the sweep is using'],
]
const leftOut = (path: string): boolean => LEFT_OUT.some(([re]) => re.test(path))

describe('3. over HTTP: every route, for a household in each home currency, answers as the old gate did', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-parts-diff-'))
  let api: ReturnType<typeof startApi>
  let PORT = 0
  beforeAll(async () => {
    PORT = await freePort()
    // no model, and no throttle of the sweep's own making: the request and cost limits are raised as the other whole-API sweeps raise them
    api = withEnv({ QED_TEST_STACK: '1', QED_COST_MS_PER_MINUTE: String(60 * 60_000) }, () => startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT), QED_AI_PROVIDER: 'none', QED_TEST_STACK: '1', QED_REQUESTS_PER_MINUTE: '1000000' })))
  })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })

  function client() {
    let cookie = '', csrf = ''
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`http://127.0.0.1:${PORT}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', ...(csrf ? { 'x-qed-csrf': csrf } : {}) } : {}) }, ...(method !== 'GET' ? { body: JSON.stringify(body ?? {}) } : {}) })
      const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]!
      const text = await res.text()
      let json: J = {}
      try { json = JSON.parse(text) as J } catch { /* not JSON */ }
      if (typeof json.csrf === 'string') csrf = json.csrf
      return { status: res.status, json, text }
    }
    const ok = async (m: string, p: string, b?: unknown): Promise<J> => { const r = await call(m, p, b); if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status} ${r.text}`); return r.json }
    return { call, ok }
  }

  it('where the old gate refused: the old status and the old bytes; where it let the request through: not the gate\'s answer', async () => {
    const c = client()
    const made = await signUp(c.ok, authenticatorFor(PORT), 'parts-sweep', 'Parts Sweep')
    await c.ok('POST', '/api/household', exampleSetup())
    const db = api.ctx.db
    const routes = routeTable().filter((r) => !leftOut(r.path) && !retiredRoute(r))
    const wrong: string[] = []
    let requests = 0, refused = 0
    for (const home of CURRENCIES) {
      // the household's home currency, written where the gate reads it (a household cannot be opened in JPY or BHD, and none is ever re-opened)
      if (home === 'INR') db.run(`UPDATE users SET profile_json = json_remove(profile_json, '$.homeCurrency') WHERE id = ?`, made.userId)
      else db.run(`UPDATE users SET profile_json = json_set(profile_json, '$.homeCurrency', ?) WHERE id = ?`, home, made.userId)
      expect(householdHome(db, made.userId)).toBe(home)
      const gateBytes = JSON.stringify({ error: { code: 'rupees_only', message: frozenReason(home, 'This part of QED') } })
      for (const country of COUNTRIES) {
      // the household's country, written where the gate reads it (the profile's `jurisdiction`; no route changes it)
      db.run(`UPDATE users SET profile_json = json_set(profile_json, '$.jurisdiction', ?) WHERE id = ?`, country, made.userId)
      for (const r of routes) {
        const path = fill(r.path, 'x1')
        // a public read is given no session by the dispatcher; every other route reads the sweep's cookie
        const old = frozenGate({ pathname: path, changing: r.method !== 'GET', need: r.least, session: !r.public, home: exchangeOpened(path, home) ? 'INR' : home }) ?? frozenCountry({ pathname: path, session: !r.public, country })
        const got = await c.call(r.method, path)
        requests++
        const intended = old ? undefined : INTENDED.find((i) => i.method === r.method && i.re.test(path))
        if (intended) { if (got.status !== 409 || got.json.error?.code !== intended.code) wrong.push(`${home} ${country} ${r.method} ${path}: expected the intended ${intended.code}; now ${got.status} ${got.text.slice(0, 160)}`); continue }
        if (old) { refused++; if (got.status !== old.status || got.text !== JSON.stringify(old.body)) wrong.push(`${home} ${country} ${r.method} ${path}: the old code refused (${old.status} ${old.body.error.code}); now ${got.status} ${got.text.slice(0, 160)}`) }
        else if (got.text === gateBytes || got.json.error?.code === 'no_part' || got.json.error?.code === 'not_offered_here') wrong.push(`${home} ${country} ${r.method} ${path}: the old code let it through; now ${got.status} ${got.text.slice(0, 160)}`)
      }
      }
      // the sweep's own session is still alive, and the household still reads the currency this round was for
      const session = (await c.call('GET', '/api/session')).json
      expect(session.authenticated).toBe(true)
      expect(householdHome(db, made.userId)).toBe(home)
      // and the session carries, for this household, what it always did and the table's own answer (no line of the session's handler was changed for it)
      const { parts, ...was } = session.features as ReturnType<typeof featuresOf>
      expect(withoutRetired(was)).toEqual(frozenFeaturesOf(home))
      expect(parts).toEqual(JSON.parse(JSON.stringify(partsToldTo(home))))
    }
    expect(wrong).toEqual([])
    expect(requests).toBe(routes.length * CURRENCIES.length * COUNTRIES.length)
    // refused: the old gate's (ten currencies, in every country) and, for a rupee household, the exchange's two routes in the five countries other than India
    expect(refused).toBe(routes.filter((r) => !FROZEN_FX_PATHS.test(r.path) && frozenGate({ pathname: fill(r.path, 'x1'), changing: r.method !== 'GET', need: r.least, session: !r.public, home: 'USD' })).length * 10 * COUNTRIES.length + routes.filter((r) => FROZEN_FX_PATHS.test(r.path)).length * 11 * 5) // the exchange's two routes: refused by country alone, in the five countries other than India, for every home (R17 EXCHANGE)
    console.log(`parts differential over HTTP: ${routeTable().length} routes, ${routeTable().length - routes.length} left out with reasons; ${requests} requests (${routes.length} routes by ${CURRENCIES.length} home currencies), ${refused} refused by the gate, 0 different from the old gate`)
  }, 600_000)
})
