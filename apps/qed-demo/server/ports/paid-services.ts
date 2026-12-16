/** Paid services port (ADR-3 section 2; agent commerce): pay a quoted price for a service within a mandate. Today's two simulated services are the paper flavour. */
import { definePort, type Amount, type Keyed, type ProviderRef } from './common.ts'

export interface ServicePrice { readonly service: string; readonly price: Amount; readonly quoteId: ProviderRef; readonly expiresAt: number }
/** `amount` is what was actually paid (null when nothing was). R17 CUSTODY round 2: the receipt carries it, so a caller can see that it equals the approved price. */
export interface ServicePayment { readonly paymentId: ProviderRef; readonly state: 'paid' | 'refused' | 'in-doubt' | 'unknown'; readonly receiptRef: string | null; readonly amount: Amount | null }
export interface PaidServicesPort {
  price(service: string): Promise<ServicePrice>
  pay(req: Keyed<{ quoteId: ProviderRef; mandateRef: string; service: string; amount: Amount }>): Promise<ServicePayment>
}
export const PORT = definePort({ id: 'paid-services', reads: ['price'], changes: ['pay'], moving: ['pay'] })
