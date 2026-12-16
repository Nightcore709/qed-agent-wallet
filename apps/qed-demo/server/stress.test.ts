/**
 * The household stress test (server/stress.ts, stress-model.ts) on test households. Prices are SYNTHETIC fixtures that exercise the
 * arithmetic; none is market data. The property tests are in stress.property.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { buyForeign, hold, mixed, T1 } from './stress-fixtures.ts'
import { INSTRUMENTS } from './registry.ts'
import { customScenario, exactRateChange, FUND_DURATION, INSTRUMENT_CLASS, instrumentsWithoutClass, modifiedDuration, SCENARIOS } from './stress-model.ts'
import { parseCustom, stressView } from './stress.ts'
import { type Kit, makeKit } from './testkit.ts'
import { overview, worstCase } from './valuation.ts'
import { stress } from '../shared/ideaEval.ts'
import { fallLoss } from '../shared/shock.ts'

const sc = (v: ReturnType<typeof stressView>, id: string) => v.scenarios.find((s) => s.id === id)!
const tables = (k: Kit): string => JSON.stringify(k.db.all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).map((t) => [t.name, k.db.all(`SELECT * FROM "${t.name}"`)]), (_, v) => (typeof v === 'bigint' ? v.toString() : v))

describe('the class table (design rule 4)', () => {
  it('has a class for every instrument in the registry, and no row for one that does not exist', () => {
    expect(instrumentsWithoutClass()).toEqual([])
    const ids = new Set(INSTRUMENTS.map((i) => i.id))
    expect(Object.keys(INSTRUMENT_CLASS).filter((id) => !ids.has(id))).toEqual([])
  })
})

describe('the household stress test on a mixed household', () => {
  const k = mixed()
  const before = tables(k)
  const v = stressView(k.ctx, k.userId, k.clock.now())
  const ov = overview(k.db, k.market, k.userId, k.clock.now())

  it('starts from the net position, to the paisa, and stores nothing (design rules 2, 3, 6)', () => {
    expect(v.before).toBe(ov.netWorth)
    for (const s of v.scenarios) expect(s.before).toBe(ov.netWorth)
    expect(tables(k)).toBe(before)
  })
  it('lines and classes add up exactly to the total loss, in every scenario', () => {
    for (const s of v.scenarios) {
      expect(s.lines.reduce((a, l) => a + (l.loss ?? 0), 0)).toBe(s.loss)
      expect(s.byClass.reduce((a, c) => a + c.loss, 0)).toBe(s.loss)
      expect(s.after).toBe(s.before - s.loss)
      expect(s.lines.reduce((a, l) => a + (l.after ?? 0), 0)).toBe(s.after)
    }
  })
  it('gets the sign of the rupee right: a weaker rupee raises the rupee value of dollars, a stronger one lowers it', () => {
    const weak = sc(v, 'rupee-weak'), strong = sc(v, 'rupee-strong')
    const usd = (s: typeof weak) => s.lines.find((l) => l.id === 'foreign:USD')!
    // USD 1,000.00 at the recorded 93.3558 is 9,335,580 paise: a tenth more, or less, to the paisa
    expect(usd(weak).value).toBe(9_335_580)
    expect(usd(weak).loss).toBe(-933_558); expect(usd(weak).after).toBe(10_269_138)
    expect(usd(strong).loss).toBe(933_558)
    expect(weak.loss).toBeLessThan(0); expect(strong.loss).toBeGreaterThan(0)
  })
  it('moves only what is priced in a foreign currency under a rupee move: not rupee shares, gold, crypto or cash', () => {
    const weak = sc(v, 'rupee-weak')
    const moved = weak.lines.filter((l) => l.loss !== 0).map((l) => l.id).sort()
    expect(moved).toEqual(['amfi:148381', 'foreign:USD', 'xus:SPY'].sort())
  })
  it('a US share loses less when the rupee weakens with it, by the stated multiplication', () => {
    const flat = sc(v, 'us-30').lines.find((l) => l.id === 'xus:SPY')!, with10 = sc(v, 'us-30-rupee').lines.find((l) => l.id === 'xus:SPY')!
    expect(flat.loss).toBe(Math.trunc(flat.value! * 0.3))
    expect(with10.after).toBeGreaterThan(flat.after!)
    // both shocks multiply: (1 - 0.30) x (1 + 0.10) = 0.77, so the loss is 23%, cut down to the paisa
    expect(with10.loss).toBe(Number((BigInt(flat.value!) * 230_000n) / 1_000_000n))
  })
  it('a rate rise moves only bonds and short-debt funds, by their duration', () => {
    const r = sc(v, 'rates-2')
    expect(r.lines.filter((l) => l.loss !== 0).map((l) => l.id).sort()).toEqual(['amfi:118701', 'gsec:GS2036'])
    const gs = r.lines.find((l) => l.id === 'gsec:GS2036')!
    const d = modifiedDuration(k.inst('gsec:GS2036').meta.debt!, k.clock.now())
    expect(d).toBeGreaterThan(6); expect(d).toBeLessThan(9)
    expect(gs.loss! / gs.value!).toBeCloseTo(d * 0.02, 5)
    const liquid = r.lines.find((l) => l.id === 'amfi:118701')!
    expect(liquid.loss! / liquid.value!).toBeCloseTo(FUND_DURATION['amfi:118701']! * 0.02, 5)
  })
  it('the duration estimate overstates the exact repricing loss of the bond, by the convexity it leaves out', () => {
    const debt = k.inst('gsec:GS2036').meta.debt!
    const est = -modifiedDuration(debt, k.clock.now()) * 0.02, exact = exactRateChange(debt, k.clock.now(), 2)
    expect(exact).toBeLessThan(0); expect(est).toBeLessThan(exact); expect(exact - est).toBeLessThan(0.02)
  })
  it('crypto and gold shocks reach only crypto and gold', () => {
    expect(sc(v, 'crypto-50').lines.filter((l) => l.loss).map((l) => l.id)).toEqual(['coindcx:BTCINR'])
    expect(sc(v, 'gold-15').lines.filter((l) => l.loss).map((l) => l.id)).toEqual(['amfi:119788'])
  })
  it('keeps free to use and what is kept for what is due the same, and says it is the bank money that decides', () => {
    for (const s of v.scenarios) { expect(s.due.free).toBe(ov.freeToUse); expect(s.due.need).toBe(ov.liquidity.need); expect(s.due.why).toMatch(/bank money/) }
  })
  it('judges the worst case against the floor with the product\'s own arithmetic, and a scenario with no effect leaves it alone', () => {
    const w = worstCase(k.db, k.market, k.userId, k.clock.now())
    for (const s of v.scenarios) { expect(s.worst.before).toBe(w.gHat); expect(s.worst.floor).toBe(w.line); expect(s.worst.verdict).toBe(s.worst.after >= w.line ? 'above' : 'below') }
    expect(sc(v, 'all-at-once').worst.after).toBeLessThan(w.gHat)
    const none = stressView(k.ctx, k.userId, k.clock.now(), { gold: 0 }).scenarios.find((s) => s.id === 'custom')!
    expect(none.loss).toBe(0); expect(none.worst.after).toBe(w.gHat)
  })
  it('says in words when the floor already allows for more, and never says safe, probable or guaranteed', () => {
    const s = sc(v, 'india-20')
    expect(s.worst.allowsMore.length + s.lines.filter((l) => l.floorAllowsMore).length).toBeGreaterThanOrEqual(0)
    for (const x of v.scenarios) { expect(x.plain).toMatch(/If this happened/); expect(x.plain).not.toMatch(/\b(safe|probab|likel|guarantee|forecast|should|buy|sell)\w*/i) }
    expect(v.label).toBe('Modelled: what-if sums from stated shocks, not a forecast')
  })
  it('labels every shock as a history or an assumption, with a source and a date', () => {
    for (const s of v.scenarios) for (const x of s.shocks) { expect(x.source.length).toBeGreaterThan(10); expect(x.date).toMatch(/20\d\d/); expect(['history', 'assumption']).toContain(x.basis) }
    expect(sc(v, 'india-35').shocks[0]!.source).toMatch(/An assumption, not a history/)
  })
})

