/**
 * R17 J-QA (the H15 walk, QA-MONEY F1): a first-day payment refused at once ticked "Waited" on its progress, though it never waited.
 * The wait's step is ticked only for a payment that waited: on hold now, sent, or refused at or after its hold's time.
 */
import { describe, expect, it } from 'vitest'
import type { ActionView } from '../lib/types.ts'
import { waitStep } from './Pay.tsx'

const NOW = Date.parse('2026-12-15T15:40:00Z'), UNTIL = NOW + 24 * 3_600_000
const act = (state: string, decided?: number): ActionView => ({ state, params: { hold: { until: UNTIL } }, times: decided === undefined ? {} : { decided }, updatedAt: NOW } as unknown as ActionView)

describe('the wait\'s step of a first-day payment', () => {
  it('a payment refused before its hold\'s time never ticks "Waited"', () => {
    expect(waitStep(act('blocked', NOW), NOW)).toEqual(['Waited', false])
    expect(waitStep(act('blocked', NOW), UNTIL + 3_600_000)).toEqual(['Waited', false])
  })
  it('one refused at the end of its wait, one on hold and one sent tick it; one still being checked does not', () => {
    expect(waitStep(act('blocked', UNTIL), UNTIL)).toEqual(['Waited', true])
    expect(waitStep(act('held'), NOW)[1]).toBe(true)
    expect(waitStep(act('done', UNTIL), UNTIL)).toEqual(['Waited', true])
    expect(waitStep(act('planned'), NOW)).toEqual(['Waited', false])
  })
})
