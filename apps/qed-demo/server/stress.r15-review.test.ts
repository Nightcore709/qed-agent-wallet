/**
 * R15 FIN-A review of the household stress view (server/stress-model.ts, server/stress.ts, shared/shock.ts). Same-model-family reviewer,
 * not an external audit. Expected values are computed here from the reference rates' stated mids by the worst case's own written rule
 * (rupees floored, then 10% off, floored), not by calling countedValue; durations against docs/research/qed-math-formal/r15-fin-a/derive.py
 * (out5). A failing test is a finding, kept failing. All inputs are SYNTHETIC.
 */
import { describe, expect, it } from 'vitest'
import { ensureCurrencyAccounts } from './fx.ts'
import { referenceRates } from './fx-rates.ts'
import { DEFAULT_OPENING } from './household.ts'
import { ensureAccount, post } from './ledger.ts'
import { instrument } from './registry.ts'
import { stressView } from './stress.ts'
import { exactRateChange, modifiedDuration, SCENARIOS } from './stress-model.ts'
import { makeKit } from './testkit.ts'

const AT = Date.parse('2026-11-28T09:00:00Z')
let n = 0
const credit = (k: ReturnType<typeof makeKit>, account: string, c: string, minor: bigint) => post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'test', ref: `st:${n++}`, memo: 'synthetic', lines: [{ account, amount: minor }, { account: `fx:${c}`, amount: -minor }] })

describe('(2) the foreign part of the shocked worst case, exactly (a dollar balance and dollar proceeds, an HKD balance, a CNH balance on a synthetic rate)', () => {
  const k = makeKit({ start: AT, opening: { ...DEFAULT_OPENING, card: 0, personalLoan: 0, homeLoan: 0 } })
  for (const c of ['USD', 'HKD', 'CNH'] as const) ensureCurrencyAccounts(k.db, k.userId, c)
  ensureAccount(k.db, k.userId, 'recv:USD', 'asset', 'USD', 'US dollars from a sale, on their way', true)
  credit(k, 'bank:USD', 'USD', 10_000n); credit(k, 'recv:USD', 'USD', 5_000n); credit(k, 'bank:HKD', 'HKD', 100_000n); credit(k, 'bank:CNH', 'CNH', 50_000n)
  const v = stressView(k.ctx, k.userId, AT)
  const refs = referenceRates(k.market, AT)
  /** The worst case's rule written out: rupee paise of `held` minor units at mid x (1 + up), floored; then the currency's haircut off (12% for both, R17 G-RATES), floored. */
  const counted = (c: 'USD' | 'HKD', held: bigint, up: { n: bigint; d: bigint }): bigint => { const m = refs.get(c)!.mid; const paise = (held * m.n * up.n * 100n) / (m.d * up.d * 100n); return (paise * 8_800n) / 10_000n }
  const one = { n: 1n, d: 1n }, weak = { n: 11n, d: 10n }, strong = { n: 9n, d: 10n }
  it('a weaker rupee (each currency 10% dearer) raises the worst case by exactly the dollars\' and the HKD\'s rise; the synthetic CNH adds nothing', () => {
    const s = v.scenarios.find((x) => x.id === 'rupee-weak')!
    const rise = counted('USD', 15_000n, weak) - counted('USD', 15_000n, one) + counted('HKD', 100_000n, weak) - counted('HKD', 100_000n, one)
    expect(rise).toBeGreaterThan(0n)
    expect(BigInt(s.worst.after - s.worst.before)).toBe(rise)
  })
  it('a stronger rupee lowers it by exactly the same rule', () => {
    const s = v.scenarios.find((x) => x.id === 'rupee-strong')!
    const fall = counted('USD', 15_000n, one) - counted('USD', 15_000n, strong) + counted('HKD', 100_000n, one) - counted('HKD', 100_000n, strong)
    expect(BigInt(s.worst.before - s.worst.after)).toBe(fall)
  })
  it('the sign on every line: a weaker rupee is a gain (negative loss) on each foreign line; the CNH line cannot be stressed; a share shock moves none of them', () => {
    const weakS = v.scenarios.find((x) => x.id === 'rupee-weak')!
    for (const l of weakS.lines.filter((x) => x.classId === 'foreign-cash')) {
      if (l.id === 'foreign:CNH') expect(l.value).toBeNull()
      else expect(l.loss!).toBeLessThan(0)
    }
    const india = v.scenarios.find((x) => x.id === 'india-20')!
    expect(india.worst.after).toBe(india.worst.before)
  })
})