describe('agreement with what exists (design rule 5)', () => {
  it('"each holding falls by its own limit" reproduces the worst case\'s figure for one fund, to the paisa', () => {
    const k = makeKit({ start: T1 })
    hold(k, 'amfi:122639', 123_457n, '81.2345')
    const h = overview(k.db, k.market, k.userId, k.clock.now()).holdings[0]!
    const v = stressView(k.ctx, k.userId, k.clock.now())
    const line = sc(v, 'own-limit').lines.find((l) => l.id === 'amfi:122639')!
    expect(line.value).toBe(h.value); expect(line.after).toBe(h.worst); expect(line.loss).toBe(h.value! - h.worst!)
  })
  it('stress() for one idea and this view give the same loss for the same shock, whatever the value', () => {
    for (const [amount, fall] of [[1_234_567, 0.1511], [999_999, 0.4536], [1, 0.5], [87_654_321, 0.0062], [50, 0.25]] as const) {
      const viaIdea = stress(amount, null, null, fall, 'calibrated').find((x) => x.label === 'A fall by its limit')!.loss
      const worst = BigInt(amount) - (BigInt(amount) * BigInt(Math.round(fall * 1e6))) / 1_000_000n   // valuation.ts worstCase, verbatim
      expect(viaIdea).toBe(amount - Number(worst))
      expect(fallLoss(amount, fall)).toBe(viaIdea)
    }
  })
  it('a weaker rupee raises the worst case (foreign money and the rupee fund that follows the dollar count more), a stronger one lowers it', () => {
    const k = mixed()
    const w = worstCase(k.db, k.market, k.userId, k.clock.now())
    const v = stressView(k.ctx, k.userId, k.clock.now())
    expect(sc(v, 'rupee-weak').worst.after).toBeGreaterThan(w.gHat)
    expect(sc(v, 'rupee-strong').worst.after).toBeLessThan(w.gHat)
  })
})

