/**
 * How much can go into this instrument now (R15). Property: for a household, an instrument and a side, every amount at or below the
 * figure is accepted by the real order preview with nothing the owner would have to accept knowingly (no floor or reserve acknowledgement),
 * and one minor unit above it is not: the preview refuses it, or its signed document says the owner accepts going below the floor or into
 * the bank's reserve. A seeded fault: a figure one unit too high or too low fails.
 */
import { confirmPrepared } from './us-test-helpers.ts'
import { writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { capacitySentence, maxOrder } from './capacity.ts'
import { confirmApproval } from './approvals.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { saveProfile } from './household.ts'
import { previewAction } from './owner.ts'
import { type Kit, makeKit } from './testkit.ts'
import { dueLater } from './valuation.ts'

const WED_11_NY = Date.parse('2026-11-18T16:00:00Z')
async function accepted(k: Kit, id: string, amount: bigint): Promise<'clean' | 'needs-acknowledgement' | 'refused'> {
  try {
    const p = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: id, side: 'buy', amount: Number(amount), ...(id.startsWith('amfi:') ? {} : { type: 'market' }) })
    if (p.refusal) return 'refused'
    const ack = (JSON.parse(p.document) as { acknowledged: { belowFloor: boolean; intoReserve: boolean; belowFloorWithLaterDues?: boolean } }).acknowledged
    return ack.belowFloor || ack.intoReserve || ack.belowFloorWithLaterDues ? 'needs-acknowledgement' : 'clean'
  } catch { return 'refused' }
}
const samples = (max: bigint): bigint[] => [max, max - 1n, max / 2n, max / 7n + 1n].filter((x) => x > 0n)

