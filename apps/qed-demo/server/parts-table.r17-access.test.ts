/**
 * R17, ADR-5 decision 14 and amendment A9: the parts table itself (server/parts-table.ts), and the two things that make it
 * impossible to go round. (1) Every route of the API belongs to exactly one part, said in one place; a route that belongs to none
 * is refused by the dispatcher, and this test fails before that can ship. (2) A route that acts for the person, or that needs no
 * session, may only belong to a part that is the same for every currency and every country.
 *
 * What the gate answers, against the gate that read the path: server/parts-differential.r17-access.test.ts. The closures made
 * inside handlers: server/parts-handlers.r17-access.test.ts. The parity matrix: server/parts-matrix.r17-access.test.ts.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { routeTable } from './api.ts'
import { declaredPart } from './route-parts.ts'
import { LEGAL_JURISDICTIONS } from './legal.ts'
import { answerOf, gate, NO_PART, type Outside, PAPER, type Part, partById, partOfRoute, PARTS, partsFor, partsTaking, partsToldTo, REASONS } from './parts-table.ts'
import { featuresOf } from './features.ts'
import { PAPER_CURRENCIES } from '../shared/currency.ts'
import { partsDocument } from '../scripts/parts.ts'

const APP = join(import.meta.dirname, '..')
const gateParts = PARTS.filter((p) => p.by === 'gate'), handlerParts = PARTS.filter((p) => p.by === 'handler')
const routesOf = (p: Part) => routeTable().filter((r) => r.part === p.id)
/** The same for every home currency and every country, in every money mode the table fills. */
const sameForEveryone = (p: Part): boolean =>
  PAPER_CURRENCIES.every((c) => JSON.stringify(p.homes[c]) === JSON.stringify(p.homes.INR)) && Object.values(p.modes).every((m) => m === undefined || m.countries === 'all')

describe('a row of the parts table is whole', () => {
  it('each part has a plain id that starts with its area, a title, and a cell for each of the eleven home currencies', () => {
    expect(new Set(PARTS.map((p) => p.id)).size).toBe(PARTS.length)
    for (const p of PARTS) {
      expect(p.id, p.id).toMatch(/^[a-z][a-z-]*(\.[a-z][a-z-]*)*$/)
      expect(p.area, p.id).toBe(p.id.split('.')[0])
      expect(p.title.trim().length, p.id).toBeGreaterThan(3)
      expect(Object.keys(p.homes), p.id).toEqual([...PAPER_CURRENCIES])
      for (const c of PAPER_CURRENCIES) { const cell = p.homes[c]; if (!cell.open) expect(Object.keys(REASONS), `${p.id} ${c}`).toContain(cell.reason) }
      expect(partById(p.id)).toBe(p)
    }
    expect(PAPER_CURRENCIES).toHaveLength(11)
  })
  it('paper is filled in for every part and names real countries; sandbox and live are left empty: the table invents no rule for a mode', () => {
    for (const p of PARTS) {
      const c = p.modes[PAPER].countries
      if (c !== 'all') { expect(c.length, p.id).toBeGreaterThan(0); for (const j of c) expect(LEGAL_JURISDICTIONS as readonly string[], p.id).toContain(j) }
      expect([p.modes.sandbox, p.modes.live], p.id).toEqual([undefined, undefined])
    }
  })
  it('a gate part says which routes it takes and carries no words of its own; a handler part names the function that refuses and takes no route', () => {
    for (const p of gateParts) { expect(p.takes, p.id).toBeDefined(); expect([p.subject, p.instructionKind, p.venue, p.settlement], p.id).toEqual([undefined, undefined, undefined, undefined]) }
    for (const p of handlerParts) { expect(p.takes, p.id).toBeUndefined(); expect(p.where, p.id).toMatch(/^(server|shared)\/[\w./-]+\.ts \w/) }
    // every file a row cites exists
    for (const p of PARTS.filter((x) => x.where)) for (const f of p.where!.match(/(?:server|shared)\/[\w./-]+\.ts/g) ?? []) expect(() => readFileSync(join(APP, f)), `${p.id}: ${f}`).not.toThrow()
  })
  it('what closes at the gate closes with a refusal that has a status, a code and words; today that is one refusal, in the words the gate always used, and the card programme\'s own', () => {
    for (const p of gateParts) for (const c of PAPER_CURRENCIES) {
      const cell = p.homes[c]
      if (cell.open) continue
      const r = REASONS[cell.reason]
      // R17 CARDS (the review of 10 Dec, M4): the card programme closes to every home but the US dollar, in its own words
      if (p.id === 'cards') { expect([c, r.status, r.code]).toEqual([c, 409, 'card_us_home']); expect(r.words(c, p)).toMatch(/^The card programme is a US card in US dollars, and your home currency is .+ \(\w{3}\): it is offered only to a household whose home currency is the US dollar\.$/); continue }
      expect([p.id, c, r.status, r.code]).toEqual([p.id, c, 409, 'rupees_only'])
      expect(r.words(c, p), `${p.id} ${c}`).toMatch(/^This part of QED works in rupees only, and your home currency is .+\(\w{3}\)\. QED keeps your money in your own currency rather than convert it without asking\.$/)
    }
  })
  it('rule source India: the rows that exist because of an Indian rule (A7), each of them today offered in India only or closed to every home but the rupee', () => {
    const india = PARTS.filter((p) => p.ruleSource === 'IN')
    expect(india.map((p) => p.id).sort()).toEqual(['abroad.pay', 'actions.order.funds', 'actions.order.government-securities', 'actions.pay.india-rails', 'fx.exchange', 'tax'])
    expect(PARTS.every((p) => p.ruleSource === 'IN' || p.ruleSource === null)).toBe(true)
    for (const p of india) {
      const indiaOnly = JSON.stringify(p.modes[PAPER].countries) === '["IN"]', rupeeOnly = PAPER_CURRENCIES.every((c) => p.homes[c].open === (c === 'INR'))
      // `tax` is India's Income-tax Act statement and is read by every household today (what that closes is a later step's)
      expect([p.id, indiaOnly || rupeeOnly || p.id === 'tax']).toEqual([p.id, true])
    }
  })
})