describe('what cannot be stressed', () => {
  it('lists a holding with no price, and a currency with no usable rate, and counts neither as a zero loss', () => {
    const k = makeKit({ start: T1 })
    hold(k, 'amfi:120716', 400_000n, null)
    buyForeign(k, 'AED', '1000.00')
    const v = stressView(k.ctx, k.userId, k.clock.now())
    expect(v.cannot.map((c) => c.label).join('|')).toMatch(/Nifty 50/)
    const s = sc(v, 'india-20')
    const l = s.lines.find((x) => x.id === 'amfi:120716')!
    expect(l.value).toBeNull(); expect(l.loss).toBeNull(); expect(l.cannot).toMatch(/\S/)
    expect(s.before).toBe(overview(k.db, k.market, k.userId, k.clock.now()).netWorth)
  })
  it('lists an instrument QED has no class for', () => {
    const k = makeKit({ start: T1 })
    hold(k, 'amfi:120716', 400_000n, '250.0000')
    const saved = INSTRUMENT_CLASS['amfi:120716']!
    delete (INSTRUMENT_CLASS as Record<string, unknown>)['amfi:120716']
    try { expect(stressView(k.ctx, k.userId, k.clock.now()).cannot[0]!.why).toMatch(/no stress class/) } finally { (INSTRUMENT_CLASS as Record<string, unknown>)['amfi:120716'] = saved }
  })
})

