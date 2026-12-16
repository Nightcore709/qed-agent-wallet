/**
 * R17 (14 Dec): the final sweep runs as two shards side by side (each its own worktree, run id and currencies), so the
 * sweep's stack takes its port from QED_SWEEP_PORT, inside the sweep's own block, and refuses any other.
 */
import { describe, expect, it } from 'vitest'
import { SWEEP_PORT, sweepPort } from '../scripts/lib/r17-sweep/stack.ts'

describe('the sweep stack\'s port (scripts/lib/r17-sweep/stack.ts)', () => {
  it('is 14100 unless QED_SWEEP_PORT says otherwise', () => {
    expect(SWEEP_PORT).toBe(14100)
    expect(sweepPort({})).toBe(14100)
    expect(sweepPort({ QED_SWEEP_PORT: '' })).toBe(14100)
    expect(sweepPort({ QED_SWEEP_PORT: '14110' })).toBe(14110)
  })
  it('refuses a port outside the sweep\'s block (never the review build\'s 5174 to 5176)', () => {
    for (const p of ['5174', '14099', '14119', '14110.5', 'x']) expect(() => sweepPort({ QED_SWEEP_PORT: p }), p).toThrow(/outside the sweep's block/)
  })
})
