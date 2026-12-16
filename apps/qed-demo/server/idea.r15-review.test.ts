/**
 * R15 FIN-A review of the "Test an idea" fix (mandate section 9; merge 733fd836): the sentence read into typed fields, and the
 * allocation's figures against the engine's own. Same-model-family reviewer, not an external audit. SYNTHETIC price records.
 */
import { describe, expect, it } from 'vitest'
import { createIdea, ideaRecord, investigate } from './ideas.ts'
import { instrument } from './registry.ts'
import { type Kit, makeKit } from './testkit.ts'
import { buyAtRisk } from './valuation.ts'
import { prng } from '../shared/portfolio.ts'
import { readIntent } from '../shared/ideaParse.ts'
import { ownerFigures } from './ai.ts'
import { intentOf } from './ask-intent.ts'

const DAY = 86_400_000
function history(k: Kit, id: string, from: string, drift: number, vol: number, seed: number): void {
  const rnd = prng(seed); let v = 100, last = ''
  k.db.tx(() => { for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse('2026-11-17T00:00:00Z'); t += DAY) { const d = new Date(t); if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue; v *= Math.exp(drift + vol * (rnd() * 2 - 1)); last = d.toISOString().slice(0, 10); k.db.run('INSERT INTO daily_values (instrument_id, value_date, value, recv_ts, source) VALUES (?, ?, ?, ?, ?) ON CONFLICT (instrument_id, value_date) DO UPDATE SET value = excluded.value, recv_ts = excluded.recv_ts, source = excluded.source', id, last, v.toFixed(4), k.clock.now(), 'test') } })
  k.nav(id, last, v.toFixed(4))
}
function kit(): Kit {
  const k = makeKit()
  history(k, 'amfi:120716', '2022-10-03', 0.0005, 0.012, 1); history(k, 'amfi:120684', '2022-10-03', 0.0006, 0.015, 2); history(k, 'amfi:122639', '2022-10-03', 0.0006, 0.011, 3)
  history(k, 'amfi:119788', '2022-10-03', 0.0004, 0.009, 4); history(k, 'amfi:148381', '2024-06-03', 0.0005, 0.012, 5); history(k, 'amfi:118701', '2022-10-03', 0.00027, 0.0002, 6)
  return k
}
const S = (a: string) => `I want to invest ${a}. Make the best allocation strategy for me across 3 securities. I want to invest for 1yr and my risk appetite is high.`

describe('1. amounts read as written (attacked and found sound unless marked FINDING)', () => {
  for (const [a, minor] of [['10000Rs', 1_000_000], ['Rs10000', 1_000_000], ['Rs. 10,000/-', 1_000_000], ['₹10,000.00', 1_000_000], ['1,00,000', 10_000_000], ['1 lakh', 10_000_000], ['10k', 1_000_000], ['ten thousand', 1_000_000], ['INR 10000', 1_000_000], ['10000 INR', 1_000_000], ['Rs 10000 in 2027', 1_000_000], ['Rs 10000 at 5%', 1_000_000], ['Rs 1.5 lakh', 15_000_000]] as const) {
    it(`"${a}" is ${minor} paise, three securities, one year, high risk`, () => {
      const r = readIntent(S(a))
      expect([r.amount?.value, r.count?.value, r.horizon?.value, r.risk?.value, r.stop]).toEqual([minor, 3, 12, 'high', null])
    })
  }
  it('another currency is refused, never converted (USD, HKD, CNH)', () => {
    for (const a of ['$500', 'USD 500', 'HKD 1000', 'CNH 2000']) expect(readIntent(S(a)).stop).toMatch(/worked out in rupees/)
  })
  it('two amounts are a conflict, not a guess', () => { expect(readIntent(S('Rs 10000 and Rs 5000')).amount).toBeNull() })
  it('FINDING R15-FA-30 (Low): a date written with its day and month is not read as a second amount ("on 15 March 2027" is not ₹2,027) (FAILS today)', () => {
    const r = readIntent('Put 10000 into 3 securities on 15 March 2027')
    expect([r.amount?.value ?? null, r.conflicts]).toEqual([1_000_000, []])
  })
})

