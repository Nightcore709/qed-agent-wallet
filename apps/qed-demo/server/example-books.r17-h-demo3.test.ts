/**
 * R17 H-DEMO3 (item 1): the example's books after its first history is carried out by the engine, checked as `node server/main.ts
 * verify` checks every household: its ledger consistent, its receipt chain intact (the payment's receipt kept), the register's checks
 * passing.
 */
import { describe, expect, it } from 'vitest'
import { FakeClock } from './core.ts'
import { Engine } from './engine.ts'
import { seedExampleActivity, startExample } from './example-account.ts'
import { verifyLedger } from './ledger.ts'
import { verifyChain } from './receipts.ts'
import { registerChecks } from './register-tick.ts'

describe("the example's books", () => {
  it('verify passes on them once its payment is made and its receipt kept', async () => {
    const clock = new FakeClock(Date.parse('2026-12-14T15:00:00Z'))
    const e = new Engine({ dbPath: ':memory:', moneyMode: 'paper' }, { clock, live: false })
    try {
      const ex = startExample(e.db, 'paper', { ip: '192.0.2.40', ua: 'test' }, clock.now())
      await seedExampleActivity(e.ctx, ex.personId)
      for (let i = 0; i < 5; i++) { await e.tick(); clock.advance(5_000) }
      expect(e.db.get<{ state: string }>("SELECT state FROM actions WHERE user_id = ? AND kind = 'payment'", ex.personId)!.state).toBe('done')
      expect(verifyLedger(e.db, ex.personId)).toEqual([])
      const chain = verifyChain(e.db, ex.personId)
      expect(chain).toMatchObject({ ok: true })
      expect(chain.count).toBeGreaterThanOrEqual(1)
      expect(registerChecks(e.db, clock.now()).ok).toBe(true)
    } finally { e.db.close() }
  })
})
