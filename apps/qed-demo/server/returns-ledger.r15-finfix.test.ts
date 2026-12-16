/**
 * R15-FA-19: one allocation rule for a lot's cost everywhere, the ledger's (ledger.ts openLotCost), because the ledger is the
 * record. The returns module (us-returns.ts computeReturns, behind GET /api/grow/returns and the US returns) now calls it.
 * Property: for random lots and sale sequences, the returns module's open cost, realised cost and realised gain equal what the
 * ledger's lots give (openLot, consumeLots, openCost) to the minor unit, for an Indian share, a US share and a fund (units in
 * atoms). Purchase charges are inside a lot's cost and sale charges come off its proceeds, in both. SYNTHETIC.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { consumeLots, openCost, openLot } from './ledger.ts'
import { makeKit } from './testkit.ts'
import { computeReturns } from './us-returns.ts'

const KINDS = [['an Indian share', 'xchg:NIFTYBEES'], ['a US share', 'xus:SPY'], ['a fund', 'amfi:120716']] as const
type Step = { buy: boolean; qty: bigint; amount: bigint; fee: bigint }
const step = fc.record({ buy: fc.boolean(), qty: fc.bigInt({ min: 1n, max: 5_000n }), amount: fc.bigInt({ min: 1n, max: 50_000_000n }), fee: fc.bigInt({ min: 0n, max: 5_000n }) })

describe('R15-FA-19: the returns module and the ledger allocate a lot\'s cost by the same rule', () => {
  for (const [what, id] of KINDS) {
    it(`property, ${what}: open cost, realised cost and realised gain agree to the minor unit`, () => {
      fc.assert(fc.property(fc.array(step, { minLength: 1, maxLength: 12 }), (steps: Step[]) => {
        const k = makeKit()
        const fills: Parameters<typeof computeReturns>[0]['fills'] = []
        let held = 0n, ledgerRealised = 0n, ledgerCostOut = 0n, proceedsNet = 0n
        steps.forEach((s, n) => {
          const ts = 1_000 + n
          if (s.buy || held === 0n) {
            openLot(k.db, k.userId, id, s.qty, s.amount + s.fee, ts, `e${n}`)
            fills.push({ id: `f${n}`, ts, instrumentId: id, side: 'buy', qty: s.qty, amountCents: s.amount, feeCents: s.fee })
            held += s.qty
            return
          }
          const qty = s.qty < held ? s.qty : held
          const fee = s.fee < s.amount ? s.fee : 0n
          const net = s.amount - fee
          const cost = consumeLots(k.db, k.userId, id, qty, net, ts, `e${n}`)
          ledgerCostOut += cost; ledgerRealised += net - cost; proceedsNet += net
          fills.push({ id: `f${n}`, ts, instrumentId: id, side: 'sell', qty, amountCents: s.amount, feeCents: fee })
          held -= qty
        })
        const r = computeReturns({ fills, events: [], pool: [], now: 10_000, values: {}, rate: null, home: 'native' } as never)
        const h = r.holdings.find((x) => x.instrumentId === id)!
        const open = openCost(k.db, k.userId, id).cost
        expect(h.costUsd).toBe(open)
        expect(h.realisedUsd).toBe(ledgerRealised)
        expect(proceedsNet - h.realisedUsd).toBe(ledgerCostOut) // the realised cost
      }), { numRuns: 200, seed: 20261128 })
    })
  }
})
