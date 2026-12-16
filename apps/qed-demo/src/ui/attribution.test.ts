import { describe, expect, it } from 'vitest'
import { MarketDataAttribution, attributionFor } from './attribution.tsx'

describe('Market data attribution', () => {
  it('links Finnhub prices to finnhub.io and shows nothing for synthetic ones', () => {
    const el = MarketDataAttribution({ provider: 'finnhub' })!
    expect(el.props).toMatchObject({ href: 'https://finnhub.io', children: 'Market data: Finnhub', rel: 'noopener noreferrer' })
    expect(MarketDataAttribution({ provider: 'synthetic-markets' })).toBeNull()
    expect(attributionFor(undefined)).toBeNull()
    expect(MarketDataAttribution({ attribution: { text: 'Market data: Finnhub', url: 'https://finnhub.io' } })!.props.href).toBe('https://finnhub.io')
  })
})
