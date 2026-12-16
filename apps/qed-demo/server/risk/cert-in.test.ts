/**
 * CERT-In log retention and time synchronisation (R17 RISK lane, RR-7.12): it checks and says plainly what is not met; it makes no log store in India.
 */
import { createSocket } from 'node:dgram'
import { describe, expect, it } from 'vitest'
import { CERT_IN, logConfigFromEnv, logRetentionCheck, sntpOffset, timeSyncCheck } from './cert-in.ts'

describe('log retention', () => {
  it('180 days in India is met; fewer days, another region, or nothing stated is not, and each requirement is named', () => {
    expect(logRetentionCheck({ retentionDays: 180, region: 'IN' }).met).toBe(true)
    expect(logRetentionCheck({ retentionDays: 365, region: 'IN' }).met).toBe(true)
    expect(logRetentionCheck({ retentionDays: 179, region: 'IN' })).toMatchObject({ met: false, requirements: [{ id: 'log-days', met: false }, { id: 'log-india', met: true }] })
    expect(logRetentionCheck({ retentionDays: 365, region: 'US' })).toMatchObject({ met: false, requirements: [{ id: 'log-days', met: true }, { id: 'log-india', met: false }] })
    const none = logRetentionCheck({ retentionDays: null, region: null })
    expect(none.met).toBe(false)
    expect(none.requirements.map((r) => r.have)).toEqual(['not stated', 'no log store region stated'])
    expect(none.source).toMatch(/CERT-In Directions 28 Apr 2022/)
  })
  it('today\'s installation states neither, so it is NOT met, and says so (Railway has no region in India)', () => {
    expect(logRetentionCheck(logConfigFromEnv({})).met).toBe(false)
    expect(logConfigFromEnv({ QED_LOG_RETENTION_DAYS: '200', QED_LOG_REGION: ' in ' })).toMatchObject({ retentionDays: 200, region: 'IN' })
    expect(CERT_IN.logDays).toBe(180)
  })
})

describe('time synchronisation', () => {
  it('with no server configured, the answer: not met, and none named', async () => {
    const r = await timeSyncCheck([])
    expect(r).toMatchObject({ met: false, offsetMs: null, server: null })
    expect(r.requirements[0]!.have).toMatch(/QED_NTP_SERVERS/)
  })
  it('met within the allowed offset, not met beyond it, and the next server is tried when one is silent', async () => {
    expect((await timeSyncCheck(['a'], async () => 300)).met).toBe(true)
    expect((await timeSyncCheck(['a'], async () => -999)).met).toBe(true)
    expect((await timeSyncCheck(['a'], async () => 1500)).met).toBe(false)
    const r = await timeSyncCheck(['dead', 'live'], async (h) => { if (h === 'dead') throw new Error('x'); return 10 })
    expect(r).toMatchObject({ met: true, server: 'live', offsetMs: 10 })
    expect((await timeSyncCheck(['dead'], async () => { throw new Error('x') })).requirements[0]!.have).toMatch(/none of 1/)
  })
  it('sntpOffset reads a real SNTP answer from a local server (RFC 4330): an offset it measures, and a silent server is an error', async () => {
    const port = 15900 + Math.floor(Math.random() * 15)
    const server = createSocket('udp4')
    await new Promise<void>((ok) => server.bind(port, '127.0.0.1', ok))
    // the server's clock is 5 seconds ahead of ours
    server.on('message', (_m, rinfo) => {
      const reply = Buffer.alloc(48); reply[0] = 0x24
      const ntp = (ms: number): [number, number] => [Math.floor(ms / 1000) + 2_208_988_800, Math.floor(((ms % 1000) / 1000) * 2 ** 32)]
      const t = Date.now() + 5000
      const [s, f] = ntp(t)
      reply.writeUInt32BE(s, 32); reply.writeUInt32BE(f, 36); reply.writeUInt32BE(s, 40); reply.writeUInt32BE(f, 44)
      server.send(reply, rinfo.port, rinfo.address)
    })
    try {
      const off = await sntpOffset('127.0.0.1', port, 1000)
      expect(off).toBeGreaterThan(4800); expect(off).toBeLessThan(5200)
      const r = await timeSyncCheck([`127.0.0.1:${port}`])
      expect(r.met).toBe(false) // 5 seconds out is not within a second
      expect(r.offsetMs).toBeGreaterThan(4800)
    } finally { server.close() }
    await expect(sntpOffset('127.0.0.1', port, 200)).rejects.toThrow()
  })
})
