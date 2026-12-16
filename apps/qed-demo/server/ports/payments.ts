/**
 * Pay-in and pay-out port (ADR-3 section 2): collections, payouts, refunds, returns, reversals, virtual accounts and the payee name check.
 * A payment settles, fails, returns or reverses AFTER the call that sent it: `Payment.state` is a state of MACHINES.payment, and a call
 * that moves money never happens inside a request (it is an outbox row, worked by the worker).
 */
import { definePort, type Amount, type DateText, type Keyed, type PartyRef, type Party, type ProviderRef, type Resolved } from './common.ts'

export type Rail = 'upi' | 'imps' | 'neft' | 'rtgs' | 'ach' | 'fednow' | 'faster-payments' | 'sepa' | 'sepa-instant'
export type { Party }
export interface PaymentRequest { readonly rail: Rail; readonly amount: Amount; readonly payee: PartyRef; readonly purpose: string; readonly valueDate: DateText | null }
export interface Payment { readonly paymentId: ProviderRef; readonly qedReference: string; readonly state: 'created' | 'submitted' | 'settled' | 'failed' | 'returned' | 'reversed' | 'in-doubt' | 'unknown'; readonly rail: Rail; readonly amount: Amount; readonly reason: string | null }
export interface PaymentsPort {
  collect(req: Keyed<Resolved<PaymentRequest>>): Promise<Payment>
  payout(req: Keyed<Resolved<PaymentRequest>>): Promise<Payment>
  refund(req: Keyed<{ paymentId: ProviderRef; amount: Amount; reason: string }>): Promise<Payment>
  cancel(req: Keyed<{ paymentId: ProviderRef }>): Promise<Payment>
  createVirtualAccount(req: Keyed<{ personRef: string; currency: string }>): Promise<{ readonly accountRef: ProviderRef; readonly displayNumber: string }>
  checkPayeeName(party: Party): Promise<{ readonly match: 'exact' | 'close' | 'none' | 'unavailable'; readonly registeredName: string | null }>
  getPayment(paymentId: ProviderRef): Promise<Payment>
  lookupByReference(qedReference: string): Promise<Payment | null>
}
export const PORT = definePort({ id: 'payments', reads: ['checkPayeeName', 'getPayment', 'lookupByReference'], changes: ['collect', 'payout', 'refund', 'cancel', 'createVirtualAccount'], moving: ['collect', 'payout', 'refund'], protective: ['cancel'] })
