/**
 * India's rails and their limits are facts about rupee payments (R15, 29 Nov 2026; found by the Spend lane under its page fix). The server chose the rail of every
 * household's payment by India's rupee limits (UPI to 1,00,000 rupees, IMPS to 5,00,000, RTGS above), compared with whatever currency's minor units the payment was
 * in, and the approval a US dollar household SIGNED read "Sent by: UPI".
 *
 * Held here: a household whose home currency is not the rupee has the one simulated bank transfer, whatever rail was asked for; no rupee limit is compared with its
 * money; the line it signs reads "Sent by: Bank transfer"; the rail's own record and the payment's record name that rail, and it settles within seconds like any
 * instant rail. A rupee household's routing, limits and signed words are what they were.
 *
 *   npx vitest run server/pay-home-rail.test.ts --maxWorkers=2
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { nameCheckAddMessage, nameCheckAdvice } from './name-check.ts'
import { getAction } from './execute.ts'
import { addPayee, previewAction, recordMoneyIn, submitApprovedAction } from './owner.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { type Kit, makeKit, settle } from './testkit.ts'

const DAY = 86_400_000
/** A payee the household added two days ago, so no first-day wait is in the way of what is tested here. */
const shop = (k: Kit) => addPayee(k.db, k.userId, { name: 'Corner Shop', handle: 'shop@okbank', category: 'shopping', nameCheckAccepted: 'unknown' }, k.clock.now() - 2 * DAY)
const sentBy = (pv: { lines: { label: string; value: string; basis: string; note?: string }[] }) => pv.lines.find((l) => l.label === 'Sent by')
const signed = (k: Kit, approvalId: string): string => k.db.get<{ document: string }>('SELECT document FROM approvals WHERE id = ?', approvalId)!.document

describe('a household whose home currency is the US dollar', () => {
  const dollars = (): Kit => makeKit({ profile: { homeCurrency: 'USD' } })

  it('USD 50, USD 1,500 and USD 6,000: one rail, and the line it signs reads "Sent by: Bank transfer"', async () => {
    for (const cents of [5_000, 150_000, 600_000]) {
      const k = dollars(), payee = shop(k)
      const pv = await previewAction(k.ctx, k.userId, { kind: 'payment', amount: cents, purpose: 'spend', payeeId: payee.id })
      expect(sentBy(pv), `USD ${cents / 100}`).toEqual({ label: 'Sent by', value: 'Bank transfer', basis: 'rule', note: 'Within seconds. Paper rail: no real payment is made.' })
      const doc = signed(k, pv.approvalId)
      expect(doc).toContain('Bank transfer')
      expect(doc).not.toMatch(/\b(UPI|IMPS|NEFT|RTGS)\b/)
    }
  })

  it('no rupee limit is compared with dollars: above 100,000.00 and above 500,000.00 it is the same rail, and asking for an Indian rail changes nothing', () => {
    const k = dollars()
    for (const cents of [5_000n, 9_999_999n, 10_000_000n, 10_000_001n, 50_000_001n, 900_000_000n]) expect(k.venues.rail.chooseRail(cents, 'shop@okbank', undefined, 'USD'), String(cents)).toEqual({ rail: 'transfer' })
    expect(k.venues.rail.chooseRail(10_000_001n, 'shop@okbank', 'upi', 'USD')).toEqual({ rail: 'transfer' }) // a rupee household: "Above the UPI limit for one payment."
    expect(k.venues.rail.chooseRail(50_000_001n, 'shop@okbank', 'imps', 'USD')).toEqual({ rail: 'transfer' })
    expect(k.venues.rail.chooseRail(5_000n, 'shop@okbank', 'rtgs', 'USD')).toEqual({ rail: 'transfer' }) // a rupee household: "Below the RTGS minimum."
    expect(k.venues.rail.chooseRail(5_000n, 'card@paperbank', undefined, 'USD')).toEqual({ rail: 'internal' }) // inside its own bank, as for everyone
  })

  it('the payment goes by that rail: the rail\'s own record and the payment\'s record name it, and it settles within seconds', async () => {
    const k = dollars(), payee = shop(k)
    const pv = await previewAction(k.ctx, k.userId, { kind: 'payment', amount: 150_000, purpose: 'spend', payeeId: payee.id })
    approveWithPasskey(k.db, k.userId, pv.approvalId, k.clock.now())
    const a = submitApprovedAction(k.ctx, k.userId, pv.approvalId)
    await settle(k, 6)
    const done = getAction(k.db, a.id)!
    expect(done.state, `${done.state}: ${done.error ?? ''}`).toBe('done')
    expect(done.result).toMatchObject({ rail: 'transfer', railState: 'settled' })
    expect(k.db.all<{ rail: string; state: string }>('SELECT rail, state FROM pv_payments WHERE user_id = ?', k.userId)).toEqual([{ rail: 'transfer', state: 'settled' }])
    expect(k.venues.rail.answerBy('transfer', 1_000_000)).toBe(1_000_000 + 120_000)
  }, 60_000)
})

