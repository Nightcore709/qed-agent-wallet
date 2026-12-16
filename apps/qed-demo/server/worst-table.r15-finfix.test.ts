/**
 * The table of in-between states above worstCase (server/valuation.ts) against the code, for the rows that can be checked mechanically:
 * which accounts the worst case counts, and how. Each row's claim is read from the table itself; then the money is moved and the worst
 * case is read. A row whose words and the code disagree fails here (the reviewer found one: proceeds in another currency, D-233 (c)).
 * SYNTHETIC.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { countedValue } from './foreign-worst.ts'
import { ensureCurrencyAccounts } from './fx.ts'
import { referenceRates } from './fx-rates.ts'
import { ensureAccount, post } from './ledger.ts'
import { ensureGoalAccount, goalAccount } from './setaside.ts'
import { makeKit, type Kit } from './testkit.ts'
import { worstCase } from './valuation.ts'

const src = readFileSync(join(import.meta.dirname, 'valuation.ts'), 'utf8')
const table = src.slice(src.indexOf('Every in-between state the books can hold'), src.indexOf('export function worstCase('))
/** The "counts as" column of the table's line that names `account` in its account column. */
const claim = (account: string): string => {
  const line = table.split('\n').find((l) => (l.split('|')[1] ?? '').includes(account))
  if (!line) throw new Error(`the table names no row for ${account}`)
  return (line.split('|')[2] ?? '').trim()
}
const g = (k: Kit) => BigInt(worstCase(k.db, k.ctx.market, k.userId, k.clock.now()).gHat)
let seq = 0
const move = (k: Kit, from: string, to: string, amount: bigint) => post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'test', ref: `t${seq++}`, memo: 'synthetic', lines: [{ account: from, amount: -amount }, { account: to, amount }] })
const AT = Date.parse('2026-11-18T09:00:00Z') // after the recorded dollar reference was observed
const X = 1_000_000n

describe('the in-between states table says what the code counts', () => {
  it('recv:mf: the table says cash in full, and moving bank money into it leaves the worst case unchanged', () => {
    expect(claim('recv:mf')).toMatch(/^cash, in full/)
    const k = makeKit({ start: AT }); ensureAccount(k.db, k.userId, 'recv:mf', 'asset', 'INR', 'Proceeds on their way', true)
    const before = g(k); move(k, 'bank', 'recv:mf', X); expect(g(k)).toBe(before)
  })
  it('clear:pay: the table says nothing, and a payment in progress takes its whole amount off the worst case', () => {
    expect(claim('clear:pay')).toMatch(/^nothing/)
    const k = makeKit({ start: AT }); ensureAccount(k.db, k.userId, 'clear:pay', 'clearing', 'INR', 'Payments in progress', false)
    const before = g(k); move(k, 'bank', 'clear:pay', X); expect(before - g(k)).toBe(X)
  })
  it('goal:<id>: the table says cash in full, and a set-aside leaves the worst case unchanged', () => {
    expect(claim('goal:<id>')).toMatch(/^cash, in full/)
    const k = makeKit({ start: AT }); ensureGoalAccount(k.db, k.userId, 'g1', 'Holiday')
    const before = g(k); move(k, 'bank', goalAccount('g1'), X); expect(g(k)).toBe(before)
  })
  it('xb:<c>: the table says nothing, and dollars sent abroad leave the worst case by what they counted for', () => {
    expect(claim('xb:<c>')).toMatch(/^nothing/)
    const k = makeKit({ start: AT }); ensureCurrencyAccounts(k.db, k.userId, 'USD')
    move(k, 'fx:USD', 'bank:USD', 50_000n)
    const before = g(k); move(k, 'bank:USD', 'xb:USD', 10_000n)
    expect(before - g(k)).toBe(countedValue(referenceRates(k.ctx.market, k.clock.now()), 'USD', 50_000n, k.clock.now(), 'INR').counted - countedValue(referenceRates(k.ctx.market, k.clock.now()), 'USD', 40_000n, k.clock.now(), 'INR').counted)
  })
  it('recv:<c>: the table says that currency at its reference rate less its measured haircut, and US and Hong Kong proceeds raise the worst case by exactly that', () => {
    expect(claim('recv:<c>')).toMatch(/reference rate less its measured haircut/)
    for (const c of ['USD', 'HKD'] as const) {
      const k = makeKit({ start: AT }); ensureCurrencyAccounts(k.db, k.userId, c)
      ensureAccount(k.db, k.userId, `recv:${c}`, 'asset', c, 'Proceeds on their way', true)
      move(k, `fx:${c}`, `bank:${c}`, 10_000n)
      const before = g(k); move(k, `fx:${c}`, `recv:${c}`, 10_000n)
      const refs = referenceRates(k.ctx.market, k.clock.now())
      expect(g(k) - before, c).toBe(countedValue(refs, c, 20_000n, k.clock.now(), 'INR').counted - countedValue(refs, c, 10_000n, k.clock.now(), 'INR').counted)
      expect(g(k) - before, c).toBeGreaterThan(0n)
    }
  })
})
