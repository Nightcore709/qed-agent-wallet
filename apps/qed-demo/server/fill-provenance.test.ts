/**
 * B-1 (R15): on a public installation a holding bought at a price from a provider the installation may not display shows no cost basis, no "bought at"
 * price, no change and no yearly rate, and nothing is computed from them (never a zero); on the owner's own local review nothing is hidden; a fill priced
 * by an allowed source (synthetic) is shown as before.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { holdingPricedByDenied, PRICED_BY_DENIED } from './fill-provenance.ts'
import { withStories } from './performance.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import { ownerOrder } from './us-test-helpers.ts'
import { holdings } from './valuation.ts'
import { homeView } from './views.ts'

afterEach(() => { delete process.env.QED_PUBLIC_ORIGIN })
async function boughtBtc(): Promise<Kit> {
  const k = makeKit(); k.btc(6_600_000)
  k.book('coindcx:BTCINR', [['6599000', '0.5'], ['6598000', '0.5']], [['6601000', '0.5'], ['6602000', '0.5']])
  ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: 'b1', params: { instrumentId: 'coindcx:BTCINR', side: 'buy', type: 'market', purpose: 'manual', amount: '500000', maxSlippageBps: 100 } as never })
  await settle(k, 6)
  return k
}
describe('a holding priced by a source this installation may not display', () => {
  it('local review: cost, bought-at and story are shown as before', async () => {
    const k = await boughtBtc()
    expect(holdingPricedByDenied(k.db, k.userId, 'coindcx:BTCINR')).toBe(false)
    const h = holdings(k.db, k.market, k.userId, k.clock.now()).find((x) => x.instrumentId === 'coindcx:BTCINR')!
    expect(h.costHidden).toBeUndefined(); expect(h.cost).toBeGreaterThan(0)
    expect(withStories(k.db, k.userId, [h], k.clock.now())[0]!.story!.boughtAt).not.toBeNull()
  })
  it('public: the cost, the bought-at price and the story are not shown, with the reason; the quantity stays', async () => {
    const k = await boughtBtc()
    process.env.QED_PUBLIC_ORIGIN = 'https://qed.example.test'
    expect(holdingPricedByDenied(k.db, k.userId, 'coindcx:BTCINR')).toBe(true) // the fill's book is the test book's provider: not one this installation may use
    const h = holdings(k.db, k.market, k.userId, k.clock.now()).find((x) => x.instrumentId === 'coindcx:BTCINR')!
    expect(h.costHidden).toBe(PRICED_BY_DENIED); expect(Number(h.qtyAtomsText)).toBeGreaterThan(0)
    const s = withStories(k.db, k.userId, [h], k.clock.now())[0]!.story as { hidden?: string; purchases: unknown[]; boughtAt: unknown; why: unknown }
    expect(s).toMatchObject({ hidden: PRICED_BY_DENIED, purchases: [], boughtAt: null, why: null })
  })
  it('public: a fill priced by an allowed (synthetic) source is shown as before', async () => {
    const k = await boughtBtc()
    k.db.run(`UPDATE snapshots SET body_json = json_set(body_json, '$.provider', 'synthetic')`)
    process.env.QED_PUBLIC_ORIGIN = 'https://qed.example.test'
    expect(holdingPricedByDenied(k.db, k.userId, 'coindcx:BTCINR')).toBe(false)
  })

  it('public: the cost is not in the response body at all (not sent), for Home', async () => {
    const k = await boughtBtc()
    const costBefore = holdings(k.db, k.market, k.userId, k.clock.now()).find((x) => x.instrumentId === 'coindcx:BTCINR')!.cost
    process.env.QED_PUBLIC_ORIGIN = 'https://qed.example.test'
    const body = JSON.stringify(homeView(k.db, k.market, k.userId, k.clock.now()))
    const h = (JSON.parse(body) as { overview: { holdings: Record<string, unknown>[] } }).overview.holdings.find((x) => x.instrumentId === 'coindcx:BTCINR')!
    expect(h.costHidden).toBe(PRICED_BY_DENIED)
    expect(h).not.toHaveProperty('cost'); expect(h).not.toHaveProperty('nativeCost')
    expect(body).not.toContain(`"cost":${costBefore}`); expect(JSON.stringify(h.story)).not.toMatch(/boughtAt":\{/)
  })
})
