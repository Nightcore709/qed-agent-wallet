/** Exchange (fx) port (ADR-3 section 2): a firm quote with its reference, spread and fee; the fill. Today's desk is the paper flavour. */
import { definePort, type Amount, type Keyed, type ProviderRef } from './common.ts'

export interface FirmQuote { readonly quoteId: ProviderRef; readonly sell: Amount; readonly buy: Amount; /** units of the buy currency per one unit of the sell currency, as text */ readonly rate: string; readonly referenceRate: string | null; readonly spreadBps: number | null; readonly fee: Amount | null; readonly expiresAt: number }
export interface ExchangeFill { readonly fillId: ProviderRef; readonly quoteId: ProviderRef; readonly sold: Amount; readonly bought: Amount; readonly at: number }
export interface ExchangePort {
  quote(req: Keyed<{ sell: Amount; buyCurrency: string }>): Promise<FirmQuote>
  /**
   * A partner books a conversion by stating the terms again beside the quote's id: `amount` is the sell amount (the ledger entry's) and `buy` the amount the quote promised.
   * The adapter compares the partner's reply with them and treats a difference as in doubt; the paper desk refuses a mismatch before it books.
   */
  fill(req: Keyed<{ quoteId: ProviderRef; amount: Amount; buy: Amount }>): Promise<ExchangeFill>
  getFill(fillId: ProviderRef): Promise<ExchangeFill | null>
}
export const PORT = definePort({ id: 'exchange', reads: ['getFill'], changes: ['quote', 'fill'], moving: ['fill'] })
