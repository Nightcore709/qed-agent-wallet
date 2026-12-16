/**
 * The Card port's directions (decision O-22, 10 Dec 2026): an operation that can only reduce what can move (freezing a card, declining an
 * online check, removing a wallet token) is PROTECTIVE and needs what today's emergency stop needs; anything else needs a signed approval.
 * The port declares each change's direction, and these tests fail if a protective one could raise anything: by its request's type (only a
 * reference to the object it acts on), and by what it does at the provider (through the simulator, over the real adapter).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { against, simHostWithAll } from '../adapters/test-support.ts'
import type { SimHost } from '../../sim/host.ts'
import type { LithicSim } from '../../sim/lithic/index.ts'
import { money } from '../../shared/currency.ts'
import { contentHash } from '../../shared/sha256.ts'
import { idempotencyKey } from './common.ts'
import { cardCallKey, DIRECTIONS, PORT, PROTECTIVE, type CardPort } from './card.ts'

describe('every change of the card port has a direction (O-22)', () => {
  it('each change is protective or approved, no read has one, and the protective ones are exactly freeze, declining a check and removing a token', () => {
    expect(Object.keys(DIRECTIONS).sort()).toEqual([...PORT.changes].sort())
    for (const r of PORT.reads) expect(DIRECTIONS[r as keyof typeof DIRECTIONS], r).toBeUndefined()
    expect([...PROTECTIVE].sort()).toEqual(['declineChallenge', 'freeze', 'removeToken'])
    expect(Object.entries(DIRECTIONS).filter(([, d]) => d === 'protective').map(([o]) => o).sort()).toEqual([...PROTECTIVE].sort())
    // and the framework is told the same set (ports/common.ts PortDef.protective)
    expect([...(PORT.protective ?? [])].sort()).toEqual([...PROTECTIVE].sort())
  })
  it('a protective operation\'s request names only the object it acts on: no amount, limit, period, wallet, answer or details', () => {
    const src = readFileSync(join(import.meta.dirname, 'card.ts'), 'utf8')
    for (const op of PROTECTIVE) {
      const line = new RegExp(`^  ${op}\\(req: Keyed<\\{ (\\w+): ProviderRef \\}>\\): Promise<`, 'm').exec(src)
      expect(line, `${op} takes one reference and nothing else`).not.toBeNull()
      expect(['cardId', 'challengeId', 'tokenId']).toContain(line![1])
    }
  })
})

describe('a protective operation can raise nothing at the provider (through the adapter and the simulator)', () => {
  let host: SimHost, sim: LithicSim
  beforeAll(async () => { host = await simHostWithAll(); sim = host.provider<LithicSim>('lithic') })
  afterAll(async () => { await host.close() })
  beforeEach(() => { host.reset() })
  let n = 0
  const k = (op: string, t: string | null = null) => idempotencyKey(cardCallKey(op, t, `p${String(++n).padStart(7, '0')}`))
  const port = (): CardPort => against(host, 'lithic').ports.card as CardPort
  const usd = (c: number) => money('USD', c)
  const card = async () => {
    const details = { givenName: 'Test', familyName: 'Holder', email: 'holder@example.com', phone: '+15555550100', address: { line1: '1 Main Street', line2: null, city: 'New York', region: 'NY', postalCode: '10001', country: 'USA' } }
    const h = await port().createCardholder({ personRef: 'usr_p', details, detailsHash: contentHash(details), idempotencyKey: k('createCardholder') })
    return port().issueCard({ cardholderId: h.cardholderId, kind: 'virtual', spendLimit: null, spendLimitPeriod: null, idempotencyKey: k('issueCard') })
  }
  it('a freeze declines the next purchase, and freezing a frozen card leaves it frozen (it never opens one)', async () => {
    const c = await card()
    expect((await port().freeze({ cardId: c.cardId, idempotencyKey: k('freeze', c.cardId) })).state).toBe('frozen')
    expect((await port().freeze({ cardId: c.cardId, idempotencyKey: k('freeze', c.cardId) })).state).toBe('frozen')
    expect(await port().testPurchase({ cardId: c.cardId, amount: usd(5_00), merchant: 'GROCER', idempotencyKey: k('testPurchase', c.cardId) })).toMatchObject({ state: 'declined', declineReason: 'card-frozen' })
  })
  it('declining a check declines it; removing a token removes it; neither changes the card', async () => {
    const c = await card()
    const ch = await port().testChallenge({ cardId: c.cardId, amount: usd(40_00), merchant: 'CHALLENGE SHOP', idempotencyKey: k('testChallenge', c.cardId) })
    expect((await port().declineChallenge({ challengeId: ch.challengeId, idempotencyKey: k('declineChallenge', ch.challengeId) })).state).toBe('declined')
    const t = await port().testWalletToken({ cardId: c.cardId, wallet: 'apple-pay', idempotencyKey: k('testWalletToken', c.cardId) })
    expect((await port().removeToken({ tokenId: t.tokenId, idempotencyKey: k('removeToken', t.tokenId) })).state).toBe('removed')
    expect((await port().getCard(c.cardId)).state).toBe('active')
    expect(sim.authentications[0]!.authentication_result).toBe('DECLINE')
  })
})
