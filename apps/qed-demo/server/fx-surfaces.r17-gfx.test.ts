/**
 * R17 G-FX (14 Dec): the exchange's own surfaces, as the signed-in walk found them on 535350ea
 * (g-walk faults W-08, W-09, W-10, W-19 and its addition).
 *
 * W-08: My accounts kept the old bank balance beside the new balances until a reload. A conversion now tells every open page that
 *       the bank account changed (the `action` topic every money view listens to).
 * W-09: the approval sheet's "You pay" left out the fee. What the person signs states the total that leaves the bank (or reaches it),
 *       the rate and the fee.
 * W-10: a dollar figure was grouped the Indian way ("USD 2,50,000.00"). Each figure is grouped by its own currency's convention.
 * W-19: a conversion approved with a passkey had no receipt and was missing from Activity. Each now has a receipt, is listed, and its
 *       bank line names the fee beside one figure for what left the bank.
 *
 * Pricing is not touched here (G-RATES owns which rates and haircuts price a conversion): every figure below is read from the quote.
 *
 *   npx vitest run server/fx-surfaces.r17-gfx.test.ts --maxWorkers=1
 */
import { describe, expect, it } from 'vitest'
import { convertExchange, prepareExchange } from './exchange.ts'
import { conversionsForActivity, convertApproved, prepareConversion } from './fx.ts'
import { balance } from './ledger.ts'
import { listReceipts, verifyChain } from './receipts.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { type Kit, makeKit } from './testkit.ts'
import { type Currency, money, moneyText } from '../shared/currency.ts'

