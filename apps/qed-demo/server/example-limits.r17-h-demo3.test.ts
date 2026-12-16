/**
 * R17 H-DEMO3 (DELTA-H H-11; H-PUBFIX's reading of example-account.ts and auth.ts rateLimit): the bound on examples is fair.
 *  - An IPv6 visitor is one address per /64 (one host is usually given a whole /64), an IPv4-mapped one is its IPv4 address.
 *  - At most EXAMPLE_LIVE_PER_ADDRESS examples are open at once from one address, whatever the hour (three an hour against a two-hour
 *    life let one address hold six).
 *  - A refused or failed request costs nothing: the address is charged in the opening's own transaction.
 */
import { describe, expect, it } from 'vitest'
import { type Db, FakeClock } from './core.ts'
import { Engine } from './engine.ts'
import { EXAMPLE_LIVE_MAX, EXAMPLE_LIVE_PER_ADDRESS, EXAMPLE_MS, endExampleNow, exampleAddressKey, startExample } from './example-account.ts'

const T0 = Date.parse('2026-12-14T15:00:00Z')
const open = (db: Db, ip: string, now: number) => startExample(db, 'paper', { ip, ua: 'test' }, now)
// a store as the engine opens it (schema and registry), in memory
const store = (): { db: Db; close: () => void } => { const e = new Engine({ dbPath: ':memory:', moneyMode: 'paper' }, { clock: new FakeClock(T0), live: false }); return { db: e.db, close: () => e.db.close() } }
const refusal = (f: () => unknown): { status?: number; code?: string; message?: string } => {
  try { f(); return {} } catch (e) { const x = e as { status?: number; code?: string; message?: string }; return { status: x.status, code: x.code, message: x.message } }
}

describe('the fair bound on examples', () => {
  it('counts an IPv6 visitor by its /64 and an IPv4-mapped one as its IPv4 address', () => {
    expect(exampleAddressKey('2001:db8:1:2::a')).toBe(exampleAddressKey('2001:0db8:0001:0002:ffff:0:0:1'))
    expect(exampleAddressKey('2001:db8:1:2::a')).not.toBe(exampleAddressKey('2001:db8:1:3::a'))
    expect(exampleAddressKey('::ffff:203.0.113.5')).toBe('203.0.113.5')
    expect(exampleAddressKey('203.0.113.5')).toBe('203.0.113.5')
    const { db, close } = store()
    try {
      for (const ip of ['2001:db8:1:2::a', '2001:db8:1:2::b', '2001:db8:1:2::c']) open(db, ip, T0)
      expect(refusal(() => open(db, '2001:db8:1:2:ffff::1', T0 + 1000))).toMatchObject({ status: 429, code: 'too_many' })
      expect(open(db, '2001:db8:1:3::1', T0 + 1000).fresh).toBe(true)
    } finally { close() }
  })

  it('holds at most three open at once from one address, whatever the hour; one more opens when one has ended', () => {
    expect(EXAMPLE_LIVE_PER_ADDRESS).toBe(3)
    const { db, close } = store()
    try {
      const first = [0, 1, 2].map(() => open(db, '203.0.113.20', T0))
      // an hour and a minute on, the hour's count is new, but three are still open from this address
      const r = refusal(() => open(db, '203.0.113.20', T0 + 61 * 60_000))
      expect(r).toMatchObject({ status: 429, code: 'too_many' })
      expect(r.message).toBe('Three examples are open from this address now. End one to open another, or create your own account.')
      endExampleNow(db, first[0]!.personId, T0 + 62 * 60_000)
      expect(open(db, '203.0.113.20', T0 + 63 * 60_000).fresh).toBe(true)
      expect(open(db, '203.0.113.20', T0 + EXAMPLE_MS + 60_000).fresh).toBe(true)
    } finally { close() }
  })

  it('charges nothing for a refused request: an address turned away while the installation is full may still open three that hour', () => {
    const { db, close } = store()
    try {
      const others = Array.from({ length: EXAMPLE_LIVE_MAX }, (_, i) => open(db, `198.51.100.${i + 1}`, T0))
      // R17 H-DEMO4: turned away a minute before the installation's hour (EXAMPLE_PER_HOUR, ended ones counted) starts again, so
      // a charge for the refusal would still be counted when the address opens three just after it
      expect(refusal(() => open(db, '203.0.113.30', T0 + 59 * 60_000))).toMatchObject({ status: 429, code: 'too_many', message: expect.stringMatching(/^Many people/) })
      for (const o of others.slice(0, 3)) endExampleNow(db, o.personId, T0 + 60 * 60_000 + 1000)
      for (let i = 0; i < 3; i++) expect(open(db, '203.0.113.30', T0 + 61 * 60_000 + i).fresh).toBe(true)
    } finally { close() }
  })
})
