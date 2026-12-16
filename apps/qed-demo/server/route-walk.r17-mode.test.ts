/**
 * R17 MODE lane, R5-2 and R5-1: NO ROUTE CAN BE ADDED UNSEEN. Every changing route (any method but GET) of the API is exactly one of (a) behind a door, (b) on the named
 * list "moves no money and makes no rail, venue or partner act", with a reason, or (c) a sign-in, session, passkey, profile or settings route. An unclassified one is
 * refused at the dispatcher in sandbox and live (default deny). Every changing route under the wallet prefixes is closed by default.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openDb } from './core.ts'
import { routeRefusal } from './door.ts'
import { routeTable } from './api.ts'
import { ACCOUNT_PREFIXES, bindStoreMode, classifyRoute, CLOSED_PREFIXES, NO_MONEY_ROUTES } from './mode.ts'

const changing = routeTable().filter((r) => r.method !== 'GET')

describe('every changing route is classified exactly once', () => {
  it('walks the route table and fails on any changing route that is classified nowhere', () => {
    const unclassified = changing.filter((r) => classifyRoute(r.method, r.path.replace(/:[a-zA-Z]+/g, 'x')) === null).map((r) => `${r.method} ${r.path}`)
    expect(unclassified).toEqual([])
  })
  it('a route is never in two classes', () => {
    const twice = changing.filter((r) => classifyRoute(r.method, r.path.replace(/:[a-zA-Z]+/g, 'x'), true).length > 1).map((r) => `${r.method} ${r.path}`)
    expect(twice).toEqual([])
  })
  it('the three lists exist, and each exception to a closed prefix and each no-money route says why', () => {
    expect(CLOSED_PREFIXES.length).toBeGreaterThan(5)
    expect(NO_MONEY_ROUTES.length).toBeGreaterThan(10)
    for (const r of NO_MONEY_ROUTES) expect(r.why.length, `${r.method} ${r.path}`).toBeGreaterThan(15)
    expect(ACCOUNT_PREFIXES.length).toBeGreaterThan(3)
  })
  it('the wallet prefixes are closed by default: every changing route under them is a door', () => {
    for (const r of changing.filter((x) => ['/api/vault', '/api/earn/chain', '/api/bounties', '/api/clearing', '/api/revocations', '/api/chain-books'].some((p) => x.path.startsWith(p)))) {
      expect(classifyRoute(r.method, r.path.replace(/:[a-zA-Z]+/g, 'x'))?.kind, `${r.method} ${r.path}`).toBe('door')
    }
  })
  it('no changing route that needs no session is a door or unclassified (so the refusal applies with or without one, and today skips nothing)', () => {
    const open = changing.filter((r) => !r.session)
    expect(open.length).toBeGreaterThan(10)
    for (const r of open) { const c = classifyRoute(r.method, r.path.replace(/:[a-zA-Z]+/g, 'x')); expect(c?.kind, `${r.method} ${r.path}`).toMatch(/^(no-money|account)$/) }
  })
})

describe('the refusal holds whether or not there is a session', () => {
  it('a made-up changing route with no session in a sandbox store is refused by the rule (default deny); the dispatcher itself answers 404 first for an address that does not exist, so the rule is tested through routeRefusal, the function the dispatcher calls', () => {
    const sandbox = openDb(':memory:'); bindStoreMode(sandbox, 'sandbox'); const paper = openDb(':memory:'); bindStoreMode(paper, 'paper')
    expect(routeRefusal(sandbox, 'POST', '/api/a-future-webhook')).toMatchObject({ code: 'no_partner_backing', door: 'unclassified' })
    expect(routeRefusal(paper, 'POST', '/api/a-future-webhook')).toBeNull()
    expect(routeRefusal(sandbox, 'POST', '/api/auth/login')).toBeNull()
  })
  it('api.ts applies it to every changing request, not only to those with a session', () => {
    // R17 ACCESS round 2 (M5): the door is asked THROUGH the parts table's gate (server/parts-effect.ts modeOutside), which asks the money mode for
    // any mode that is not paper, signed in or not, and before the body is read: the same two facts this test held of the dispatcher, held of the call.
    const text = readFileSync(join(import.meta.dirname, 'api.ts'), 'utf8')
    expect(text).toMatch(/const closed = gate\(rt\.part, session !== null, [^\n]*storeMode\(db\), modeOutside\(db, method, url\.pathname\)\)/)
    expect(text).not.toMatch(/if \(session[^\n]*\) \{? ?const closed = gate\(/)
    expect(text).not.toMatch(/routeRefusal\(/)
    const effect = readFileSync(join(import.meta.dirname, 'parts-effect.ts'), 'utf8')
    expect(effect).toMatch(/if \(method === 'GET'\) return \{ open: true \}\n\s+const closed = routeRefusal\(db, method, path\)/)
  })
})
