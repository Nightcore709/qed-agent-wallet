/**
 * R17 faults lane, DF-3: an evidence case states a household's signed limits in the household's own currency, not with a rupee
 * sign. The case is assembled in the household's home-currency context; a rupee household's case reads as it always did.
 */
import { describe, expect, it } from 'vitest'
import { istInstant } from './core.ts'
import { stepAllActions } from './execute.ts'
import { assembleCase } from './evidence.ts'
import { activateProgram, requestProgramApproval, saveDraft } from './programs.ts'
import { runTick, schedulerTick, triggerTick } from './runner.ts'
import { withHome } from './home-currency.ts'
import { makeKit, type Kit } from './testkit.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { homeMoneyExact } from '../shared/home-money.ts'
import type { Currency } from '../shared/currency.ts'

type J = Record<string, any>
const HOLIDAY = { name: 'Holiday', target: 500_000, date: '2027-03-31' }
async function cycle(k: Kit): Promise<void> {
  schedulerTick(k.ctx); triggerTick(k.ctx); runTick(k.ctx)
  await stepAllActions(k.ctx)
  await k.venues.rail.tick()
  await stepAllActions(k.ctx)
  runTick(k.ctx)
}
async function finishedRun(home: Currency): Promise<{ k: Kit; runId: string }> {
  const k = makeKit(home === 'INR' ? {} : { profile: { homeCurrency: home } })
  // the household's own work runs in its home currency, as the API and the engine run it (withHome)
  const d = withHome(k.db, k.userId, () => saveDraft(k.ctx, k.userId, { kind: 'goal', params: HOLIDAY, authority: { runMode: 'auto' } }))
  withHome(k.db, k.userId, () => {
    const req = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
    approveWithPasskey(k.db, k.userId, req.approvalId, k.clock.now())
    activateProgram(k.ctx, k.userId, d.programId, req.approvalId)
  })
  k.clock.advance(istInstant('2026-12-02', '10:01') - k.clock.now()); await cycle(k); await cycle(k)
  const run = k.db.get<{ id: string; state: string }>(`SELECT id, state FROM runs WHERE program_id = ? AND state IN ('done', 'partial', 'blocked', 'failed') ORDER BY due_at LIMIT 1`, d.programId)
  if (!run) throw new Error('no finished run')
  return { k, runId: run.id }
}
const opts = (k: Kit) => ({ db: k.db, workspaceId: k.userId, vault: null, now: k.clock.now(), ctx: k.ctx })

describe('DF-3: an evidence case writes limits in the household\'s currency', () => {
  for (const home of ['USD', 'GBP', 'HKD'] as Currency[]) {
    it(`${home}: the signed limits and every sentence of the case carry no rupee sign`, async () => {
      const { k, runId } = await finishedRun(home)
      const c = await assembleCase(opts(k), `run.${runId}`)
      const limits = (c.sections['1'] as J).instruments[0].limits as J[]
      const perRun = limits.find((l) => l.name === 'maxPerRun')!
      expect(perRun.text).toBe(`${homeMoneyExact(perRun.value, home)} a run`)
      expect(JSON.stringify(c).match(/.{50}₹.{30}/g)).toBeNull()
    })
  }
  it('a rupee household\'s limits read as before', async () => {
    const { k, runId } = await finishedRun('INR')
    const c = await assembleCase(opts(k), `run.${runId}`)
    const perRun = ((c.sections['1'] as J).instruments[0].limits as J[]).find((l) => l.name === 'maxPerRun')!
    expect(perRun.text).toBe(`${homeMoneyExact(perRun.value, 'INR')} a run`)
    expect(perRun.text).toMatch(/^₹[\d,]+ a run$/)
  })
})