describe('a rupee household: routing, limits and signed words are what they were', () => {
  it('99,999.99 and 1,00,000.00 go by UPI, 1,00,000.01 by IMPS, 5,00,000.01 by RTGS; the limits refuse a rail asked for past them', () => {
    const k = makeKit()
    const route = (paise: bigint, preferred?: 'upi' | 'imps' | 'neft' | 'rtgs') => k.venues.rail.chooseRail(paise, 'shop@okbank', preferred)
    expect([9_999_999n, 10_000_000n, 10_000_001n, 50_000_000n, 50_000_001n].map((p) => route(p).rail)).toEqual(['upi', 'upi', 'imps', 'imps', 'rtgs'])
    expect(route(10_000_001n, 'upi')).toEqual({ rail: 'upi', error: 'Above the UPI limit for one payment.' })
    expect(route(50_000_001n, 'imps')).toEqual({ rail: 'imps', error: 'Above the IMPS limit for one payment.' })
    expect(route(19_999_999n, 'rtgs')).toEqual({ rail: 'rtgs', error: 'Below the RTGS minimum.' })
    expect(route(20_000_000n, 'rtgs')).toEqual({ rail: 'rtgs' })
    expect(route(5_000n, 'neft')).toEqual({ rail: 'neft' })
    expect(k.venues.rail.chooseRail(5_000n, 'card@paperbank')).toEqual({ rail: 'internal' })
    // the household's own currency, said outright, is the same as saying nothing
    expect(k.venues.rail.chooseRail(10_000_001n, 'shop@okbank', undefined, 'INR')).toEqual({ rail: 'imps' })
  })

  it('the line it signs names India\'s rail, to the byte, and the payment goes by it', async () => {
    const k = makeKit(), payee = shop(k)
    const pv = await previewAction(k.ctx, k.userId, { kind: 'payment', amount: 9_999_999, purpose: 'spend', payeeId: payee.id })
    expect(sentBy(pv)).toEqual({ label: 'Sent by', value: 'UPI', basis: 'rule', note: 'Within seconds. Paper rail: no real payment is made.' })
    expect(signed(k, pv.approvalId)).not.toContain('Bank transfer')
    const small = await previewAction(k.ctx, k.userId, { kind: 'payment', amount: 245_000, purpose: 'spend', payeeId: payee.id })
    approveWithPasskey(k.db, k.userId, small.approvalId, k.clock.now())
    const a = submitApprovedAction(k.ctx, k.userId, small.approvalId)
    await settle(k, 6)
    expect(getAction(k.db, a.id)!.result).toMatchObject({ rail: 'upi', railState: 'settled' })
    expect(k.db.all<{ rail: string }>('SELECT rail FROM pv_payments WHERE user_id = ?', k.userId)).toEqual([{ rail: 'upi' }])
  }, 60_000)
})

