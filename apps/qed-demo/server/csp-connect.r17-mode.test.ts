/**
 * R17 MODE lane, stage 2 item 5: the page's Content-Security-Policy `connect-src` is built from the SAME destinations table as the server's egress door, per mode. Only a destination
 * flagged `browser: true` (a provider's hosted field or page) is added, in the mode that lists it and no other.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { pagePolicy } from './api.ts'
import { connectSrc, registerDestination, setEgressMode } from './egress.ts'

afterAll(() => setEgressMode('paper'))
const connect = (policy: string): string => /connect-src ([^;]+)/.exec(policy)![1]!

describe('connect-src per mode', () => {
  it('is \'self\' alone today, in every mode: no provider has a hosted page yet', () => {
    for (const m of ['paper', 'sandbox', 'live'] as const) { setEgressMode(m); expect(connect(pagePolicy('n0nce'))).toBe("'self'"); expect(connectSrc(m)).toBe("'self'") }
  })
  it('a provider\'s sandbox page is allowed in sandbox only and its live page in live only; the server-only destinations never appear', () => {
    registerDestination('sandbox', { adapter: 'hosted', host: 'pay.sandbox.example', schemes: ['https'], kind: 'sandbox', why: 'a hosted card field, test', browser: true })
    registerDestination('live', { adapter: 'hosted', host: 'pay.live.example', schemes: ['https', 'wss'], kind: 'live', why: 'a hosted card field, live', browser: true })
    registerDestination('live', { adapter: 'hosted', host: 'server-only.live.example', schemes: ['https'], kind: 'live', why: 'called by the server, never by the page' })
    setEgressMode('paper'); expect(connect(pagePolicy('n'))).toBe("'self'")
    setEgressMode('sandbox'); expect(connect(pagePolicy('n'))).toBe("'self' https://pay.sandbox.example")
    setEgressMode('live'); expect(connect(pagePolicy('n'))).toBe("'self' https://pay.live.example wss://pay.live.example")
    expect(pagePolicy('n')).not.toContain('server-only')
  })
  it('the market-data and model hosts the SERVER reads are never in the page\'s policy', () => {
    for (const m of ['paper', 'sandbox', 'live'] as const) for (const h of ['coindcx', 'binance', 'anthropic', 'postmark', 'googleapis']) expect(connectSrc(m)).not.toContain(h)
  })
})
