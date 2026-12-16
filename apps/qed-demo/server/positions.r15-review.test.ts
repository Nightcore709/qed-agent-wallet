/**
 * R15 FIN-A second pass: the seven cash categories and the household's position (server/valuation.ts overview and
 * worstCase, server/ledger.ts available, server/setaside.ts, server/foreign-worst.ts). Same-model-family reviewer, not an
 * external audit.
 *
 * How each category is computed (read from the code, 28 Nov):
 *   spendable settled cash   bank balance - holds on it (ledger.ts available); freeToUse = that less what must stay (liquidity.free)
 *   protected reserves       goal:<id> set-asides (setaside.ts; their own non-negative accounts); what must stay (liquidity.need,
 *                            a part of the bank balance: an overlap by design); on-chain ring-fenced liabilities (vault, not this ledger)
 *   obligations              commitments() and liquidity dues: future debits, not balances (worstCase.reserves = certain ones in 30 days)
 *   pending instructions     holds on the bank (bankHeld), clear:pay (payments on the rail), clear:mf (purchases awaiting units)
 *   unsettled proceeds       recv:mf (sales and redemptions due to the bank)
 *   illiquid holdings        fd, pos:* holdings at bid or NAV, tax credits (tds, tcs)
 *   exposure                 holdings at value against after their limits (holdingsWorst); foreign balances at a rate less its measured haircut
 * The net position (overview.netWorth) is meant to be what the household has less what it owes, its parts adding up to it
 * (valuation.ts:183-188, "R13: reconcile to total assets"). The reference here is independent of overview(): the sum, over
 * every asset and clearing account the ledger holds for the household, of its balance in rupees, less every liability.
 * A failing test is a finding, kept failing. All inputs are SYNTHETIC.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { DEFAULT_OPENING } from './household.ts'
import { available, balance, ensureAccount, post } from './ledger.ts'
import { ensureCurrencyAccounts } from './fx.ts'
import { ensureGoalAccount, goalAccount } from './setaside.ts'
import { overview, worstCase } from './valuation.ts'
import { makeKit, type Kit } from './testkit.ts'

let seq = 0
const move = (k: Kit, lines: { account: string; amount: bigint }[]) => post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'test', ref: `r15:${seq++}`, memo: 'synthetic', lines })
/** Independent: every home-currency asset and clearing account's balance, less every liability (no holdings are bought here). */
const ledgerPosition = (k: Kit): bigint => {
  const rows = k.db.all<{ code: string; kind: string; asset_id: string }>('SELECT code, kind, asset_id FROM accounts WHERE user_id = ?', k.userId)
  let s = 0n
  for (const r of rows) {
    if (r.asset_id !== 'INR') continue
    if (r.kind === 'asset' || r.kind === 'clearing') s += balance(k.db, k.userId, r.code)
    if (r.kind === 'liability') s -= balance(k.db, k.userId, r.code)
  }
  return s
}

