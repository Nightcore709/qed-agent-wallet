/** The China and Hong Kong views the interface reads: the route and the synthetic label on every price, the dated list, the rules with their statuses, and the refusals as data. */
import { describe, expect, it } from 'vitest'
import { cnhkCancel, cnhkDesk, cnhkPlace, cnhkSheet, cnhkView, deskFeed } from './cn-hk-api.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { makeKit } from './testkit.ts'
import { CnhkDesk } from './cn-hk-desk.ts'
import { gateFeed } from './cn-hk-api.ts'
import { SyntheticFeed } from './cn-hk-prices.ts'
import { boundaryContextFrom, providerMay } from './deployment.ts'
import { PRICE_USES } from '../shared/price-rights.ts'
import { ZONE } from '../shared/cnhk/calendar.ts'
import { zonedInstant } from '../shared/zone.ts'

type View = { listings: { code: string; connect: { status: string; listDate: string } | null; quote: { envelope: { provider: string; synthetic: boolean; licence: string; freshness: { label: string } } } | null; routes: { route: string; buy: { ok: boolean; text?: string; code?: string } }[]; id: string; securityId: string; board: string; currency: string }[]; rules: { status: string }[]; notModelled: string[]; sessions: { route: string; open: boolean }[]; cash: { currency: string; settled: string }[]; provider: { licence: string }; orders: unknown[] }

describe('the view', () => {
  const k = makeKit({ start: zonedInstant('2026-11-30', '10:00', ZONE), profile: { line: 3_000_000 } })
  it('names the route, the listing, the board, the currency and the list date; labels every price synthetic; refuses the domestic route in words', () => {
    const v = cnhkView(k.ctx, k.userId) as unknown as View
    expect(v.listings).toHaveLength(16)
    const moutai = v.listings.find((l) => l.code === '600519')!
    expect(moutai).toMatchObject({ board: 'sse-main', currency: 'CNY', connect: { status: 'buy-and-sell', listDate: '2026-11-27' } })
    expect(moutai.quote!.envelope).toMatchObject({ provider: 'synthetic-cnhk', synthetic: true })
    expect(moutai.quote!.envelope.licence).toMatch(/^none; synthetic/)
    expect(moutai.routes.map((r) => r.route)).toEqual(['northbound-shanghai', 'cn-domestic'])
    expect(moutai.routes[1]!.buy).toMatchObject({ ok: false, code: 'route-not-allowed' })
    expect(moutai.routes[1]!.buy.text).toMatch(/resident in mainland China/)
    expect(v.listings.find((l) => l.code === '688981')!.routes[0]!.buy).toMatchObject({ ok: false, code: 'institutional-professional-only' })
    const sk = v.listings.filter((l) => l.securityId === 'sec:hk:16')
    expect(sk.map((l) => [l.code, l.currency])).toEqual([['16', 'HKD'], ['80016', 'CNH']])
    expect(new Set(v.listings.map((l) => l.id)).size).toBe(16)
    expect(v.rules.some((r) => r.status === 'Conflict') && v.rules.some((r) => r.status === 'Hypothesis') && v.rules.some((r) => r.status === 'Verified')).toBe(true)
    expect(v.notModelled.length).toBeGreaterThan(8)
    expect(v.sessions.map((s) => [s.route, s.open])).toEqual([['northbound-shanghai', true], ['northbound-shenzhen', true], ['hk-direct', true]])
    expect(v.cash.map((c) => c.currency)).toEqual(['CNH', 'HKD'])
  })
  it('sheet, approval, place, cancel and the record, through the same functions the routes call', async () => {
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'CNH', amount: '10000.00', fixed: 'buy' })
    approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now()); convertApproved(k.ctx, k.userId, q.approvalId)
    const feedQuote = deskFeed().quote('lst:XSHG:601318', k.clock.now())!
    const limit = `${(Number(feedQuote.bid) / 10_000 - 5).toFixed(2)}`
    const s = cnhkSheet(k.ctx, k.userId, { route: 'northbound-shanghai', listingId: 'lst:XSHG:601318', side: 'buy', type: 'limit', qty: '100', limitPrice: limit }) as { refusal: unknown; approval: { approvalId: string; docHash: string } | null; lines: { label: string }[]; summary: string }
    expect(s.refusal).toBeNull()
    expect(s.summary).toMatch(/Northbound, Shanghai Connect/)
    expect(s.lines.map((l) => l.label)).toEqual(expect.arrayContaining(['Route', 'Listing', 'Settles in', 'Limit price', 'Time in force', 'Price status', 'Settlement']))
    approveWithPasskey(k.db, k.userId, s.approval!.approvalId, k.clock.now())
    const placed = cnhkPlace(k.ctx, k.userId, s.approval!.approvalId) as { order: { clientRef: string; state: string; routeLabel: string; synthetic: boolean } }
    expect(placed.order).toMatchObject({ state: 'new', routeLabel: 'Northbound, Shanghai Connect', synthetic: true })
    await cnhkDesk(k.ctx).tick()
    const c = cnhkCancel(k.ctx, k.userId, placed.order.clientRef) as { order: { state: string } }
    expect(c.order.state).toBe('cancelled')
    expect((cnhkView(k.ctx, k.userId) as unknown as View).orders).toHaveLength(1)
  })
  it('an order naming CNH as its currency, with no route, is not an order: a balance gives no access', () => {
    const s = cnhkSheet(k.ctx, k.userId, { route: '', listingId: 'lst:XSHG:601318', side: 'buy', qty: '100' }) as { refusal: { code: string }; approval: unknown }
    expect(s.refusal.code).toBe('invalid')
    expect(s.approval).toBeNull()
  })
})

