/**
 * R15 FIN-A review of the currency lane's D-254 guard (server/home-currency.ts): nested households. Same-model-family reviewer, not an
 * external audit. All inputs are SYNTHETIC.
 *
 * GET /api/cnhk runs the China and Hong Kong desk's tick for EVERY household inside the requesting household's withHome (api.ts:850),
 * and 'cnhk' is not a rupee-only area, so a household whose home is the US dollar may call it. A rupee household's order then gets its
 * sentences written in the caller's currency, with no fault raised (a context IS set). This test runs the desk's tick inside a dollar
 * household's scope, as that request does, and reads what a rupee household's resting order was told.
 */
import { describe, expect, it } from 'vitest'
import { CnhkDesk, type OrderTermsIn } from './cn-hk-desk.ts'
import { CNHK_PROVIDER, type CnhkQuote, type PriceFeed } from './cn-hk-prices.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { inHomeCurrency } from './home-currency.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { makeKit } from './testkit.ts'
import { LISTINGS } from '../shared/cnhk/identity.ts'
import { parsePx } from '../shared/cnhk/market-rules.ts'
import { ZONE } from '../shared/cnhk/calendar.ts'
import { zonedInstant } from '../shared/zone.ts'

const L = (code: string) => LISTINGS.find((l) => l.code === code)!
class Feed implements PriceFeed {
  private readonly qs = new Map<string, CnhkQuote>()
  private readonly now: () => number
  constructor(now: () => number) { this.now = now }
  set(code: string, bid: string, ask: string): void { const l = L(code); this.qs.set(l.id, { listingId: l.id, bid: parsePx(bid)!, ask: parsePx(ask)!, last: parsePx(ask)!, prevClose: parsePx(ask)!, bidSize: 100_000n, askSize: 100_000n, provider: CNHK_PROVIDER, sourceTs: this.now(), recvTs: this.now() }) }
  held(): boolean { return false }
  quote(id: string, now: number): CnhkQuote | null { const q = this.qs.get(id); return q ? { ...q, recvTs: now, sourceTs: now } : null }
}

describe('nested households: the China and Hong Kong desk ticked inside another household\'s scope', () => {
  it('FINDING R15-FA-28 (Medium): a rupee household\'s order is told about its floor in rupees, even when the tick runs inside a dollar household\'s request (FAILS today: "USD 490,354.10, below your floor of USD 790,000.00" for rupee figures)', async () => {
    const k = makeKit({ start: zonedInstant('2026-11-30', '10:00', ZONE), profile: { spending: 0, line: 30_000_000 } })
    const feed = new Feed(() => k.clock.now()); const desk = new CnhkDesk(k.db, k.clock, k.market, feed)
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'HKD', amount: '20000.00', fixed: 'buy' }); approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now()); convertApproved(k.ctx, k.userId, q.approvalId)
    feed.set('2800', '25.02', '25.04')
    const t: OrderTermsIn = { route: 'hk-direct', listingId: L('2800').id, side: 'buy', type: 'limit', qty: '500', limitPrice: '25.00' }
    const s = desk.prepare(k.userId, t)
    if (s.refusal) throw new Error(`${s.refusal.code}: ${s.refusal.text}`)
    approveWithPasskey(k.db, k.userId, s.approval!.id, k.clock.now())
    const o = desk.place(k.userId, s.approval!.id)
    // the owner raises the floor so that the resting order no longer fits; then the price reaches the limit
    k.db.run(`UPDATE users SET profile_json = json_set(profile_json, '$.line', 79_000_000) WHERE id = ?`, k.userId)
    feed.set('2800', '24.98', '25.00')
    k.clock.advance(5000)
    await inHomeCurrency('USD', () => desk.tick()) // what GET /api/cnhk does for a dollar household
    const note = JSON.stringify(k.db.get('SELECT * FROM pv_orders WHERE client_ref = ?', o.clientRef))
    expect(note).toMatch(/floor/)
    expect(note, note.slice(0, 600)).not.toMatch(/US\$|USD [0-9]|\$[0-9]/)
  }, 60_000)
})
