/**
 * The crypto venue's order book (R15 boundary): an installation that may not show CoinDCX's data must not FETCH or show CoinDCX's book either. Found in a browser: a stack
 * that denied every provider still priced the order sheet on "CoinDCX's order book ... live price", because the venue's own book fetch did not ask the register.
 * In process, no network: the live fetch is a stand-in that records whether it was called.
 */
import { describe, expect, it } from 'vitest'
import { Market } from './market.ts'
import { bookFetcher, SyntheticProvider } from './synthetic.ts'
import { makeKit } from './testkit.ts'
import { instruments } from './registry.ts'

const BTC = 'coindcx:BTCINR'
function setup(denied: string[]) {
  const k = makeKit()
  const market = new Market(k.db, k.clock, { denied: new Set(denied) })
  new SyntheticProvider(market, denied.length ? { only: new Set(denied) } : undefined).tick(k.clock.now())
  const inst = instruments(k.db).find((i) => i.id === BTC)!
  let live = 0
  const fetchLive = async (m: Market, i: typeof inst) => { live++; const b = { instrumentId: i.id, bids: [{ price: '100', qty: '1' }], asks: [{ price: '101', qty: '1' }], sourceTs: 1, recvTs: 1, provider: 'coindcx' }; m.setBook(b); return b }
  return { market, inst, fetchLive, calls: () => live }
}

describe('the crypto venue book', () => {
  it('where CoinDCX may not be shown, is the generated book and the live fetch is never made', async () => {
    const s = setup(['coindcx'])
    const b = await bookFetcher(false, s.fetchLive)(s.market, s.inst)
    expect(b.provider).toBe('synthetic'); expect(s.calls()).toBe(0)
  })
  it('where CoinDCX may be shown, is the live book', async () => {
    const s = setup([])
    const b = await bookFetcher(false, s.fetchLive)(s.market, s.inst)
    expect(b.provider).toBe('coindcx'); expect(s.calls()).toBe(1)
  })
  it('in presentation mode is always the generated book', async () => {
    const s = setup([])
    new SyntheticProvider(s.market).tick(Date.now())
    const b = await bookFetcher(true, s.fetchLive)(s.market, s.inst)
    expect(b.provider).toBe('synthetic'); expect(s.calls()).toBe(0)
  })
})
