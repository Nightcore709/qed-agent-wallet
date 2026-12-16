/**
 * R17 LEDGER lane, round 2 review (minor): the engine's daily statements. One statement that throws does not block the rest; the
 * incident that says so closes when a later pass succeeds; the look-back is long enough that an engine down for days still takes
 * every closed day (nothing is dropped without a word).
 */
import { describe, expect, it } from 'vitest'
import { incidentOpen } from './incidents.ts'
import { registerTick } from './register-tick.ts'
import { dailyStatements, reconcileStatement } from './statement-recon.ts'
import { type Kit, makeKit, settle } from './testkit.ts'

const DAY = 86_400_000
async function busy(): Promise<Kit> {
  const k = makeKit()
  k.btc(6_600_000)
  k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'payment', venue: 'paper-rail', economicId: 'ds-pay', params: { payeeHandle: 'citypower@upi', payeeName: 'City Power', amount: '100000', purpose: 'bill' } as never })
  k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: 'ds-buy', params: { instrumentId: 'coindcx:BTCINR', side: 'buy', type: 'market', amount: '2000000', purpose: 'manual' } })
  await settle(k)
  return k
}
const failRail: typeof reconcileStatement = (db, cp, s, o) => { if (cp === 'paper-rail') throw new Error('the rail statement is malformed (test)'); return reconcileStatement(db, cp, s, o) }

describe('daily statements (review minors)', () => {
  it('one statement that throws does not block the rest, and is named', async () => {
    const k = await busy()
    k.clock.advance(DAY)
    const r = dailyStatements(k.db, k.clock.now(), { reconcile: failRail })
    expect(r.reconciled).toHaveLength(1) // the crypto desk's
    expect(r.failed).toHaveLength(1)
    expect(r.failed[0]!.why).toMatch(/malformed/)
    expect(dailyStatements(k.db, k.clock.now()).reconciled).toHaveLength(1) // the failed one is taken again, once it can be
  })
  it('the incident opens on a failure and closes when a later pass succeeds', async () => {
    const k = await busy()
    k.clock.advance(DAY)
    registerTick(k.db, k.clock.now(), { reconcile: failRail })
    expect(incidentOpen(k.db, 'daily-statements')).toBe(true)
    k.clock.advance(61_000)
    registerTick(k.db, k.clock.now())
    expect(incidentOpen(k.db, 'daily-statements')).toBe(false)
  })
  it('an engine that was down for ten days still takes the closed day it missed', async () => {
    const k = await busy()
    k.clock.advance(10 * DAY)
    expect(dailyStatements(k.db, k.clock.now()).reconciled).toHaveLength(2)
  })
})
