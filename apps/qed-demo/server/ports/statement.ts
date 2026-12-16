/**
 * Statement port (ADR-3 section 2; ADR-2 decision 9): a dated statement of an external account, for reconciliation. Each rail and broker
 * adapter implements it; the LEDGER lane's matcher consumes it. Lines are given as the provider gave them: one line may settle many
 * movements (`batchId`), a partner may net a fee (`fee`), a note may cover several fills. The port only reads.
 */
import { definePort, type Amount, type DateText, type ProviderRef } from './common.ts'

export interface StatementLine {
  /** The provider's own reference for the line. */
  readonly reference: ProviderRef
  /** QED's own reference carried through the provider (its idempotency key), when the provider returns it. */
  readonly qedReference: string | null
  /** One provider batch that settles many movements, when the provider says so. */
  readonly batchId: string | null
  readonly postedOn: DateText
  readonly valueDate: DateText
  /** `in`: money arrives in the account; `out`: it leaves. */
  readonly direction: 'in' | 'out'
  readonly amount: Amount
  /** A fee the partner netted from the line, or null. */
  readonly fee: Amount | null
  readonly description: string
  /** `return`: the line is the provider sending a payment BACK (a returned payout, a reversed debit); it carries the original payment's QED reference. Default `payment`. */
  readonly kind?: 'payment' | 'return'
}
export interface Statement {
  readonly providerStatementId: ProviderRef
  readonly account: string
  readonly from: DateText
  readonly to: DateText
  readonly opening: Amount
  readonly closing: Amount
  readonly lines: readonly StatementLine[]
}
export interface StatementPort {
  fetchStatement(q: { account: string; from: DateText; to: DateText }): Promise<Statement>
}
export const PORT = definePort({ id: 'statement', reads: ['fetchStatement'], changes: [] })