describe('every route belongs to exactly one part, said in one place', () => {
  const routes = routeTable()
  it('no route is without a part, and the part the route table shows is the one the table derives', () => {
    expect(routes.length).toBeGreaterThan(300)
    expect(routes.filter((r) => !r.part).map((r) => `${r.method} ${r.path}`)).toEqual([])
    for (const r of routes) {
      expect(r.part, `${r.method} ${r.path}`).toBe(declaredPart(r.method, r.path))
      expect(r.part, `${r.method} ${r.path}`).toBe(partOfRoute(r.method, r.path, r.least))
      expect(partsTaking(r.method, r.path, r.least).map((p) => p.id), `${r.method} ${r.path}`).toEqual([r.part])
      expect(partById(r.part!)?.by, `${r.method} ${r.path}`).toBe('gate')
    }
  })
  it('the same holds for a route that does not exist: a read and a change of every registered path, for the person and for a household, are each taken by at most one part', () => {
    for (const r of routes) for (const method of ['GET', 'POST']) for (const least of ['person', 'operator']) expect(partsTaking(method, r.path, least).length, `${method} ${r.path} ${least}`).toBeLessThanOrEqual(1)
  })
  it('a route\'s part is of its own area, and an area is plain letters in the path as registered, so any address that matches the route is of that area too', () => {
    for (const r of routes) {
      const area = /^\/api\/([a-z][a-z-]*)(?:\/|$)/.exec(r.path)?.[1]
      expect(area, r.path).toBeDefined()
      expect(partById(r.part!)!.area, `${r.method} ${r.path}`).toBe(area)
    }
  })
  it('every gate part has a route, but the two that keep a list as it was (changes under /api/money were never closed; reads under /api/wallet-proposals never were): they are marked noRoute and refuse whoever asks', () => {
    expect(gateParts.filter((p) => routesOf(p).length === 0).map((p) => p.id)).toEqual(['wallet-proposals.read', 'money.change'])
    expect(gateParts.filter((p) => p.noRoute).map((p) => p.id)).toEqual(['wallet-proposals.read', 'money.change'])
    for (const id of ['wallet-proposals.read', 'money.change']) expect(sameForEveryone(partById(id)!), id).toBe(true)
  })
  it('a path the table does not know has no part: a new area, a look-alike of a known one, an address outside /api', () => {
    for (const path of ['/api/brand-new', '/api/brand-new/thing', '/api/fxx/quote', '/api/moneyx', '/api', '/api/', '/elsewhere/fx', '/api/FX/quote', '/api/:id/fx']) for (const m of ['GET', 'POST']) expect(partOfRoute(m, path, 'operator'), `${m} ${path}`).toBeNull()
    // and a known area gives one
    expect(partOfRoute('POST', '/api/fx/quote', 'operator')).toBe('fx.exchange')
    expect(partOfRoute('POST', '/api/fx/goals/:id/remove', 'operator')).toBe('fx.goals')
    expect(partOfRoute('GET', '/api/abroad/payments/:id', 'viewer')).toBe('abroad.records')
    expect(partOfRoute('POST', '/api/abroad/pay', 'operator')).toBe('abroad.pay')
  })
  it('the guardian\'s answers are their own part only for a route registered for the person; the same paths for a household are the wallet\'s', () => {
    const answers = routes.filter((r) => r.part === 'vault.guardian-answers')
    expect(answers.map((r) => `${r.method} ${r.path}`).sort()).toEqual([
      'GET /api/vault/guardian/requests', 'POST /api/vault/guardian/requests/:id/cosign', 'POST /api/vault/guardian/requests/:id/cosign/begin', 'POST /api/vault/guardian/requests/:id/decline',
      'POST /api/vault/guardian/requests/:id/withdraw', 'POST /api/vault/guardian/requests/:id/withdraw/begin',
    ])
    expect(answers.every((r) => r.least === 'person')).toBe(true)
    for (const r of answers) expect(partOfRoute(r.method, r.path, 'operator'), r.path).toBe(r.method === 'GET' ? 'vault.read' : 'vault.change')
    // no other wallet route is the person's
    expect(routes.filter((r) => r.path.startsWith('/api/vault') && r.least === 'person' && r.part !== 'vault.guardian-answers')).toEqual([])
  })
})