describe('the largest order the engine accepts', () => {
  it('an index fund: every amount up to the figure is clean through the real preview, and one paisa above is not; the binding check is named with its figures', async () => {
    const k = makeKit(); k.nav('amfi:120716', '2026-11-17', '205.0000')
    const c = await maxOrder(k.ctx, k.userId, 'amfi:120716', 'buy', k.clock.now())
    expect(BigInt(c.max)).toBeGreaterThan(0n)
    expect(c.currency).toBe('INR'); expect(c.binding).not.toBeNull(); expect(c.binding!.detail.length).toBeGreaterThan(10)
    expect(c.text).toMatch(/^You can put up to ₹.* into .* today: /)
    for (const x of samples(BigInt(c.max))) expect(await accepted(k, 'amfi:120716', x), `${x}`).toBe('clean')
    expect(await accepted(k, 'amfi:120716', BigInt(c.max) + 1n)).not.toBe('clean')
  })
  it('a US ETF: bound in US dollars, with the household translation; every amount up to it is clean and one cent above is not', async () => {
    // R17 (P8): a floor of ₹3,80,000, the default less the ₹1,20,000 of instalments due after the next 30 days. The capacity line is the
    // binding of the two floor checks; at the default floor the second leaves no room for one share once $3,000 is changed (until R17
    // the default floor was used here)
    const k = makeKit({ start: WED_11_NY, profile: { line: 38_000_000 } })
    for (const [t, p] of [['bid', '500.00'], ['ask', '500.05']] as const) k.market.update({ instrumentId: 'xus:SPY', type: t, price: p, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' })
    const none = await maxOrder(k.ctx, k.userId, 'xus:SPY', 'buy', k.clock.now())
    expect(none.max).toBe('0'); expect(none.text).toMatch(/Nothing can be put in/) // no dollars yet
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '3000.00', fixed: 'buy' })
    confirmPrepared(k, q); convertApproved(k.ctx, k.userId, q.approvalId)
    const c = await maxOrder(k.ctx, k.userId, 'xus:SPY', 'buy', k.clock.now())
    expect(c.currency).toBe('USD'); expect(BigInt(c.max)).toBeGreaterThan(0n); expect(BigInt(c.max)).toBeLessThanOrEqual(300_000n)
    expect(c.homeText).toMatch(/reference rate/); expect(c.homeMax).toMatch(/^₹/)
    // below the price of one share (50,005 cents) and its commission nothing can be bought at all, which is granularity, not a rule
    for (const x of samples(BigInt(c.max)).filter((v) => v >= 60_000n)) expect(await accepted(k, 'xus:SPY', x), `${x}`).toBe('clean')
    if (BigInt(c.max) < 300_000n) expect(await accepted(k, 'xus:SPY', BigInt(c.max) + 1n)).not.toBe('clean')
  })
  it('a US share: the floor\'s sentence says what the floor does, every dollar the share costs off the worst case, and names the check that stops even one share (SPECS-S1 fault 3)', async () => {
    // A fresh household at the floor it opens with (the defaults of a new example household): its worst case is ₹6,50,000 against a floor
    // of ₹5,00,000, and ₹1,20,000 on record falls due after the next 30 days, so R17's second floor check leaves ₹30,000 of room before
    // any dollars are changed, and changing $2,000 uses some of that. A US share counts as nothing toward the floor (the floor cannot sell
    // it, policy.ts), so one share at $500.05 with its commission takes about ₹42,100 off the worst case. Not one share fits.
    const US = '(a US share counts as nothing toward your floor, because the floor cannot sell it: every dollar it costs comes off your worst case)'
    const spy = (k: Kit): void => { for (const [t, p] of [['bid', '500.00'], ['ask', '500.05']] as const) k.market.update({ instrumentId: 'xus:SPY', type: t, price: p, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' }) }
    const dollars = (k: Kit, amount: string): void => { const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount, fixed: 'buy' }); confirmPrepared(k, q); convertApproved(k.ctx, k.userId, q.approvalId) }
    const k = makeKit({ start: WED_11_NY }); spy(k); dollars(k, '2000.00')
    expect(dueLater(k.db, k.userId, k.clock.now()).total).toBe(12_000_000)
    const none = await maxOrder(k.ctx, k.userId, 'xus:SPY', 'buy', k.clock.now())
    expect(none.max).toBe('0')
    // the check that refuses the smallest purchase, not the one that refuses the whole balance
    expect(none.binding?.check).toBe('worst-case-stays-above-floor-with-later-dues')
    expect(none.text).toBe(`Nothing can be put into SPDR S&P 500 ETF Trust (paper, US) today: even one share would take your worst case below your floor of ₹5,00,000.00 once the ₹1,20,000.00 on record that falls due after the next 30 days is counted ${US}.`)
    expect(none.why).toBe(none.text)
    // the engine agrees: one share and its commission is accepted only by going below the floor knowingly, never as capacity
    expect(await accepted(k, 'xus:SPY', 60_000n)).toBe('needs-acknowledgement')
    // with room for two shares (a floor the household lowered to ₹4,10,000), the second check binds at a positive figure, in the same words
    saveProfile(k.db, k.userId, { line: 41_000_000 })
    const two = await maxOrder(k.ctx, k.userId, 'xus:SPY', 'buy', k.clock.now())
    expect(BigInt(two.max)).toBeGreaterThan(100_000n); expect(BigInt(two.max)).toBeLessThan(200_000n)
    expect(two.text).toMatch(new RegExp(`^You can put up to USD [\\d,]+\\.\\d\\d into SPDR S&P 500 ETF Trust \\(paper, US\\) today: more would take your worst case below your floor of ₹4,10,000\\.00 once the ₹1,20,000\\.00 on record that falls due after the next 30 days is counted ${US.replace(/[()]/g, '\\$&')}\\.$`))
    // a household with nothing due later: the first check binds, in the same words
    const plain = makeKit({ start: WED_11_NY, opening: { bank: 80_000_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, profile: { line: 68_000_000 } }); spy(plain); dollars(plain, '2000.00')
    expect(dueLater(plain.db, plain.userId, plain.clock.now()).total).toBe(0)
    const first = await maxOrder(plain.ctx, plain.userId, 'xus:SPY', 'buy', plain.clock.now())
    expect(first.binding?.check).toBe('worst-case-stays-above-floor')
    expect(BigInt(first.max)).toBeGreaterThan(100_000n); expect(BigInt(first.max)).toBeLessThan(200_000n)
    expect(first.text).toMatch(new RegExp(`^You can put up to USD [\\d,]+\\.\\d\\d into SPDR S&P 500 ETF Trust \\(paper, US\\) today: more would take your worst case below your floor of ₹6,80,000\\.00 ${US.replace(/[()]/g, '\\$&')}\\.$`))
    for (const t of [none.text, two.text, first.text]) expect(t).not.toMatch(/% of this|as at risk|spread/)
  })
  it('a shut exchange: nothing can be bought, and the binding check says the exchange is closed', async () => {
    const k = makeKit({ start: Date.parse('2026-11-18T14:00:00Z') }) // 19:30 India time
    k.quote('xchg:NIFTYBEES', 'bid', '99.95'); k.quote('xchg:NIFTYBEES', 'ask', '100.05')
    const c = await maxOrder(k.ctx, k.userId, 'xchg:NIFTYBEES', 'buy', k.clock.now())
    expect(c.max).toBe('0'); expect(c.why).toMatch(/exchange is shut/i)
  })
  it('a small floor change moves the figure: raising the floor lowers it (the figure is the engine\'s, not a constant)', async () => {
    const k = makeKit(); k.nav('amfi:120716', '2026-11-17', '205.0000')
    const before = BigInt((await maxOrder(k.ctx, k.userId, 'amfi:120716', 'buy', k.clock.now())).max)
    saveProfile(k.db, k.userId, { line: 70_000_000 })
    const after = BigInt((await maxOrder(k.ctx, k.userId, 'amfi:120716', 'buy', k.clock.now())).max)
    expect(after).toBeLessThan(before)
  })

  it('the sentences: one per binding rule, from the check\'s name and the figures at the capacity, never the engine\'s approval wording', async () => {
    const out: string[] = []
    const k = makeKit(); k.nav('amfi:120716', '2026-11-17', '205.0000')
    const fund = await maxOrder(k.ctx, k.userId, 'amfi:120716', 'buy', k.clock.now()); out.push(fund.text)
    expect(fund.text).toMatch(/^You can put up to ₹.* into UTI Nifty 50 Index Fund.* today: (more would take your worst case below your floor of ₹[\d,.]+ (?:once the ₹[\d,.]+ on record that falls due after the next 30 days is counted )?\(QED counts \d+(\.\d)?% of this (fund|ETF|share|holding) as at risk, and its charges and the spread in full\)\.|more would leave less in your bank than the ₹[\d,.]+ kept for what is due\.|that is what your bank account holds that is free to use\.)$/)
    const closed = makeKit({ start: Date.parse('2026-11-18T14:00:00Z') }); closed.quote('xchg:NIFTYBEES', 'bid', '99.95'); closed.quote('xchg:NIFTYBEES', 'ask', '100.05')
    const shut = await maxOrder(closed.ctx, closed.userId, 'xchg:NIFTYBEES', 'buy', closed.clock.now()); out.push(shut.text)
    expect(shut.text).toMatch(/^Nothing can be bought now: the exchange is shut until Thu 19 Nov, 09:15 India time\.$/) // R17 H-DEMO5 (H-13a): as the app shows dates, never a machine date
    const sale = await maxOrder(k.ctx, k.userId, 'amfi:120716', 'sell', k.clock.now()); out.push(sale.text)
    expect(sale.text).toBe('Nothing can be sold: you hold none of UTI Nifty 50 Index Fund (Direct, Growth) that is free to sell.')
    for (const t of out) expect(t).not.toMatch(/approved|was not sent|Review it again|Worst case ₹/)
    writeFileSync(process.env.QED_SENTENCES ?? '/dev/null', out.join('\n'))
  })
  it('one minor unit above the capacity on a fresh household: the sheet says what would happen and what the owner can do, nothing about an approval or a send', async () => {
    const k = makeKit(); k.nav('amfi:120716', '2026-11-17', '205.0000')
    const c = await maxOrder(k.ctx, k.userId, 'amfi:120716', 'buy', k.clock.now())
    const p = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: 'amfi:120716', side: 'buy', amount: Number(BigInt(c.max) + 1n) })
    const words = [p.refusal ?? '', ...p.warnings, ...p.lines.map((l) => `${l.label} ${l.value} ${l.note ?? ''}`)].join(' ')
    expect(words).not.toMatch(/When you approved|was not sent|Review it again/)
    expect(words).toMatch(/below your floor|bank account|worst case/i)
  })
})

