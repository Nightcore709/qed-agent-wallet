/**
 * R15 FIN-A re-review of the intent lane's fix for FA-30, FA-31 and FA-34 (93c12a77 and the follow-up 00b0d80d: MIN_FUND_PURCHASE,
 * fundStamp). The idea and a manual buy of each part must be told the same thing, to the paisa, on both sides of each edge.
 * Same-model-family reviewer, not an external audit. SYNTHETIC price records.
 *
 *   npx vitest run server/idea-fix.r15-review.test.ts --maxWorkers=2
 */
import { describe, expect, it } from 'vitest'
import { investigate } from './ideas.ts'
import { istInstant } from './core.ts'
import { stepAllActions } from './execute.ts'
import type { OrderParams } from './types.ts'
import { MIN_FUND_PURCHASE, previewAction } from './owner.ts'
import { instrument } from './registry.ts'
import { type Kit, makeKit } from './testkit.ts'
import { DEFAULT_OPENING } from './household.ts'
import { buyAtRisk, fundStamp, overview } from './valuation.ts'
import { prng } from '../shared/portfolio.ts'
import { readIntent } from '../shared/ideaParse.ts'
import { asNumber } from './pg-sql.fixtures.ts'

const DAY = 86_400_000
function history(k: Kit, id: string, from: string, drift: number, vol: number, seed: number, nav = true): void {
  const rnd = prng(seed); let v = 100, last = ''
  k.db.tx(() => { for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse('2026-11-17T00:00:00Z'); t += DAY) { const d = new Date(t); if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue; v *= Math.exp(drift + vol * (rnd() * 2 - 1)); last = d.toISOString().slice(0, 10); k.db.run('INSERT INTO daily_values (instrument_id, value_date, value, recv_ts, source) VALUES (?, ?, ?, ?, ?) ON CONFLICT (instrument_id, value_date) DO UPDATE SET value = excluded.value, recv_ts = excluded.recv_ts, source = excluded.source', id, last, v.toFixed(4), k.clock.now(), 'test') } })
  if (nav) k.nav(id, last, v.toFixed(4))
}
// R17 (the floor lane, P8): loans the instalments of 5 December repay, so the worst case is exactly the example household's (₹6,50,000)
// and nothing falls due after the next 30 days: the second floor check is the first over again, and the floor edges these tests pin are
// the ones they were written for. What must stay in the bank is lower (₹1,42,125.56); the free-money tests here read it, they do not pin it.
const ENDS_IN_DECEMBER = { ...DEFAULT_OPENING, personalLoan: 900_000, homeLoan: 1_900_000 }
function kit(opts: { noNav?: string } = {}): Kit {
  const k = makeKit({ opening: ENDS_IN_DECEMBER })
  const h = (id: string, from: string, d: number, v: number, s: number) => history(k, id, from, d, v, s, id !== opts.noNav)
  h('amfi:120716', '2022-10-03', 0.0005, 0.012, 1); h('amfi:120684', '2022-10-03', 0.0006, 0.015, 2); h('amfi:122639', '2022-10-03', 0.0006, 0.011, 3)
  h('amfi:119788', '2022-10-03', 0.0004, 0.009, 4); h('amfi:148381', '2024-06-03', 0.0005, 0.012, 5); h('amfi:118701', '2022-10-03', 0.00027, 0.0002, 6)
  return k
}
const S = (a: string) => `I want to invest ${a}. Make the best allocation strategy for me across 3 securities. I want to invest for 1yr and my risk appetite is high.`
const setLine = (k: Kit, v: number) => k.db.run(`UPDATE users SET profile_json = json_set(profile_json, '$.line', ${asNumber(v)}) WHERE id = ?`, v, k.userId)
const alloc = async (k: Kit, a: string) => (await investigate(k.ctx, k.userId, S(a), {}, k.clock.now())).allocation!
const equal = async (k: Kit, a: string) => (await alloc(k, a)).candidates.find((c) => c.id === 'equal')!
const ack = async (k: Kit, instrumentId: string, amount: number) => {
  const p = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId, side: 'buy', type: 'nav', amount })
  return { ...(JSON.parse(p.document) as { acknowledged: { belowFloor: boolean; intoReserve: boolean } }).acknowledged, refusal: p.refusal ?? null, lines: p.lines as { label: string; value: string }[] }
}

