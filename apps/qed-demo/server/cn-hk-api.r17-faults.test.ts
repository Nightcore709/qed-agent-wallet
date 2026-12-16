/**
 * R17 faults lane, DF-9: what the China and Hong Kong page says of a holding in the household's OWN currency (an HKD
 * household holding an HKD listing). It must not say there is no rate "from HKD into HKD", and it must not claim the value
 * is in the net position unless valuation.ts counts it there.
 */
import { describe, expect, it } from 'vitest'
import { CnhkDesk, type OrderTermsIn } from './cn-hk-desk.ts'
import { cnhkView } from './cn-hk-api.ts'
import { CNHK_PROVIDER, type CnhkQuote, type PriceFeed } from './cn-hk-prices.ts'
import { setHoldingsFeed } from './cn-hk-holdings.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { DEFAULT_OPENING, openHousehold } from './household.ts'
import { makeKit } from './testkit.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { overview } from './valuation.ts'
import { ZONE } from '../shared/cnhk/calendar.ts'
import { LISTINGS } from '../shared/cnhk/identity.ts'
import { parsePx } from '../shared/cnhk/market-rules.ts'
import { zonedInstant } from '../shared/zone.ts'
import type { Ctx } from './types.ts'

const L = (c: string) => LISTINGS.find((l) => l.code === c)!
class Feed implements PriceFeed {
  held(): boolean { return false }
  quote(id: string, now: number): CnhkQuote | null {
    const px: Record<string, [string, string, string]> = { 'lst:XHKG:2800': ['24.98', '25.02', '25.00'] }
    const x = px[id]; return x ? { listingId: id, bid: parsePx(x[0])!, ask: parsePx(x[1])!, last: parsePx(x[1])!, prevClose: parsePx(x[2])!, bidSize: 1_000_000n, askSize: 1_000_000n, provider: CNHK_PROVIDER, sourceTs: now, recvTs: now } : null
  }
}
const T: OrderTermsIn = { route: 'hk-direct', listingId: L('2800').id, side: 'buy', type: 'limit', qty: '500', limitPrice: '25.02' }

async function hkdHousehold() {
  const k = makeKit({ start: zonedInstant('2026-11-30', '10:00', ZONE), profile: { line: 3_000_000 } })
  const feed = new Feed(); setHoldingsFeed(feed); const desk = new CnhkDesk(k.db, k.clock, k.market, feed)
  k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'u_hkd', 'u_hkd', 'u_hkd', 'x', k.clock.now())
  openHousehold(k.db, 'u_hkd', { ...DEFAULT_OPENING, bank: 50_000_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, { homeCurrency: 'HKD', line: 0 }, k.clock.now())
  const view = () => cnhkView({ ...k.ctx, db: k.db } as Ctx, 'u_hkd') as unknown as { holdings: { currency: string; homeCurrency: string; nativeValue: string | null; homeValue: string | null; why: string | null }[] }
  const net = () => overview(k.db, k.market, 'u_hkd', k.clock.now()).netWorth
  const before = net()
  const s = desk.prepare('u_hkd', T); approveWithPasskey(k.db, 'u_hkd', s.approval!.id, k.clock.now()); desk.place('u_hkd', s.approval!.id); await desk.tick()
  return { k, view, before, after: net() }
}

describe('DF-9: a holding in the household\'s own currency', () => {
  // R17 EXCHANGE (ADR-5 A2's net-position bullet; the lead's finding 3 to the exchange lane, 10 Dec): closed. The trace pinned the omission
  // (the net position fell by the whole purchase, HKD 12,523.58); it now counts such a holding at its own worth
  it('the net position counts such a holding at its own worth: the purchase costs it only the spread at the bid and the fees', async () => {
    const { before, after } = await hkdHousehold()
    expect(before - after).toBe(3_358) // HKD 12,510.00 paid less 12,490.00 held (500 at the bid of 24.98), and 13.58 of fees
  })
  it('the page does not say there is no rate from HKD into HKD, and says nothing false about the net position', async () => {
    const { view } = await hkdHousehold()
    const h = view().holdings[0]!
    expect(h).toMatchObject({ currency: 'HKD', homeCurrency: 'HKD', nativeValue: '1249000' })
    expect(h.why ?? '').not.toMatch(/no reference rate from HKD into HKD/)
    // its worth in the net position is its own (no rate), and the page no longer says it is left out (R17 EXCHANGE, A2)
    expect(h.homeValue).toBe('1249000')
    expect(h.why).toBeNull()
  })
})
