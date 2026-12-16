/**
 * R17 K-ASK: the worst fall over a window of recorded daily values (server/programs.ts worstFallOver), which Ask now gives a model
 * beside each fund's past-year change: the largest drop from a high to a later low, with its dates; none without a year of values.
 */
import { describe, expect, it } from 'vitest'
import { openDb } from './core.ts'
import { worstFallOver } from './programs.ts'

const day = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 86_400_000).toISOString().slice(0, 10)
const seed = (values: number[]) => {
  const db = openDb(':memory:')
  values.forEach((v, i) => db.run('INSERT INTO daily_values (instrument_id, value_date, value, recv_ts, source) VALUES (?, ?, ?, ?, ?)', 'f1', day(i), String(v), 0, 'mfapi-history'))
  return db
}

describe('worstFallOver', () => {
  it('finds the largest fall from a high to a later low, not the lowest point against the first', () => {
    // 100 up to 150, down to 120 (-20%), up to 200, down to 170 (-15%): the worst is -20%, from day 50 to day 80
    const v = [...Array(51).keys()].map((i) => 100 + i).concat([...Array(30).keys()].map((i) => 149 - i * (29 / 29)), [...Array(80).keys()].map((i) => 121 + i), [...Array(30).keys()].map((i) => 200 - i), [...Array(180).keys()].map(() => 171))
    const w = worstFallOver(seed(v), 'f1', 365)!
    expect(Math.round(w.fall * 1000) / 10).toBe(-20)
    expect(w.from).toBe(day(50))
  })
  it('is null without a year of values, and zero for values that never fall', () => {
    expect(worstFallOver(seed([...Array(100).keys()].map((i) => 100 + i)), 'f1', 365)).toBeNull()
    expect(worstFallOver(seed([...Array(370).keys()].map((i) => 100 + i)), 'f1', 365)!.fall).toBe(0)
  })
})
