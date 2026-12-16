/**
 * maxOrder against the real preview, on random households (R15): a US share (whole shares), a crypto pair (fractional quantities) and a government
 * bond (lots of 100). For each, on a household with a random bank balance and a random floor: the figure and the figure less one minor unit are
 * accepted by the real preview with nothing for the owner to accept knowingly; one minor unit above is not clean (refused, or its signed document
 * carries the acknowledgement). The figure never exceeds the money that pays for it.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { maxOrder } from './capacity.ts'
import { saveProfile } from './household.ts'
import { previewAction } from './owner.ts'
import { confirmPrepared } from './us-test-helpers.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { type Kit, makeKit } from './testkit.ts'

const WED_11_NY = Date.parse('2026-11-18T16:00:00Z')
async function verdict(k: Kit, id: string, amount: bigint, extra: Record<string, unknown>): Promise<'clean' | 'needs-acknowledgement' | 'refused'> {
  try {
    const p = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: id, side: 'buy', amount: Number(amount), ...extra })
    if (p.refusal) return 'refused'
    // R17 (P8): belowFloorWithLaterDues is the second floor figure's acknowledgement: a purchase that needs it needs the owner's word like the others
    const ack = (JSON.parse(p.document) as { acknowledged: { belowFloor: boolean; intoReserve: boolean; belowFloorWithLaterDues?: boolean } }).acknowledged
    return ack.belowFloor || ack.intoReserve || ack.belowFloorWithLaterDues ? 'needs-acknowledgement' : 'clean'
  } catch { return 'refused' }
}
async function check(k: Kit, id: string, extra: Record<string, unknown>): Promise<void> {
  const c = await maxOrder(k.ctx, k.userId, id, 'buy', k.clock.now())
  const max = BigInt(c.max)
  if (max === 0n) return
  expect(await verdict(k, id, max, extra), `${id} at the figure ${max}`).toBe('clean')
  if (max > 1n) expect(await verdict(k, id, max - 1n, extra), `${id} one below ${max}`).toBe('clean')
  expect(await verdict(k, id, max + 1n, extra), `${id} one above ${max}`).not.toBe('clean')
}
const household = fc.record({ bank: fc.integer({ min: 20_000_000, max: 150_000_000 }), line: fc.integer({ min: 10_000_000, max: 70_000_000 }) })

describe('maxOrder against the real preview, on random households', () => {
  it('a US share', async () => {
    await fc.assert(fc.asyncProperty(household, fc.integer({ min: 1_000, max: 9_000 }), async (h, dollars) => {
      const k = makeKit({ start: WED_11_NY, opening: { bank: h.bank, fd: 0, card: 12_000_000, personalLoan: 30_000_000, homeLoan: 200_000_000 } }); saveProfile(k.db, k.userId, { line: h.line })
      for (const [t, p] of [['bid', '500.00'], ['ask', '500.05']] as const) k.market.update({ instrumentId: 'xus:SPY', type: t, price: p, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' })
      const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: `${dollars}.00`, fixed: 'buy' }); confirmPrepared(k, q); convertApproved(k.ctx, k.userId, q.approvalId)
      await check(k, 'xus:SPY', { type: 'market' })
    }), { numRuns: 6, seed: 11 })
  }, 120_000)
  it('a crypto pair (fractional quantity)', async () => {
    await fc.assert(fc.asyncProperty(household, async (h) => {
      const k = makeKit({ opening: { bank: h.bank, fd: 0, card: 12_000_000, personalLoan: 30_000_000, homeLoan: 200_000_000 } }); saveProfile(k.db, k.userId, { line: h.line })
      k.btc(6_600_000)
      k.book('coindcx:BTCINR', [['6599000', '0.5'], ['6598000', '0.5']], [['6601000', '0.5'], ['6602000', '0.5']])
      await check(k, 'coindcx:BTCINR', { type: 'market', maxSlippageBps: 100 })
    }), { numRuns: 6, seed: 12 })
  }, 120_000)
  it('the government bond (lots of 100)', async () => {
    await fc.assert(fc.asyncProperty(household, async (h) => {
      const k = makeKit({ opening: { bank: h.bank, fd: 0, card: 12_000_000, personalLoan: 30_000_000, homeLoan: 200_000_000 } }); saveProfile(k.db, k.userId, { line: h.line })
      k.quote('gsec:TB91', 'bid', '98.40'); k.quote('gsec:TB91', 'ask', '98.45')
      await check(k, 'gsec:TB91', { type: 'market' })
    }), { numRuns: 6, seed: 13 })
  }, 120_000)
})
