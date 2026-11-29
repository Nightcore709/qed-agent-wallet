/**
 * How much can go into this instrument now (R15). Property: for a household, an instrument and a side, every amount at or below the
 * figure is accepted by the real order preview with nothing the owner would have to accept knowingly (no floor or reserve acknowledgement),
 * and one minor unit above it is not: the preview refuses it, or its signed document says the owner accepts going below the floor or into
 * the bank's reserve. A seeded fault: a figure one unit too high or too low fails.
 */
import { confirmPrepared } from './us-test-helpers.ts'
import { writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { maxOrder } from './capacity.ts'
import { confirmApproval } from './approvals.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { saveProfile } from './household.ts'
import { previewAction } from './owner.ts'
import { type Kit, makeKit } from './testkit.ts'

const WED_11_NY = Date.parse('2026-11-18T16:00:00Z')
async function accepted(k: Kit, id: string, amount: bigint): Promise<'clean' | 'needs-acknowledgement' | 'refused'> {
  try {
    const p = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: id, side: 'buy', amount: Number(amount), ...(id.startsWith('amfi:') ? {} : { type: 'market' }) })
    if (p.refusal) return 'refused'
    const ack = (JSON.parse(p.document) as { acknowledged: { belowFloor: boolean; intoReserve: boolean } }).acknowledged
    return ack.belowFloor || ack.intoReserve ? 'needs-acknowledgement' : 'clean'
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
    const k = makeKit({ start: WED_11_NY })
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
    expect(fund.text).toMatch(/^You can put up to ₹.* into UTI Nifty 50 Index Fund.* today: (more would take your worst case below your floor of ₹[\d,.]+ \(QED counts \d+(\.\d)?% of this (fund|ETF|share|holding) as at risk, and its charges and the spread in full\)\.|more would leave less in your bank than the ₹[\d,.]+ kept for what is due\.|that is what your bank account holds that is free to use\.)$/)
    const closed = makeKit({ start: Date.parse('2026-11-18T14:00:00Z') }); closed.quote('xchg:NIFTYBEES', 'bid', '99.95'); closed.quote('xchg:NIFTYBEES', 'ask', '100.05')
    const shut = await maxOrder(closed.ctx, closed.userId, 'xchg:NIFTYBEES', 'buy', closed.clock.now()); out.push(shut.text)
    expect(shut.text).toMatch(/^Nothing can be bought now: the exchange is shut until 2026-11-19 09:15 India time\.$/)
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