describe('3. the net position reconciles to the ledger (home currency)', () => {
  it('property: over random postings between bank, deposit, set-aside, proceeds in transit, payments on the rail, card and loans, netWorth equals the ledger to the paisa', () => {
    fc.assert(fc.property(fc.array(fc.tuple(fc.constantFrom('fd', 'goal', 'recv:mf', 'clear:pay', 'clear:mf', 'tds', 'card', 'loan:personal'), fc.integer({ min: 1, max: 5_000_000 })), { maxLength: 12 }), (moves) => {
      const k = makeKit()
      ensureGoalAccount(k.db, k.userId, 'g1', 'Holiday')
      for (const [to, amt] of moves) {
        const a = BigInt(amt), code = to === 'goal' ? goalAccount('g1') : to
        if (to === 'card' || to === 'loan:personal') move(k, [{ account: 'bank', amount: a }, { account: code, amount: -a }]) // borrowed into the bank
        else if (balance(k.db, k.userId, 'bank') >= a) move(k, [{ account: 'bank', amount: -a }, { account: code, amount: a }])
      }
      return BigInt(overview(k.db, k.market, k.userId, k.clock.now()).netWorth) === ledgerPosition(k)
    }), { numRuns: 60, seed: 20261128 })
  })
  it('FINDING R15-FA-07a: tax collected at source (tcs) is the household\'s money, as tds is, but the net position leaves it out (FAILS today)', () => {
    const k = makeKit()
    ensureAccount(k.db, k.userId, 'tcs', 'asset', 'INR', 'Tax collected at source (a credit against your tax)', true)
    const before = overview(k.db, k.market, k.userId, k.clock.now()).netWorth
    move(k, [{ account: 'bank', amount: -500_000n }, { account: 'tcs', amount: 500_000n }]) // as abroad.ts:398 books it
    expect(overview(k.db, k.market, k.userId, k.clock.now()).netWorth).toBe(before)
  })
  it('FINDING R15-FA-07b: changing ₹8,350 into USD 100 at 83.5 must not lower the net position by ₹8,350 (FAILS today: foreign balances are not in it)', () => {
    // re-review: run after the recorded dollar reference was observed (07:30 UTC on 18 Nov 2026, fx-rates.ts). At the kit's
    // default instant (05:00 UTC) that rate is from the future and rightly unusable (no look-ahead), as the fixer said.
    const k = makeKit({ start: Date.parse('2026-11-18T09:00:00Z') })
    ensureCurrencyAccounts(k.db, k.userId, 'USD')
    const before = overview(k.db, k.market, k.userId, k.clock.now()).netWorth
    move(k, [{ account: 'bank', amount: -835_000n }, { account: 'fx:INR', amount: 835_000n }, { account: 'bank:USD', amount: 10_000n }, { account: 'fx:USD', amount: -10_000n }])
    const after = overview(k.db, k.market, k.userId, k.clock.now()).netWorth
    // the dollars must count for something in "what you have", or the screen must say they are left out; today they vanish
    expect(before - after).toBeLessThan(835_000)
  })
})

describe('3. what counts as available today is settled and unprotected today (worked by hand; these pass)', () => {
  it('sale proceeds due tomorrow, a deposit, a set-aside and a foreign balance are none of them spendable bank money', () => {
    const k = makeKit({ opening: { ...DEFAULT_OPENING, bank: 1_000_000 } })
    ensureGoalAccount(k.db, k.userId, 'g1', 'Holiday')
    ensureCurrencyAccounts(k.db, k.userId, 'USD')
    move(k, [{ account: 'bank', amount: -100_000n }, { account: 'recv:mf', amount: 100_000n }])
    move(k, [{ account: 'bank', amount: -200_000n }, { account: 'fd', amount: 200_000n }])
    move(k, [{ account: 'bank', amount: -300_000n }, { account: goalAccount('g1'), amount: 300_000n }])
    move(k, [{ account: 'bank', amount: -100_000n }, { account: 'fx:INR', amount: 100_000n }, { account: 'bank:USD', amount: 1_000n }, { account: 'fx:USD', amount: -1_000n }])
    expect(available(k.db, k.userId, 'bank')).toBe(300_000n)
    const o = overview(k.db, k.market, k.userId, k.clock.now())
    expect(o.bankAvailable).toBe(300_000)
    expect(o.freeToUse).toBeLessThanOrEqual(300_000)
  })
  it('a CNY balance with no recorded rate counts for nothing in the worst case, and says why', () => {
    const k = makeKit()
    ensureCurrencyAccounts(k.db, k.userId, 'CNY')
    move(k, [{ account: 'bank:CNY', amount: 100_000n }, { account: 'fx:CNY', amount: -100_000n }])
    const w = worstCase(k.db, k.market, k.userId, k.clock.now())
    expect(w.foreign).toBe(0)
    expect(w.parts.find((p) => p.label === 'Money held in other currencies')?.note).toMatch(/CNY/)
  })
})
