/**
 * R17 EXCHANGE, the wiring (11 Dec): the two exchange routes (POST /api/fx/quote and /api/fx/convert) go to the exchange for every
 * home through the parts table. A rupee home keeps the rupee desk, unchanged; every other home takes server/exchange.ts. The row
 * `fx.exchange` is open to every home; its COUNTRY column is unchanged (India only: the desk's offer), so nothing opens in a new country.
 * The floor and reserve guard's sentences, for a home that is not the rupee, are in that home's money.
 *
 *   npx vitest run server/exchange-wiring.r17-exchange.test.ts --maxWorkers=1
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { AppError } from './core.ts'
import { convertExchange, convertForHome, exchangeDeskView, exchangeTerms, prepareExchange, quoteForHome } from './exchange.ts'
import { documentFormat } from './document-versions.ts'
import { balance, verifyLedger } from './ledger.ts'
import { moneyView } from './fx.ts'
import { assertPart } from './parts-effect.ts'
import { partsFor } from './parts-table.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { type Kit, makeKit } from './testkit.ts'
import type { Currency } from '../shared/currency.ts'

const T = Date.parse('2026-11-25T05:00:00Z')
const kitIn = (home: Currency): Kit => makeKit({ start: T, ...(home === 'INR' ? {} : { profile: { homeCurrency: home } }) })
const caught = (fn: () => unknown): AppError => { try { fn() } catch (e) { return e as AppError } throw new Error('expected a refusal') }

describe('the routes reach the exchange for every home', () => {
  it('api.ts sends both exchange routes through the dispatchers, not straight to the rupee desk', () => {
    const src = readFileSync(new URL('./api.ts', import.meta.url), 'utf8')
    expect(src).toMatch(/route\('POST', '\/api\/fx\/quote'.*quoteForHome\(/)
    expect(src).toMatch(/route\('POST', '\/api\/fx\/convert'.*convertForHome\(/)
    expect(src).not.toMatch(/route\('POST', '\/api\/fx\/(quote|convert)'.*(prepareConversion|convertApproved)\(/)
  })
  it('the row is open to every home and still India-only by country', () => {
    for (const c of ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'CNY', 'CNH', 'HKD'] as const) expect(partsFor(c)['fx.exchange'], c).toMatchObject({ open: true, offeredIn: ['IN'] })
  })
  it('a dollar home gets the whole way: the quote (format 3), the passkey, the fill, once; the books balance', () => {
    const k = kitIn('USD')
    const p = quoteForHome(k.ctx, k.userId, { sell: 'USD', buy: 'EUR', fixed: 'buy', amount: '10.00' }) as { approvalId: string; document: string }
    expect(documentFormat('fx-conversion', JSON.parse(p.document))).toBe(3)
    approveWithPasskey(k.db, k.userId, p.approvalId, k.clock.now())
    const f = convertForHome(k.ctx, k.userId, p.approvalId) as { duplicate: boolean; buyText: string }
    expect([f.duplicate, f.buyText]).toEqual([false, 'EUR 10.00'])
    expect((convertForHome(k.ctx, k.userId, p.approvalId) as { duplicate: boolean }).duplicate).toBe(true)
    expect(balance(k.db, k.userId, 'bank:EUR')).toBe(1000n)
    expect(verifyLedger(k.db, k.userId)).toEqual([])
  })
  it('a rupee home still gets the rupee desk, unchanged', () => {
    const k = kitIn('INR')
    const p = quoteForHome(k.ctx, k.userId, { sell: 'INR', buy: 'USD', fixed: 'buy', amount: '10.00' }) as { approvalId: string }
    approveWithPasskey(k.db, k.userId, p.approvalId, k.clock.now())
    const f = convertForHome(k.ctx, k.userId, p.approvalId)
    expect(f).toMatchObject({ duplicate: false, feeText: '₹50.00' })
    expect('costPercentText' in f).toBe(false) // the rupee desk's FillView, not the exchange's
  })
  it('a household in another country is still refused, with the desk\'s reason', () => {
    const k = makeKit({ start: T, profile: { homeCurrency: 'USD', jurisdiction: 'US', timeZone: 'America/New_York' } })
    expect(caught(() => quoteForHome(k.ctx, k.userId, { sell: 'USD', buy: 'EUR', fixed: 'buy', amount: '10.00' })).code).toBe('not_offered_here')
    expect(caught(() => assertPart(k.db, 'fx.exchange', k.userId)).status).toBe(403)
  })
})

describe('the floor and reserve guard speaks in the home\'s own money', () => {
  it('a Hong Kong dollar home that sells below its floor is told in HKD, never in rupees', () => {
    const k = kitIn('HKD')
    const free = balance(k.db, k.userId, 'bank')
    expect(free).toBeGreaterThan(0n)
    const raw = { sell: 'HKD', buy: 'USD', fixed: 'sell', amount: (Number(free) / 100 - 10).toFixed(2) }
    const t = exchangeTerms(k.ctx, k.userId, raw, k.clock.now())
    expect(t.warnings.length).toBeGreaterThan(0)
    for (const w of t.warnings) { expect(w).toMatch(/HKD/); expect(w).not.toMatch(/₹|INR/) }
    expect(JSON.parse(t.document).acknowledged).toMatchObject({ belowFloor: true })
  })
})

describe('the desk\'s entry for a household that is not in rupees (GET /api/fx/exchange, field `exchange`)', () => {
  it('lists every other currency with its spread and reference, the fee in the home\'s money; a rupee home has none', () => {
    const k = kitIn('GBP')
    const v = exchangeDeskView(k.ctx, k.userId) as { home: string; feeText: string; pairs: { other: string; spreadBps: number; midText: string | null; closed: string | null }[] }
    expect(v.home).toBe('GBP')
    expect(v.feeText).toBe('GBP 0.42') // 50 rupees / 120.684135 = 0.4143 pounds, up to the penny (table version 2)
    expect(v.pairs.map((p) => p.other)).toEqual(['INR', 'USD', 'EUR', 'AED', 'SGD', 'JPY', 'BHD', 'CNY', 'CNH', 'HKD'])
    expect(v.pairs.find((p) => p.other === 'HKD')).toMatchObject({ spreadBps: 75, closed: null, midText: expect.any(String) })
    expect(exchangeDeskView(kitIn('INR').ctx, kitIn('INR').userId)).toBeNull()
  })
  it('api.ts serves it on its own read, GET /api/fx/exchange; the money read, which the parts table closes to these homes, does not carry it (FIX-X)', () => {
    const src = readFileSync(new URL('./api.ts', import.meta.url), 'utf8')
    expect(src).toMatch(/route\('GET', '\/api\/fx\/exchange'.*\{ exchange: exchangeDeskView\(r\.ctx, r\.userId\) \}/)
    expect(src).not.toMatch(/route\('GET', '\/api\/money'.*exchangeDeskView/)
  })
  it('names what the household holds in each other currency, free to change, so the desk can offer to change it back (FIX-X)', () => {
    const k = kitIn('GBP')
    const p = quoteForHome(k.ctx, k.userId, { sell: 'GBP', buy: 'HKD', fixed: 'buy', amount: '1000.00' }) as { approvalId: string }
    approveWithPasskey(k.db, k.userId, p.approvalId, k.clock.now())
    convertForHome(k.ctx, k.userId, p.approvalId)
    const v = exchangeDeskView(k.ctx, k.userId) as { pairs: { other: string; freeText: string | null }[] }
    expect(v.pairs.filter((x) => x.freeText !== null).map((x) => [x.other, x.freeText])).toEqual([['HKD', 'HKD 1,000.00']])
  })
})

describe('the record of fills is in the home\'s own money (GET /api/money, `fills`)', () => {
  it('a pound home\'s pound-to-Hong-Kong-dollar fill shows its fee and cost in pounds, never rupees', () => {
    const k = kitIn('GBP')
    const p = quoteForHome(k.ctx, k.userId, { sell: 'GBP', buy: 'HKD', fixed: 'buy', amount: '1000.00' }) as { approvalId: string }
    approveWithPasskey(k.db, k.userId, p.approvalId, k.clock.now())
    const f = convertForHome(k.ctx, k.userId, p.approvalId) as { feeText: string; spreadText: string }
    const listed = (moneyView(k.ctx, k.userId).fills as { feeText: string; spreadText: string }[])[0]!
    expect([listed.feeText, listed.spreadText]).toEqual([f.feeText, f.spreadText])
    expect(listed.feeText).toBe('GBP 0.42')
    expect(listed.spreadText).toMatch(/^GBP /)
  })
})

describe('one booking-time floor and reserve verdict for every home (FLOOR\'s P6 and P8), mirrored in rupees and pounds', () => {
  const DAY = 86_400_000
  const tight = (home: Currency): Kit => makeKit({ start: T, opening: { bank: 100_000_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, profile: { ...(home === 'INR' ? {} : { homeCurrency: home }), line: 0, income: 0, spending: 0, personalLoanEmi: 0, homeLoanEmi: 0, lateDays: 0, lostSalaries: 0 } })
  const billDueTomorrow = (k: Kit): void => {
    k.db.run('INSERT INTO payees (id, user_id, name, handle, category, created_at, verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)', 'pay_school', k.userId, 'School fees', 'school@upi', 'education', T - 30 * DAY, T)
    k.db.run("INSERT INTO bills (id, user_id, payee_id, amount, due_at, memo, state, created_at) VALUES (?, ?, ?, ?, ?, ?, 'due', ?)", 'bill_1', k.userId, 'pay_school', 99_990_000, T + DAY, 'Term fees', T)
  }
  const asked = { sell: '', buy: 'USD', fixed: 'buy', amount: '900.00' }
  for (const home of ['INR', 'GBP'] as const) {
    it(`${home}: a bill due tomorrow registered between the quote and the fill gives prepare_again, nothing booked, the approval not used; prepared again it goes`, () => {
      const k = tight(home)
      const q = prepareExchange(k.ctx, k.userId, { ...asked, sell: home })
      expect((JSON.parse(q.document) as { acknowledged: unknown }).acknowledged).toMatchObject({ intoReserve: false })
      approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now())
      billDueTomorrow(k)
      const e = caught(() => convertExchange(k.ctx, k.userId, q.approvalId))
      expect([e.status, e.code]).toEqual([409, 'prepare_again'])
      expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM fx_fills')!.n).toBe(0)
      expect(k.db.get<{ consumed_at: number | null }>('SELECT consumed_at FROM approvals WHERE id = ?', q.approvalId)!.consumed_at).toBeNull()
      const again = prepareExchange(k.ctx, k.userId, { ...asked, sell: home })
      expect((JSON.parse(again.document) as { acknowledged: unknown }).acknowledged).toMatchObject({ intoReserve: true })
      expect(again.warnings.join(' ')).toContain(home === 'INR' ? '₹' : 'GBP')
      approveWithPasskey(k.db, k.userId, again.approvalId, k.clock.now())
      expect(convertExchange(k.ctx, k.userId, again.approvalId).duplicate).toBe(false)
      expect(verifyLedger(k.db, k.userId)).toEqual([])
    })
  }
  it('the rupee desk\'s own booking (convertApproved, through the route) gives the same verdict as the exchange for the rupee home', () => {
    const k = tight('INR')
    const q = quoteForHome(k.ctx, k.userId, { ...asked, sell: 'INR' }) as { approvalId: string }
    approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now())
    billDueTomorrow(k)
    expect(caught(() => convertForHome(k.ctx, k.userId, q.approvalId)).code).toBe('prepare_again')
  })
})
