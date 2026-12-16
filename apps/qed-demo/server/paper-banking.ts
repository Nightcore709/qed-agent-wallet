/**
 * The PAPER flavours of the banking ports (R17, ADR-3 section 2; amendment A6): today's desks wrapped in the ports' words and changed in nothing. The paper rail
 * (server/venues.ts) is the Pay-in and pay-out port's paper flavour for payouts; the paper bank (server/bank-mandates.ts) is the Mandate port's for creating and
 * revoking a mandate; the calendar is server/calendar-files.ts `paperCalendar`. What a paper desk never did is REFUSED here, not invented: the paper rail has no
 * collection, refund, virtual account or payee check, and the paper bank no notice, debit or pause (a flow with no adapter for a mode is closed, never silent).
 * A wrapper holds no state of its own: every answer is read from the desk's own rows. Not an adapter: it is in-process, and the boundary test does not apply.
 */
import type { Db } from './core.ts'
import { CallFailure, type Amount } from './ports/common.ts'
import type { Debit, Mandate, MandatePort } from './ports/mandate.ts'
import type { Payment, PaymentsPort, Rail } from './ports/payments.ts'
import type { PaperBankMandates } from './bank-mandates.ts'
import { assertNoWider, derive, type Signed } from './channel-terms.ts'
import { type PaymentState, type PaperRail, type RailName, type VenuePayment } from './venues.ts'

const STATE: Readonly<Record<PaymentState, Payment['state']>> = { pending: 'submitted', settled: 'settled', failed: 'failed', reversed: 'reversed', unknown: 'unknown' }
/** The port has no "internal" or "transfer" rail: an in-bank paper payment reads as IMPS, the one simulated bank transfer as ACH (stated, not hidden: `reason` is the desk's own). */
const RAIL_OUT: Readonly<Record<RailName, Rail>> = { upi: 'upi', imps: 'imps', neft: 'neft', rtgs: 'rtgs', internal: 'imps', transfer: 'ach' }
const RAIL_IN: Readonly<Partial<Record<Rail, RailName>>> = { upi: 'upi', imps: 'imps', neft: 'neft', rtgs: 'rtgs' }

export function paperPayments(rail: PaperRail, db: Db, o: { userId: string; currency: string }): PaymentsPort {
  const toPayment = (p: VenuePayment): Payment => ({ paymentId: p.id, qedReference: p.clientRef, state: STATE[p.state], rail: RAIL_OUT[p.rail], amount: Object.freeze({ instrument: `iso4217:${o.currency}`, exponent: 2, minor: p.amount }) as Amount, reason: p.reason })
  const closed = (what: string) => async (): Promise<never> => { throw new CallFailure('refused', `The paper rail has no ${what}: that flow is closed on paper.`) }
  return {
    async payout(req) {
      const r = RAIL_IN[req.rail]
      if (!r) throw new CallFailure('refused', `The paper rail carries UPI, IMPS, NEFT and RTGS; ${req.rail} is not offered.`)
      if (req.amount.instrument !== `iso4217:${o.currency}` || req.amount.exponent !== 2) throw new CallFailure('refused', 'The paper rail pays in the household\'s own currency, counted at two decimal places.')
      return toPayment(rail.submit({ clientRef: req.idempotencyKey, userId: o.userId, payeeHandle: req.payee.accountRef, amount: req.amount.minor, rail: r }))
    },
    collect: closed('collection'), refund: closed('refund'), cancel: closed('cancellation'), createVirtualAccount: closed('virtual account'),
    checkPayeeName: async () => ({ match: 'unavailable', registeredName: null }),
    async getPayment(id) {
      const ref = db.get<{ client_ref: string }>('SELECT client_ref FROM pv_payments WHERE id = ? AND user_id = ?', id, o.userId)?.client_ref
      const p = ref ? rail.get(ref) : undefined
      if (!p) throw new CallFailure('refused', 'The paper rail has no such payment for this household.', { status: 404 })
      return toPayment(p)
    },
    async lookupByReference(ref) { const p = rail.get(ref); return p && p.userId === o.userId ? toPayment(p) : null },
  }
}

/** Debits a mandate of each frequency may carry in a month: its monthly limit is its maximum times this (as-presented: one a month, the tightest reading). */
const PER_MONTH: Readonly<Record<'daily' | 'weekly' | 'monthly' | 'yearly' | 'as-presented', number>> = { daily: 31, weekly: 5, monthly: 1, yearly: 1, 'as-presented': 1 }
const DAY_MS = 86_400_000

/**
 * The Mandate port's paper flavour: the paper bank, with the terms today's caller gives it (server/programs.ts `registerPaperMandate`): derived from what the
 * request signs, narrowed to the bank's own ceilings (N-004), and refused if ever wider than the request (assertNoWider, N-016). The bank applies its ceilings again.
 */
export function paperMandates(bank: () => PaperBankMandates, now: () => number): MandatePort {
  const closed = (what: string) => async (): Promise<never> => { throw new CallFailure('refused', `The paper bank has no ${what}: that flow is closed on paper.`) }
  return {
    async create(req) {
      if (req.maxPerDebit.instrument !== 'iso4217:INR' || req.maxPerDebit.exponent !== 2) throw new CallFailure('refused', 'The paper bank\'s mandates are in rupees, counted at two decimal places.')   // rupee-ok: an Indian rail, in rupees and paise
      if (req.maxPerDebit.minor <= 0n || req.maxPerDebit.minor > BigInt(Number.MAX_SAFE_INTEGER) / 31n) throw new CallFailure('refused', 'The mandate\'s maximum is more than zero and a sum QED can hold exactly.')
      const t = now()
      const maxPerRun = Number(req.maxPerDebit.minor)
      const expiresAt = req.endsOn ? Date.parse(`${req.endsOn}T23:59:59Z`) : t + 365 * DAY_MS
      if (!Number.isFinite(expiresAt) || expiresAt <= t) throw new CallFailure('refused', 'The mandate\'s end date has passed or is not a date.')
      const signed: Signed = { maxPerRun, maxPerMonth: maxPerRun * PER_MONTH[req.frequency], expiresAt, scope: [req.payerRef.accountRef] }
      try {
        const terms = derive('e-mandate', signed, t)
        assertNoWider(terms, signed)
        const { reference } = bank().register(req.idempotencyKey, terms)
        return { mandateId: reference, state: 'active', redirectUrl: null } satisfies Mandate
      } catch (e) {
        if (e instanceof CallFailure) throw e
        throw new CallFailure('refused', (e as Error).message)   // the bank's ceilings and the "never wider" rule refuse in their own words
      }
    },
    async revoke(req) {
      const a = bank().revoke(req.mandateId)
      return { mandateId: req.mandateId, state: a.acknowledged ? 'revoked' : 'unknown', redirectUrl: null } satisfies Mandate
    },
    notify: closed('pre-debit notice'), debit: closed('debit') as unknown as MandatePort['debit'], pause: closed('pause'),
    get: closed('mandate register to read (QED\'s own table paper_mandates is the record)'), getDebit: closed('debit to read'),
  }
}
