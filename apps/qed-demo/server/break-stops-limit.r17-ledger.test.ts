/**
 * R17 LEDGER lane, round 2 review M1: one break must not pause a rail for every household for good. Nothing yet marks a break resolved,
 * so (1) a register fault and an in-doubt payout that came back stop nothing (they are the register's own, not a counterparty's
 * disagreement), and (2) the paper rail's outgoing stop is off until a way to resolve breaks exists (QED_BREAK_STOP=on turns it on, as the
 * tests of the stop itself do).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { recordBreak } from './breaks.ts'
import { outgoingStop, oldBreakStops } from './statement-recon.ts'
import { makeKit } from './testkit.ts'

const DAY = 86_400_000
const plant = (k: ReturnType<typeof makeKit>, kind: 'register-fault' | 'in-doubt-returned' | 'missing') =>
  recordBreak(k.db, 'paper-rail', null, ['m1', kind], { kind, movementId: null, lineNo: null, asset: null, amount: null, detail: `a planted ${kind}` }, k.clock.now() - 3 * DAY)
afterEach(() => { delete process.env.QED_BREAK_STOP })

describe('what stops nothing, and the switch (M1)', () => {
  it('a register fault and a returned in-doubt payout stop no outgoing movement; a statement disagreement does', () => {
    const k = makeKit()
    plant(k, 'register-fault'); plant(k, 'in-doubt-returned')
    expect(oldBreakStops(k.db, 'paper-rail', 'payment', null, k.clock.now(), DAY)).toBeNull()
    plant(k, 'missing')
    expect(oldBreakStops(k.db, 'paper-rail', 'payment', null, k.clock.now(), DAY)).toMatch(/wait until it is resolved/)
  })
  it('the outgoing stop is off unless switched on: an old statement break pauses no one', () => {
    const k = makeKit()
    plant(k, 'missing')
    expect(outgoingStop(k.db, 'paper-rail', 'payment', null, k.clock.now())).toBeNull()
    process.env.QED_BREAK_STOP = 'on'
    expect(outgoingStop(k.db, 'paper-rail', 'payment', null, k.clock.now())).toMatch(/are paused/)
  })
})
