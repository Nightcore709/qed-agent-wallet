/** Cross-border port (ADR-3 section 2): quote, send, track and return a payment abroad. Today's ten paper routes become its paper flavour. */
import { definePort, type Amount, type DateText, type Keyed, type PartyRef, type ProviderRef, type Resolved } from './common.ts'

export interface CrossBorderQuoteRequest { /** the provider account (profile) this household holds, as QED's register has it, with no fallback to one per installation */ readonly account: string; readonly send: Amount; readonly receiveCurrency: string; readonly route: string }
export interface CrossBorderQuote { readonly quoteId: ProviderRef; readonly send: Amount; readonly receive: Amount; readonly fee: Amount; /** the provider's rate as text */ readonly rate: string; readonly expiresAt: number }
export interface CrossBorderPayment { readonly paymentId: ProviderRef; readonly state: 'created' | 'submitted' | 'settled' | 'failed' | 'returned' | 'in-doubt' | 'unknown'; readonly expectedValueDate: DateText | null }
export interface CrossBorderSend { /** the provider account (profile) this household holds */ readonly account: string; readonly quoteId: ProviderRef; readonly amount: Amount; readonly beneficiary: PartyRef; readonly purposeCode: string }
export interface CrossBorderPort {
  quote(req: Keyed<CrossBorderQuoteRequest>): Promise<CrossBorderQuote>
  /** `amount` is the amount SENT: what the household pays, in the currency it pays in (the quote's `send`), the same in every flavour; what the beneficiary receives is the quote's `receive`. */
  send(req: Keyed<Resolved<CrossBorderSend>>): Promise<CrossBorderPayment>
  track(paymentId: ProviderRef): Promise<CrossBorderPayment>
  returnPayment(req: Keyed<{ account: string; paymentId: ProviderRef; reason: string }>): Promise<CrossBorderPayment>
}
export const PORT = definePort({ id: 'cross-border', reads: ['track'], changes: ['quote', 'send', 'returnPayment'], moving: ['send'] })
