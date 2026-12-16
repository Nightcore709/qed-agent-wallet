/** Escrow and clearing port (ADR-3 section 2): hold, release, refund and settle between two parties. First adapters: the chain contracts and, on paper, the ledger. */
import { definePort, type Amount, type Keyed, type ProviderRef } from './common.ts'

export interface Escrow { readonly escrowId: ProviderRef; readonly state: 'held' | 'released' | 'refunded' | 'settled' | 'in-doubt' | 'unknown'; readonly amount: Amount }
export interface EscrowPort {
  hold(req: Keyed<{ payerRef: string; payeeRef: string; amount: Amount; releaseConditions: string }>): Promise<Escrow>
  release(req: Keyed<{ escrowId: ProviderRef; amount: Amount }>): Promise<Escrow>
  refund(req: Keyed<{ escrowId: ProviderRef; amount: Amount }>): Promise<Escrow>
  settle(req: Keyed<{ escrowId: ProviderRef; amount: Amount; payerShare: Amount; payeeShare: Amount }>): Promise<Escrow>
  get(escrowId: ProviderRef): Promise<Escrow>
}
export const PORT = definePort({ id: 'escrow', reads: ['get'], changes: ['hold', 'release', 'refund', 'settle'], moving: ['hold', 'release', 'refund', 'settle'] })
