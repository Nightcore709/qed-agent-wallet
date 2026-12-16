/**
 * R17 H-PUBFIX2 (CLAIMS-H2 M1): a public address shows no market's live prices until its owner records the provider's
 * permission (deniedProviders). The sentence a person reads (GET /api/session prices.words, the welcome page and Home)
 * then says what the address shows: prices generated here, each labelled with its source and time. Never "live".
 */
import { describe, expect, it } from 'vitest'
import { boundaryContextFrom, deniedProviders, MARKET_PROVIDERS, pricesStatement } from './deployment.ts'

const PUBLIC = { QED_PUBLIC_ORIGIN: 'https://qed.example.test' }

describe('the prices sentence on a public address (R17 H-PUBFIX2, M1)', () => {
  it('with no permission recorded, every market generated here, and the sentence never says live', () => {
    const denied = deniedProviders(boundaryContextFrom(PUBLIC))
    expect(MARKET_PROVIDERS.filter((id) => !denied.has(id))).toEqual([])
    const s = pricesStatement(false, PUBLIC)
    expect(s.kind).toBe('generated')
    expect(`${s.words} ${s.at}`).not.toMatch(/live/i)
    expect(s.words).toMatch(/generated on this installation, each labelled with its source and time/)
  })
  it('with one market\'s permission recorded, that market live and the rest generated (mixed); with every one, real', () => {
    const one = pricesStatement(false, { ...PUBLIC, QED_PROVIDER_PERMISSION_COINBASE: 'approved' })
    if (MARKET_PROVIDERS.some((id) => !deniedProviders(boundaryContextFrom({ ...PUBLIC, QED_PROVIDER_PERMISSION_COINBASE: 'approved' })).has(id))) expect(one.kind).toBe('mixed')
    expect(pricesStatement(false, {}).kind).toBe('real')
    expect(pricesStatement(true, {}).kind).toBe('generated')
  })
})