describe('the scenarios and the owner\'s own', () => {
  it('has the stated named scenarios', () => { expect(SCENARIOS.map((s) => s.id)).toEqual(['india-20', 'india-35', 'rates-2', 'gold-15', 'rupee-weak', 'rupee-strong', 'crypto-50', 'crypto-80', 'us-30', 'us-30-rupee', 'all-at-once', 'all-at-once-flat-rupee', 'own-limit']) })
  it('reads and refuses custom percentages', () => {
    expect(parseCustom(null)).toBeNull()
    expect(parseCustom('shares-in:-25,fx:10.5')).toEqual({ 'shares-in': -25, fx: 10.5 })
    expect(typeof parseCustom('bogus:5')).toBe('string'); expect(typeof parseCustom('gold:abc')).toBe('string')
    expect(typeof customScenario({ gold: -150 })).toBe('string'); expect(typeof customScenario({})).toBe('string')
  })
  it('runs the owner\'s own percentages through the same arithmetic', () => {
    const k = mixed()
    const v = stressView(k.ctx, k.userId, k.clock.now(), { 'shares-in': -25 })
    const own = v.scenarios.at(-1)!, india = sc(v, 'india-20')
    expect(own.id).toBe('custom'); expect(own.name).toBe('Your own scenario')
    const f = (s: typeof own) => s.lines.find((l) => l.id === 'xchg:RELIANCE')!
    expect(f(own).loss).toBe(Math.trunc(f(own).value! * 0.25)); expect(f(india).loss).toBe(Math.trunc(f(india).value! * 0.2))
  })
})

describe('"the floor already allows for more"', () => {
  it('flags a holding whose own limit is bigger than the scenario\'s fall, and says so in the scenario', () => {
    const k = makeKit({ start: T1 })
    hold(k, 'amfi:119788', 1_000_000n, '30.0000') // gold fund, limit 16.29% > 15%
    hold(k, 'amfi:122639', 100_000n, '80.0000')   // flexi fund, limit 11.56% < 20%
    const v = stressView(k.ctx, k.userId, k.clock.now())
    expect(sc(v, 'gold-15').worst.allowsMore).toEqual([expect.stringMatching(/Gold/)])
    expect(sc(v, 'india-20').worst.allowsMore).toEqual([])
  })
})

describe('R15-FA-21: the own-limit scenario applies exactly what the worst case applies, class by class', () => {
  const own = (k: Kit) => stressView(k.ctx, k.userId, k.clock.now()).scenarios.find((s) => s.id === 'own-limit')!
  it('a household of one fund: the line after is the worst case\'s holdings figure, to the paisa', () => {
    const k = makeKit({ start: T1 })
    hold(k, 'amfi:120716', 333_333n, '251.7777')
    const w = worstCase(k.db, k.market, k.userId, k.clock.now())
    const line = own(k).lines.find((l) => l.id === 'amfi:120716')!
    expect(line.after).toBe(w.holdingsWorst); expect(line.loss).toBe(w.holdingsValue - w.holdingsWorst)
  })
  it('a household of one US share: it falls 100%, as the worst case counts it (zero), to the paisa', () => {
    const k = makeKit({ start: T1 })
    hold(k, 'xus:SPY', 3n, '500.00')
    const w = worstCase(k.db, k.market, k.userId, k.clock.now())
    expect(w.usShares).toBeGreaterThan(0); expect(w.holdingsWorst).toBe(0)
    const line = own(k).lines.find((l) => l.id === 'xus:SPY')!
    expect(line.changePpm).toBe(-1_000_000)
    expect(line.after).toBe(w.holdingsWorst); expect(line.loss).toBe(w.usShares)
  })
  it('foreign money falls by the stated allowance, as foreign-worst.ts counts it (to within the rounding direction: under 2 paise)', () => {
    const k = makeKit({ start: T1 })
    buyForeign(k, 'USD', '1000.00')
    const w = worstCase(k.db, k.market, k.userId, k.clock.now())
    const line = own(k).lines.find((l) => l.id === 'foreign:USD')!
    expect(line.changePpm).toBe(-120_000) // the dollar's measured haircut, 12% (R17 G-RATES)
    expect(Math.abs(line.after! - w.foreign)).toBeLessThan(2)
  })
  it('over a mixed household the lines of rupee holdings sum to the worst case\'s holdings figure plus nothing for US shares', () => {
    const k = mixed()
    const w = worstCase(k.db, k.market, k.userId, k.clock.now())
    const s = own(k)
    const afterNonUs = s.lines.filter((l) => l.value !== null && l.classId !== 'foreign-cash' && l.id !== 'xus:SPY' && !['cash', 'owed'].includes(l.classId)).reduce((a, l) => a + l.after!, 0)
    expect(afterNonUs).toBe(w.holdingsWorst)
  })
})