describe('FA-31 fixed: the floor edge, the idea and a manual buy of each part', () => {
  it('each part\'s amount at risk is the one a manual buy of that part is told (Worst case now G; after this A)', async () => {
    const k = kit(); const c = await equal(k, 'Rs 10000')
    const g = overview(k.db, k.ctx.market, k.userId, k.clock.now()).worst.gHat
    for (const l of c.legs) {
      const p = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: l.instrumentId, side: 'buy', type: 'nav', amount: l.amount })
      const basis = (JSON.parse(p.document) as { basis: string[] }).basis.join(' ')
      const after = Number(/after this ₹([\d,]+\.\d\d)/.exec(basis)![1]!.replace(/,/g, '').replace('.', ''))
      expect(g - after, `${l.instrumentId} ${l.amount}`).toBe(Number(buyAtRisk(k.db, k.ctx.market, instrument(k.db, l.instrumentId)!, BigInt(l.amount)).atRisk))
    }
  }, 60_000)
  it('the floor exactly at the idea\'s worst case after: kept; one paisa above it: not kept. A manual buy of the first part at its own edge: clean, then below the floor', async () => {
    const k = kit(); const c0 = await equal(k, 'Rs 10000')
    setLine(k, c0.checks.floor.worstAfter); expect((await equal(k, 'Rs 10000')).checks.floor.ok).toBe(true)
    setLine(k, c0.checks.floor.worstAfter + 1); expect((await equal(k, 'Rs 10000')).checks.floor.ok).toBe(false)
    const g = overview(k.db, k.ctx.market, k.userId, k.clock.now()).worst.gHat, l = c0.legs[0]!
    const risk = Number(buyAtRisk(k.db, k.ctx.market, instrument(k.db, l.instrumentId)!, BigInt(l.amount)).atRisk)
    setLine(k, g - risk); expect((await ack(k, l.instrumentId, l.amount)).belowFloor).toBe(false)
    setLine(k, g - risk + 1); expect((await ack(k, l.instrumentId, l.amount)).belowFloor).toBe(true)
  }, 60_000)
})

describe('the free-money edge', () => {
  it('the sum exactly what is free: the idea says it fits and a manual buy of the same sum does not dip into what must stay; one rupee more: neither', async () => {
    const k = kit(); setLine(k, 0)
    const free = (await alloc(k, 'Rs 10000')).free
    const rupees = Math.floor(free / 100), at = `Rs ${rupees}`, over = `Rs ${rupees + 1}`
    expect((await equal(k, at)).checks.free.ok, `free ${free}`).toBe(true)
    expect((await equal(k, over)).checks.free.ok).toBe(false)
    const a = await ack(k, 'amfi:120716', rupees * 100), b = await ack(k, 'amfi:120716', (rupees + 1) * 100)
    expect([a.intoReserve, b.intoReserve], 'the manual buy\'s reading of the same edge').toEqual([false, true])
  }, 60_000)
})

describe('the smallest purchase', () => {
  it('₹300 in three parts is three parts of exactly ₹100.00, which is the smallest a manual buy accepts; ₹299.99 has a part below it', async () => {
    const k = kit()
    const c = await equal(k, 'Rs 300'); expect(c.legs.map((l) => l.amount)).toEqual([10_000, 10_000, 10_000]); expect(c.checks.minimum.ok).toBe(true)
    const d = await equal(k, 'Rs 299.99'); expect(Math.min(...d.legs.map((l) => l.amount))).toBeLessThan(MIN_FUND_PURCHASE); expect(d.checks.minimum.ok).toBe(false)
    await expect(previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: 'amfi:120716', side: 'buy', type: 'nav', amount: MIN_FUND_PURCHASE })).resolves.toBeTruthy()
    await expect(previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: 'amfi:120716', side: 'buy', type: 'nav', amount: MIN_FUND_PURCHASE - 1 })).rejects.toThrow(/at least ₹100/)
  }, 60_000)
})

describe('stamp duty: what the idea shows against what the manual sheet shows and the fund desk charges', () => {
  // owner.ts buildOrder ("Stamp duty" line) and venues.ts (the allotment's tax) round the duty HALF; fundStamp rounds UP (right as the
  // floor's bound; buyAtRisk). The idea's per-part stamp is now fundStamp, so for a part of ₹2,100.00 the idea says ₹0.11 and the person
  // is told ₹0.10 by the manual sheet and charged ₹0.10.
  it('FINDING R15-FA-36 (Low): each part\'s stamp is what a manual buy of that part is told and charged (FAILS today: the idea shows the upper bound)', async () => {
    const k = kit()
    const c = await equal(k, 'Rs 6300') // parts of ₹2,100.00 (₹2,100.00 x 3)
    for (const l of c.legs) {
      const line = (await ack(k, l.instrumentId, l.amount)).lines.find((x) => x.label === 'Stamp duty')!.value
      expect(`₹${(l.stamp / 100).toFixed(2)}`, `${l.instrumentId} ${l.amount}: manual sheet ${line}`).toBe(line.replace(/\s/g, ''))
    }
  }, 60_000)
  it('the floor\'s figure stays the upper bound (fundStamp rounds up, never below what is charged)', () => {
    const k = kit()
    for (const x of [10_000n, 210_000n, 2_000_100n, 333_400n]) expect(fundStamp(k.db, x) * 100_005n >= x * 5n).toBe(true)
  })
})