describe('(3) the rate shock: duration against exact repricing (derive.py out5, at 28 Nov 2026)', () => {
  const k = makeKit({ start: AT })
  it('the bond\'s modified duration is 6.9800 years and the bill\'s 0.2246, as recomputed independently', () => {
    expect(modifiedDuration(instrument(k.db, 'gsec:GS2036')!.meta.debt!, Date.parse('2026-11-28T00:00:00Z'))).toBeCloseTo(6.980021, 4)
    expect(modifiedDuration(instrument(k.db, 'gsec:TB91')!.meta.debt!, Date.parse('2026-11-28T00:00:00Z'))).toBeCloseTo(0.224639, 4)
  })
  it('for +2 points the estimate overstates the bond\'s loss by 1.15 points (13.96% against 12.81% exact) and the bill\'s by 0.002', () => {
    expect(-exactRateChange(instrument(k.db, 'gsec:GS2036')!.meta.debt!, Date.parse('2026-11-28T00:00:00Z'), 2) * 100).toBeCloseTo(12.814331, 3)
    expect(-exactRateChange(instrument(k.db, 'gsec:TB91')!.meta.debt!, Date.parse('2026-11-28T00:00:00Z'), 2) * 100).toBeCloseTo(0.447268, 3)
  })
  it('FINDING R15-FA-20 (Low): where the rate shock is described, it says the estimate is approximate AND that it overstates the loss for a rise (FAILS today: only "about")', () => {
    const how = SCENARIOS.find((s) => s.id === 'rates-2')!.says.map((x) => `${x.how} ${x.source}`).join(' ')
    expect(how).toMatch(/about/)
    expect(how).toMatch(/overstat|more than (the )?exact|errs/i)
  })
})

describe('(1) FINDING R15-FA-21 (Low): "each holding falls by the limit the worst case already allows" is not what the worst case allows for a US share', () => {
  // The worst case counts a US share as nothing (valuation.ts worstCase: "counts zero here"), so the fall it allows is 100%. The scenario
  // applies the share's own illustrative limit instead (limit.xus:SPY, 30%), so it says a US share falls 30% "by the limit the worst case
  // already allows", which is a second figure under the worst case's name. Either the line falls 100% or the scenario says it does not.
  it('a US share falls by 100% in the own-limit scenario, as the worst case counts it (FAILS today: -30%)', () => {
    const k = makeKit({ start: Date.parse('2026-11-18T16:00:00Z') })
    const sb = instrument(k.db, 'xus:SPY')!.base_asset
    ensureAccount(k.db, k.userId, 'pos:xus:SPY', 'asset', sb, 'SPY', true); ensureAccount(k.db, k.userId, `trade:${sb}`, 'trading', sb, 'Trade SPY', false)
    post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'test', ref: 'spy', memo: 'synthetic', lines: [{ account: 'pos:xus:SPY', amount: 2n }, { account: `trade:${sb}`, amount: -2n }] })
    for (const [t, p] of [['bid', '500.00'], ['ask', '500.05']] as const) k.market.update({ instrumentId: 'xus:SPY', type: t, price: p, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' })
    const line = stressView(k.ctx, k.userId, k.clock.now()).scenarios.find((s) => s.id === 'own-limit')!.lines.find((l) => l.id === 'xus:SPY')!
    expect(line.value).not.toBeNull()
    expect(line.changePpm).toBe(-1_000_000)
  })
})

describe('(5) a negative net position: the sentence still reads truthfully', () => {
  it('the example household (loans larger than what it holds): from a negative figure to a lower one, "less" when the loss is positive', () => {
    const k = makeKit({ start: AT })
    k.nav('amfi:120716', '2026-11-27', '205.0000')
    const base = instrument(k.db, 'amfi:120716')!.base_asset
    ensureAccount(k.db, k.userId, 'pos:amfi:120716', 'asset', base, 'fund', true); ensureAccount(k.db, k.userId, `trade:${base}`, 'trading', base, 'trade', false)
    post(k.db, { userId: k.userId, ts: AT, kind: 'test', ref: 'mf', memo: 'synthetic', lines: [{ account: 'pos:amfi:120716', amount: 1_000_000n }, { account: `trade:${base}`, amount: -1_000_000n }] })
    const s = stressView(k.ctx, k.userId, AT).scenarios.find((x) => x.id === 'india-20')!
    expect(s.before).toBeLessThan(0)
    expect(s.loss).toBeGreaterThan(0)
    expect(s.plain).toMatch(/would go from −₹.* to −₹.* \(₹.* less\)/)
  })
})