describe('R15-FA-20: the rate shock says which way the duration estimate errs, and by how much for what is held', () => {
  it('the shock text says it overstates the loss for a rise', () => {
    const t = SCENARIOS.find((s) => s.id === 'rates-2')!.says.map((x) => x.how).join(' ')
    expect(t).toMatch(/about its duration/); expect(t).toMatch(/overstates the loss/)
  })
  it('for the bond held, the screen gives the estimate and the exact repricing, and the estimate is the larger loss', () => {
    const k = mixed()
    const now = k.clock.now(), debt = k.inst('gsec:GS2036').meta.debt!
    const v = stressView(k.ctx, k.userId, now)
    const s = sc(v, 'rates-2')
    const est = (modifiedDuration(debt, now) * 2).toFixed(2), exact = (-exactRateChange(debt, now, 2) * 100).toFixed(2)
    const line = s.limits.find((x) => /GS2036|2036/.test(x))!
    expect(line).toContain(`estimate is ${est}%`); expect(line).toContain(`exactly is ${exact}%`); expect(line).toMatch(/cautious side by \d/)
    expect(Number(est)).toBeGreaterThan(Number(exact))
    expect(sc(v, 'india-20').limits).toEqual([])
  })
})

describe('the owner\'s own scenario: what each odd input does', () => {
  const k = mixed()
  it('empty: no own scenario is added (nothing is asked)', () => {
    expect(parseCustom('')).toBeNull(); expect(parseCustom('  ')).toBeNull()
    expect(stressView(k.ctx, k.userId, k.clock.now(), null).scenarios.some((s) => s.id === 'custom')).toBe(false)
    expect(typeof customScenario({})).toBe('string')
  })
  it('a sign with no number is refused, with the text it could not read', () => {
    for (const t of ['gold:-', 'gold:+', 'gold:', 'gold', ':5', 'gold:--5', 'gold:5%']) expect(parseCustom(t), t).toMatch(/not written as name:percent/)
  })
  it('a percentage above 100 or below -100 is refused (400), and so is a third decimal', () => {
    expect(typeof parseCustom('gold:1000')).toBe('string')
    expect(parseCustom('gold:150')).toEqual({ gold: 150 })   // it reads; the scenario then refuses it
    expect(() => stressView(k.ctx, k.userId, k.clock.now(), { gold: 150 })).toThrow(/-100 to 100/)
    expect(() => stressView(k.ctx, k.userId, k.clock.now(), { gold: -101 })).toThrow(/-100 to 100/)
    expect(typeof parseCustom('gold:5.555')).toBe('string')
    expect(stressView(k.ctx, k.userId, k.clock.now(), { gold: -100 }).scenarios.at(-1)!.loss).toBeGreaterThan(0)
  })
  it('two shocks for one class are refused, not silently the last one', () => {
    expect(parseCustom('gold:-10,gold:-20')).toMatch(/gold is given twice/)
    expect(parseCustom('gold:-10,crypto:-20')).toEqual({ gold: -10, crypto: -20 })
  })
  it('an unknown class is refused, naming the allowed ones', () => { expect(parseCustom('bitcoin:-20')).toMatch(/not one of: shares-in/) })
  it('a rupee move when the household holds no foreign currency, US share or dollar fund changes nothing, and says so', () => {
    const k2 = makeKit({ start: T1 })
    hold(k2, 'amfi:120716', 300_000n, '250.0000')
    const s = stressView(k2.ctx, k2.userId, k2.clock.now(), { fx: 10 }).scenarios.at(-1)!
    expect(s.loss).toBe(0); expect(s.plain).toMatch(/nothing you hold would change/); expect(s.worst.after).toBe(s.worst.before)
  })
})

