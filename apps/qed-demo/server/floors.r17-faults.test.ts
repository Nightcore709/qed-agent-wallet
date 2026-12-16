/**
 * R17 faults lane, DF-4 and DF-5: the rupee figures in sentences a household reads, and the floors calibrated in rupees
 * (a goal of at least ₹100, a bills cap of at least ₹1), are converted to the household's home currency as the thresholds are
 * (thresholdIn). A floor is rounded UP, so that the converted minimum is never lower in value than the rupee one and exceeds
 * it by no more than the rounding (2 significant figures, at least one smallest unit). A rupee household reads what it did.
 */
import { describe, expect, it } from 'vitest'
import { confirmApproval, createApproval } from './approvals.ts'
import { floorIn, thresholdIn } from './home-currency.ts'
import { protectiveFigure } from './protective-table.ts'
import { parseGoal } from './goals.ts'
import { buildDraft, kindSpec } from './programs.ts'
import { sha256hex } from './receipts.ts'
import { makeKit, T0 } from './testkit.ts'
import { homeMoneyExact } from '../shared/home-money.ts'
import type { Currency } from '../shared/currency.ts'

const HOMES: Currency[] = ['USD', 'GBP', 'HKD']
const msg = (fn: () => unknown): { fields: Record<string, string> } => { try { fn() } catch (e) { return { fields: (e as { fields?: Record<string, string> }).fields ?? {} } } return { fields: {} } }
const GOAL = { name: 'Holiday', date: '2027-03-31' }

describe('DF-5: floors calibrated in rupees are converted', () => {
  it('the rupee floor is the rupee figure itself; another currency\'s is never below its value and exceeds it by no more than the rounding', () => {
    expect(floorIn('INR', 10_000)).toBe(10_000)
    for (const h of HOMES) {
      const up = floorIn(h, 10_000), down = thresholdIn(h, 10_000)
      expect(up).toBeGreaterThanOrEqual(down)
      expect(up - down).toBeLessThanOrEqual(Math.max(1, 10 ** (String(up).length - 2))) // one step of two significant figures
    }
  })
  for (const h of HOMES) {
    it(`${h}: a goal must reach the converted floor, not the rupee count of minor units`, () => {
      const k = makeKit({ profile: { homeCurrency: h } })
      const floor = floorIn(h, 10_000)
      expect(floor).toBeLessThan(10_000) // 10,000 minor units is far more than ₹100 is worth here
      expect(() => parseGoal(k.db, k.userId, { ...GOAL, target: floor }, T0)).not.toThrow()
      const refused = msg(() => parseGoal(k.db, k.userId, { ...GOAL, target: floor - 1 }, T0)).fields.target
      expect(refused).toContain(homeMoneyExact(floor, h))
      expect(refused).not.toContain('₹')
    })
    it(`${h}: a bills cap must reach the converted floor`, () => {
      const k = makeKit({ profile: { homeCurrency: h } })
      const floor = floorIn(h, 100)
      const parse = (cap: number) => kindSpec('bills').parse(k.ctx, k.userId, { payeeHandles: ['power@upi'], capPerBill: cap }, k.clock.now())
      expect(msg(() => parse(floor - 1)).fields.capPerBill ?? '').toMatch(/at least/)
      expect(msg(() => parse(floor)).fields.capPerBill ?? '').toBe('')
    })
    it(`${h}: the sentence at the password-free limit names the converted figure`, () => {
      const k = makeKit({ profile: { homeCurrency: h } })
      const at = protectiveFigure('password-free-day', h) // R17 EXCHANGE: the protective table's row (HKD 830.00, its band's tighter edge; thresholdIn gave 840.00)
      const document = JSON.stringify({ v: 2, kind: 'action', sizePaise: at, what: 'x' })
      const a = createApproval(k.db, k.userId, { purpose: 'action', subject: 'action:fl', document, requiresStepUp: false }, k.clock.now())
      let said = ''
      try { confirmApproval(k.db, k.userId, a.id, { method: 'session', docHash: sha256hex(document) }, k.clock.now()) } catch (e) { said = (e as Error).message }
      expect(said).toContain(homeMoneyExact(at, h))
      expect(said).not.toContain('₹')
    })
  }
  it('the notice warning of a bills instruction does not state India\'s rule to a household in another currency', () => {
    const warn = (home?: Currency): string => {
      const k = makeKit(home ? { profile: { homeCurrency: home } } : {})
      k.db.run("INSERT INTO payees (id, user_id, name, handle, category, created_at, verified_at) VALUES ('pay_p', ?, 'City Power', 'power@upi', 'utility', ?, ?)", k.userId, k.clock.now(), k.clock.now())
      const cap = floorIn(home ?? 'INR', 100_000)
      const d = buildDraft(k.ctx, k.userId, 'bills', { payeeHandles: ['power@upi'], capPerBill: cap }, { runMode: 'notify', noticeSec: 30, maxPerRun: cap, maxPerMonth: cap * 4, expiresAt: k.clock.now() + 30 * 86_400_000 }, k.clock.now())
      return (d.analysis.warnings as string[]).join(' | ')
    }
    expect(warn()).toContain('Card and UPI mandates in India must tell you 24 hours before a debit.')
    for (const h of HOMES) { expect(warn(h)).not.toContain('India'); expect(warn(h)).toContain('shorter than 24 hours') }
  })
  it('a rupee household is unchanged: ₹100 for a goal, ₹1 for a bills cap, ₹10,000 in the sentence', () => {
    const k = makeKit()
    expect(msg(() => parseGoal(k.db, k.userId, { ...GOAL, target: 9_999 }, T0)).fields.target).toBe('The amount must be at least ₹100.')
    expect(() => parseGoal(k.db, k.userId, { ...GOAL, target: 10_000 }, T0)).not.toThrow()
    const parse = (cap: number) => kindSpec('bills').parse(k.ctx, k.userId, { payeeHandles: ['power@upi'], capPerBill: cap }, k.clock.now())
    expect(msg(() => parse(99)).fields.capPerBill).toMatch(/at least ₹1\b/)
    expect(msg(() => parse(100)).fields.capPerBill ?? '').toBe('')
    const document = JSON.stringify({ v: 2, kind: 'action', sizePaise: 1_000_000, what: 'x' })
    const a = createApproval(k.db, k.userId, { purpose: 'action', subject: 'action:in', document, requiresStepUp: false }, k.clock.now())
    expect(() => confirmApproval(k.db, k.userId, a.id, { method: 'session', docHash: sha256hex(document) }, k.clock.now())).toThrow('With what you have already approved today this reaches ₹10,000, so your password is needed.')
  })
})