describe('a fund with no NAV yet', () => {
  it('the idea does not show a part in a fund that has no NAV to buy at as a purchase a manual buy would accept', async () => {
    const k = kit({ noNav: 'amfi:122639' })
    const a = await alloc(k, 'Rs 10000')
    const built = a.candidates.filter((c) => c.built)
    const uses = built.some((c) => c.legs.some((l) => l.instrumentId === 'amfi:122639'))
    let manual: string | null = null
    try { await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: 'amfi:122639', side: 'buy', type: 'nav', amount: 333_300 }) } catch (e) { manual = String(e) }
    expect({ uses, manual: manual ? 'refused' : 'accepted' }, `${manual} / chosen ${a.universe.chosen.join(',')}`).not.toEqual({ uses: true, manual: 'refused' })
  }, 60_000)
})

describe('FA-30 fixed: dates in other written forms; a year that is an amount', () => {
  for (const q of ['on 15/03/2027', 'on March 15, 2027', 'on 2027-03-15', 'by Dec 2026', 'for FY27', 'for FY 2027-28', 'on 15th March, 2027', 'on Mar. 15 2027', 'till 2030', 'on 1.3.2027'])
    it(`"Put 10000 into 3 securities ${q}" is ₹10,000.00 and nothing else`, () => { const r = readIntent(`Put 10000 into 3 securities ${q}`); expect([r.amount?.value, r.conflicts]).toEqual([1_000_000, []]) })
  it('"invest 2027 rupees" and "invest Rs 2027" are ₹2,027.00', () => { for (const q of ['invest 2027 rupees across 3 funds', 'invest Rs 2027 across 3 funds', 'invest ₹2,027 in 3 funds by March 2027']) expect(readIntent(q).amount?.value, q).toBe(202_700) })
  it('FINDING R15-FA-30 residual (Low): "invest 10000 in 3 funds from 2026 to 2030" is ₹10,000.00 (FAILS today: "You wrote ₹10,000 and ₹2,030"; it fails closed)', () => {
    const r = readIntent('invest 10000 in 3 funds from 2026 to 2030'); expect([r.amount?.value ?? null, r.conflicts]).toEqual([1_000_000, []])
  })
})

describe('FA-36 fixed: the idea, the manual sheet and the fund desk\'s allotment show and charge the same paisa (round 3, 29 Nov 03:05)', () => {
  it('for ₹100.00, ₹2,100.00, ₹20,001.00, ₹3,334.00 and ₹1,00,000.00: the half-rounded stamp, on the sheet, in the idea and charged at allotment', async () => {
    const amounts = [10_000, 210_000, 2_000_100, 333_400, 10_000_000]
    // R17 (P8): ENDS_IN_DECEMBER (above): the five purchases put about ₹31,500 at risk, more than the ₹30,000 the second floor check leaves
    const k = makeKit({ start: istInstant('2026-11-18', '10:30'), profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); k.nav('amfi:120716', '2026-11-17', '205.0000')
    const pass = async () => { await stepAllActions(k.ctx); await k.venues.funds.tick(); await stepAllActions(k.ctx); k.clock.advance(1000) }
    const sheet: string[] = []
    for (const [i, amt] of amounts.entries()) {
      sheet.push((await ack(k, 'amfi:120716', amt)).lines.find((x) => x.label === 'Stamp duty')!.value.replace(/\s/g, ''))
      k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-mf', economicId: `s${i}`, params: { instrumentId: 'amfi:120716', side: 'buy', type: 'nav', amount: String(amt), purpose: 'manual' } as OrderParams })
    }
    for (let i = 0; i < 3; i++) await pass()
    k.nav('amfi:120716', '2026-11-18', '205.0000'); k.clock.advance(istInstant('2026-11-19', '10:30') - k.clock.now()); k.nav('amfi:120716', '2026-11-19', '205.0000'); for (let i = 0; i < 4; i++) await pass()
    const charged = amounts.map((_, i) => k.db.get<{ t: string }>("SELECT CAST(f.tax AS TEXT) t FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = ?", `s${i}`)?.t ?? 'no fill')
    const shown = amounts.map((a) => Number(fundStamp(k.db, BigInt(a), 'half')))
    expect(charged, 'charged at allotment').toEqual(shown.map(String))
    expect(sheet, 'the manual sheet').toEqual(shown.map((x) => `₹${(x / 100).toFixed(2)}`))
    expect(shown).toEqual(amounts.map((a) => Number((BigInt(a) * 10n + 100_005n) / 200_010n)))
  }, 120_000)
})