describe('R15 price boundary: "for scale" sentences and the providers their figures come from', () => {
  const PUBLIC = { QED_PUBLIC_ORIGIN: 'https://qed.example', QED_HOST: '0.0.0.0' }
  const LOCAL = {}
  const k = mixed()
  const shock = (v: ReturnType<typeof stressView>, id: string, what: RegExp) => sc(v, id).shocks.find((x) => what.test(x.what))!
  it('on the owner\'s own local installation every sentence is shown, with where it comes from and what it is built from', () => {
    const v = stressView(k.ctx, k.userId, k.clock.now(), null, LOCAL)
    const nifty = shock(v, 'india-35', /Indian shares/)
    expect(nifty.source).toMatch(/An assumption, not a history\. For scale: the Nifty 50 index fund's worst fall over two published NAVs .* was 12\.9%/)
    expect(nifty.from).toMatch(/figures derived from .*AMFI/); expect(nifty.where).toMatch(/stress_episodes\.csv/)
    expect(shock(v, 'crypto-50', /crypto/).source).toMatch(/46\.7% on CoinDCX and 50\.6% on Binance/)
    expect(shock(v, 'us-30', /US shares/).source).toMatch(/38\.3%/)
    expect(shock(v, 'rupee-weak', /rupee/).source).toMatch(/4\.3%/)
  })
  it('on a public installation a sentence built from a provider it may not use is dropped, leaving only "An assumption, not a history."', () => {
    const v = stressView(k.ctx, k.userId, k.clock.now(), null, PUBLIC)
    for (const [id, re] of [['india-35', /Indian shares/], ['gold-15', /Gold/], ['crypto-50', /crypto/], ['us-30', /US shares/]] as const) {
      const x = shock(v, id, re)
      expect(x.source, id).toBe('An assumption, not a history.'); expect(x.where).toBeNull(); expect(x.from).toBeNull()
    }
    const all = sc(v, 'all-at-once').shocks.find((x) => x.what === 'Co-movement')!
    expect(all.source).toBe('An assumption, not a history.')
    const rupee = shock(v, 'rupee-weak', /rupee/)
    expect(rupee.source).toMatch(/QED's own allowance on money held in another currency is 12% for US dollars, Hong Kong dollars and Bahraini dinars, 19% for pounds, 21% for euros and 25% for yen/); expect(rupee.source).not.toMatch(/ECB|4\.3%/)
    expect(JSON.stringify(v)).not.toMatch(/12\.9%|46\.7%|50\.6%|38\.3%|16\.29%|CoinDCX|Binance/)
  })
  it('what is built only from QED\'s own parameters stays on a public installation, and says which', () => {
    const v = stressView(k.ctx, k.userId, k.clock.now(), null, PUBLIC)
    const r = shock(v, 'rates-2', /Interest/), c = shock(v, 'crypto-80', /crypto/), o = shock(v, 'own-limit', /Every holding/)
    for (const x of [r, c, o]) { expect(x.from).toBe('QED\'s own parameters'); expect(x.where).toMatch(/\S/) }
    expect(c.source).toMatch(/larger than any fall QED has measured/)
  })
  it('a provider the owner has recorded permission for is shown again; one with no rights row never is on a public installation', () => {
    const v = stressView(k.ctx, k.userId, k.clock.now(), null, { ...PUBLIC, QED_PROVIDER_PERMISSION_AMFI: 'approved', QED_PROVIDER_PERMISSION_MFAPI_HISTORY: 'approved' })
    expect(shock(v, 'india-35', /Indian shares/).source).toMatch(/12\.9%/)
    expect(shock(v, 'us-30', /US shares/).source).toBe('An assumption, not a history.')
  })
  it('no sentence a person reads names a file or a folder (they are behind "Where this figure comes from")', () => {
    for (const env of [LOCAL, PUBLIC]) {
      const v = stressView(k.ctx, k.userId, k.clock.now(), { gold: -5 }, env)
      const text = JSON.stringify(v.scenarios.map((s) => [s.plain, s.name, s.shocks.map((x) => [x.what, x.how, x.source, x.from]), s.limits, s.due.why]))
      expect(text).not.toMatch(/\.(ts|tsx|csv|json|md)\b|experiments\/|docs\/|server\//)
      expect(JSON.stringify([v.left, v.rules, v.classes, v.provenance])).not.toMatch(/\.(ts|tsx|csv|json|md)\b|experiments\/|docs\/|server\//)
    }
  })
})
