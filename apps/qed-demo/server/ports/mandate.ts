/** Mandate port (ADR-3 section 2): recurring debit authority: create, notify, debit, pause, revoke. A debit on a revoked mandate is refused by the provider and by QED. */
import { definePort, type Amount, type DateText, type Keyed, type PartyRef, type ProviderRef, type Resolved } from './common.ts'

/** Only `standard` is accepted until a verified record from the household's own data decides another: a caller never lifts a cap by naming a category. */
export type MandateCategory = 'standard'
/** What the owner signed for a mandate: QED's OWN record of it (a debit carries it, bound by the approval), never read back from the provider's copy, which others can rewrite. */
export interface MandateTerms { readonly maxPerDebit: Amount; readonly startsOn: DateText; readonly endsOn: DateText | null; readonly frequency: 'daily' | 'weekly' | 'monthly' | 'yearly' | 'as-presented' }
/** `payerRef` is a `party:` reference: the payer's name, email and phone are never in a request (an outbox row is kept for good); the adapter is handed the resolved party at send time. */
export interface MandateRequest { readonly payerRef: PartyRef; readonly category: MandateCategory; readonly maxPerDebit: Amount; readonly frequency: 'daily' | 'weekly' | 'monthly' | 'yearly' | 'as-presented'; readonly startsOn: DateText; readonly endsOn: DateText | null; readonly returnUrl: string }
export interface Mandate { readonly mandateId: ProviderRef; readonly state: 'created' | 'pending-approval' | 'active' | 'paused' | 'revoking' | 'revoked' | 'expired' | 'failed' | 'unknown'; readonly redirectUrl: string | null }
export interface Debit { readonly debitId: ProviderRef; readonly mandateId: ProviderRef; readonly state: 'created' | 'notified' | 'submitted' | 'settled' | 'failed' | 'returned' | 'unknown'; readonly amount: Amount }
export interface MandatePort {
  create(req: Keyed<Resolved<MandateRequest>>): Promise<Mandate>
  notify(req: Keyed<{ mandateId: ProviderRef; amount: Amount; debitOn: DateText; category: MandateCategory }>): Promise<{ readonly noticeId: ProviderRef }>
  /** `noticeId` is the notice `notify` returned (null: the provider sends its own notice when it takes the debit). `payerRef` names the payer for a provider that names the payer on each debit. */
  debit(req: Keyed<Resolved<{ mandateId: ProviderRef; amount: Amount; noticeId: ProviderRef | null; payerRef: PartyRef; category: MandateCategory; terms: MandateTerms | null }>>): Promise<Debit>
  pause(req: Keyed<{ mandateId: ProviderRef }>): Promise<Mandate>
  revoke(req: Keyed<{ mandateId: ProviderRef }>): Promise<Mandate>
  get(mandateId: ProviderRef): Promise<Mandate>
  /** What became of a debit: read from the provider, never assumed. A debit stays `created` or `submitted` until the provider says it settled, failed or was charged back. */
  getDebit(debitId: ProviderRef): Promise<Debit>
}
export const PORT = definePort({ id: 'mandate', reads: ['get', 'getDebit'], changes: ['create', 'notify', 'debit', 'pause', 'revoke'], opensSession: ['create'], moving: ['debit'], protective: ['pause', 'revoke'] })