describe('a route that acts for the person, or needs no session, belongs to a part that is the same for every currency and every country', () => {
  const routes = routeTable()
  // only a route that needs a session AND a role in a workspace resolves a household; every other route may not vary
  const noHousehold = routes.filter((r) => r.least === 'person' || !r.session || r.public)
  it('holds for every such route', () => {
    expect(noHousehold.length).toBeGreaterThan(80)
    expect(noHousehold.filter((r) => !sameForEveryone(partById(r.part!)!)).map((r) => `${r.method} ${r.path} -> ${r.part}`)).toEqual([])
  })
  it('and the check is not blind: the same rule, asked of the routes that do act for a household, finds the ones the gate closes', () => {
    const varies = routes.filter((r) => !(r.least === 'person' || !r.session || r.public) && !sameForEveryone(partById(r.part!)!))
    expect(varies.length).toBeGreaterThan(100)
    expect(new Set(varies.map((r) => partById(r.part!)!.area))).toEqual(new Set(['fx', 'abroad', 'desk', 'vault', 'earn', 'bounties', 'chain-books', 'commerce', 'ideas', 'lab', 'wallet-proposals', 'revocations', 'money', 'cards']))
  })
  it('no part that varies is reachable by a route that could be asked without a household: by part', () => {
    for (const p of gateParts.filter((x) => !sameForEveryone(x))) for (const r of routesOf(p)) expect([r.path, r.session, r.public, r.least === 'person']).toEqual([r.path, true, false, false])
  })
})

