/**
 * Sumsub behind the Screening port (the vendor adapter): conformance against its simulator, loopback only, no real token. It holds what an asynchronous vendor with
 * no idempotency and no lookup by QED's key needs: a screening is `pending` until the review completes (never read as clear), the signed request is checked by the
 * provider's documented scheme, and a credential proves nothing so the adapter cannot be selected outside the simulator.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { idempotencyKey } from '../ports/common.ts'
import type { ScreeningPort } from '../ports/screening.ts'
import type { SimHost } from '../../sim/host.ts'
import type { SumsubSim } from '../../sim/sumsub/index.ts'
import { abilities, adapter, proveCredential } from './sumsub/index.ts'
import { selectFlavour, FlavourRefused } from './select.ts'
import { against, simHostWithAll } from './test-support.ts'

let host: SimHost
let sim: SumsubSim
beforeAll(async () => { host = await simHostWithAll(); sim = host.provider<SumsubSim>('sumsub') })
afterAll(async () => { await host.close() })
beforeEach(() => { host.reset(); sim.now = Date.now })

const port = (secret: string | null = null, now?: () => number, settings: Record<string, string> = {}): ScreeningPort => against(host, 'sumsub', { secret, now, settings }).ports.screening as ScreeningPort
const req = (n: string, name: string, o: { subjectRef?: string; lists?: ('sanctions' | 'pep' | 'adverse-media')[]; dob?: string | null } = {}) => ({ subject: { name, accountRef: o.subjectRef ?? `subject_${n}`, institution: null, country: null, email: null, phone: null, dateOfBirth: o.dob ?? null }, lists: o.lists ?? ['sanctions'], idempotencyKey: idempotencyKey(`scr:${n}-00000001`) })

describe('Sumsub behind the Screening port', () => {
  it('creates the applicant, requests the check, and answers pending until the review completes; pending is never clear', async () => {
    const r = await port().screen(req('a', 'Joelamltest Red'))
    expect(r).toMatchObject({ outcome: 'pending', listsVersion: 'sumsub' })
    expect(sim.applicants[0]).toMatchObject({ externalUserId: 'subject_a', name: 'Joelamltest Red', reviewStatus: 'pending' })
    expect((await port().getResult(r.screeningId)).outcome).toBe('pending')
    sim.finish(r.screeningId)
    const done = await port().getResult(r.screeningId)
    expect(done.outcome).toBe('match')
    expect(done.hits).toEqual([{ listId: 'sumsub', entryRef: 'hit-1', matchedName: 'Joelamltest Red', basis: 'vendor-hit' }])
  })
  it('reads Sumsub\'s documented sandbox names: RED is a match, YELLOW a possible match, GREEN clear (with hits shown as resolved), no hit is clear', async () => {
    const want: [string, string, number][] = [['Joelamltest Red', 'match', 1], ['Joelamltest Yellow', 'possible-match', 1], ['Joelamltest Testpep', 'match', 1], ['Joelamltest Testsanc', 'match', 1], ['Joelamltest GreenWithHits', 'clear', 1], ['Margaret Hollowell', 'clear', 0]]
    for (const [i, [name, outcome, hits]] of want.entries()) {
      const r = await port().screen(req(`n${i}`, name)); sim.finish(r.screeningId)
      const d = await port().getResult(r.screeningId)
      expect([name, d.outcome, d.hits?.length]).toEqual([name, outcome, hits])
    }
  })
  it('a second screening of the same subject re-checks the same applicant; watch re-checks for ongoing monitoring and refuses an unknown subject', async () => {
    const a = await port().screen(req('b', 'Margaret Hollowell', { subjectRef: 'subj_same' })), b = await port().screen(req('c', 'Margaret Hollowell', { subjectRef: 'subj_same' }))
    expect(b.screeningId).toBe(a.screeningId)
    expect(sim.applicants).toHaveLength(1)
    expect(sim.applicants[0]!.checks).toBe(2)
    expect((await port().watch({ subjectRef: 'subj_same', idempotencyKey: idempotencyKey('wat:a-00000001') })).watchId).toBe(a.screeningId)
    await expect(port().watch({ subjectRef: 'nobody', idempotencyKey: idempotencyKey('wat:b-00000001') })).rejects.toMatchObject({ kind: 'refused' })
  })
  it('the request is signed as documented: a wrong secret, a stale clock or a wrong token is refused and nothing is created', async () => {
    await expect(port('sim-app-token-0001:another-secret-key').screen(req('d', 'Margaret Hollowell'))).rejects.toMatchObject({ kind: 'refused' })
    await expect(port(null, () => Date.now() - 5 * 60_000).screen(req('e', 'Margaret Hollowell'))).rejects.toMatchObject({ kind: 'refused' })
    await expect(port('other-app-token-0001:sim-secret-key-0001').screen(req('f', 'Margaret Hollowell'))).rejects.toMatchObject({ kind: 'refused' })
    expect(sim.applicants).toHaveLength(0)
  })
  it('sends nothing for a one-word name, a bad birth date or no list; a cut connection after it acted is in doubt and there is NO lookup by QED\'s key', async () => {
    for (const bad of [req('g', 'Madonna'), req('h', 'Margaret Hollowell', { dob: '02/02/1982' }), req('i', 'Margaret Hollowell', { lists: [] })]) await expect(port().screen(bad)).rejects.toMatchObject({ kind: 'refused' })
    expect(host.seen.sumsub ?? 0).toBe(0)
    host.fault('sumsub', { kind: 'status', status: 429, text: '{}' })
    await expect(port().screen(req('j', 'Margaret Hollowell'))).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(abilities.lookupByReference).toBe(false)
    expect(against(host, 'sumsub').lookup).toBeUndefined()
  })
  it('after a re-check it accepts only a review newer than the request, never the stale completed one', async () => {
    const a = await port().screen(req('u', 'Joelamltest Red', { subjectRef: 'subj_stale' })); sim.finish(a.screeningId)
    sim.keepStaleReview = true
    const b = await port().screen(req('v', 'Joelamltest Red', { subjectRef: 'subj_stale' }))
    expect(b.outcome).toBe('pending') // the old RED review is still what the status shows
    sim.keepStaleReview = false; sim.finish(a.screeningId)
    expect((await port().getResult(a.screeningId)).outcome).toBe('match')
  })
  it('a create whose answer was lost is resolved by looking the applicant up by externalUserId, and no second applicant is made', async () => {
    host.fault('sumsub', { kind: 'delay', ms: 0 }) // the existence check passes
    host.fault('sumsub', { kind: 'drop-after' }) // the create acts and the answer is cut
    const r = await port().screen(req('w', 'Margaret Hollowell'))
    expect(sim.applicants).toHaveLength(1)
    expect(r.screeningId).toBe(sim.applicants[0]!.id)
    expect(sim.applicants[0]!.reviewStatus).toBe('pending')
  })
  it('asks only for lists the configured level covers (sanctions only, until the owner says more)', async () => {
    await expect(port().screen(req('x', 'Margaret Hollowell', { lists: ['sanctions', 'pep'] }))).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/level/) })
    expect(host.seen.sumsub ?? 0).toBe(0)
    await expect(port(null, undefined, { levelCovers: 'sanctions,pep' }).screen(req('y', 'Margaret Hollowell', { lists: ['sanctions', 'pep'] }))).resolves.toMatchObject({ outcome: 'pending' })
  })
  it('proves nothing from a credential, has no test environment, and so is refused outside the simulator', () => {
    expect(proveCredential('anything-at-all:whatever-123456')).toBe('unknown')
    expect(adapter.flavours['test-environment']).toBeNull() // `sbx:` is not documented on any Sumsub page read (app-tokens, authentication, about-sumsub-api, sandbox, go-live), 10 Dec 2026
    expect(adapter.flavours.live).toBeNull()
    const o = { simulatorOrigin: host.origin }
    expect(selectFlavour(adapter, 'paper', o).flavour).toBe('simulator')
    expect(selectFlavour(adapter, 'sandbox', o).flavour).toBe('simulator')
    expect(() => selectFlavour(adapter, 'sandbox', { ...o, secret: 'sbx-token-12345678:secret-key-12345678' })).toThrow(FlavourRefused)
    expect(() => selectFlavour(adapter, 'live', { ...o, secret: 'prd-token-12345678:secret-key-12345678' })).toThrow(FlavourRefused)
    expect(() => selectFlavour(adapter, 'live', o)).toThrow(FlavourRefused) // closed in live mode
  })
})