/** 20 Nov 2026, 10:30 IST: after the recorded reference rates (as server/fx.test.ts). */
const T1 = Date.parse('2026-11-20T05:00:00Z')
/** 25 Nov 2026, as server/exchange-sheet.r17-exchange.test.ts prices every other home. */
const T2 = Date.parse('2026-11-25T05:00:00Z')
const rupeeKit = (): Kit => makeKit({ start: T1 })
const homeKit = (home: Currency): Kit => makeKit({ start: T2, profile: { homeCurrency: home } })
type L = { label: string; value: string; note?: string }
const line = (lines: L[], label: string): L | undefined => lines.find((l) => l.label === label)
const text = (c: Currency, minor: bigint): string => moneyText(money(c, minor))
const memoOf = (k: Kit, entryId: string): string => k.db.get<{ memo: string }>('SELECT memo FROM entries WHERE id = ?', entryId)!.memo
const actionEvents = (k: Kit): number => k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM events WHERE user_id = ? AND type = 'action'`, k.userId)!.n

describe('W-10: each figure is grouped by its own currency\'s convention', () => {
  it('dollars and yen in thousands, rupees in lakhs and crores', () => {
    expect(text('USD', 25_000_000n)).toBe('USD 250,000.00')
    expect(text('JPY', 123_456n)).toBe('JPY 123,456')
    expect(text('USD', -12_345_678n)).toBe('−USD 123,456.78')
    expect(text('INR', 25_000_000n)).toBe('₹2,50,000.00')
    expect(text('INR', 1_234_567_890n)).toBe('₹1,23,45,678.90')
  })
  it('the scheme line on the sheet states the dollar ceiling in thousands', () => {
    const k = rupeeKit()
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', fixed: 'buy', amount: '100.00' })
    expect(line(q.lines, 'Liberalised Remittance Scheme')!.value).toBe('USD 100.00 of USD 250,000.00 this financial year')
  })
})

describe('W-09: what the person signs states the total that leaves the bank, the rate and the fee', () => {
  it('the rupee desk, buying dollars: "You pay" is the rupees changed and the fee, the bank falls by exactly that', () => {
    const k = rupeeKit()
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', fixed: 'buy', amount: '100.00' })
    const s = BigInt(q.quote.sell.minor), fee = BigInt(q.quote.fee.minor)
    expect(fee).toBeGreaterThan(0n)
    const pays = line(q.lines, 'You pay')!
    expect(pays.value).toBe(text('INR', s + fee))
    expect(pays.note).toContain(text('INR', s))
    expect(pays.note).toContain(text('INR', fee))
    expect(pays.note).toMatch(/leaves your bank account/)
    expect(line(q.lines, 'Fee')!.value).toBe(text('INR', fee))
    expect(line(q.lines, 'Rate')!.value).toMatch(/^₹[\d.]+ per USD$/)
    // the headline names the fee; the document signed carries the same lines
    expect(q.summary).toContain(text('INR', fee))
    const doc = JSON.parse(q.document) as { what: string; estimate: L[] }
    expect(doc.what).toBe(q.summary)
    expect(line(doc.estimate, 'You pay')!.value).toBe(text('INR', s + fee))
    const before = balance(k.db, k.userId, 'bank')
    approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now())
    convertApproved(k.ctx, k.userId, q.approvalId)
    expect(before - balance(k.db, k.userId, 'bank')).toBe(s + fee)
  })
  it('the rupee desk, selling dollars: "You receive" is what reaches the bank after the fee', () => {
    const k = rupeeKit()
    const buy = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', fixed: 'buy', amount: '500.00' })
    approveWithPasskey(k.db, k.userId, buy.approvalId, k.clock.now())
    convertApproved(k.ctx, k.userId, buy.approvalId)
    const q = prepareConversion(k.ctx, k.userId, { sell: 'USD', buy: 'INR', fixed: 'sell', amount: '200.00' })
    const b = BigInt(q.quote.buy.minor), fee = BigInt(q.quote.fee.minor)
    const gets = line(q.lines, 'You receive')!
    expect(gets.value).toBe(text('INR', b - fee))
    expect(gets.note).toContain(text('INR', b))
    expect(gets.note).toContain(text('INR', fee))
    expect(gets.note).toMatch(/reaches your bank account/)
    expect(line(q.lines, 'You pay')!.value).toBe('USD 200.00')
    expect(q.summary).toContain(text('INR', fee))
    const before = balance(k.db, k.userId, 'bank')
    approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now())
    convertApproved(k.ctx, k.userId, q.approvalId)
    expect(balance(k.db, k.userId, 'bank') - before).toBe(b - fee)
  })
  it('a dollar home buying euros: "You pay" is the dollars changed and the fee', () => {
    const k = homeKit('USD')
    const q = prepareExchange(k.ctx, k.userId, { sell: 'USD', buy: 'EUR', fixed: 'buy', amount: '100.00' })
    const s = BigInt(q.quote.sell.minor), fee = BigInt(q.quote.fee.minor)
    expect(line(q.lines, 'You pay')!.value).toBe(text('USD', s + fee))
    expect(line(q.lines, 'You pay')!.note).toContain(text('USD', fee))
    expect(q.summary).toContain(text('USD', fee))
    const before = balance(k.db, k.userId, 'bank')
    approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now())
    convertExchange(k.ctx, k.userId, q.approvalId)
    expect(before - balance(k.db, k.userId, 'bank')).toBe(s + fee)
  })
})

describe('W-19: every conversion approved with a passkey has a receipt, is listed, and its bank line names the fee', () => {
  it('the rupee desk: a chained receipt with the total, the fee and the passkey approval', () => {
    const k = rupeeKit()
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', fixed: 'buy', amount: '100.00' })
    const s = BigInt(q.quote.sell.minor), fee = BigInt(q.quote.fee.minor)
    approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now())
    const f = convertApproved(k.ctx, k.userId, q.approvalId)
    const r = listReceipts(k.db, k.userId).find((x) => x.kind === 'fx-conversion')
    expect(r, 'a receipt for the conversion').toBeDefined()
    expect(r!.subject).toBe(f.fillId)
    expect(r!.body.outcome).toBe('done')
    expect(r!.body.amount).toBe(String(s + fee))
    expect(String(r!.body.what)).toContain('USD 100.00')
    expect(String(r!.body.what)).toContain(text('INR', fee))
    expect((r!.body.approval as { method: string; documentHash: string }).method).toBe('passkey')
    expect((r!.body.approval as { method: string; documentHash: string }).documentHash).toBe(q.docHash)
    expect(r!.body.ledgerEntries).toEqual([f.entryId])
    expect(verifyChain(k.db, k.userId).ok).toBe(true)
    // the same approval again returns the same fill and issues no second receipt
    convertApproved(k.ctx, k.userId, q.approvalId)
    expect(listReceipts(k.db, k.userId).filter((x) => x.kind === 'fx-conversion')).toHaveLength(1)
  })
  it('the bank line states one rupee figure (its amount) and names the fee before the rate, where Home cuts it', () => {
    const k = rupeeKit()
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', fixed: 'buy', amount: '100.00' })
    const s = BigInt(q.quote.sell.minor), fee = BigInt(q.quote.fee.minor)
    approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now())
    const f = convertApproved(k.ctx, k.userId, q.approvalId)
    const memo = memoOf(k, f.entryId)
    expect(memo).toContain('USD 100.00')
    expect(memo).not.toContain(text('INR', s)) // the rupees changed at the rate are not a second figure beside what left the bank
    const head = memo.includes(' at ') ? memo.slice(0, memo.indexOf(' at ')) : memo // Home's recent activity shows this much
    expect(head).toContain(text('INR', fee))
  })
  it('Activity reads each conversion: what changed, the signed figure on the bank account, the fee and the receipt', () => {
    const k = rupeeKit()
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', fixed: 'buy', amount: '100.00' })
    const s = BigInt(q.quote.sell.minor), fee = BigInt(q.quote.fee.minor)
    approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now())
    const f = convertApproved(k.ctx, k.userId, q.approvalId)
    const r = listReceipts(k.db, k.userId).find((x) => x.kind === 'fx-conversion')!
    const list = conversionsForActivity(k.db, k.userId, {})
    expect(list).toHaveLength(1)
    const c = list[0]!
    expect(c.id).toBe(f.fillId)
    expect(c.bankMinor).toBe(-Number(s + fee))
    expect(c.what).toContain('USD 100.00')
    expect(c.feeText).toBe(text('INR', fee))
    expect(c.receiptId).toBe(r.id)
    expect(c.other).toBe('USD')
    // a span that ends before it reads none
    expect(conversionsForActivity(k.db, k.userId, { from: 0, to: f.filledAt })).toHaveLength(0)
  })
  it('a dollar home\'s exchange: the same receipt and listing, in dollars', () => {
    const k = homeKit('USD')
    const q = prepareExchange(k.ctx, k.userId, { sell: 'USD', buy: 'EUR', fixed: 'buy', amount: '100.00' })
    const s = BigInt(q.quote.sell.minor), fee = BigInt(q.quote.fee.minor)
    approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now())
    const f = convertExchange(k.ctx, k.userId, q.approvalId)
    const r = listReceipts(k.db, k.userId).find((x) => x.kind === 'fx-conversion')!
    expect(r.subject).toBe(f.fillId)
    expect(r.body.amount).toBe(String(s + fee))
    expect(String(r.body.what)).toContain('EUR 100.00')
    expect(String(r.body.what)).toContain(text('USD', fee))
    const c = conversionsForActivity(k.db, k.userId, {})[0]!
    expect(c.bankMinor).toBe(-Number(s + fee))
    expect(c.receiptId).toBe(r.id)
    expect(memoOf(k, f.entryId)).not.toContain(text('USD', s))
  })
})

describe('W-08: a conversion tells every open page that the bank account changed', () => {
  it('both desks publish the topic Home, My accounts, Activity and the statement reload on', () => {
    const k = rupeeKit()
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', fixed: 'buy', amount: '100.00' })
    approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now())
    const before = actionEvents(k)
    convertApproved(k.ctx, k.userId, q.approvalId)
    expect(actionEvents(k)).toBeGreaterThan(before)
    const u = homeKit('USD')
    const x = prepareExchange(u.ctx, u.userId, { sell: 'USD', buy: 'EUR', fixed: 'buy', amount: '50.00' })
    approveWithPasskey(u.db, u.userId, x.approvalId, u.clock.now())
    const was = actionEvents(u)
    convertExchange(u.ctx, u.userId, x.approvalId)
    expect(actionEvents(u)).toBeGreaterThan(was)
  })
})
