import { describe, expect, it } from 'vitest'
import { stalePrice } from './Holdings.tsx'

describe('when an open sheet offers "Get a current price"', () => {
  it('when its estimate has lapsed, or the refusal is about the price; not for another refusal, nor while the estimate holds', () => {
    expect(stalePrice({ quote: { validUntil: 1000 } }, 2000)).toBe(true)
    expect(stalePrice({ refusal: 'The price sellers ask was received 28 min ago; it may be at most 15 s old.' }, 0)).toBe(true)
    expect(stalePrice({ refusal: 'Your worst case would fall below your floor.' }, 0)).toBe(false)
    expect(stalePrice({ quote: { validUntil: 5000 } }, 2000)).toBe(false)
    expect(stalePrice({}, 0)).toBe(false)
  })
})
