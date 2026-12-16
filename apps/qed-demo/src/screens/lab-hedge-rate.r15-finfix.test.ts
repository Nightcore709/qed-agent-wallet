/**
 * The lab's hedge what-if prices its rupee figure from the latest value of the ecb:USDINR daily series, which may be days
 * old. A figure shown to a person never rests on a rate whose age is not stated: the sentence names the date of the rate it
 * used and says it is an illustration (server/fx-rates.ts, the list of readers). Read from the screen's source, as the
 * figure is written there.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('the hedge what-if states the date of the rate behind its rupee figure', () => {
  const src = readFileSync(join(import.meta.dirname, 'Lab.tsx'), 'utf8')
  it('beside the figure: the rate of the latest date in the series, and that it is an illustration; never "today"', () => {
    const line = src.split('\n').find((l) => l.includes('h.hedged.costInr !== null'))!
    expect(line).toContain('at the reference rate of ${fmt.isoDay(h.fx!.latestDate)} plus a 0.25% spread, an illustration')
    expect(line).not.toMatch(/today at the reference rate/)
  })
})
