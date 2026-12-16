/**
 * R17 FIX-CLAIMS, item 2 (the claims review of claude/r14 at 1ab7b5a6, Minor): the CSP report limiter answered 500 to the 5,001st
 * address. Its map of addresses was cleared after this address's entry was set, so the entry it then read was gone. Every report is
 * answered 204, inside the limits and past them (R17 FIX-STICKY), the 5,001st address's too; the limits themselves are unchanged.
 * Through the API's own listener, behind one trusted proxy hop, so that each report's address is the one X-Forwarded-For names.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { REPORTS_ALL_MINUTE, startApi } from './api.ts'
import { loadConfig } from './core.ts'

const PORT = 20000 + Math.floor(Math.random() * 20000)
const dir = mkdtempSync(join(tmpdir(), 'qed-csp-limiter-'))
let api: ReturnType<typeof startApi>
beforeAll(() => { api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT), QED_PRESENTATION: '1', QED_TRUST_PROXY_HOPS: '1' })) })
afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })

const send = (ip: string): Promise<number> => fetch(`http://127.0.0.1:${PORT}/api/csp-report`, { method: 'POST', headers: { 'content-type': 'application/csp-report', 'x-forwarded-for': ip }, body: JSON.stringify({ 'csp-report': { 'violated-directive': 'style-src-attr' } }) }).then((r) => r.status)

describe('R17 FIX-CLAIMS item 2: the CSP report limiter past 5,000 addresses', () => {
  it('5,001 distinct addresses in one minute: every report is answered 204, the last one too (it was 500); no more are logged than the limit for everyone', async () => {
    const log = await import('./log.ts')
    const spy = vi.spyOn(log, 'log').mockImplementation(() => undefined)
    const start = Date.now()
    const ips = Array.from({ length: 5001 }, (_, i) => `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`)
    const statuses: number[] = []
    for (let b = 0; b < 5000; b += 100) statuses.push(...await Promise.all(ips.slice(b, b + 100).map(send)))
    statuses.push(await send(ips[5000]!))                       // the 5,001st address
    statuses.push(await send(ips[0]!), await send('10.255.255.255'))   // and after it, one seen before and one new
    const minutes = Math.floor((Date.now() - start) / 60_000) + 1
    expect(statuses[5000], 'the 5,001st address').toBe(204)
    expect(statuses.filter((s) => s !== 204), 'every report is answered 204').toEqual([])
    const logged = spy.mock.calls.filter((c) => c[2] === 'csp-violation').length
    expect(logged).toBeGreaterThan(0)
    expect(logged).toBeLessThanOrEqual(REPORTS_ALL_MINUTE * minutes)  // the limit for everyone still keeps the log
    spy.mockRestore()
  }, 120_000)
})
