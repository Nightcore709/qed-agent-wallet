/**
 * The owner's sentence of 28 Nov through the idea handlers (POST /api/ideas/read is readWithAnswers, POST /api/ideas is
 * createIdea), on a test household and a SYNTHETIC price record. Seeded faults: ₹3, Bitcoin, a lost horizon or risk; an
 * allocation that places or drafts anything; a split whose parts do not add up or fall below the smallest purchase; a
 * risk appetite that adds a digital asset; a split that cannot be built answered as something else.
 */
import { describe, expect, it } from 'vitest'
import { createIdea, decide, ideaRecord, investigate, readWithAnswers } from './ideas.ts'
import { type Kit, makeKit } from './testkit.ts'
import { prng } from '../shared/portfolio.ts'

const DAY = 86_400_000
const EXACT = 'I want to invest 10000Rs. Make the best allocation strategy for me across 3 securities. I want to invest for 1yr and my risk appetite is high.'
function history(k: Kit, id: string, from: string, drift: number, vol: number, seed: number, source = 'test'): void {
  const rnd = prng(seed)
  let v = 100, last = ''
  k.db.tx(() => {
    for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse('2026-11-17T00:00:00Z'); t += DAY) {
      const d = new Date(t)
      if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue
      v *= Math.exp(drift + vol * (rnd() * 2 - 1))
      last = d.toISOString().slice(0, 10)
      k.db.run('INSERT INTO daily_values (instrument_id, value_date, value, recv_ts, source) VALUES (?, ?, ?, ?, ?) ON CONFLICT (instrument_id, value_date) DO UPDATE SET value = excluded.value, recv_ts = excluded.recv_ts, source = excluded.source', id, last, v.toFixed(4), k.clock.now(), source)
    }
  })
  k.nav(id, last, v.toFixed(4))
}
function kit(source = 'test', from = '2022-10-03'): Kit {
  const k = makeKit()
  history(k, 'amfi:120716', from, 0.0005, 0.012, 1, source)
  history(k, 'amfi:120684', from, 0.0006, 0.015, 2, source)
  history(k, 'amfi:122639', from, 0.0006, 0.011, 3, source)
  history(k, 'amfi:119788', from, 0.0004, 0.009, 4, source)
  history(k, 'amfi:148381', '2024-06-03', 0.0005, 0.012, 5, source)
  history(k, 'amfi:118701', from, 0.00027, 0.0002, 6, source)
  return k
}
const count = (k: Kit, table: string) => k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM ${table} WHERE user_id = ?`, k.userId)!.n

describe('POST /api/ideas/read with the exact sentence', () => {
  it('returns the typed fields with their words; never ₹3, never an instrument the person did not name', () => {
    const k = kit()
    const r = readWithAnswers(k.ctx, k.userId, EXACT, {}, k.clock.now())
    expect(r.reading.refusal).toBeNull()
    expect(r.reading.plan).toEqual({ action: 'allocate', instrumentId: null, amount: 1_000_000, cadence: 'once', count: 3 })
    expect(r.reading.questions).toEqual([])
    expect(r.instrument).toBeNull()
    expect(r.reading.heard).toEqual(['₹10,000', 'across three securities', 'for one year', 'high risk appetite', 'once'])
    const i = r.reading.intent!
    expect([i.amount, i.currency, i.count, i.horizon, i.risk]).toEqual([{ value: 1_000_000, words: '10000Rs' }, { value: 'INR', words: 'Rs' }, { value: 3, words: '3 securities' }, { value: 12, words: '1yr' }, { value: 'high', words: 'risk appetite is high' }])
    // an answer naming an instrument does not turn the allocation into that instrument
    expect(readWithAnswers(k.ctx, k.userId, EXACT, { instrumentId: 'coindcx:BTCINR' }, k.clock.now()).reading.plan.instrumentId).toBeNull()
  })
})

describe('POST /api/ideas with the exact sentence', () => {
  it('records three ways to split ₹10,000 across exactly three funds by stated rules, checked by the engine, and places nothing', async () => {
    const k = kit()
    const before = { approvals: count(k, 'approvals'), actions: count(k, 'actions'), programs: count(k, 'programs') }
    const made = await createIdea(k.ctx, k.userId, { text: EXACT }, k.clock.now())
    expect(made.intent?.amount?.value).toBe(1_000_000)
    expect(made.intent?.count?.value).toBe(3)
    const rec = ideaRecord(k.ctx, k.userId, made.id, k.clock.now())
    const inv = rec.investigation
    expect(inv.title).toBe('₹10,000 across three securities for one year, once')
    expect(inv.title).not.toMatch(/₹3\b|bitcoin/i)
    const a = inv.allocation!
    expect(a.asked).toEqual({ amount: 1_000_000, count: 3, horizonMonths: 12, risk: 'high', cadence: 'once', market: null })
    // one of each kind before two of any: an index fund, the flexi cap fund, the gold fund; never a digital asset
    expect(a.universe.chosen).toEqual(['amfi:120716', 'amfi:122639', 'amfi:119788'])
    expect(a.riskNote).toBe('Your high risk appetite changes nothing here: it does not choose the securities, add a digital asset, allow borrowing or lower your floor.')
    expect(a.generated).toBe(false)
    expect(a.falls.map((f) => f.instrumentId)).toEqual(a.universe.chosen)
    for (const c of a.candidates.filter((x) => x.built)) expect(c.checks.floor.worstAfter).toBe(a.worstBefore - c.atRisk)
    expect(a.can.yes).toBe(true)
    expect(a.candidates.map((c) => c.id)).toEqual(['equal', 'riskparity', 'minvar'])
    for (const c of a.candidates.filter((x) => x.built)) {
      expect(c.legs).toHaveLength(3)
      expect(c.legs.reduce((s, l) => s + l.amount, 0)).toBe(1_000_000)
      expect(c.legs.reduce((s, l) => s + l.weightBps, 0)).toBe(10_000)
      for (const l of c.legs) { expect(l.amount).toBeGreaterThanOrEqual(10_000); expect(l.amount % 100).toBe(0) }
      expect(c.checks.free.ok && c.checks.floor.ok && c.checks.minimum.ok).toBe(true)
      expect(c.costs).toBeGreaterThan(0)
      expect(c.record === null || c.record.windows > 0).toBe(true)
    }
    expect(a.candidates.find((c) => c.id === 'equal')!.legs.map((l) => l.amount)).toEqual([333_400, 333_300, 333_300])
    expect(a.candidates.filter((c) => c.built).length).toBeGreaterThanOrEqual(2)
    // research: the only decisions are to close it; going ahead is refused; nothing was prepared
    expect(inv.choices.map((c) => c.id)).toEqual(['reject', 'nothing'])
    await expect(decide(k.ctx, k.userId, made.id, { choice: 'order' }, k.clock.now())).rejects.toThrow(/Choose one of the decisions offered/)
    expect({ approvals: count(k, 'approvals'), actions: count(k, 'actions'), programs: count(k, 'programs') }).toEqual(before)
    expect(await decide(k.ctx, k.userId, made.id, { choice: 'nothing' }, k.clock.now())).toEqual({ kind: 'closed', ideaId: made.id })
  })
  it('a high risk appetite adds no digital asset and moves no limit: the same split and the same floor check as a low one', async () => {
    const k = kit()
    const hi = await investigate(k.ctx, k.userId, '₹10,000 across 3 securities for 1 year, very high risk', {}, k.clock.now())
    const lo = await investigate(k.ctx, k.userId, '₹10,000 across 3 securities for 1 year, low risk', {}, k.clock.now())
    expect(hi.allocation!.universe.chosen).toEqual(lo.allocation!.universe.chosen)
    expect(hi.allocation!.candidates.map((c) => c.checks.floor.worstAfter)).toEqual(lo.allocation!.candidates.map((c) => c.checks.floor.worstAfter))
    expect(hi.allocation!.universe.chosen.join(' ')).not.toMatch(/coindcx/)
  })
})

describe('"What might happen?": no forecast, and no past figure that is not a real record that can tell (R15 walk)', () => {
  it('on generated prices: no outcome figure at all, the reason said; the limit falls and the amount at risk are the engine\'s', async () => {
    const k = kit('synthetic')
    const i = await investigate(k.ctx, k.userId, '₹10,000 across 3 securities for 1 year', {}, k.clock.now())
    const a = i.allocation!
    expect(a.generated).toBe(true)
    for (const c of a.candidates) { expect(c.record).toBeNull(); if (c.built) { expect(c.recordSays).toMatch(/generated, not market data/); expect(c.atRisk).toBeGreaterThan(0) } }
    expect(JSON.stringify(a)).not.toMatch(/medianValue|middle case|lost money/)
  })
  it('on a real record shorter than 36 months: cannot tell, and no figures', async () => {
    const k = kit('test', '2024-12-02')
    const a = (await investigate(k.ctx, k.userId, '₹10,000 across 3 securities for 1 year', {}, k.clock.now())).allocation!
    for (const c of a.candidates.filter((x) => x.built)) { expect(c.record).toBeNull(); expect(c.recordSays).toMatch(/^Cannot tell: \d+ months of record/) }
  })
  it('on a real record of 36 months or more: past periods, counted', async () => {
    const a = (await investigate(kit().ctx, kit().userId, '₹10,000 across 3 securities for 1 year', {}, Date.now())).allocation!
    expect(a.candidates.some((c) => c.record && c.record.windows > 0)).toBe(true)
  })
  it('a single idea on generated prices says nothing for it from past figures, and its "against" lines are each one alternative', async () => {
    const k = kit('synthetic')
    const i = await investigate(k.ctx, k.userId, '₹50,000 into the Nifty 50 index fund', { cadence: 'once' }, k.clock.now())
    expect(i.case.for).toEqual([])
    expect(i.case.against.join(' ')).not.toMatch(/middle outcome|windows it ended/)
    const r = await investigate(kit().ctx, kit().userId, '₹50,000 into the Nifty 50 index fund', { cadence: 'once' }, Date.now())
    for (const x of r.case.against) expect(x).not.toMatch(/ and .* and .* did better/)
  })
})

describe('when it cannot be built: the exact reason and one next action, never another request answered', () => {
  it('too little to split', async () => {
    const i = await investigate(kit().ctx, kit().userId, '₹200 across 3 securities for 1 year', {}, Date.now())
    expect(i.allocation!.can).toMatchObject({ yes: false, says: expect.stringMatching(/₹200 is too little to split across three funds.*at least ₹300/), next: { label: 'Test it with ₹300' } })
    expect(i.title).toMatch(/^₹200 across three securities/)
  })
  it('more securities than QED can offer', async () => {
    const k = kit()
    const i = await investigate(k.ctx, k.userId, '₹60,000 across 6 funds for 2 years', {}, k.clock.now())
    expect(i.allocation!.can.yes).toBe(false)
    expect(i.allocation!.can.says).toMatch(/five funds that can be part of a split.*you asked for six/)
    expect(i.allocation!.can.next!.label).toBe('Split across five instead')
  })
  it('more than is free', async () => {
    const k = kit()
    const i = await investigate(k.ctx, k.userId, '₹90 lakh across 3 securities for 1 year', {}, k.clock.now())
    expect(i.allocation!.can.yes).toBe(false)
    expect(i.allocation!.can.says).toMatch(/^Not from free money/)
  })
  it('no amount: the page asks, and nothing is recorded', async () => {
    const k = kit()
    const r = readWithAnswers(k.ctx, k.userId, 'Make the best allocation for me across 3 securities for 1yr, high risk', {}, k.clock.now())
    expect(r.reading.questions.map((q) => q.key)).toEqual(['amount'])
    await expect(createIdea(k.ctx, k.userId, { text: 'Make the best allocation for me across 3 securities for 1yr, high risk' }, k.clock.now())).rejects.toThrow(/Answer first/)
    expect(readWithAnswers(k.ctx, k.userId, 'Make the best allocation for me across 3 securities for 1yr', { amount: 1_000_000 }, k.clock.now()).reading.questions).toEqual([])
  })
})

describe('a single fund still reads the same', () => {
  it('₹50,000 into the Nifty 50 index fund, once', async () => {
    const k = kit()
    const i = await investigate(k.ctx, k.userId, '₹50,000 into the Nifty 50 index fund', { cadence: 'once' }, k.clock.now())
    expect(i.title).toBe('₹50,000 into UTI Nifty 50 Index Fund, once')
    expect(i.allocation).toBeUndefined()
    expect(i.intent?.kind).toBe('single')
  })
})
