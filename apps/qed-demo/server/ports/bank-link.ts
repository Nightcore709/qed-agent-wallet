/**
 * Bank link port (ADR-3 section 2): consent, accounts, balances, statements (the Statement port), revocation. Creating a consent opens a
 * session (the bank's own screen) and moves no money.
 */
import { definePort, type Amount, type DateText, type Keyed, type PartyRef, type ProviderRef, type Resolved } from './common.ts'

/** `personRef` names the person by a `party:` reference (the adapter is handed the resolved party). `dataFrom` is the earliest day of history agreed, so no more is asked for. `fetchesPerMonth` and `dataLifeMonths` are the most the person agrees to, and a provider's consent that asks for more is refused. */
export interface ConsentRequest { readonly personRef: PartyRef; readonly dataFrom: DateText; readonly fetchesPerMonth: number; readonly dataLifeMonths: number; readonly scopes: readonly ('accounts' | 'balances' | 'transactions')[]; readonly validUntil: number; readonly returnUrl: string }
export interface Consent { readonly consentId: ProviderRef; readonly redirectUrl: string | null }
export interface ConsentState { readonly consentId: ProviderRef; readonly state: 'pending' | 'active' | 'revoked' | 'expired' | 'rejected' | 'unknown' }
export interface LinkedAccount { readonly accountRef: ProviderRef; readonly institution: string; readonly maskedNumber: string; readonly currency: string }
export interface BankLinkPort {
  createConsent(req: Keyed<Resolved<ConsentRequest>>): Promise<Consent>
  /** After the person has acted on the provider's own screen: the provider's callback parameters (a code or a public token) become a connection. The secret it yields goes straight into the connection store (never into a request, a result or a log); the returned `consentId` is a handle, not a secret. */
  completeConsent(req: Keyed<{ consentId: ProviderRef; validUntil: number }>, callback: Readonly<Record<string, string>>): Promise<ConsentState>
  getConsent(consentId: ProviderRef): Promise<ConsentState>
  listAccounts(consentId: ProviderRef): Promise<readonly LinkedAccount[]>
  balance(consentId: ProviderRef, accountRef: ProviderRef): Promise<{ readonly available: Amount; readonly asOf: number }>
  /** Ends the connections whose consent has ended, at most `batch` a pass (the engine's cadence): a connection that outlived its end is removed at the provider, not only refused here. */
  sweep(req: Keyed<{ batch: number }>): Promise<{ readonly ended: number }>
  revokeConsent(req: Keyed<{ consentId: ProviderRef }>): Promise<ConsentState>
}
/** `completeConsent` takes the callback (a one-time code or token) as a SECOND argument, outside the request: a request is kept in an outbox row for good, a one-time code is never kept. The call is made at once on the person's return, never replayed from a row. */
export const PORT = definePort({ id: 'bank-link', reads: ['getConsent', 'listAccounts', 'balance'], changes: ['createConsent', 'completeConsent', 'sweep', 'revokeConsent'], opensSession: ['createConsent'], protective: ['revokeConsent', 'sweep'] })
