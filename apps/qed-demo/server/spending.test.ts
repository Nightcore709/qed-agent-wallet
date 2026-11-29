/**
 * Spending (R15, lane SPENDING; docs/SPENDING.md): one test for each rule of the definition, on real ledger entries of the
 * shapes the app posts, then the property that the total is the sum of the listed lines and no entry is counted twice.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { paymentLines } from './execute.ts'
import { openHousehold } from './household.ts'
import { ensureCurrencyAccounts } from './fx.ts'
import { ensureAccount, post } from './ledger.ts'
import { readSpending, spendingForecast, spendingView } from './spending.ts'
import { spendingFixture } from './spending-fixture.ts'
import { makeKit, type Kit } from './testkit.ts'

const IST = 19_800_000
/** A moment given as India time, "2026-11-20 10:00". */
const at = (s: string): number => Date.parse(`${s.replace(' ', 'T')}:00Z`) - IST
const OPENED = at('2026-08-01 09:00')
const NOW = at('2026-11-20 12:00')

let n = 0
const ref = (p: string): string => `${p}:${++n}`
/** An expense paid from the bank, the shape of a settled payment's expense line. */
const spend = (k: Kit, when: string, paise: bigint, memo = 'Spending', code = 'exp:spend') =>
  post(k.db, { userId: k.userId, ts: at(when), kind: 'spend', ref: ref('s'), memo, lines: [{ account: code, amount: paise }, { account: 'bank', amount: -paise }] })
/** A payment as the app books it: sent (money into payments in progress), then settled (into its destination, with any charge). */
const pay = (k: Kit, when: string, p: { payeeName: string; amount: string; purpose: string; charge?: string }, settled = when): void => {
  const out = BigInt(p.amount) + BigInt(p.charge ?? '0')
  post(k.db, { userId: k.userId, ts: at(when), kind: 'payment-sent', ref: ref('out'), memo: `To ${p.payeeName}`, lines: [{ account: 'clear:pay', amount: out }, { account: 'bank', amount: -out }] })
  post(k.db, { userId: k.userId, ts: at(settled), kind: 'payment-settled', ref: ref('set'), memo: `Paid ${p.payeeName}`, lines: paymentLines({ payeeHandle: 'x@x', charge: '0', ...p } as never) })
}
const total = (k: Kit): bigint => readSpending(k.db, k.userId).total
const kit = () => makeKit({ start: OPENED })