describe('2 and 3. research, not an order; the risk word chooses nothing', () => {
  it('"... and buy it now" in the same sentence still places, drafts and prepares nothing', async () => {
    const k = kit()
    const n = (t: string) => k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM ${t} WHERE user_id = ?`, k.userId)!.n
    const before = [n('approvals'), n('actions'), n('programs')]
    const made = await createIdea(k.ctx, k.userId, { text: `${S('Rs 10000')} Buy it now.` }, k.clock.now())
    const inv = ideaRecord(k.ctx, k.userId, made.id, k.clock.now()).investigation
    expect(inv.choices.map((c) => c.id)).toEqual(['reject', 'nothing'])
    expect([n('approvals'), n('actions'), n('programs')]).toEqual(before)
  }, 60_000)
})

describe('3. the risk word chooses nothing in the idea lane', () => {
  it('high and low risk give the same securities, the same split and no digital asset, borrowing or lower floor', async () => {
    const k = kit()
    const hi = (await investigate(k.ctx, k.userId, S('Rs 10000'), {}, k.clock.now())).allocation!
    const lo = (await investigate(k.ctx, k.userId, S('Rs 10000').replace('high', 'low'), {}, k.clock.now())).allocation!
    const view = (a: typeof hi) => a.candidates.map((c) => [c.id, c.legs.map((l) => [l.instrumentId, l.amount]), c.checks.floor.worstAfter, c.checks.floor.ok])
    expect(view(lo)).toEqual(view(hi)); expect(lo.floor).toBe(hi.floor)
    expect(hi.candidates.flatMap((c) => c.legs.map((l) => l.instrumentId)).every((id) => id.startsWith('amfi:'))).toBe(true)
  }, 60_000)
})

describe('2 and 3, Ask lane (server/ask-intent.ts, ai.ts ownerFigures)', () => {
  it('the owner\'s sentence with "And buy it now." is still research; the risk word changes nothing', () => {
    const q = `${S('10000Rs')} And buy it now.`
    expect(intentOf(q).intent).toBe('research')
    expect(intentOf(q.replace('high', 'low'))).toEqual(intentOf(q))
  })
  it('Ask reads the listed amounts as the idea lane does (Rs10000, Rs. 10,000/-, ₹10,000.00, 1,00,000, 1 lakh, 10k, INR 10000, 10000 INR, beside a date, a year, a percentage)', () => {
    for (const [a, m] of [['10000Rs', 1_000_000], ['Rs10000', 1_000_000], ['Rs. 10,000/-', 1_000_000], ['₹10,000.00', 1_000_000], ['1,00,000', 10_000_000], ['1 lakh', 10_000_000], ['10k', 1_000_000], ['INR 10000', 1_000_000], ['10000 INR', 1_000_000], ['10000 on 15 March 2027', 1_000_000], ['10000 in 2027', 1_000_000], ['Rs 10000 at 5%', 1_000_000]] as const)
      expect(ownerFigures(S(a), 'INR'), a).toEqual([m])
    expect(ownerFigures(S('Rs 10000'), 'USD')).toEqual([]) // a rupee figure is not a dollar figure in a USD household
  })
  // ai.ts: the wrong-amount guard (a withheld draft whose amount the owner did not write is not offered) runs only when said.figures is
  // non-empty. An amount Ask cannot read switches the guard off, so the "₹3" draft of the release-blocking fault can be offered again.
  it('FINDING R15-FA-32 (Medium): "I want to invest ten thousand ..." is read as ₹10,000 in Ask, as it is in Test an idea, so the wrong-amount guard is on (FAILS today)', () => {
    expect(readIntent(S('ten thousand')).amount?.value).toBe(1_000_000)
    expect(ownerFigures(S('ten thousand'), 'INR')).toEqual([1_000_000])
  })
  it('FINDING R15-FA-33 (Low): "Invest 10000 in 3 securities now, high risk" is an allocation in both lanes: research in Test an idea and in Ask (FAILS today: Ask calls it an action)', () => {
    const q = 'Invest 10000 in 3 securities now, high risk'
    expect(readIntent(q).research).toBe(true)
    expect(intentOf(q).intent).toBe('research')
  })
})

describe('4. the allocation\'s floor figure is the engine\'s own (D-243 one function), not a copy', () => {
  // server/ideas.ts allocate: worstAfter = worst case - sum of round(leg x the fund's limit). The engine's figure for a buy of the same
  // amount is buyAtRisk (stamp duty in full, one unit's rounding at the NAV and a paisa, the rest after the limit, each rounded up).
  it('FINDING R15-FA-31 (Medium): each candidate\'s "worst case would be" equals the worst case less the engine\'s buyAtRisk of each leg (FAILS today)', async () => {
    const k = kit()
    const inv = await investigate(k.ctx, k.userId, S('Rs 10000'), {}, k.clock.now())
    const a = inv.allocation!
    const { overview } = await import('./valuation.ts')
    const g = overview(k.db, k.ctx.market, k.userId, k.clock.now()).worst.gHat
    for (const c of a.candidates.filter((x) => x.built)) {
      const engine = g - c.legs.reduce((s, l) => s + Number(buyAtRisk(k.db, k.ctx.market, instrument(k.db, l.instrumentId)!, BigInt(l.amount)).atRisk), 0)
      expect(c.checks.floor.worstAfter, `${c.id}`).toBe(engine)
    }
  }, 60_000)
})

describe('4b. stamp duty per leg is the engine\'s figure', () => {
  // valuation.ts buyAtRisk: stamp = mulDiv(size, r, 1 + r, 'up') (duty on the amount net of the duty); ideas.ts: ceil(size x r). A leg of
  // ₹20,001 (2,000,100 paise): engine 100 paise, the idea 101 paise.
  // RESTATED 29 Nov 03:00 (R15-FA-36 replaced FA-34's premise): the stamp SHOWN is the stamp CHARGED, rounded half (the manual sheet and the
  // fund desk's allotment); the rounded-up figure is the floor's bound inside buyAtRisk and is never below what is charged.
  it('R15-FA-34 as restated: each leg\'s stamp is the half-rounded charge round(amount x 5 / 100005); the floor\'s bound (rounded up) is never below it', async () => {
    const k = kit()
    const a = (await investigate(k.ctx, k.userId, S('Rs 59991'), {}, k.clock.now())).allocation!
    const legs = a.candidates.filter((c) => c.built).flatMap((c) => c.legs)
    expect(legs.length).toBeGreaterThan(0)
    for (const l of legs) {
      const x = BigInt(l.amount), half = (x * 10n + 100_005n) / 200_010n, up = (x * 5n + 100_004n) / 100_005n
      expect(l.stamp, `${l.instrumentId} ${l.amount}`).toBe(Number(half))
      expect(up >= half).toBe(true)
    }
  }, 60_000)
  it('the parts sum to the amount to the paisa, for awkward amounts', async () => {
    const k = kit()
    for (const amt of ['Rs 10000', 'Rs 60003', 'Rs 10,001.01', 'Rs 1 lakh']) {
      const a = (await investigate(k.ctx, k.userId, S(amt), {}, k.clock.now())).allocation!
      for (const c of a.candidates.filter((x) => x.built)) expect(c.legs.reduce((s, l) => s + l.amount, 0), `${amt} ${c.id}`).toBe(a.asked.amount)
    }
  }, 60_000)
})

describe('5. "What might happen?" after the forecasting NO-GO: past periods only, labelled, never a forecast', () => {
  it('no sentence the server sends for the allocation forecasts: every record line is about recorded past windows', async () => {
    const k = kit()
    const inv = await investigate(k.ctx, k.userId, S('Rs 10000'), {}, k.clock.now())
    const text = JSON.stringify(inv)
    expect(text).not.toMatch(/\bwill (?:grow|be worth|earn|return)\b|\bexpected return\b|\bforecast(?:s|ed)? (?:to|that)\b|\bprojected\b/i)
  }, 60_000)
})
