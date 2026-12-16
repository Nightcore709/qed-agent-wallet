/**
 * R17 round K (the lead's look at H20's opened cases): the evidence case of a run that paid a bill said "Nothing moved." while its own
 * ledger entries and balances show the amount leaving the bank: section 5 listed what moved only for orders (from their costs), never
 * for payments. A payment's case now says what left the bank and to whom, from its own entries, and the case still verifies.
 */
import { describe, expect, it } from 'vitest'
import { FakeClock } from './core.ts'
import { Engine } from './engine.ts'
import { assembleCase } from './evidence.ts'
import { verifyCase } from './evidence-verify.ts'
import { openExample } from './example-account.ts'
import { SecuritiesProvider } from './securities.ts'
import { SyntheticProvider } from './synthetic.ts'
import { inrExact } from '../shared/money.ts'

const T = '2026-12-16T04:00:00+05:30'

describe('a payment run\'s evidence case says what left the bank', () => {
  it('a past bill payment of the example: section 5 names the amount, the bank and the payee, backed by its entries, and the case verifies', async () => {
    const clock = new FakeClock(Date.parse(T))
    const e = new Engine({ dbPath: ':memory:', moneyMode: 'paper', presentation: true }, { clock, live: false })
    try {
      const syn = new SyntheticProvider(e.ctx.market), sec = new SecuritiesProvider(e.ctx.market)
      syn.seedHistory(clock.now()); sec.seedHistory(clock.now()); syn.tick(clock.now()); sec.tick(clock.now()); e.ctx.market.flush()
      const ex = await openExample(e.ctx, 'paper', { ip: '192.0.2.98', ua: 'test' }, clock.now())
      const opened = e.db.get<{ t: number }>('SELECT created_at t FROM users WHERE id = ?', ex.personId)!.t
      const pay = e.db.get<{ run_id: string; params_json: string }>(`SELECT run_id, params_json FROM actions WHERE user_id = ? AND kind = 'payment' AND state = 'done' AND run_id IS NOT NULL AND created_at < ? ORDER BY created_at LIMIT 1`, ex.personId, opened)!
      expect(pay).toBeTruthy()
      const params = JSON.parse(pay.params_json) as { amount: string; payeeName: string }
      const c = await assembleCase({ db: e.db, workspaceId: ex.personId, vault: null, now: clock.now() }, `run.${pay.run_id}`)
      const s5 = c.sections['5'] as unknown as { moved: { what: string; asset: string; amount: string; from?: string; text: string; evidence?: { entries?: number[] } }[] }
      expect(s5.moved).toHaveLength(1)
      const m = s5.moved[0]!
      expect(m.from).toBe('bank')
      expect(m.asset).toBe('INR')
      expect(m.amount).toBe(params.amount)
      expect(m.text).toBe(`${inrExact(BigInt(params.amount))} paid to ${params.payeeName}`)
      expect(m.evidence?.entries?.length).toBeGreaterThan(0)
      expect(verifyCase(c).failures).toEqual([])
    } finally { e.db.close() }
  })

  it('a past fund order and a past share order of the example: section 5 names what left the bank and the units delivered, and each case verifies', async () => {
    const clock = new FakeClock(Date.parse(T))
    const e = new Engine({ dbPath: ':memory:', moneyMode: 'paper', presentation: true }, { clock, live: false })
    try {
      const syn = new SyntheticProvider(e.ctx.market), sec = new SecuritiesProvider(e.ctx.market)
      syn.seedHistory(clock.now()); sec.seedHistory(clock.now()); syn.tick(clock.now()); sec.tick(clock.now()); e.ctx.market.flush()
      const ex = await openExample(e.ctx, 'paper', { ip: '192.0.2.99', ua: 'test' }, clock.now())
      const opened = e.db.get<{ t: number }>('SELECT created_at t FROM users WHERE id = ?', ex.personId)!.t
      for (const venue of ['paper-mf', 'paper-exchange']) {
        const o = e.db.get<{ run_id: string; params_json: string; result_json: string }>(`SELECT run_id, params_json, result_json FROM actions WHERE user_id = ? AND kind = 'order' AND venue = ? AND state = 'done' AND run_id IS NOT NULL AND created_at < ? ORDER BY created_at LIMIT 1`, ex.personId, venue, opened)!
        expect(o).toBeTruthy()
        const result = JSON.parse(o.result_json) as { filledQty: string; movedPaise: string }
        const c = await assembleCase({ db: e.db, workspaceId: ex.personId, vault: null, now: clock.now() }, `run.${o.run_id}`)
        const s5 = c.sections['5'] as unknown as { moved: { what: string; amount: string; from?: string; to?: string; text: string }[] }
        expect(s5.moved.map((m) => [m.from ?? null, m.to?.startsWith('pos:') ?? false, m.amount])).toEqual([['bank', false, result.movedPaise], [null, true, result.filledQty]])
        expect(s5.moved[0]!.text).toMatch(/^₹[\d,.]+ paid for /)
        expect(verifyCase(c).failures).toEqual([])
      }
    } finally { e.db.close() }
  })
})
