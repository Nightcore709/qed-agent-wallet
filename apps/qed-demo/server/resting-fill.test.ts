/**
 * A resting order fills only on a price whose state is usable for filling at that moment (R15-FA-14, the audit asked for): the US desk reads the
 * price state the kernel reads, at every pass. Held, stale, unavailable and delayed prices never fill; the order stays resting with the reason.
 * The Indian desks rest limit orders since R15 and read their own freshness rule (server/in-resting.test.ts).
 */
import { describe, expect, it } from 'vitest'
import { type Kit, makeKit } from './testkit.ts'
import { saveProfile } from './household.ts'

const SPY = 'xus:SPY'
const WED_11_NY = Date.parse('2026-11-18T16:00:00Z')
const put = (k: Kit, price: string, provider = 'synthetic-markets'): void => { for (const t of ['bid', 'ask'] as const) k.market.update({ instrumentId: SPY, type: t, price, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider }) }
function rest(k: Kit, ref: string) {
  return k.venues.usExchange!.submit({ clientRef: ref, userId: k.userId, instrumentId: SPY, side: 'buy', type: 'limit', limitPrice: '480.00', amount: 100_000n })
}

describe('a resting limit order and the price state at the fill', () => {
  it('stays resting, with the reason, while the feed is Unavailable (a key set, the feed failing) even when the price is at the limit', async () => {
    const k = makeKit({ start: WED_11_NY }); saveProfile(k.db, k.userId, {})
    put(k, '500.00'); const o = rest(k, 'u1'); expect(o.state).toBe('new')
    // the observed feed starts, then fails: the price is Finnhub's, at the limit, and the feed is degraded
    k.market.status('finnhub', 'degraded', { error: 'the provider failed' })
    put(k, '470.00', 'finnhub'); k.market.flush()
    await k.venues.usExchange!.tick()
    const after = k.venues.usExchange!.get('u1')!
    expect(after.state).toBe('new'); expect(String(after.meta.lastNote)).toMatch(/not usable for a fill now \(Unavailable\)/)
  })
  it('stays resting while the quote is older than the freshness rule, and fills once a fresh price is at the limit', async () => {
    const k = makeKit({ start: WED_11_NY })
    put(k, '500.00'); rest(k, 'u2')
    k.clock.advance(60_000) // no new price
    await k.venues.usExchange!.tick()
    expect(k.venues.usExchange!.get('u2')!.state).toBe('new')
    put(k, '479.00'); await k.venues.usExchange!.tick()
    expect(k.venues.usExchange!.get('u2')!.state).toBe('filled')
  })
  it('the Indian exchange rests a limit order too (R15), and it too never fills on a stale price', async () => {
    const k = makeKit(); k.quote('xchg:NIFTYBEES', 'bid', '99.95'); k.quote('xchg:NIFTYBEES', 'ask', '100.05')
    const o = k.venues.exchange!.submit({ clientRef: 'i1', userId: k.userId, instrumentId: 'xchg:NIFTYBEES', side: 'buy', type: 'limit', limitPrice: '110.00', amount: 100_000n })
    expect(o.state).toBe('new')
    k.clock.advance(60_000) // no new price: the ask is at the limit, but it is old
    await k.venues.exchange!.tick()
    expect(k.venues.exchange!.get('i1')!.state).toBe('new'); expect(String(k.venues.exchange!.get('i1')!.meta.lastNote)).toMatch(/fresh price/)
  })

  it('a market order that meets an unusable price is refused after the desk\'s own limit, with a plain reason, and nothing fills late', async () => {
    const k = makeKit({ start: WED_11_NY })
    put(k, '500.00')
    const o = k.venues.usExchange!.submit({ clientRef: 'm1', userId: k.userId, instrumentId: SPY, side: 'buy', type: 'market', amount: 100_000n })
    expect(o.state).toBe('new') // submitted; not yet worked
    k.market.status('finnhub', 'degraded', { error: 'the provider failed' })
    put(k, '500.00', 'finnhub'); k.market.flush()
    await k.venues.usExchange!.tick()
    expect(k.venues.usExchange!.get('m1')!.state).toBe('new') // waits, with its note, for a short while
    k.clock.advance(120_000); put(k, '500.00', 'finnhub'); k.market.flush()
    await k.venues.usExchange!.tick()
    const end = k.venues.usExchange!.get('m1')!
    expect(end.state).toBe('rejected'); expect(String(end.rejectReason)).toMatch(/not usable for a fill|not filled/i)
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM pv_fills')!.n).toBe(0)
  })
})