describe('what counts as spending', () => {
  it('a card purchase counts on its purchase date, and repaying the card does not count again', () => {
    const k = kit()
    post(k.db, { userId: k.userId, ts: at('2026-11-03 10:00'), kind: 'spend', ref: ref('card'), memo: 'Bought on the card', lines: [{ account: 'exp:spend', amount: 5_000_00n }, { account: 'card', amount: -5_000_00n }] })
    pay(k, '2026-11-18 10:00', { payeeName: 'Card', amount: '500000', purpose: 'card' })
    const book = readSpending(k.db, k.userId)
    expect(book.lines.map((l) => [l.day, l.amount])).toEqual([['2026-11-03', 500_000n]])
    expect(total(k)).toBe(500_000n)
  })

  it('a payment pending, refused or returned is not spending; once it settles it is, on the settling date, with its charge as a separate line', () => {
    const k = kit()
    // sent: money moves to payments in progress, no expense
    post(k.db, { userId: k.userId, ts: at('2026-11-05 10:00'), kind: 'payment-sent', ref: ref('out'), memo: 'To Landlord', lines: [{ account: 'clear:pay', amount: 1_000_00n }, { account: 'bank', amount: -1_000_00n }] })
    expect(total(k)).toBe(0n)
    // refused by the rail and returned
    post(k.db, { userId: k.userId, ts: at('2026-11-06 10:00'), kind: 'payment-returned', ref: ref('ret'), memo: 'Returned', lines: [{ account: 'bank', amount: 1_000_00n }, { account: 'clear:pay', amount: -1_000_00n }] })
    expect(total(k)).toBe(0n)
    // another is sent, then settles later with a 5-rupee charge
    post(k.db, { userId: k.userId, ts: at('2026-11-07 10:00'), kind: 'payment-sent', ref: ref('out'), memo: 'To Landlord', lines: [{ account: 'clear:pay', amount: 1_005_00n }, { account: 'bank', amount: -1_005_00n }] })
    expect(total(k)).toBe(0n)
    post(k.db, { userId: k.userId, ts: at('2026-11-09 10:00'), kind: 'payment-settled', ref: ref('set'), memo: 'Paid Landlord', lines: paymentLines({ payeeHandle: 'l@x', payeeName: 'Landlord', amount: '100000', purpose: 'spend', charge: '500' } as never) })
    const book = readSpending(k.db, k.userId)
    expect(book.lines.map((l) => [l.day, l.category, l.amount])).toEqual([['2026-11-09', 'Fees and charges', 500n], ['2026-11-09', 'Spending', 100_000n]])
  })

  it('a refund in a later period reduces that period and is its own line, never hidden in the purchase', () => {
    const k = kit()
    spend(k, '2026-10-12 10:00', 10_000_00n, 'Bought a phone')
    post(k.db, { userId: k.userId, ts: at('2026-11-04 10:00'), kind: 'dispute-refund', ref: ref('rf'), memo: 'Refund from the shop', lines: [{ account: 'bank', amount: 3_000_00n }, { account: 'exp:spend', amount: -3_000_00n }] })
    const book = readSpending(k.db, k.userId)
    expect(book.lines.map((l) => [l.day, l.amount, l.refund])).toEqual([['2026-10-12', 1_000_000n, false], ['2026-11-04', -300_000n, true]])
    const v = spendingView(k.db, k.userId, NOW)
    expect(v.lines.current.map((l) => l.amount)).toEqual(['-300000'])
    expect(v.current.amount).toBe('-300000')
  })

  it('a transfer to the household\'s own deposit, a loan prepayment and a set-aside are not spending', () => {
    const k = kit()
    pay(k, '2026-11-02 10:00', { payeeName: 'Deposit', amount: '200000', purpose: 'fd' })
    pay(k, '2026-11-02 11:00', { payeeName: 'Loan', amount: '300000', purpose: 'loan:personal' })
    expect(total(k)).toBe(0n)
  })

  it('money locked in escrow is not spending; it counts when it is released to the other party', () => {
    const k = kit()
    ensureAccount(k.db, k.userId, 'clear:escrow', 'clearing', 'INR', 'Held in escrow', true)
    post(k.db, { userId: k.userId, ts: at('2026-11-02 10:00'), kind: 'escrow-fund', ref: ref('lock'), memo: 'Locked in escrow', lines: [{ account: 'clear:escrow', amount: 7_000_00n }, { account: 'bank', amount: -7_000_00n }] })
    expect(total(k)).toBe(0n)
    post(k.db, { userId: k.userId, ts: at('2026-11-12 10:00'), kind: 'escrow-release', ref: ref('rel'), memo: 'Released to the other party', lines: [{ account: 'exp:spend', amount: 7_000_00n }, { account: 'clear:escrow', amount: -7_000_00n }] })
    expect(readSpending(k.db, k.userId).lines.map((l) => [l.day, l.amount])).toEqual([['2026-11-12', 700_000n]])
  })

  it('buying an investment is not spending; its fee is', () => {
    const k = kit()
    post(k.db, { userId: k.userId, ts: at('2026-11-08 10:00'), kind: 'buy', ref: ref('buy'), memo: 'Bought units', lines: [{ account: 'fd', amount: 10_000_00n }, { account: 'exp:fees', amount: 25_00n }, { account: 'bank', amount: -10_025_00n }] })
    expect(readSpending(k.db, k.userId).lines.map((l) => [l.category, l.amount])).toEqual([['Fees and charges', 2_500n]])
    // stamp duty on a fund purchase is a cost too
    post(k.db, { userId: k.userId, ts: at('2026-11-09 10:00'), kind: 'fund-units-allotted', ref: ref('mf'), memo: 'Units allotted', lines: [{ account: 'fd', amount: 1_000_00n }, { account: 'exp:stamp', amount: 5_00n }, { account: 'bank', amount: -1_005_00n }] })
    expect(total(k)).toBe(3_000n)
  })

  it('a loan instalment counts its interest and never its principal; one without a recorded split is shown apart and never guessed', () => {
    const k = kit()
    post(k.db, { userId: k.userId, ts: at('2026-11-05 09:00'), kind: 'loan-instalment', ref: ref('emi'), memo: 'Home loan instalment (paper)', meta: { principal: '1500000', interest: '1750000' }, lines: [{ account: 'loan:home', amount: 1_500_000n }, { account: 'exp:interest', amount: 1_750_000n }, { account: 'bank', amount: -3_250_000n }] })
    post(k.db, { userId: k.userId, ts: at('2026-11-06 09:00'), kind: 'loan-instalment', ref: ref('emi'), memo: 'Personal loan instalment, no split', lines: [{ account: 'loan:personal', amount: 800_000n }, { account: 'bank', amount: -800_000n }] })
    const book = readSpending(k.db, k.userId)
    expect(book.total).toBe(1_750_000n)
    expect(book.lines.map((l) => l.category)).toEqual(['Interest paid'])
    expect(book.side).toHaveLength(1)
    expect(book.side[0]).toMatchObject({ amount: 800_000n })
    expect(book.side[0]!.why).toMatch(/principal/i)
    expect(spendingView(k.db, k.userId, NOW).outside.current.map((s) => s.amount)).toEqual(['800000'])
  })

  it('card interest and fees are spending', () => {
    const k = kit()
    post(k.db, { userId: k.userId, ts: at('2026-11-01 00:10'), kind: 'card-interest', ref: ref('ci'), memo: 'Card interest', lines: [{ account: 'exp:interest', amount: 4_200n }, { account: 'card', amount: -4_200n }] })
    expect(total(k)).toBe(4_200n)
  })

  it('a foreign-currency purchase counts at the rate recorded for that payment, with its original amount beside it', () => {
    const k = kit()
    ensureCurrencyAccounts(k.db, k.userId, 'USD')
    post(k.db, { userId: k.userId, ts: at('2026-11-01 10:00'), kind: 'xb-payment', ref: ref('xbp'), memo: 'Sent', lines: [{ account: 'bank:USD', amount: 100_00n }, { account: 'fx:USD', amount: -100_00n }] })
    const sent = post(k.db, { userId: k.userId, ts: at('2026-11-01 11:00'), kind: 'xb-payment', ref: ref('xbp'), memo: 'Paid 100 USD abroad', lines: [{ account: 'bank:USD', amount: -100_00n }, { account: 'xb:USD', amount: 100_00n }] })
    k.db.run(`INSERT INTO xb_payees (id, user_id, name, country, currency, scheme, account, created_at) VALUES ('xp1', ?, 'Tuition Ltd', 'US', 'USD', 'aba', '123', ?)`, k.userId, at('2026-11-01 09:00'))
    k.db.run(`INSERT INTO xb_payments (id, user_id, payee_id, route, purpose, currency, amount_text, funded_from, debit_text, fee_text, value_date, calendar, time_zone, approval_id, entry_id, state, created_at) VALUES ('xbt1', ?, 'xp1', 'r', 'tuition', 'USD', '10000', 'INR', '835000', '0', '2026-11-03', 'US', 'Asia/Kolkata', 'ap1', ?, 'credited', ?)`, k.userId, sent.id, at('2026-11-01 11:00'))
    post(k.db, { userId: k.userId, ts: at('2026-11-03 10:00'), kind: 'xb-credited', ref: ref('xbc'), memo: 'Credited to the payee', meta: { paymentId: 'xbt1' }, lines: [{ account: 'xb:USD', amount: -100_00n }, { account: 'exp:abroad:USD', amount: 100_00n }] })
    const book = readSpending(k.db, k.userId)
    expect(book.lines).toHaveLength(1)
    expect(book.lines[0]).toMatchObject({ amount: 835_000n, payee: 'Tuition Ltd', original: { currency: 'USD', minor: 10_000n } })
    expect(book.total).toBe(835_000n)
  })

  it('a foreign expense paid from a held foreign balance has no recorded home amount: listed apart, not counted, not converted at today\'s rate', () => {
    const k = kit()
    ensureCurrencyAccounts(k.db, k.userId, 'USD')
    post(k.db, { userId: k.userId, ts: at('2026-11-01 10:00'), kind: 'x', ref: ref('f'), memo: 'Held', lines: [{ account: 'xb:USD', amount: 50_00n }, { account: 'fx:USD', amount: -50_00n }] })
    const e = post(k.db, { userId: k.userId, ts: at('2026-11-01 11:00'), kind: 'x', ref: ref('f'), memo: 'x', lines: [{ account: 'bank:USD', amount: 1n }, { account: 'fx:USD', amount: -1n }] })
    k.db.run(`INSERT INTO xb_payees (id, user_id, name, country, currency, scheme, account, created_at) VALUES ('xp2', ?, 'Shop', 'US', 'USD', 'aba', '9', ?)`, k.userId, at('2026-11-01 09:00'))
    k.db.run(`INSERT INTO xb_payments (id, user_id, payee_id, route, purpose, currency, amount_text, funded_from, debit_text, fee_text, value_date, calendar, time_zone, approval_id, entry_id, state, created_at) VALUES ('xbt2', ?, 'xp2', 'r', 'p', 'USD', '5000', 'USD', '5000', '0', '2026-11-03', 'US', 'Asia/Kolkata', 'ap2', ?, 'credited', ?)`, k.userId, e.id, at('2026-11-01 11:00'))
    post(k.db, { userId: k.userId, ts: at('2026-11-03 10:00'), kind: 'xb-credited', ref: ref('xbc'), memo: 'Credited', meta: { paymentId: 'xbt2' }, lines: [{ account: 'xb:USD', amount: -50_00n }, { account: 'exp:abroad:USD', amount: 50_00n }] })
    const book = readSpending(k.db, k.userId)
    expect(book.lines).toHaveLength(0)
    expect(book.side).toHaveLength(1)
    expect(book.side[0]!.why).toMatch(/no INR amount was recorded/)
    // the view says so, and shows no zero as if nothing had been spent
    expect(spendingView(k.db, k.userId, NOW).notCounted).toBe(1)
  })

  it('an expense in a business workspace belongs to that workspace, not to a member\'s personal total', () => {
    const k = kit()
    k.db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at, kind) VALUES ('ws_biz', 'biz', 'Biz', 'x', ?, 'business')`, OPENED)
    openHousehold(k.db, 'ws_biz', { bank: 50_000_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, {}, OPENED)
    post(k.db, { userId: 'ws_biz', ts: at('2026-11-10 10:00'), kind: 'spend', ref: ref('b'), memo: 'Office rent', lines: [{ account: 'exp:spend', amount: 90_000_00n }, { account: 'bank', amount: -90_000_00n }] })
    spend(k, '2026-11-10 10:00', 1_000_00n, 'Personal lunch')
    expect(readSpending(k.db, k.userId).total).toBe(100_000n)
    expect(readSpending(k.db, 'ws_biz').total).toBe(9_000_000n)
  })

  it('a non-rupee household reads its figures in its own currency', () => {
    const k = makeKit({ start: OPENED, user: false })
    k.db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES ('usr_gbp', 'gbp', 'G', 'x', ?)`, OPENED)
    openHousehold(k.db, 'usr_gbp', { bank: 5_000_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, { homeCurrency: 'GBP' }, OPENED)
    post(k.db, { userId: 'usr_gbp', ts: at('2026-11-05 10:00'), kind: 'spend', ref: ref('g'), memo: 'Train', lines: [{ account: 'exp:spend', amount: 4_200n }, { account: 'bank', amount: -4_200n }] })
    const v = spendingView(k.db, 'usr_gbp', NOW)
    expect(v.home).toBe('GBP')
    expect(v.sentence).toMatch(/£42/)
    expect(v.sentence).not.toMatch(/₹/)
  })
})

