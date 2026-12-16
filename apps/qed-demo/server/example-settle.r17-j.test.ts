/**
 * R17 J-POLISH (RISK-236, DELTA-I N-I-01): the example opens by paying, setting money aside and buying on paper, and the engine, in its
 * own process, takes those actions up at its next pass. The session used to return first, so Home drew the household as it was before
 * them (₹8,00,000 in the bank) and redrew it a second later (₹6,63,780.52): its first figures moved. The opening now waits, at most
 * EXAMPLE_SETTLE_MS and only while an engine runs, until the engine has taken up every action it made. What the desks finish later
 * (a fund's units) Home shows as money with the fund house (src/screens/Home.tsx).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { FakeClock } from './core.ts'
import { Engine } from './engine.ts'
import { EXAMPLE_SETTLE_MS, seedExampleActivity, settleOpening, startExample } from './example-account.ts'

let stop: (() => void) | null = null
afterEach(() => { stop?.(); stop = null })

async function opened() {
  const clock = new FakeClock(Date.parse('2026-12-15T06:00:00Z'))
  const e = new Engine({ dbPath: ':memory:', moneyMode: 'paper' }, { clock, live: false })
  const ex = startExample(e.db, 'paper', { ip: '192.0.2.77', ua: 'test' }, clock.now()).personId
  await seedExampleActivity(e.ctx, ex)
  const waiting = (): number => e.db.get<{ n: number }>(`SELECT COUNT(*) n FROM actions WHERE user_id = ? AND state IN ('planned', 'submitting')`, ex)!.n
  return { e, ex, waiting }
}

describe('the example returns once the engine has taken up what it opened with', () => {
  it('waits for the engine\'s next pass, then returns with nothing left to take up', async () => {
    const { e, ex, waiting } = await opened()
    expect(waiting()).toBeGreaterThan(0)
    const t0 = Date.now()
    const pass = setTimeout(() => { void e.tick() }, 300) // the engine's next pass, in its own time
    stop = () => clearTimeout(pass)
    expect(await settleOpening(e.db, ex, () => true)).toBe(true)
    expect(Date.now() - t0).toBeGreaterThanOrEqual(250)
    expect(waiting()).toBe(0)
  })
  it('does not wait where no engine runs (nothing would take them up)', async () => {
    const { e, ex } = await opened()
    const t0 = Date.now()
    expect(await settleOpening(e.db, ex, () => false)).toBe(false)
    expect(Date.now() - t0).toBeLessThan(100)
  })
  it('waits no longer than its limit', async () => {
    const { e, ex, waiting } = await opened()
    expect(EXAMPLE_SETTLE_MS).toBeLessThanOrEqual(4_000)
    const t0 = Date.now()
    expect(await settleOpening(e.db, ex, () => true, 300)).toBe(false)
    expect(Date.now() - t0).toBeLessThan(1_000)
    expect(waiting()).toBeGreaterThan(0)
  })
})