describe('data rights by deployment, at the one place prices enter', () => {
  it('a public deployment may use the synthetic provider for every use; a denied provider\'s quote never reaches the desk', () => {
    const pub = boundaryContextFrom({ QED_PUBLIC_ORIGIN: 'https://example.invalid' })
    for (const u of PRICE_USES) expect(providerMay(pub, 'synthetic-cnhk', u).allowed, u).toBe(true)
    const k = makeKit({ start: zonedInstant('2026-11-30', '10:00', ZONE), profile: { line: 3_000_000 } })
    const inner = new SyntheticFeed({ frozen: true })
    const open = new CnhkDesk(k.db, k.clock, k.market, gateFeed(inner, () => true))
    const shut = new CnhkDesk(k.db, k.clock, k.market, gateFeed(inner, (_p, u) => u !== 'storage'))
    const terms = { route: 'northbound-shanghai', listingId: 'lst:XSHG:601318', side: 'buy', type: 'limit', qty: '100', limitPrice: '50.01' }
    expect(shut.prepare(k.userId, terms, false).refusal?.code).toBe('no-price') // nothing is shown, sized or filled on a price this deployment may not store
    expect(open.prepare(k.userId, terms, false).refusal?.code).not.toBe('no-price')
  })
  it('the view carries the most that can be bought now, by money, quota and cap', () => {
    const k = makeKit({ start: zonedInstant('2026-11-30', '10:00', ZONE), profile: { line: 3_000_000 } })
    const v = cnhkView(k.ctx, k.userId) as unknown as { listings: { code: string; maxBuy: { qty: string; limitedBy: string } | null }[] }
    expect(v.listings.find((l) => l.code === '601318')!.maxBuy).toEqual({ qty: '0', limitedBy: 'money' }) // no CNH held: nothing can go in
    expect(v.listings.find((l) => l.code === '000010')!.maxBuy).toBeNull() // sell only: no buy
  })
})

describe('GET /api/capacity for China and Hong Kong instruments (the engine\'s maxOrder hands them to the desk)', () => {
  it('gives a true figure in whole lots, with a plain sentence for the rule that binds, and a sale that respects T+1', async () => {
    const { maxOrder } = await import('./capacity.ts')
    const { cnhkDesk: deskOf } = await import('./cn-hk-api.ts')
    const k = makeKit({ start: zonedInstant('2026-11-30', '10:00', ZONE), profile: { line: 3_000_000 } })
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'CNH', amount: '10000.00', fixed: 'buy' })
    approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now()); convertApproved(k.ctx, k.userId, q.approvalId)
    const prices = new SyntheticFeed({ frozen: true })
    deskFeed() // the shared synthetic feed is in use by the API; capacity reads it through the desk
    const lastQuote = prices.quote('lst:XSHG:601318', k.clock.now())!
    expect(lastQuote.ask).toBe(500_100n)
    const cap = await maxOrder(k.ctx, k.userId, 'xcn:601318', 'buy', k.clock.now()) as unknown as { qty: string; max: string; text: string; binding: { check: string; detail: string } | null; currency: string }
    // by hand at the live synthetic price: what the check accepts is a whole number of 100s, and one lot more is refused for money
    expect(BigInt(cap.qty) % 100n).toBe(0n)
    expect(BigInt(cap.qty)).toBeGreaterThan(0n)
    expect(cap.currency).toBe('CNH')
    expect(cap.binding?.check).toBe('insufficient-buying-power')
    expect(cap.text).toMatch(/whole lots of 100/)
    expect(cap.text).toMatch(/settled balance/)
    const desk = deskOf(k.ctx)
    const ask = deskFeed().quote('lst:XSHG:601318', k.clock.now())!.ask
    const t = (lots: bigint) => desk.blockerAt(k.userId, { route: 'northbound-shanghai', listingId: 'lst:XSHG:601318', side: 'buy', type: 'limit', qty: String(lots * 100n), limitPrice: (Number(ask) / 10_000).toFixed(4), currency: 'CNH', tif: 'day' }, k.clock.now(), { stage: 'place' })
    const lots = BigInt(cap.qty) / 100n
    expect(t(lots)).toBeNull()
    expect(t(lots + 1n)?.code).toBe('insufficient-buying-power')
    const none = await maxOrder(k.ctx, k.userId, 'xcn:000010', 'buy', k.clock.now()) as unknown as { max: string; binding: { check: string } | null }
    expect(none.max).toBe('0')
    expect(none.binding?.check).toBe('sell-only')
    const sell = await maxOrder(k.ctx, k.userId, 'xcn:601318', 'sell', k.clock.now()) as unknown as { max: string }
    expect(sell.max).toBe('0')
  })
})
