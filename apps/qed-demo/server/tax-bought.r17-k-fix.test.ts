/**
 * R17 K-FIX (QA-H18 F6): the tax statement said a purchase's venue fees were "part of the cost of the coins" for shares too. It now
 * names what was bought, from the instrument of each purchase.
 */
import { describe, expect, it } from 'vitest'
import { boughtList, taxStatement } from './tax.ts'
import { at, trades } from './tax-fixture.ts'
import { ensureAccount, post } from './ledger.ts'
import { instrument } from './registry.ts'
import { makeKit } from './testkit.ts'

const SHARE = 'xchg:RELIANCE'
describe('the fees on purchases name what was bought', () => {
  it('coins alone: "the coins"; with a share: "the shares and coins"', () => {
    const k = makeKit()
    trades(k.db, k.userId).buyCoin('2026-06-10', 1_000n, 400_000n, 2_360n)
    const year = () => taxStatement(k.db, k.userId, at('2027-04-02')).years.find((y) => y.fy === '2026-27')!
    expect(year().charges.find((c) => c.kind === 'fee-buy')!.treatment).toBe('Already applied at execution; part of the cost of the coins')
    const i = instrument(k.db, SHARE)
    expect(i?.kind).toBe('equity')
    ensureAccount(k.db, k.userId, `pos:${SHARE}`, 'asset', i!.base_asset, i!.name, true)
    ensureAccount(k.db, k.userId, `trade:${i!.base_asset}`, 'trading', i!.base_asset, `Trade ${i!.base_asset}`)
    post(k.db, { userId: k.userId, ts: at('2026-07-08'), kind: 'buy', ref: 'share-1', memo: 'buy', lines: [{ account: `pos:${SHARE}`, amount: 4n }, { account: `trade:${i!.base_asset}`, amount: -4n }, { account: 'trade:INR', amount: 1_000_000n }, { account: 'exp:fees', amount: 2_000n }, { account: 'bank', amount: -1_002_000n }] })
    expect(year().charges.find((c) => c.kind === 'fee-buy')!.treatment).toBe('Already applied at execution; part of the cost of the shares and coins')
  })
  it('the words in a fixed order', () => {
    expect(boughtList(new Set(['coins', 'shares', 'ETF units']))).toBe('shares, ETF units and coins')
    expect(boughtList(undefined)).toBe('holdings bought')
  })
})
