/**
 * R15 FIN-A review of D-215 (c) and (d) and the remaining capacity desks: Indian sale money on its way, Indian returns, capacity for
 * a crypto pair, the Treasury bill and the government bond, and the stays-liquid sentence when paying a bill. Same-model-family
 * reviewer, not an external audit. Expectations are worked by hand in the comments; a failing test is a finding, kept failing.
 * All inputs are SYNTHETIC.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { maxOrder } from './capacity.ts'
import { openLotCost } from './ledger.ts'
import { staysLiquid } from './liquidity.ts'
import { previewAction } from './owner.ts'
import { settlementDate } from './securities.ts'
import { type Kit, makeKit } from './testkit.ts'
import { computeReturns } from './us-returns.ts'
import { homeMoneyExact } from '../shared/home-money.ts'

describe('D-215 (c): when Indian sale money arrives', () => {
  it('T+1 across a weekend: a sale on Friday 27 Nov 2026 arrives on Monday 30 Nov (passes)', () => {
    expect(settlementDate('2026-11-27', 1)).toBe('2026-11-30')
  })
  it('FINDING R15-FA-18 (Low): T+1 across an exchange holiday: a sale on Thursday 24 Dec 2026 arrives on Monday 28 Dec, not on Christmas (FAILS until the 2026 clearing calendar lands)', () => {
    // Restated to what can be known: Friday 25 Dec 2026 is on both exchanges' published clearing-holiday lists
    // (docs/research/lead/20261128-india-holidays-first-hand.md). Neither exchange has published 2027, so a 2027 day such as
    // Republic Day can only be an estimate, and is not asserted as fact here.
    expect(settlementDate('2026-12-24', 1)).toBe('2026-12-28')
  })
})

describe('D-215 (d): Indian returns and the ledger round a part sale the same way (they must agree to the paisa)', () => {
  // A lot of 3 units costing 100 paise, 2 sold. The ledger (openLotCost, the realised table, Grow's holding cost) keeps
  // 100 - floor(100 x 2 / 3) = 100 - 66 = 34 paise open; the returns module (computeReturns, GET /api/grow/returns) takes
  // the part sold half up, 67, and keeps 33 open. The same holding then shows two costs and two realised gains a paisa apart.
  it('FINDING R15-FA-19 (Low): the open cost after selling 2 of 3 units is the same in both (FAILS today: 34 against 33)', () => {
    const r = computeReturns({ fills: [{ id: 'b', ts: 1, instrumentId: 'x', side: 'buy', qty: 3n, amountCents: 100n, feeCents: 0n }, { id: 's', ts: 2, instrumentId: 'x', side: 'sell', qty: 2n, amountCents: 80n, feeCents: 0n }], events: [], pool: [], now: 3, values: { x: 30n }, rate: null, home: 'native' })
    expect(r.holdings[0]!.costUsd).toBe(openLotCost(100n, 3n, 1n))
  })
})

// ------------------------------------------------------------------------------------------------ capacity, independently
async function accepted(k: Kit, raw: Record<string, unknown>): Promise<'clean' | 'ack' | 'refused'> {
  try {
    const p = await previewAction(k.ctx, k.userId, raw)
    if (p.refusal) return 'refused'
    const a = (JSON.parse(p.document) as { acknowledged: { belowFloor: boolean; intoReserve: boolean } }).acknowledged
    return a.belowFloor || a.intoReserve ? 'ack' : 'clean'
  } catch { return 'refused' }
}
const exact = async (k: Kit, id: string, raw: (x: bigint) => Record<string, unknown>): Promise<boolean> => {
  const c = BigInt((await maxOrder(k.ctx, k.userId, id, 'buy', k.clock.now())).max)
  if (c > 0n && c < BigInt(k.db.get<{ t: string }>("SELECT b.amount_text t FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.user_id = ? AND a.code = 'bank'", k.userId)!.t)) interior++
  if (c > 0n && (await accepted(k, raw(c))) !== 'clean') return false
  return (await accepted(k, raw(c + 1n))) !== 'clean'
}
const household = (bank: number, line: number, spending: number) => makeKit({ opening: { bank, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, profile: { line, spending, income: 0, personalLoanEmi: 0, homeLoanEmi: 0 } })
/** Interior cases seen (0 < figure < bank): the properties are not vacuous only if some exist. */
let interior = 0

describe('capacity for a crypto pair, the Treasury bill and the government bond: exact against the real preview (property)', () => {
  it('a crypto pair (BTC/INR)', async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 100_000, max: 30_000_000 }), fc.integer({ min: 0, max: 20_000_000 }), fc.integer({ min: 0, max: 2_000_000 }), async (bank, line, spending) => {
      const k = household(bank, line, spending); k.btc(6_500_000)
      return exact(k, 'coindcx:BTCINR', (x) => ({ kind: 'order', instrumentId: 'coindcx:BTCINR', side: 'buy', type: 'market', amount: Number(x), maxSlippageBps: 100 }))
    }), { numRuns: 8, seed: 7 })
  }, 120_000)
  for (const [id, bid, ask] of [['gsec:TB91', '98.45', '98.55'], ['gsec:GS2036', '101.20', '101.40']] as const) {
    it(`${id}`, async () => {
      await fc.assert(fc.asyncProperty(fc.integer({ min: 100_000, max: 30_000_000 }), fc.integer({ min: 0, max: 20_000_000 }), fc.integer({ min: 0, max: 2_000_000 }), async (bank, line, spending) => {
        const k = household(bank, line, spending); k.quote(id, 'bid', bid); k.quote(id, 'ask', ask)
        return exact(k, id, (x) => ({ kind: 'order', instrumentId: id, side: 'buy', type: 'market', amount: Number(x), maxSlippageBps: 100 }))
      }), { numRuns: 8, seed: 11 })
    }, 120_000)
  }
})

