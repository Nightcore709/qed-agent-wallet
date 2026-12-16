/**
 * R17 LEDGER lane, ADR-2 decision 14 and amendment A14: where money is decided, an amount is exact or refused, never rounded.
 * Round 2 (the review of stage 1): the worst case's figures are read by the floor's protective check, so they never throw; the
 * decisions that are not protective refuse a household whose figures a double cannot hold, first and in plain words
 * (server/exact-figures.ts; server/exact-figures.r17-ledger.test.ts runs the floor and a refused purchase end to end).
 * The named sites: the worst case's figures (server/valuation.ts worstCase), a netting cycle's total (server/netting.ts), the
 * paper escrow's split (server/escrow.ts splitOf and its conservation guard), and a venue fill's figures (server/venues.ts
 * addFill, through shared/fixed.ts toNum). Each at zero, two and three decimals (minor units of a yen, a rupee, a dinar), and
 * at the edge of what a double holds. A scan lists every other bare Number() of an exact amount, so a new one fails until
 * it is reviewed.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { toNum } from '../shared/fixed.ts'
import { splitOf } from './escrow.ts'
import { figuresExact } from './exact-figures.ts'
import { post } from './ledger.ts'
import { makeKit } from './testkit.ts'
import { worstCase } from './valuation.ts'

const EDGE = BigInt(Number.MAX_SAFE_INTEGER) // 2^53 - 1, the largest whole number a double holds exactly
const MINORS: readonly [string, bigint][] = [['zero decimals (¥101)', 101n], ['two decimals (₹100.01)', 10_001n], ['three decimals (BD 100.001)', 100_001n], ['the edge', EDGE]]

describe('the worst case reads the bank exactly up to the edge, and never throws past it (valuation.ts worstCase)', () => {
  for (const [what, extra] of MINORS) {
    it(`${what}: the cash it decides on is the ledger's own figure, to the unit`, () => {
      const k = makeKit({ opening: { bank: 0, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 } })
      post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'paper-topup', ref: `in:${what}`, memo: 'in', lines: [{ account: 'bank', amount: extra }, { account: 'inc:other', amount: -extra }] })
      expect(BigInt(worstCase(k.db, k.market, k.userId, k.clock.now()).cash)).toBe(extra)
    })
  }
  it('one unit past what a double holds: the worst case does not throw (the floor reads it); a decision that is not protective is refused first', () => {
    const k = makeKit({ opening: { bank: 0, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 } })
    expect(figuresExact(k.db, k.userId)).toBe(true)
    post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'paper-topup', ref: 'in:past', memo: 'in', lines: [{ account: 'bank', amount: EDGE + 2n }, { account: 'inc:other', amount: -(EDGE + 2n) }] })
    expect(() => worstCase(k.db, k.market, k.userId, k.clock.now())).not.toThrow()
    expect(figuresExact(k.db, k.userId)).toBe(false)
  })
})

describe('the paper escrow splits exactly and conserves the amount (escrow.ts splitOf, the guard in settle)', () => {
  for (const [what, minor] of MINORS) {
    it(`${what}: the two parts add up to the whole, and the earner's part is rounded down by its stated rule`, () => {
      for (const pct of [1, 33, 50, 99]) {
        const { earner, client } = splitOf(Number(minor), pct)
        expect(BigInt(earner) + BigInt(client), `${pct}%`).toBe(minor)
        expect(BigInt(client)).toBe((minor * BigInt(100 - pct)) / 100n)
      }
    })
  }
})

describe('a venue fill and a netting total are exact or refused (shared/fixed.ts toNum, used by venues.ts addFill and netting.ts)', () => {
  it('toNum holds the edge and refuses one past it, either sign', () => {
    expect(toNum(EDGE)).toBe(Number.MAX_SAFE_INTEGER)
    expect(toNum(-EDGE)).toBe(-Number.MAX_SAFE_INTEGER)
    expect(() => toNum(EDGE + 1n)).toThrow(/exactly representable/)
    expect(() => toNum(-EDGE - 1n)).toThrow(/exactly representable/)
  })
  it('the netting total is summed in exact integers: a fraction of a minor unit is refused, a sum past the edge is refused', () => {
    const sum = (xs: number[]) => toNum(xs.reduce((s, x) => s + BigInt(x), 0n)) // the expression of netting.ts, as written there
    expect(sum([101, 10_001, 100_001])).toBe(110_103)
    expect(() => sum([0.5])).toThrow(RangeError)
    expect(() => sum([Number.MAX_SAFE_INTEGER, 1])).toThrow(/exactly representable/)
    const text = readFileSync(join(import.meta.dirname, 'netting.ts'), 'utf8')
    expect(text).toContain('toNum(t.payments.filter((x) => x.from === p).reduce((s, x) => s + BigInt(x.paise), 0n))')
    expect(readFileSync(join(import.meta.dirname, 'venues.ts'), 'utf8')).toMatch(/toNum\(f\.qty\), f\.price, toNum\(f\.amount\), toNum\(f\.fee\), toNum\(f\.tax\)/)
  })
})

describe('the scan: every other bare Number() of an exact amount is listed, so a new one fails until it is reviewed', () => {
  // Reviewed 10 Dec 2026. Moved to exact-or-refused in stage 1: the reserve (liquidity.ts, 2), a plan's bank figure, a paydown plan's
  // figures and its refusal, and a paydown's card figure (programs.ts, 6), and a netting total. Moved BACK to a bare Number by round 2
  // (the review of stage 1): the worst case (valuation.ts worstCase, 4 matched here) and a goal's set-aside (setaside.ts, 2), because
  // the floor's protective check reads them and must never be stopped by them; the payment or purchase that would decide on them is
  // refused first when a balance is past the edge (server/exact-figures.ts figuresExact, in server/policy.ts decide and floorVerdict).
  // Left, each named, none decided on: the overview's figures (valuation.ts overview, 6: shown); a run's record words (runner.ts, 2:
  // shown); Ask's and an idea's analysis (ai.ts 2, ideas.ts 2); the benchmark (1).
  const LISTED: Readonly<Record<string, number>> = { 'server/valuation.ts': 10, 'server/setaside.ts': 2, 'server/runner.ts': 2, 'server/ideas.ts': 2, 'server/ai.ts': 2, 'server/benchmark.ts': 1 }
  it('matches the list', () => {
    const found: Record<string, number> = {}
    for (const f of readdirSync(import.meta.dirname).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts'))) {
      const n = (readFileSync(join(import.meta.dirname, f), 'utf8').match(/Number\((balance|available|heldAmount|rawBalance|fromAmountText|openCost|setAside)\(/g) ?? []).length
      if (n) found[`server/${f}`] = n
    }
    expect(found).toEqual(LISTED)
  })
})
