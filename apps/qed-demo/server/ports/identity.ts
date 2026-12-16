/**
 * Identity port (ADR-3 section 2): start and read an identity check; tiers; verified attributes. Starting a check opens a session (a
 * hosted page or a consent screen) and moves no money, so it may happen inside a request (ADR-3 section 3).
 */
import { definePort, type Keyed, type PartyRef, type ProviderRef, type Resolved } from './common.ts'

export type IdentityTier = 'basic' | 'document' | 'document-and-liveness'
export interface StartCheck { readonly personRef: string; readonly tier: IdentityTier; readonly returnUrl: string }
export interface CheckSession { readonly checkId: ProviderRef; /** where to send the customer (a hosted page); the page itself is the provider's */ readonly redirectUrl: string | null }
export interface CheckResult { readonly checkId: ProviderRef; readonly state: 'created' | 'in-progress' | 'verified' | 'rejected' | 'expired' | 'needs-review' | 'unknown'; readonly tier: IdentityTier }
/** An attribute the provider verified; the value is never kept longer than the privacy table allows. */
export interface VerifiedAttribute { readonly name: 'legal-name' | 'date-of-birth' | 'address' | 'tax-id' | 'bank-account-holder'; readonly value: string; readonly verifiedAt: number }
/** Why a tax number is checked: a closed list, never free text (the provider is given a fixed sentence for the reason). */
export const TAX_CHECK_REASONS = ['account-opening', 'periodic-review', 'income-verification'] as const
export type TaxCheckReason = typeof TAX_CHECK_REASONS[number]
/**
 * A tax number checked against the issuing authority's own records (India's PAN, through one aggregator). The number is personal data, so the request never holds it: it
 * names `holder`, a party record of the household (kind "tax-id") whose `accountRef` is the number, resolved only at send time and deleted with the person's data. Consent
 * and a reason are the provider's documented requirements: the request carries them, and an adapter refuses a request without them before anything leaves.
 */
export interface VerifyTaxId { readonly personRef: string; readonly holder: PartyRef; readonly consent: boolean; readonly reason: TaxCheckReason }
export interface TaxIdResult { readonly verified: boolean; readonly legalName: string | null; readonly category: string | null; readonly providerRef: ProviderRef }
export interface IdentityPort {
  startCheck(req: Keyed<StartCheck>): Promise<CheckSession>
  verifyTaxId(req: Keyed<Resolved<VerifyTaxId>>): Promise<TaxIdResult>
  getCheck(checkId: ProviderRef): Promise<CheckResult>
  attributes(checkId: ProviderRef): Promise<readonly VerifiedAttribute[]>
}
export const PORT = definePort({ id: 'identity', reads: ['getCheck', 'attributes'], changes: ['startCheck', 'verifyTaxId'], opensSession: ['startCheck'] })