describe('capacity properties above were not vacuous', () => {
  it('at least one household had a figure strictly between nothing and the whole bank balance', () => { expect(interior).toBeGreaterThan(0) })
})

describe('the stays-liquid sentence when the action pays a registered bill (on its day and ahead of it)', () => {
  it('the shortfall named is what must stay once the bill is paid, less what is left, to the paisa (property)', () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 20_000_000 }), fc.integer({ min: 1, max: 10_000_000 }), fc.integer({ min: 0, max: 20 }), fc.integer({ min: 0, max: 8_000_000 }), (bank, bill, daysAhead, spending) => {
      const k = makeKit({ opening: { bank, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, profile: { spending, income: 0, personalLoanEmi: 0, homeLoanEmi: 0 } })
      const now = k.clock.now()
      k.db.run(`INSERT INTO payees (id, user_id, name, handle, category, created_at) VALUES ('py1', ?, 'Power', 'power@x', 'bill', ?)`, k.userId, now)
      k.db.run(`INSERT INTO bills (id, user_id, payee_id, amount, due_at, state, created_at) VALUES ('b1', ?, 'py1', ?, ?, 'due', ?)`, k.userId, bill, now + daysAhead * 86_400_000, now)
      const s = staysLiquid(k.db, k.userId, now, bill, { paysBillId: 'b1' })
      if (!s.detail.includes('must stay')) return true
      const short = s.needAfter - s.leftAfter
      if (!s.detail.includes('once this bill is paid')) return false
      return short > 0 ? s.detail.includes(`is ${homeMoneyExact(short)} too little`) : s.detail.includes('covers it')
    }), { numRuns: 80, seed: 20261128 })
  })
})

describe('D-215 (c): unsettled rupee proceeds of an Indian sale count once everywhere (real engine, before settlement)', () => {
  it('Grow\'s block, the ledger, free to use, the net position, the worst case and spending agree', async () => {
    const { ownerOrder } = await import('./us-test-helpers.ts')
    const { settle } = await import('./testkit.ts')
    const { securityReturnsView } = await import('./us-returns-data.ts')
    const { overview } = await import('./valuation.ts')
    const { balance } = await import('./ledger.ts')
    const { readSpending } = await import('./spending.ts')
    const ETF = 'xchg:NIFTYBEES'
    const k = makeKit({ profile: { spending: 0, income: 0, personalLoanEmi: 0, homeLoanEmi: 0, line: 0 } })
    const px = (b: string, a: string) => { k.quote(ETF, 'bid', b); k.quote(ETF, 'ask', a) }
    px('99.95', '100.05')
    ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-exchange', economicId: 'buy1', params: { type: 'market', purpose: 'manual', instrumentId: ETF, side: 'buy', amount: '1000000' } as never }); await settle(k, 4)
    const qty = k.db.get<{ q: string }>("SELECT CAST(qty AS TEXT) q FROM pv_fills WHERE user_id = ? AND side = 'buy'", k.userId)!.q
    k.clock.advance(60_000); px('99.95', '100.05')
    const before = overview(k.db, k.market, k.userId, k.clock.now())
    ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-exchange', economicId: 'sell1', params: { type: 'market', purpose: 'manual', instrumentId: ETF, side: 'sell', qty } as never }); await settle(k, 4)
    const sale = k.db.get<{ amount: string; fee: string; cash_done: number }>("SELECT CAST(amount AS TEXT) amount, CAST(fee AS TEXT) fee, cash_done FROM pv_fills WHERE user_id = ? AND side = 'sell'", k.userId)!
    expect(sale.cash_done).toBe(0) // still on its way
    const net = BigInt(sale.amount) - BigInt(sale.fee)
    const v = securityReturnsView(k.db, k.market, k.userId, k.clock.now()) as unknown as { unsettled: { paise: string } }
    const o = overview(k.db, k.market, k.userId, k.clock.now())
    expect(BigInt(v.unsettled.paise)).toBe(net) // Grow's block
    expect(balance(k.db, k.userId, 'recv:mf')).toBe(net) // the ledger, once
    expect(o.bankAvailable).toBe(before.bankAvailable) // not free to use before it arrives
    expect(o.inTransit - before.inTransit).toBe(Number(net)) // in the net position once, as money on its way
    expect(o.worst.inTransit - before.worst.inTransit).toBe(Number(net)) // and in the worst case once
    const fees = readSpending(k.db, k.userId).lines.filter((l) => l.at >= before.asOf)
    expect(fees.reduce((s, l) => s + l.amount, 0n)).toBe(BigInt(sale.fee)) // the sale is not spending; its charge is
  })
})
