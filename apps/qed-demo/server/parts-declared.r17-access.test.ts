/**
 * R17 ACCESS round 2, M1: every route DECLARES its part (server/route-parts.ts, one committed list of method, path and part id). The
 * table's derivation by area (`partOfRoute`) only CONFIRMS what is declared. A route that is not in the list, or whose declared part
 * the derivation does not confirm, belongs to no part and the dispatcher refuses it (parts-no-part test, over HTTP). The two rows no
 * route has (`money.change`, `wallet-proposals.read`) refuse whoever asks.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { routeTable } from './api.ts'
import { confirmedPart, gate, NO_PART, partById, partOfRoute, PARTS, partsTaking } from './parts-table.ts'
import { declaredPart, ROUTE_PARTS } from './route-parts.ts'

const APP = join(import.meta.dirname, '..')
const USD = { home: () => 'USD' as const, country: () => 'IN' }

describe('M1: every route declares its part', () => {
  const routes = routeTable()
  const key = (r: { method: string; path: string }): string => `${r.method} ${r.path}`
  it('the list holds exactly the routes there are: none missing, none left over from a route that was removed', () => {
    expect(routes.filter((r) => declaredPart(r.method, r.path) === null).map(key)).toEqual([])
    expect(Object.keys(ROUTE_PARTS).filter((k) => !routes.some((r) => key(r) === k))).toEqual([])
    expect(Object.keys(ROUTE_PARTS)).toHaveLength(routes.length)
  })
  it('the part the route table shows is the part declared, and the derivation by area agrees with it (the second check)', () => {
    for (const r of routes) {
      const declared = declaredPart(r.method, r.path)
      expect(r.part, key(r)).toBe(declared)
      expect(partOfRoute(r.method, r.path, r.least), key(r)).toBe(declared)
      expect(partById(declared!)?.by, key(r)).toBe('gate')
    }
  })
  it('every id in the list is a part of the table that a route may have', () => {
    for (const [k, id] of Object.entries(ROUTE_PARTS)) { expect(partById(id), k).toBeDefined(); expect(partById(id)!.noRoute, `${k} -> ${id}`).not.toBe(true) }
  })
  it('the list is in path order, one line to a route, so two lanes that add different routes edit different lines', () => {
    const lines = readFileSync(join(APP, 'server', 'route-parts.ts'), 'utf8').split('\n').filter((l) => /^ {2}'(GET|POST|PUT|PATCH|DELETE) \//.test(l))
    expect(lines).toHaveLength(routes.length)
    const paths = lines.map((l) => /^ {2}'\w+ (\S+)'/.exec(l)![1]!)
    expect(paths).toEqual([...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)))
  })
  it('a new route is not given a part by its area: the examples that no test caught', () => {
    // POST /api/abroad/send derives abroad.records (every country, no rule source) by area. Declared as abroad.pay, the derivation does not confirm it: no part.
    expect(partOfRoute('POST', '/api/abroad/send', 'operator')).toBe('abroad.records')
    expect(confirmedPart('POST', '/api/abroad/send', 'operator', 'abroad.pay')).toBeNull()
    expect(confirmedPart('POST', '/api/abroad/send', 'operator', null)).toBeNull() // nothing declared: nothing given
    // the two named rows have no route: the area does not give them one
    expect(partOfRoute('POST', '/api/money/convert', 'operator')).toBeNull()
    expect(confirmedPart('POST', '/api/money/convert', 'operator', 'money.change')).toBeNull()
    expect(partOfRoute('GET', '/api/wallet-proposals/x', 'viewer')).toBeNull()
    expect(confirmedPart('GET', '/api/wallet-proposals/x', 'viewer', 'wallet-proposals.read')).toBeNull()
    // a declared id the table does not hold
    expect(confirmedPart('POST', '/api/fx/quote', 'operator', 'fx.nothing')).toBeNull()
    // a true declaration is kept
    expect(confirmedPart('POST', '/api/fx/quote', 'operator', 'fx.exchange')).toBe('fx.exchange')
  })
  it('a route is declared to a part that closes (or opens) as it should: the rows whose cells differ by currency hold the routes that moved or spent money', () => {
    const declared = (id: string): string[] => Object.entries(ROUTE_PARTS).filter(([, p]) => p === id).map(([k]) => k)
    expect(declared('abroad.pay')).toEqual(['POST /api/abroad/pay', 'POST /api/abroad/prepare'])
    expect(declared('fx.exchange')).toEqual(['POST /api/fx/convert', 'GET /api/fx/exchange', 'POST /api/fx/quote']) // FIX-X: the desk's entry, read in the desk's own part
    expect(declared('money.change')).toEqual([])
    expect(declared('wallet-proposals.read')).toEqual([])
  })
})

describe('M1: the two rows with no route refuse whoever asks', () => {
  it('they are marked, no route takes them, and the gate answers no_part, signed in or not, in every currency', () => {
    expect(PARTS.filter((p) => p.noRoute).map((p) => p.id)).toEqual(['wallet-proposals.read', 'money.change'])
    for (const id of ['money.change', 'wallet-proposals.read']) {
      for (const session of [true, false]) expect(gate(id, session, USD), `${id} ${session}`).toEqual(NO_PART)
      expect(PARTS.filter((p) => p.id === id && partsTaking('GET', '/api/money', 'viewer').includes(p))).toEqual([])
    }
  })
})
