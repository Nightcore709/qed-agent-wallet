/**
 * The Travel rule port over QED's own simulated contract. It has no provider, so the tests hold the data rules and the failure handling, and that the transfer is closed in live mode.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { idempotencyKey } from '../ports/common.ts'
import type { TravelRulePort } from '../ports/travel-rule.ts'
import type { SimHost } from '../../sim/host.ts'
import type { TravelRuleSim } from '../../sim/travelrule-ivms/index.ts'
import { adapter } from './travelrule-ivms/index.ts'
import { FlavourRefused, selectFlavour } from './select.ts'
import { against, simHostWithAll } from './test-support.ts'

let host: SimHost
let sim: TravelRuleSim
beforeAll(async () => { host = await simHostWithAll(); sim = host.provider<TravelRuleSim>('travelrule-ivms') })
afterAll(async () => { await host.close() })
beforeEach(() => host.reset())

const port = (): TravelRulePort => against(host, 'travelrule-ivms').ports['travel-rule'] as TravelRulePort
const party = { name: 'Asha Rao', accountRef: 'acct-1234', institution: null, country: 'IN', email: null, phone: null, dateOfBirth: null }
const send = (n: string, o: Partial<Parameters<TravelRulePort['send']>[0]> = {}) => ({ transferRef: `xfer-${n}`, amount: { instrument: 'USD', exponent: 2, minor: 9_007_199_254_740_993n }, originator: party, beneficiary: { ...party, name: 'Bo Chen', accountRef: 'wallet-77', country: 'SG' }, counterpartyProvider: 'Example VASP', idempotencyKey: idempotencyKey(`trv:${n}-00000001`), ...o })

describe('Travel rule over the simulated contract', () => {
  it('sends the originator and beneficiary data with an exact amount and reads the record\'s state', async () => {
    const r = await port().send(send('a'))
    expect(r).toEqual({ recordId: 'trr_000001', state: 'sent' })
    expect((sim.records[0]!.body.amount as { minor: string }).minor).toBe('9007199254740993')
    sim.respond(r.recordId, 'acknowledged')
    expect(await port().status(r.recordId)).toEqual({ recordId: r.recordId, state: 'acknowledged' })
    await expect(port().status('trr_999999')).rejects.toMatchObject({ kind: 'refused' })
    await expect(port().status('../x')).rejects.toMatchObject({ kind: 'refused' })
  })
  it('sends nothing without both parties\' name, account and two-letter country, a positive amount or a named counterparty', async () => {
    const bad = [send('b', { originator: { ...party, country: 'India' } }), send('c', { beneficiary: { ...party, name: ' ' } }), send('d', { counterpartyProvider: '' }), send('e', { amount: { instrument: 'USD', exponent: 2, minor: 0n } })]
    for (const b of bad) await expect(port().send(b)).rejects.toMatchObject({ kind: 'refused' })
    expect(host.seen['travelrule-ivms'] ?? 0).toBe(0)
  })
  it('has no idempotency and no lookup: a cut connection is in doubt, and the same transfer sent again is a second record', async () => {
    expect(adapter.abilities).toMatchObject({ lookupByReference: false, idempotency: { supported: false } })
    expect(against(host, 'travelrule-ivms').lookup).toBeUndefined()
    host.fault('travelrule-ivms', { kind: 'drop-after' })
    await expect(port().send(send('f'))).rejects.toMatchObject({ kind: 'in-doubt' })
    await port().send(send('f'))
    expect(sim.records).toHaveLength(2)
    host.fault('travelrule-ivms', { kind: 'status', status: 429, text: '{}' })
    await expect(port().send(send('g'))).rejects.toMatchObject({ kind: 'in-doubt' })
  })
  it('is closed in live mode: no provider is chosen, so there is no live and no test flavour', () => {
    const o = { simulatorOrigin: host.origin }
    expect(selectFlavour(adapter, 'paper', o).flavour).toBe('simulator')
    expect(() => selectFlavour(adapter, 'live', { ...o, secret: 'whatever-token-1234' })).toThrow(FlavourRefused)
    expect(adapter.flavours.live).toBeNull()
  })
})