describe('the gate\'s own rules', () => {
  const USD = { home: () => 'USD' as const, country: () => 'IN' }
  it('a route with no part is refused whoever asks, signed in or not; so is an id the table does not hold, and a handler part\'s id (no route may have one)', () => {
    for (const session of [true, false]) for (const id of [null, 'no-such-part', 'programs.kind.invest', 'household.home-currency']) expect(gate(id, session, USD), `${id} ${session}`).toEqual(NO_PART)
    expect(NO_PART).toMatchObject({ status: 403, code: 'no_part' })
  })
  it('with no session nothing is refused for a home currency (the old gate asked only of a request with a session)', () => {
    for (const p of gateParts.filter((x) => !x.noRoute)) expect(gate(p.id, false, USD), p.id).toBeNull()
  })
  it('the household\'s currency is read only for a part that closes to some currency', () => {
    for (const p of gateParts.filter((x) => !x.noRoute)) {
      const home = vi.fn(USD.home)
      gate(p.id, true, { home, country: USD.country })
      expect([p.id, home.mock.calls.length]).toEqual([p.id, PAPER_CURRENCIES.some((c) => !p.homes[c].open) ? 1 : 0])
    }
  })
  it('a money mode whose column is empty: the gate throws unless something outside the table answers; a closed answer refuses, an open one opens nothing the row closes', () => {
    for (const mode of ['sandbox', 'live'] as const) {
      expect(() => gate('home', true, USD, mode)).toThrow(/says nothing of "home" in the money mode/)
      expect(() => gate('home', false, USD, mode)).toThrow(/says nothing of "home"/)
      const open: Outside = vi.fn(() => ({ open: true as const }))
      const closed: Outside = () => ({ open: false, status: 409, code: 'not_in_this_mode', message: 'Said from outside.' })
      expect(gate('home', true, USD, mode, open)).toBeNull()
      expect(open).toHaveBeenCalledWith(partById('home'), mode)
      expect(gate('home', true, USD, mode, closed)).toEqual({ status: 409, code: 'not_in_this_mode', message: 'Said from outside.' })
      expect(gate('home', false, USD, mode, closed)).toMatchObject({ code: 'not_in_this_mode' }) // a mode closes a part to everyone
      expect(gate('abroad.pay', true, USD, mode, open)).toMatchObject({ status: 409, code: 'rupees_only' }) // never looser than the row
      expect(gate(null, true, USD, mode, open)).toEqual(NO_PART)
    }
    // paper is the table's own: nothing outside is asked
    const never: Outside = vi.fn(() => ({ open: false as const, status: 418, code: 'x', message: 'x' }))
    for (const p of gateParts.filter((x) => !x.noRoute)) gate(p.id, true, USD, PAPER, never)
    expect(never).not.toHaveBeenCalled()
  })
})

describe('what the session is told', () => {
  it('every part has an answer for every home currency: open, or closed with the refusal\'s code and its words', () => {
    for (const c of PAPER_CURRENCIES) {
      const told = partsFor(c)
      expect(Object.keys(told)).toEqual(PARTS.map((p) => p.id))
      for (const p of PARTS) expect(told[p.id]).toEqual(answerOf(p, c))
    }
    expect(partsFor('INR')['fx.exchange']).toEqual({ open: true, offeredIn: ['IN'] })
    expect(partsFor('USD')['fx.exchange']).toEqual({ open: true, offeredIn: ['IN'] }) // opened by R17 EXCHANGE's wiring; the country column is unchanged
    expect(partsFor('USD')['abroad.pay']).toMatchObject({ open: false, code: 'rupees_only', offeredIn: ['IN'] })
    expect(partsFor('USD').home).toEqual({ open: true })
    expect(partsFor('EUR')['programs.kind.invest']).toEqual({ open: false, code: 'rupees_only', why: 'An instruction of the kind "invest" works in rupees only, and your home currency is Euro (EUR). QED keeps your money in your own currency rather than convert it without asking.' })
    // a rupee household: everything open but the parts closed to every household, the card programme (a US-dollar home only: R17 CARDS, review M4) and, on paper, `operators.permits` (R17 mode lane)
    expect(Object.entries(partsFor('INR')).filter(([, a]) => !a.open).map(([id]) => id).sort()).toEqual(['actions.order.in-cny-cnh-hkd', 'cards', 'cnhk.mainland-route', 'operators.permits'])
  })
})

describe('what the session carries is the parts of the gate that are not simply open, and is small', () => {
  it.each(PAPER_CURRENCIES)('%s: closed parts by id with the refusal\'s code, the words once per code, the countries of a part offered in some only; every gate part agrees with the table\'s full answer', (c) => {
    const told = partsToldTo(c)
    expect(Object.keys(told)).toEqual(['closed', 'words', 'offeredIn'])
    const full = partsFor(c)
    for (const p of gateParts.filter((x) => !x.noRoute)) {
      const a = full[p.id]!
      expect(told.closed[p.id], p.id).toBe(a.open ? undefined : a.code)
      expect(told.offeredIn[p.id], p.id).toEqual(a.offeredIn)
      if (!a.open) expect(told.words[a.code!], p.id).toBe(a.why)
    }
    const desk = Object.keys(told.closed).filter((id) => id.startsWith('cnhk.')) // the desk's listing groups are told too, with their words under their own ids
    expect(Object.keys(told.words).sort()).toEqual([...new Set(Object.entries(told.closed).filter(([id]) => !desk.includes(id)).map(([, code]) => code)), ...desk].sort())
    // no handler part but the desk's listings, and no part no route has, is carried
    for (const id of [...Object.keys(told.closed), ...Object.keys(told.offeredIn)]) expect(partById(id)!.by === 'gate' || id.startsWith('cnhk.'), id).toBe(true)
    expect(Object.keys(told.closed).concat(Object.keys(told.offeredIn)).filter((id) => partById(id)!.noRoute)).toEqual([])
  })
  it('its size, against every part\'s answer, which the session carried in round 1 (98 parts then, 99 now): INR, USD and JPY', () => {
    const size = (v: unknown): number => JSON.stringify(v).length
    const sizes = Object.fromEntries((['INR', 'USD', 'JPY'] as const).map((c) => [c, { before: size(partsFor(c)), after: size(partsToldTo(c)) }]))
    console.log(`session: the parts key, before ${JSON.stringify(sizes)}; features whole after: ${(['INR', 'USD', 'JPY'] as const).map((c) => `${c} ${size(featuresOf(c))}`).join(', ')} bytes`)
    expect(Object.keys(partsFor('USD'))).toHaveLength(PARTS.length)
    for (const c of ['INR', 'USD', 'JPY'] as const) { expect(sizes[c]!.after, c).toBeLessThan(sizes[c]!.before / 4); expect(size(featuresOf(c)), c).toBeLessThan(2500) }
  })
})

