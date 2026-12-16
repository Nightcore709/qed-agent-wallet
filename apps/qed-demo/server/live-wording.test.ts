/**
 * LIVE-1 (R15): a generated price never reads as live. The basis of a figure comes from its price's own provider class (shared/price-rights.ts basisFor); the static
 * sentences that say where prices come from are built once, from the installation's own configuration (server/deployment.ts pricesStatement).
 */
import { describe, expect, it } from 'vitest'
import { pricesStatement } from './deployment.ts'
import { previewAction } from './owner.ts'
import { makeKit } from './testkit.ts'
import { basisFor } from '../shared/price-rights.ts'

describe('the basis of a price', () => {
  it('generated when any price behind a figure was generated here, else live', () => {
    expect(basisFor('synthetic')).toBe('generated'); expect(basisFor('synthetic-markets')).toBe('generated')
    expect(basisFor('coindcx')).toBe('live'); expect(basisFor('coindcx', 'synthetic')).toBe('generated')
    // an unknown, null or missing source is not a market's price: never "live"
    expect([basisFor('mystery-feed'), basisFor(null), basisFor(undefined), basisFor()]).toEqual(['unrecorded', 'unrecorded', 'unrecorded', 'unrecorded'])
    expect(basisFor('test')).toBe('live') // the harness's own provider stands for a market in tests
  })
  it('an order sheet over a generated book says "generated", over a real provider\'s book "live"', async () => {
    for (const [provider, want] of [['synthetic', 'generated'], ['coindcx', 'live']] as const) {
      const k = makeKit(); k.btc(6_600_000)
      k.book('coindcx:BTCINR', [['6599000', '0.5']], [['6601000', '0.5']])
      const b = k.market.book('coindcx:BTCINR')!; k.market.setBook({ ...b, provider })
      const p = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: 'coindcx:BTCINR', side: 'buy', type: 'market', amount: 1_000_000, maxSlippageBps: 100 })
      expect(p.lines.find((l) => l.label === 'Buyers offer / sellers ask')!.basis, provider).toBe(want)
    }
  })
})
describe('the sentences that say where this installation\'s prices come from', () => {
  it('presentation mode: generated; a public address that may not show a provider: mixed; the owner\'s review: real', () => {
    expect(pricesStatement(true, {})).toMatchObject({ kind: 'generated' }); expect(pricesStatement(true, {}).words).not.toMatch(/live/)
    // R17 H-PUBFIX2 (M1): with no permission recorded a public address denies every market: generated, never live
    const pub = pricesStatement(false, { QED_PUBLIC_ORIGIN: 'https://qed.example.test' })
    expect(pub.kind).toBe('generated'); expect(`${pub.words} ${pub.at}`).not.toMatch(/live/)
    const one = pricesStatement(false, { QED_PUBLIC_ORIGIN: 'https://qed.example.test', QED_PROVIDER_PERMISSION_COINBASE: 'approved' })
    expect(one.kind).toBe('mixed'); expect(one.at).toMatch(/generated prices elsewhere/)
    expect(pricesStatement(false, {})).toEqual({ kind: 'real', words: 'live market prices', at: 'live prices' })
  })

  it('a public installation with every MARKET provider permitted says real, though recorded reference and research sources stay denied', () => {
    const all = Object.fromEntries(['COINDCX', 'AMFI', 'BINANCE', 'COINBASE', 'FRANKFURTER', 'NYFED'].map((p) => [`QED_PROVIDER_PERMISSION_${p}`, 'approved']))
    expect(pricesStatement(false, { QED_PUBLIC_ORIGIN: 'https://qed.example.test', ...all }).kind).toBe('real')
    expect(pricesStatement(false, { QED_PUBLIC_ORIGIN: 'https://qed.example.test', ...all, QED_PROVIDER_PERMISSION_COINDCX: '' }).kind).toBe('mixed')
  })
})