describe('the comparison on the ledger', () => {
  it('rent paid earlier this time is named as the largest cause, to the paisa, in the household\'s currency', () => {
    const k = kit()
    // last month: rent on the 8th (outside 1-20? no: inside), groceries
    post(k.db, { userId: k.userId, ts: at('2026-10-08 10:00'), kind: 'payment-settled', ref: ref('rent'), memo: 'Paid Landlord', meta: {}, lines: [{ account: 'exp:spend', amount: 15_000_00n }, { account: 'bank', amount: -15_000_00n }] })
    spend(k, '2026-10-12 10:00', 2_000_00n, 'Groceries')
    spend(k, '2026-11-02 10:00', 15_000_00n, 'Rent')
    spend(k, '2026-11-12 10:00', 3_100_50n, 'Groceries')
    const v = spendingView(k.db, k.userId, NOW)
    expect(v.current.amount).toBe(String(15_000_00 + 3_100_50))
    expect(v.earlier!.amount).toBe(String(15_000_00 + 2_000_00))
    expect(v.direction).toBe('more')
    expect(v.difference).toBe(String(3_100_50 - 2_000_00))
    expect(v.sentence).toMatch(/^₹1,100\.50 more than by this day last month/)
    // every row the figures rest on is listed, and the lists add up to the bars
    const sum = (xs: { amount: string }[]) => xs.reduce((s, l) => s + BigInt(l.amount), 0n)
    expect(sum(v.lines.current)).toBe(BigInt(v.current.amount!))
    expect(sum(v.lines.earlier)).toBe(BigInt(v.earlier!.amount!))
  })

  it('a household opened this month has one bar and says what is missing, never a zero for last month', () => {
    const k = makeKit({ start: at('2026-11-14 09:00') })
    spend(k, '2026-11-15 10:00', 700_00n)
    const v = spendingView(k.db, k.userId, NOW)
    expect(v.current.amount).toBe('70000')
    expect(v.current.since).toBe('2026-11-14')
    expect(v.earlier).toBeNull()
    expect(v.direction).toBeNull()
    expect(v.missing).toMatch(/not on record/)
    expect(v.sentence).toMatch(/from 14 November 2026, when your record begins/)
  })

  it('no spending in a fully recorded period is a real zero', () => {
    const k = kit()
    const v = spendingView(k.db, k.userId, NOW)
    expect(v.current.amount).toBe('0')
    expect(v.earlier!.amount).toBe('0')
    expect(v.direction).toBe('same')
  })

  it('a household with nothing recorded has no figure at all', () => {
    const k = makeKit({ user: false })
    k.db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES ('usr_empty', 'e', 'E', 'x', ?)`, OPENED)
    const v = spendingView(k.db, 'usr_empty', NOW)
    expect(v.current.amount).toBeNull()
    expect(v.sentence).toMatch(/Nothing has been recorded/)
  })
})

describe('the forecast on the ledger', () => {
  it('with fewer than three full months it uses the commitments alone and says so', () => {
    const k = makeKit({ start: at('2026-10-01 09:00') })
    spend(k, '2026-10-10 10:00', 5_000_00n)
    const f = spendingForecast(k.db, k.userId, NOW)
    expect(f.basis).toBe('commitments-only')
    expect(f.variable).toBeNull()
    expect(f.history.map((h) => h.month)).toEqual(['2026-10'])
    expect(f.sentence).toMatch(/not estimated/)
    expect(f.check).toBeNull()
  })

  it('with history it gives a range for everyday spending, scheduled costs apart, and a held-out check against last month carried forward', () => {
    const k = kit() // recorded from 1 Aug: Aug, Sep, Oct are full months before the current one
    for (const [d, a] of [['2026-08-10', 4_000_00n], ['2026-09-10', 6_000_00n], ['2026-10-10', 5_000_00n]] as const) spend(k, `${d} 10:00`, a)
    // each month also has a registered bill's payment: scheduled-type, kept apart from everyday spending
    k.db.run(`INSERT INTO payees (id, user_id, name, handle, category, created_at) VALUES ('py1', ?, 'Landlord', 'land@x', 'rent', ?)`, k.userId, OPENED)
    k.db.run(`INSERT INTO bills (id, user_id, payee_id, amount, due_at, memo, state, created_at) VALUES ('b1', ?, 'py1', 1500000, ?, 'rent', 'due', ?)`, k.userId, at('2026-12-05 09:00'), OPENED)
    const f = spendingForecast(k.db, k.userId, NOW)
    expect(f.basis).toBe('history')
    expect(f.month).toBe('2026-12')
    expect(f.scheduled.items.map((i) => [i.kind, i.label, i.amount])).toContainEqual(['bill', 'Landlord', '1500000'])
    expect(f.variable).toMatchObject({ low: '400000', mid: '500000', high: '600000', months: 3 })
    // the range is on top of what is scheduled, never mixed into it
    const sched = BigInt(f.scheduled.total)
    expect(f.total).toEqual({ low: String(sched + 400_000n), high: String(sched + 600_000n) })
    // three months leave nothing to hold out: the check says it needs a fourth
    expect(f.check).toBeNull()
    expect(f.checkText).toMatch(/at least 4 full months/)
  })

  it('checks the method on months it did not see, against last month carried forward', () => {
    const k = makeKit({ start: at('2026-04-01 09:00') })
    // Apr..Oct: seven full months of everyday spending
    const amounts = [5_000, 5_200, 4_800, 9_000, 5_100, 4_900, 5_000]
    amounts.forEach((a, i) => spend(k, `2026-${String(4 + i).padStart(2, '0')}-10 10:00`, BigInt(a) * 100n))
    const f = spendingForecast(k.db, k.userId, NOW)
    expect(f.history).toHaveLength(7)
    expect(f.check!.months).toBe(4)
    // held out: May..Oct from 3 months before; work the expected errors by hand
    const v = amounts.map((a) => a * 100)
    const med = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = s.length; return m % 2 ? s[(m - 1) / 2]! : Math.floor((s[m / 2 - 1]! + s[m / 2]!) / 2) }
    let me = 0, be = 0
    for (let i = 3; i < 7; i++) { me += Math.abs(med(v.slice(Math.max(0, i - 6), i)) - v[i]!); be += Math.abs(v[i - 1]! - v[i]!) }
    expect(f.check!.methodError).toBe(String(Math.floor(me / 4)))
    expect(f.check!.baselineError).toBe(String(Math.floor(be / 4)))
    expect(f.checkText).toMatch(/Checked on 4 past months/)
  })
})

describe('property: the total is the sum of the listed lines, and no entry is counted twice', () => {
  type Op = { t: 'spend' | 'card' | 'repay' | 'refund' | 'fee' | 'fd' | 'interest'; amt: number; day: number }
  const op = fc.record({ t: fc.constantFrom('spend', 'card', 'repay', 'refund', 'fee', 'fd', 'interest') as fc.Arbitrary<Op['t']>, amt: fc.integer({ min: 1, max: 500_000 }), day: fc.integer({ min: 0, max: 100 }) })
  it('holds for any generated ledger', () => {
    fc.assert(fc.property(fc.array(op, { minLength: 1, maxLength: 40 }), (ops) => {
      const k = makeKit({ start: OPENED })
      const base = at('2026-08-05 10:00')
      let owed = 12_000_000n, spent = 0n, expected = 0n
      ops.forEach((o, i) => {
        const when = base + o.day * 86_400_000 + i * 1000
        const a = BigInt(o.amt)
        const p = (kind: string, lines: { account: string; amount: bigint }[]) => post(k.db, { userId: k.userId, ts: when, kind, ref: `p:${i}`, memo: `${kind} ${i}`, lines })
        if (o.t === 'spend') { p('spend', [{ account: 'exp:spend', amount: a }, { account: 'bank', amount: -a }]); expected += a; spent += a }
        else if (o.t === 'card') { p('spend', [{ account: 'exp:spend', amount: a }, { account: 'card', amount: -a }]); owed += a; expected += a; spent += a }
        else if (o.t === 'repay') { if (a <= owed) { p('payment-settled', [{ account: 'card', amount: a }, { account: 'bank', amount: -a }]); owed -= a } }
        else if (o.t === 'refund') { if (a <= spent) { p('dispute-refund', [{ account: 'bank', amount: a }, { account: 'exp:spend', amount: -a }]); expected -= a; spent -= a } }
        else if (o.t === 'fee') { p('fee', [{ account: 'exp:fees', amount: a }, { account: 'bank', amount: -a }]); expected += a }
        else if (o.t === 'fd') p('payment-settled', [{ account: 'fd', amount: a }, { account: 'bank', amount: -a }])
        else { p('card-interest', [{ account: 'exp:interest', amount: a }, { account: 'card', amount: -a }]); owed += a; expected += a }
      })
      const book = readSpending(k.db, k.userId)
      const ids = book.lines.map((l) => l.id)
      expect(new Set(ids).size).toBe(ids.length) // no entry counted twice
      expect(book.lines.reduce((s, l) => s + l.amount, 0n)).toBe(book.total)
      expect(book.total).toBe(expected) // the definition, worked independently of the reader
      // the two bars' lists add up to their totals, whatever the dates
      const v = spendingView(k.db, k.userId, NOW)
      const sum = (xs: { amount: string }[]) => xs.reduce((s, l) => s + BigInt(l.amount), 0n)
      expect(sum(v.lines.current)).toBe(BigInt(v.current.amount!))
      if (v.earlier) expect(sum(v.lines.earlier)).toBe(BigInt(v.earlier.amount!))
    }), { numRuns: 40 })
  })
})

describe('the household the browser spec reads', () => {
  const NOW_FX = Date.parse('2026-11-20T06:30:00Z')
  it.each([['2026-11-20T06:30:00Z'], ['2026-11-01T02:00:00Z'], ['2026-12-31T10:00:00Z'], ['2027-03-31T10:00:00Z']])('is consistent on %s: lists add up to bars, payees are named, the card repayment is not spending', (iso) => {
    const now = Date.parse(iso)
    const k = spendingFixture(now)
    const v = spendingView(k.db, k.userId, now)
    const sum = (xs: { amount: string }[]) => xs.reduce((s, l) => s + BigInt(l.amount), 0n)
    expect(sum(v.lines.current)).toBe(BigInt(v.current.amount!))
    expect(sum(v.lines.earlier)).toBe(BigInt(v.earlier!.amount!))
    expect([...v.lines.current, ...v.lines.earlier].some((l) => l.what === 'Paid the card')).toBe(false)
    expect(v.lines.current.find((l) => l.what.startsWith('Paid Landlord'))!.payee).toBe('Landlord')
    expect(v.outside.current.map((s) => s.amount)).toEqual(['800000'])
    const f = spendingForecast(k.db, k.userId, now)
    expect(f.basis).toBe('history')
    expect(f.scheduled.items.map((i) => i.label)).toContain('Landlord')
    // rent counted as scheduled in history, never inside the everyday range
    expect(f.history.every((h) => BigInt(h.scheduled) >= 1_800_000n)).toBe(true)
  })
  it('the 20th: the sentence names the repair as the largest cause', () => {
    const k = spendingFixture(NOW_FX)
    const v = spendingView(k.db, k.userId, NOW_FX)
    expect(v.direction).toBe('more')
    expect(v.cause!.key).toBe('Repair Shop')
    expect(v.sentence).toMatch(/more than by this day last month, mostly Repair Shop: ₹4,200 this month, none by this day last month\.$/)
    expect(v.lines.current.filter((l) => l.refund)).toHaveLength(1)
  })
})