describe('the documents', () => {
  it('docs/PARTS.md is what the table says (generated by scripts/parts.ts)', async () => {
    expect(readFileSync(join(APP, 'docs', 'PARTS.md'), 'utf8')).toBe(await partsDocument())
  })
  it('docs/PERMISSIONS.md shows each route\'s part', () => {
    const doc = readFileSync(join(APP, 'docs', 'PERMISSIONS.md'), 'utf8')
    expect(doc).toContain('| Method | Path | Session | Least role | Part | Further checks | Writes |')
    for (const r of routeTable()) expect(doc, `${r.method} ${r.path}`).toContain(`| ${r.method} | \`${r.path}\` | ${r.session ? 'yes' : 'no'} | ${r.public ? 'none: public' : r.least === 'person' ? 'the person (any workspace)' : r.least} | \`${r.part}\` |`)
  })
})

describe('what is answered before the route table, and so has no part', () => {
  it('only the three probes, the live event stream and the browser\'s policy reports: none of them is a route, and none is under an area the gate closes', () => {
    const src = readFileSync(join(APP, 'server', 'api.ts'), 'utf8')
    const from = src.indexOf('export function startApi('), to = src.indexOf('const rt = routes.find(', from)
    expect(from).toBeGreaterThan(0); expect(to).toBeGreaterThan(from)
    const before = src.slice(from, to)
    // every address the dispatcher compares the request with, by name, before it looks a route up
    const named = [...new Set([...before.matchAll(/url\.pathname === '([^']+)'/g)].map((m) => m[1]!))].sort()
    expect(named).toEqual(['/api/events', '/api/health', '/api/live', '/api/ready'])
    expect(before.match(/url\.pathname === REPORTING && method === 'POST'/g)).toHaveLength(1)
    for (const path of named) {
      expect(routeTable().some((r) => r.path === path), path).toBe(false)
      expect(partOfRoute('GET', path, 'viewer'), path).toBeNull() // no part takes them: were one registered as a route it would be refused until the table named it
    }
    // after the look-up, the one way on is through the gate
    const after = src.slice(to, src.indexOf('const call = (): unknown =>', to))
    expect(after.match(/gate\(rt\.part, session !== null, /g)).toHaveLength(1)
  })
})

describe('nothing keeps a second list', () => {
  it('no source file but the table names the old lists, their pattern or the guardian\'s paths', () => {
    const files = (dir: string): string[] => readdirSync(join(APP, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' ? [] : files(join(dir, e.name))) : /\.(ts|tsx)$/.test(e.name) && !/\.test\./.test(e.name) ? [join(dir, e.name)] : []))
    // comments are not code: a sentence elsewhere that still says "RUPEE_ONLY in api.ts" keeps no list
    const code = (f: string): string => readFileSync(join(APP, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    const found = ['server', 'shared', 'src', 'scripts'].flatMap(files).filter((f) => f !== 'server/parts-table.ts' && /\b(RUPEE_ONLY_AREAS|RUPEE_ONLY_READ_AREAS|rupeeOnlyPattern|RUPEE_ONLY_READS|GUARDIAN_ANSWERS)\b|\bRUPEE_ONLY\b(?!_)/.test(code(f)))
    expect(found).toEqual([])
  })
})