describe('R17 FIX-V1 (C-1): the capacity line writes every figure in the household\'s own home currency', () => {
  // The visual review: a US-dollar household's US-share estimate on Grow → Trade read "your floor of ₹5,400.00 once the ₹1,280.00 on
  // record": the floor and the dues are the household's own dollars, written as rupees.
  const US = '(a US share counts as nothing toward your floor, because the floor cannot sell it: every dollar it costs comes off your worst case)'
  const esc = (s: string): string => s.replace(/[()]/g, '\\$&')
  const spy = (k: Kit): void => { for (const [t, p] of [['bid', '500.00'], ['ask', '500.05']] as const) k.market.update({ instrumentId: 'xus:SPY', type: t, price: p, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' }) }
  // USD 10,000 in the bank (a dollar home's bank holds its dollars, so it pays for a US share directly) and a floor of USD 8,800
  const home = (homeCurrency: 'USD' | 'HKD', loans = false): Kit => makeKit({ start: WED_11_NY, opening: { bank: 1_000_000, fd: 0, card: 0, personalLoan: loans ? 600_000 : 0, homeLoan: 0 }, profile: { homeCurrency, income: 0, personalLoanEmi: loans ? 64_000 : 0, homeLoanEmi: 0, line: 880_000 } })

  it('a US-dollar home buying a US share: its floor in dollars, never in rupees (the reviewer\'s Grow → Trade estimate)', async () => {
    const k = home('USD'); spy(k)
    const c = await maxOrder(k.ctx, k.userId, 'xus:SPY', 'buy', k.clock.now())
    expect(c.binding?.check).toBe('worst-case-stays-above-floor')
    expect(c.text).toMatch(new RegExp(`^You can put up to USD [\\d,]+\\.\\d\\d into SPDR S&P 500 ETF Trust \\(paper, US\\) today: more would take your worst case below your floor of USD 8,800\\.00 ${esc(US)}\\.$`))
    expect(c.text).not.toMatch(/₹|rupee/i)
  })
  it('a US-dollar home with instalments due later: the floor and the dues on record both in dollars', async () => {
    const k = home('USD', true); spy(k)
    const later = dueLater(k.db, k.userId, k.clock.now()).total
    expect(later).toBeGreaterThan(0)
    const c = await maxOrder(k.ctx, k.userId, 'xus:SPY', 'buy', k.clock.now())
    expect(c.binding?.check).toBe('worst-case-stays-above-floor-with-later-dues')
    const dues = `USD ${(later / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    expect(c.text).toContain(`would take your worst case below your floor of USD 8,800.00 once the ${dues} on record that falls due after the next 30 days is counted ${US}.`)
    expect(c.text).not.toMatch(/₹|rupee/i)
  })
  it('every sentence, for a dollar home and a Hong Kong dollar home: no rupee sign and no rupee word; the rupee home reads as before', () => {
    const checks = ['funds-available', 'worst-case-stays-above-floor', 'worst-case-stays-above-floor-with-later-dues', 'stays-liquid', 'market-open', 'price-fresh', 'us-order-within-cap', 'book-can-fill', 'instrument-tradable', 'reference-rate-usable', 'a-rule-with-no-sentence']
    const fmt = (m: bigint): string => `USD ${m}`
    for (const c of ['USD', 'HKD'] as const) {
      const k = home(c, true); spy(k)
      for (const check of checks) for (const at of [0n, 120_000n]) {
        const s = capacitySentence(k.ctx, k.userId, 'xus:SPY', check, 'buy', at, k.clock.now(), fmt)
        expect(s, `${c} ${check}`).not.toMatch(/₹|rupee/i)
      }
      expect(capacitySentence(k.ctx, k.userId, 'xus:SPY', 'stays-liquid', 'buy', 120_000n, k.clock.now(), fmt)).toMatch(new RegExp(`more would leave less in your bank than the ${c} [\\d,]+(\\.\\d\\d)? kept for what is due\\.$`))
    }
    const hk = home('HKD'); spy(hk)
    expect(capacitySentence(hk.ctx, hk.userId, 'xus:SPY', 'reference-rate-usable', 'buy', 0n, hk.clock.now(), fmt)).toBe('Nothing can be put into SPDR S&P 500 ETF Trust (paper, US) today: there is no usable dollar rate to size it in Hong Kong dollars.')
    // the rupee home: the same words and the same figures as before the fix
    const r = makeKit({ start: WED_11_NY }); spy(r)
    expect(capacitySentence(r.ctx, r.userId, 'xus:SPY', 'reference-rate-usable', 'buy', 0n, r.clock.now(), fmt)).toBe('Nothing can be put into SPDR S&P 500 ETF Trust (paper, US) today: there is no usable dollar rate to size it in rupees.')
    expect(capacitySentence(r.ctx, r.userId, 'xus:SPY', 'worst-case-stays-above-floor-with-later-dues', 'buy', 0n, r.clock.now(), fmt)).toBe(`Nothing can be put into SPDR S&P 500 ETF Trust (paper, US) today: even one share would take your worst case below your floor of ₹5,00,000.00 once the ₹1,20,000.00 on record that falls due after the next 30 days is counted ${US}.`)
    expect(capacitySentence(r.ctx, r.userId, 'xus:SPY', 'stays-liquid', 'buy', 120_000n, r.clock.now(), fmt)).toMatch(/more would leave less in your bank than the ₹[\d,]+\.\d\d kept for what is due\.$/)
  })
})