describe('two sentences said in the household\'s own terms (R15)', () => {
  const said = (fn: () => unknown): string => { try { fn(); return 'no refusal' } catch (e) { return (e as Error).message } }
  const nameRow = (pv: { lines: { label: string; value: string; note?: string }[] }) => pv.lines.find((l) => l.label === 'Name check')

  it('money in, an amount over the limit or none: the limit enforced (the same number of minor units for everyone) in the household\'s home currency', () => {
    const rupee = makeKit(), dollar = makeKit({ profile: { homeCurrency: 'USD' } })
    for (const amount of [10_000_000_001, undefined, 0]) expect(said(() => recordMoneyIn(rupee.ctx, rupee.userId, { amount, kind: 'topup' })), String(amount)).toBe('Enter an amount up to ₹10 crore.')
    for (const amount of [10_000_000_001, undefined, 0]) {
      const words = said(() => recordMoneyIn(dollar.ctx, dollar.userId, { amount, kind: 'topup' }))
      expect(words, String(amount)).toBe('Enter an amount up to USD 100,000,000.') // the home-currency formatter's own words for 10,000,000,000 cents
      expect(words).not.toMatch(/₹|crore/)
    }
    // the limit itself is what it was: the same number of minor units is taken from either household
    expect(said(() => recordMoneyIn(dollar.ctx, dollar.userId, { amount: 10_000_000_000, kind: 'topup' }))).toBe('no refusal')
    expect(said(() => recordMoneyIn(rupee.ctx, rupee.userId, { amount: 10_000_000_000, kind: 'topup' }))).toBe('no refusal')
  })

  it('the name-check row of a payment\'s sheet: NPCI is named to a rupee household only; a dollar household is told no real bank was asked', async () => {
    const rupee = makeKit(), dollar = makeKit({ profile: { homeCurrency: 'USD' } })
    const r = nameRow(await previewAction(rupee.ctx, rupee.userId, { kind: 'payment', amount: 245_000, purpose: 'spend', payeeId: shop(rupee).id }))
    const d = nameRow(await previewAction(dollar.ctx, dollar.userId, { kind: 'payment', amount: 150_000, purpose: 'spend', payeeId: shop(dollar).id }))
    expect(r!.note).toBe('You said you checked the address with the payee yourself. Made when the payee was added, against the paper bank\'s own directory on this QED installation; no real bank or NPCI was asked. It can say only whether a name matches the one held for the address, not who controls the account or whether someone is pressing you to pay.')
    expect(d!.note).toBe('You said you checked the address with the payee yourself. Made when the payee was added, against the paper bank\'s own directory on this QED installation; no real bank was asked. It can say only whether a name matches the one held for the address, not who controls the account or whether someone is pressing you to pay.')
    expect(d!.value).toBe(r!.value)
  })
})

describe('adding a payee: NPCI is named to a rupee household only (R15)', () => {
  const END_INR = 'It is the paper bank\'s own directory on this QED installation: no real bank or NPCI was asked, and it cannot tell who controls the account or whether someone is pressing you to pay.'
  const END_OTHER = 'It is the paper bank\'s own directory on this QED installation: no real bank was asked, and it cannot tell who controls the account or whether someone is pressing you to pay.'
  const OUTCOMES = ['close', 'no_match', 'unknown', 'no_answer'] as const

  it('the advice beside the two names: a rupee household\'s words are what they were; a dollar household reads only that no real bank was asked', () => {
    expect(nameCheckAdvice('unknown')).toBe(`It does not know this address, so it could not check the name behind it. Check the address with the payee yourself before you add it. ${END_INR}`)
    for (const o of OUTCOMES) {
      expect(nameCheckAdvice(o, 'INR')).toBe(nameCheckAdvice(o))
      expect(nameCheckAdvice(o)!.endsWith(END_INR), o).toBe(true)
      expect(nameCheckAdvice(o, 'USD'), o).toBe(nameCheckAdvice(o)!.replace(END_INR, END_OTHER))
      expect(nameCheckAdvice(o, 'USD')).not.toMatch(/NPCI/)
    }
    expect(nameCheckAdvice('match')).toBeNull(); expect(nameCheckAdvice('match', 'USD')).toBeNull()
  })

  it('the message before a payee is saved: the same', () => {
    const c = (outcome: (typeof OUTCOMES)[number]) => ({ outcome, registeredName: 'Corner Shop Ltd' })
    expect(nameCheckAddMessage(c('unknown'), 'Corner Shop', 'shop@okbank')).toBe(`The paper bank does not know shop@okbank, so it could not check the name behind it. Check the address with the payee yourself before you add it. ${END_INR}`)
    for (const o of OUTCOMES) {
      expect(nameCheckAddMessage(c(o), 'Corner Shop', 'shop@okbank', 'INR')).toBe(nameCheckAddMessage(c(o), 'Corner Shop', 'shop@okbank'))
      expect(nameCheckAddMessage(c(o), 'Corner Shop', 'shop@okbank', 'USD'), o).toBe(nameCheckAddMessage(c(o), 'Corner Shop', 'shop@okbank')!.replace(END_INR, END_OTHER))
      expect(nameCheckAddMessage(c(o), 'Corner Shop', 'shop@okbank', 'USD')).not.toMatch(/NPCI/)
    }
  })

  it('every caller says whose household it is: the server\'s answer to a new payee, and the page\'s two calls', () => {
    const src = (f: string): string => readFileSync(new URL(f, import.meta.url), 'utf8')
    expect(src('./owner.ts')).toContain('nameCheckAddMessage(check, p.name, p.handle, householdHome(db, userId))')
    expect(src('../src/screens/Pay.tsx')).toContain('nameCheckWords(outcome, payee.registered_name ?? null, payee.name, homeCurrency())')
    expect(src('../src/screens/Pay.tsx')).toContain('nameCheckAdvice(asked.outcome, homeCurrency())')
  })
})
