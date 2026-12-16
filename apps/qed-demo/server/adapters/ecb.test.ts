/**
 * The ECB adapter's conformance (ADR-3 section 8), against its simulator on every run: the documented file parses to the Market data port's
 * reference rate set; every way the file can be wrong refuses; it offers no quote or bars; the attribution the ECB's terms require comes with every set;
 * the entitlement is read from the rights register; nothing but the file's own address is reachable. The real file is NOT fetched by any test
 * (loopback only); its structure was read once from the ECB's own address on 10 Dec 2026 (see the adapter's header).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { PROVIDER_RIGHTS } from '../../shared/price-rights.ts'
import type { MarketDataPort } from '../ports/market-data.ts'
import type { SimHost } from '../../sim/host.ts'
import type { EcbSim } from '../../sim/ecb/index.ts'
import { fileText, FIXTURE_DATE, FIXTURE_RATES } from '../../sim/ecb/index.ts'
import { ECB_REGISTER_ID, parseEcbFile } from './ecb/index.ts'
import { outboundLog } from './outbound.ts'
import { against, simHostWithAll } from './test-support.ts'

let host: SimHost
let sim: EcbSim
let port: MarketDataPort
beforeAll(async () => { host = await simHostWithAll(); sim = host.provider<EcbSim>('ecb'); port = against(host, 'ecb').ports['market-data'] as MarketDataPort })
afterAll(async () => { await host.close() })
beforeEach(() => { host.reset(); outboundLog.length = 0 })

describe('ECB reference rates behind the Market data port', () => {
  it('reads the documented file into one dated set, rates kept as the text the ECB published', async () => {
    const set = await port.referenceRates()
    expect(set.provider).toBe(ECB_REGISTER_ID)
    expect(set.base).toBe('EUR')
    expect(set.date).toBe(FIXTURE_DATE)
    expect(set.rates).toEqual(FIXTURE_RATES)
    expect(typeof set.rates.INR).toBe('string')
    expect(set.attribution.text).toMatch(/European Central Bank/)
    expect(set.attribution.url).toMatch(/^https:\/\/www\.ecb\.europa\.eu\//)
  })
  it('the register entry exists, cites the ECB\'s terms, and says the use is conditional on attribution', async () => {
    const r = PROVIDER_RIGHTS[ECB_REGISTER_ID]!
    expect(r.class).toBe('published')
    expect(r.licence).toMatch(/cited as the source/)
    expect(r.licence).toMatch(/strongly discouraged/)
    expect(r.attribution?.text).toMatch(/European Central Bank/)
    expect(await port.entitlement('display')).toEqual({ status: 'conditional', condition: r.rights.display.condition })
    expect((await port.entitlement('storage')).status).toBe('permitted')
    expect((await port.entitlement('derived')).condition).toMatch(/not used to price/)
  })
  it('offers no quote and no bars', async () => {
    await expect(port.quote('EURUSD')).rejects.toMatchObject({ name: 'CallFailure', kind: 'refused' })
    await expect(port.bars('EURUSD', '2026-01-01', '2026-01-02')).rejects.toMatchObject({ kind: 'refused' })
  })
  it('every way the file can be wrong refuses, never guesses', async () => {
    const bad: [string, string][] = [
      ['two dates', fileText('2026-01-02', { USD: '1.2000' }).replace('</Cube>\n\t</Cube>', "</Cube>\n\t\t<Cube time='2026-01-01'>\n\t\t\t<Cube currency='JPY' rate='150'/>\n\t\t</Cube>\n\t</Cube>")],
      ['no date', fileText('2026-01-02', { USD: '1.2000' }).replace("<Cube time='2026-01-02'>", '<Cube>')],
      ['an impossible date', fileText('2026-02-30', { USD: '1.2000' })],
      ['a zero rate', fileText('2026-01-02', { USD: '0.0000' })],
      ['a negative rate', fileText('2026-01-02', { USD: '-1.2' })],
      ['a rate with an exponent', fileText('2026-01-02', { USD: '1e3' })],
      ['a rate that is words', fileText('2026-01-02', { USD: 'NaN' })],
      ['a repeated currency', fileText('2026-01-02', { USD: '1.2000' }).replace("<Cube currency='USD' rate='1.2000'/>", "<Cube currency='USD' rate='1.2000'/><Cube currency='USD' rate='1.3000'/>")],
      ['the euro against itself', fileText('2026-01-02', { EUR: '1.0000' })],
      ['a sender that is not the ECB', fileText('2026-01-02', { USD: '1.2' }).replace('European Central Bank', 'Somebody Else')],
      ['a document type', `<!DOCTYPE x [<!ENTITY a "b">]>${fileText('2026-01-02', { USD: '1.2' })}`],
      ['no rates', fileText('2026-01-02', {})],
      ['a rate line in another form', fileText('2026-01-02', { USD: '1.2' }).replace("rate='1.2'", "rate=\"1.2\"")],
      ['far too large', fileText('2026-01-02', { USD: '1.2' }) + ' '.repeat(100_001)],
      ['not xml at all', '<html>maintenance</html>'],
    ]
    for (const [name, text] of bad) {
      sim.body = text
      await expect(port.referenceRates(), name).rejects.toMatchObject({ name: 'CallFailure', kind: 'refused' })
      expect(() => parseEcbFile(text), name).toThrow()
    }
  })
  it('an HTTP 5xx is in doubt; a connection cut after connecting is in doubt, never not sent', async () => {
    host.fault('ecb', { kind: 'status', status: 503 })
    await expect(port.referenceRates()).rejects.toMatchObject({ kind: 'in-doubt', detail: { status: 503 } })
    host.fault('ecb', { kind: 'refuse-before' })
    await expect(port.referenceRates()).rejects.toMatchObject({ kind: 'in-doubt' }) // a cut after connecting is never "not sent": only a refused connection is (adapters/http.ts)
  })
  it('reaches only the file\'s own origin, and only with GET', async () => {
    await port.referenceRates()
    expect(outboundLog).toEqual([{ adapter: 'ecb', origin: host.origin, method: 'GET' }])
  })
  it('the simulator answers 404 for any other path, as the ECB does', async () => {
    const r = await fetch(`${host.urlOf('ecb')}/stats/eurofxref/eurofxref-hist.xml`)
    expect(r.status).toBe(404)
  })
})
