/**
 * A household with four full months and this one of paper history, for reading the spending glance as rendered (R15, lane SPENDING). Dates
 * are relative to the instant given, so the same story holds on any day of the month: rent on the 1st (a bill on record),
 * groceries, a repair this month that last month's same days did not have, a refund, a card purchase and its repayment
 * (the repayment is not spending), and a loan instalment whose record has no split (listed apart). The browser spec
 * (browser/tests/r15-spending.spec.ts) computes the views here and serves them to the real interface; server/spending.test.ts
 * reads the same household.
 */
import { dayStartIn } from '../shared/period.ts'
import { zonedParts } from '../shared/zone.ts'
import { post } from './ledger.ts'
import { makeKit, type Kit } from './testkit.ts'

const Z = 'Asia/Kolkata'
const p2 = (n: number): string => String(n).padStart(2, '0')

export function spendingFixture(now: number): Kit {
  const t = zonedParts(now, Z)
  const month = (back: number): { y: number; m: number } => { const i = t.y * 12 + (t.m - 1) - back; return { y: Math.floor(i / 12), m: (i % 12) + 1 } }
  const day = (back: number, d: number, hm = '10:00'): number => {
    const { y, m } = month(back)
    const [h, mi] = hm.split(':').map(Number)
    const len = new Date(Date.UTC(y, m, 0)).getUTCDate()
    return dayStartIn(`${y}-${p2(m)}-${p2(Math.min(d, len))}`, Z) + (h! * 60 + mi!) * 60_000
  }
  const kit = makeKit({ start: day(4, 1, '09:00') })
  let n = 0
  const payee = (id: string, name: string, handle: string) => {
    kit.db.run('INSERT INTO payees (id, user_id, name, handle, category, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, kit.userId, name, handle, 'general', day(4, 1))
  }
  payee('py_rent', 'Landlord', 'landlord@bank'); payee('py_shop', 'Fresh Mart', 'freshmart@bank'); payee('py_fix', 'Repair Shop', 'repair@bank')
  const action = (name: string, handle: string, extra: Record<string, unknown> = {}): string => {
    const id = `act_fx${++n}`
    kit.db.run(`INSERT INTO actions (id, user_id, origin, kind, venue, economic_id, state, params_json, created_at, updated_at) VALUES (?, ?, 'owner', 'payment', 'paper-rail', ?, 'done', ?, ?, ?)`, id, kit.userId, `eco${n}`, JSON.stringify({ payeeName: name, payeeHandle: handle, amount: '1', purpose: 'spend', ...extra }), now, now)
    return id
  }
  const paid = (ts: number, name: string, handle: string, paise: bigint, extra: Record<string, unknown> = {}) => post(kit.db, { userId: kit.userId, ts, kind: 'payment-settled', ref: `fx:${++n}`, memo: `Paid ${name}`, meta: { actionId: action(name, handle, extra) }, lines: [{ account: 'exp:spend', amount: paise }, { account: 'bank', amount: -paise }] })
  const d = t.d
  for (let back = 4; back >= 0; back--) {
    paid(day(back, 1, '00:30'), 'Landlord', 'landlord@bank', 18_000_00n, { billId: 'b' })
    paid(day(back, Math.min(d, 20), '09:00'), 'Fresh Mart', 'freshmart@bank', BigInt(2_800_00 + back * 90_00))
    if (back > 0) paid(day(back, 27, '11:00'), 'Repair Shop', 'repair@bank', BigInt(1_200_00 + back * 40_00))
  }
  // this month only: a larger repair, a refund of part of the groceries, a card purchase repaid from the bank
  paid(day(0, Math.max(1, d - 1), '08:00'), 'Repair Shop', 'repair@bank', 4_200_00n)
  post(kit.db, { userId: kit.userId, ts: day(0, d, '00:40'), kind: 'dispute-refund', ref: `fx:${++n}`, memo: 'Refund from Fresh Mart after your dispute', meta: { actionId: action('Fresh Mart', 'freshmart@bank') }, lines: [{ account: 'bank', amount: 350_50n }, { account: 'exp:spend', amount: -350_50n }] })
  post(kit.db, { userId: kit.userId, ts: day(0, 1, '01:00'), kind: 'spend', ref: `fx:${++n}`, memo: 'Cinema, on the card', lines: [{ account: 'exp:spend', amount: 900_00n }, { account: 'card', amount: -900_00n }] })
  post(kit.db, { userId: kit.userId, ts: day(0, 1, '01:30'), kind: 'payment-sent', ref: `fx:${++n}`, memo: 'To the card', lines: [{ account: 'clear:pay', amount: 900_00n }, { account: 'bank', amount: -900_00n }] })
  post(kit.db, { userId: kit.userId, ts: day(0, 1, '02:00'), kind: 'payment-settled', ref: `fx:${++n}`, memo: 'Paid the card', lines: [{ account: 'card', amount: 900_00n }, { account: 'clear:pay', amount: -900_00n }] })
  post(kit.db, { userId: kit.userId, ts: day(0, 1, '09:00'), kind: 'loan-instalment', ref: `fx:${++n}`, memo: 'Personal loan instalment, imported without a split', lines: [{ account: 'loan:personal', amount: 8_000_00n }, { account: 'bank', amount: -8_000_00n }] })
  // next month's rent, a bill on record
  kit.db.run(`INSERT INTO bills (id, user_id, payee_id, amount, due_at, memo, state, created_at) VALUES ('bill_fx', ?, 'py_rent', 1800000, ?, 'Rent', 'due', ?)`, kit.userId, day(-1, 1, '09:00'), day(0, 1))
  return kit
}
