/**
 * R15 lead's finding L2 (28 Nov 2026), written on claude/r14 at a48a6d0b (BR1's fix merged): D-241 refuses a public start while a
 * household HOLDS something bought at the price of a provider this installation may not use. A store whose only dealings at such a
 * price are CLOSED (a household bought and sold Bitcoin under release 12 at CoinDCX prices and holds none) starts, as D-241 allows.
 * That household then buys Bitcoin here, at the generator's own price. Its next restart must start too: everything it holds now was
 * bought at this installation's price, and no figure of a real price is revalued. Today the fills are judged over the whole history
 * of the household and instrument, so the closed dealings refuse every restart after the new purchase, with a message that blames a
 * withdrawn permission.
 *
 * A lead's test: it fails until fixed, and the fixer does not edit it. In process, the kit's own database, scripted prices, no network.
 *
 *   npx vitest run server/public-restart-closed-history.r15-lead.test.ts --maxWorkers=1
 */
import { describe, expect, it } from 'vitest'
import { declareDeployment } from './deployment.ts'
import { SyntheticProvider } from './synthetic.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import { ownerOrder } from './us-test-helpers.ts'

const PUBLIC = { QED_PUBLIC_ORIGIN: 'https://qed.example.test' }
const BTC = 'coindcx:BTCINR'
const starts = (k: Kit): string => { try { declareDeployment(k.db, 'engine', PUBLIC, () => undefined); return 'starts' } catch (e) { return `refused: ${(e as Error).message.slice(0, 400)}` } }
const held = (k: Kit): string => k.db.get<{ t: string }>('SELECT b.amount_text t FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.user_id = ? AND a.code = ?', k.userId, `pos:${BTC}`)?.t ?? '0'
const order = (k: Kit, eid: string, side: 'buy' | 'sell', rest: Record<string, string>) => ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: eid, params: { instrumentId: BTC, side, type: 'market', purpose: 'manual', maxSlippageBps: 200, ...rest } as never })
const realBook = (k: Kit, bid: string, ask: string): void => {
  k.market.setBook({ instrumentId: BTC, bids: [{ price: bid, qty: '0.5' }], asks: [{ price: ask, qty: '0.5' }], sourceTs: k.clock.now(), recvTs: k.clock.now(), provider: 'coindcx' } as never)
  for (const [t, p] of [['bid', bid], ['ask', ask]] as const) k.market.update({ instrumentId: BTC, type: t, price: p, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'coindcx' } as never)
}
/** A household that bought Bitcoin at a CoinDCX price and sold all of it; then the stored prices go, as the purge removes them. */
const closedRealHistory = async (k: Kit): Promise<void> => {
  realBook(k, '6543200', '6543210')
  order(k, 'r12-buy', 'buy', { amount: '1000000' }); await settle(k, 4)
  const units = held(k); expect(units).not.toBe('0')
  k.clock.advance(60_000); realBook(k, '6612340', '6612350')
  order(k, 'r12-sell', 'sell', { qty: units }); await settle(k, 4)
  expect(held(k), 'the release-12 position is sold out').toBe('0')
  k.market.flush(); for (const t of ['quotes', 'quote_history', 'daily_values']) k.db.run(`DELETE FROM ${t}`) // harness write, labelled: what the purge removes
}
const standIn = (k: Kit): SyntheticProvider => {
  const s = new SyntheticProvider(k.market, { only: new Set(['coindcx']) })
  s.seedHistory(k.clock.now()); s.tick(k.clock.now())
  expect(k.market.book(BTC)?.provider).toMatch(/synthetic/)
  return s
}

describe('D-241 over a store whose dealings at a real price are closed', () => {
  it('FINDING R15-L2 (High, availability): the household buys again at the generator\'s price, and the installation still restarts', async () => {
    const k = makeKit({ user: true })
    await closedRealHistory(k)
    expect(starts(k), 'nobody holds anything of a denied market').toBe('starts')
    k.clock.advance(60_000)
    standIn(k) // the generator's price is fresh at the moment of the order
    order(k, 'pub-buy', 'buy', { amount: '1000000' }); await settle(k, 4)
    const act = k.db.get<{ state: string; error: string | null; policy_json: string }>("SELECT state, error, policy_json FROM actions WHERE economic_id = 'pub-buy'")
    expect(held(k), `the practice purchase filled (${act?.state}: ${act?.error ?? ''} ${(act?.policy_json ?? '').slice(0, 600)})`).not.toBe('0')
    const last = k.db.get<{ b: string }>('SELECT s.body_json b FROM pv_fills f JOIN snapshots s ON s.id = f.snapshot_id WHERE f.user_id = ? ORDER BY f.ts DESC LIMIT 1', k.userId)?.b ?? ''
    expect(last, 'priced by the generator, here').toMatch(/synthetic/)
    expect(starts(k)).toBe('starts')
  }, 90_000)

  it('control: while part of a position bought at a real price is still held, a purchase at the generator\'s price does not clear it (refused)', async () => {
    const k = makeKit({ user: true })
    realBook(k, '6543200', '6543210')
    order(k, 'r12-buy', 'buy', { amount: '1000000' }); await settle(k, 4)
    expect(held(k)).not.toBe('0')
    k.market.flush(); for (const t of ['quotes', 'quote_history', 'daily_values']) k.db.run(`DELETE FROM ${t}`) // harness write, labelled
    expect(starts(k)).toMatch(/^refused: .*1 household holds 1 instrument/)
    k.clock.advance(60_000)
    standIn(k) // the generator's price is fresh at the moment of the order
    order(k, 'pub-buy', 'buy', { amount: '1000000' }); await settle(k, 4)
    expect(starts(k)).toMatch(/^refused: .*1 household holds 1 instrument/)
  }, 90_000)
})
