/**
 * The sentence staysLiquid writes (its `detail`), in each shape it can take. It is what an owner and a judge read when QED
 * refuses or allows an action against what must stay in the bank, so the arithmetic a reader does on it must come out right:
 * the shortfall against what must stay is said as one figure beside the figure it is measured against, and a second date
 * appears only with its own figure. No rule changes: ok, firstWorse, needAfter and leftAfter are as before.
 *
 * The household (as in liquidity.test.ts "may not pay a bill ahead of its day"), worked by hand: no everyday spending;
 * instalments of ₹30,000 on 5 Dec 2026 and on 5 Jan 2027; with income up to 5 days late and one salary not arriving, no
 * salary is counted on before 6 Jan 2027. So ₹30,000 must be in the bank by 5 Dec and ₹60,000 in all by 5 Jan. SYNTHETIC.
 */
import { describe, expect, it } from 'vitest'
import { istInstant } from './core.ts'
import { staysLiquid } from './liquidity.ts'
import { type Kit, makeKit, T0 } from './testkit.ts'

const thin = (bank: number) => makeKit({ opening: { bank, fd: 0, card: 0, personalLoan: 30_000_000, homeLoan: 200_000_000 }, profile: { line: 0, spending: 0 } })
const payee = (k: Kit, handle: string): string => { const id = `pay_${handle.replace(/\W/g, '')}`; k.db.run('INSERT INTO payees (id, user_id, name, handle, category, created_at, verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, k.userId, 'City Power', handle, 'utility', k.clock.now() - 30 * 86_400_000, k.clock.now()); return id }
const bill = (k: Kit, amount: number, dueAt: number): string => { const id = `bill_${amount}_${dueAt}`; k.db.run("INSERT INTO bills (id, user_id, payee_id, amount, due_at, memo, state, created_at) VALUES (?, ?, ?, ?, ?, ?, 'due', ?)", id, k.userId, payee(k, 'power@upi'), amount, dueAt, '', k.clock.now()); return id }
const HARD = 'allowing for income up to 5 days late and one salary not arriving'

describe('staysLiquid: the sentence in each shape', () => {
  it('(c) it passes: what is left covers what must stay', () => {
    const s = staysLiquid(thin(10_000_000).db, 'usr_test', T0, 1_000_000)
    expect(s.ok).toBe(true)
    expect(s.detail).toBe(`₹1,00,000 is available in the bank and this takes ₹10,000, leaving ₹90,000; ₹60,000 must stay for what is due by 5 Jan 2027, ${HARD}, so what is left covers it.`)
  })
  it('(a) not short before, short after, first short on an earlier day: the shortfall against what must stay, then that day with its own figure', () => {
    // ₹70,000 less ₹45,000 leaves ₹25,000: ₹35,000 too little against ₹60,000 by 5 Jan, and already ₹5,000 too little on 5 Dec
    const s = staysLiquid(thin(7_000_000).db, 'usr_test', T0, 4_500_000)
    expect([s.ok, s.firstWorse]).toEqual([false, { date: '2026-12-05', shortBefore: 0, shortAfter: 500_000 }])
    expect(s.detail).toBe(`₹70,000 is available in the bank and this takes ₹45,000, leaving ₹25,000; ₹60,000 must stay for what is due by 5 Jan 2027, ${HARD}, so what is left is ₹35,000 too little. It would first be short on 5 Dec 2026, by ₹5,000.`)
  })
  it('(a) first short on the very day of what must stay: one sentence, no second date', () => {
    // ₹70,000 less ₹15,000 leaves ₹55,000: 5 Dec (₹30,000) is covered, 5 Jan (₹60,000) is ₹5,000 short
    const s = staysLiquid(thin(7_000_000).db, 'usr_test', T0, 1_500_000)
    expect([s.ok, s.firstWorse]).toEqual([false, { date: '2027-01-05', shortBefore: 0, shortAfter: 500_000 }])
    expect(s.detail).toBe(`₹70,000 is available in the bank and this takes ₹15,000, leaving ₹55,000; ₹60,000 must stay for what is due by 5 Jan 2027, ${HARD}, so what is left is ₹5,000 too little.`)
  })
  it('(b) already short before and worse after: the shortfall after, then what is missing before and after on the day made worse', () => {
    // ₹35,000 is already ₹25,000 short of ₹60,000 by 5 Jan; ₹100 more makes it ₹25,100; 5 Dec stays covered
    const s = staysLiquid(thin(3_500_000).db, 'usr_test', T0, 10_000)
    expect([s.ok, s.firstWorse]).toEqual([false, { date: '2027-01-05', shortBefore: 2_500_000, shortAfter: 2_510_000 }])
    expect(s.detail).toBe(`₹35,000 is available in the bank and this takes ₹100, leaving ₹34,900; ₹60,000 must stay for what is due by 5 Jan 2027, ${HARD}, so what is left is ₹25,100 too little. The bank is already short: what is missing for what is due by 5 Jan 2027 would grow from ₹25,000 to ₹25,100.`)
  })
  it('(d) nothing is due before income arrives', () => {
    const k = makeKit({ opening: { bank: 1_000_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, profile: { line: 0, spending: 0, personalLoanEmi: 0, homeLoanEmi: 0 } })
    const s = staysLiquid(k.db, k.userId, T0, 100_000)
    expect(s.ok).toBe(true)
    expect(s.detail).toBe('₹10,000 is available in the bank and this takes ₹1,000, leaving ₹9,000; nothing is due before income arrives.')
  })
  it('(e) paying a bill ahead of its day, refused: what must stay is said as it stands once the bill is paid', () => {
    // ₹35,000 less the ₹11,000 bill leaves ₹24,000; once it is paid ₹60,000 must stay by 5 Jan (₹36,000 too little), and
    // 5 Dec, which ₹35,000 covered, would be ₹6,000 short
    const k = thin(3_500_000)
    const b = bill(k, 1_100_000, istInstant('2026-12-06', '10:00'))
    const s = staysLiquid(k.db, k.userId, T0, 1_100_000, { paysBillId: b })
    expect([s.ok, s.firstWorse]).toEqual([false, { date: '2026-12-05', shortBefore: 0, shortAfter: 600_000 }])
    expect(s.detail).toBe(`₹35,000 is available in the bank and this takes ₹11,000, leaving ₹24,000; once this bill is paid, ₹60,000 must stay for what is due by 5 Jan 2027, ${HARD}, so what is left is ₹36,000 too little. It would first be short on 5 Dec 2026, by ₹6,000.`)
  })
  it('(e) paying a bill ahead of its day, allowed although already short: no day is left worse covered', () => {
    const k = thin(4_500_000)
    const b = bill(k, 1_100_000, istInstant('2026-12-06', '10:00'))
    const s = staysLiquid(k.db, k.userId, T0, 1_100_000, { paysBillId: b })
    expect([s.ok, s.firstWorse]).toEqual([true, null])
    expect(s.detail).toBe(`₹45,000 is available in the bank and this takes ₹11,000, leaving ₹34,000; once this bill is paid, ₹60,000 must stay for what is due by 5 Jan 2027, ${HARD}, so what is left is ₹26,000 too little. No day ahead is left worse covered than it already was.`)
  })
  it('(e) a prepayment says so in the same place', () => {
    const s = staysLiquid(thin(10_000_000).db, 'usr_test', T0, 1_000_000, { prepays: { code: 'loan:personal', amount: 1_000_000 } })
    expect(s.detail).toMatch(/^₹1,00,000 is available in the bank and this takes ₹10,000, leaving ₹90,000; once this prepayment is made, ₹[\d,]+(\.\d\d)? must stay for what is due by \d+ \w{3} \d{4}, allowing for income up to 5 days late and one salary not arriving, so what is left covers it\.$/)
  })
  it('a reader\'s arithmetic comes out right: available less taken is what is left, and what must stay less what is left is the shortfall named', () => {
    for (const [bank, out] of [[7_000_000, 4_500_000], [7_000_000, 1_500_000], [3_500_000, 10_000], [10_000_000, 1_000_000]] as const) {
      const s = staysLiquid(thin(bank).db, 'usr_test', T0, out)
      expect(s.leftAfter).toBe(bank - out)
      if (s.needAfter > s.leftAfter) expect(s.detail).toContain(`so what is left is ₹${((s.needAfter - s.leftAfter) / 100).toLocaleString('en-IN')} too little`)
    }
  })
})
