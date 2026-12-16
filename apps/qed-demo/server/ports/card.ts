/**
 * Card port (ADR-3 section 2): one issuing processor's cardholder, card, freeze, authorisations, tokenisation, 3-D Secure and disputes, in QED's
 * words. Money is the exact `Amount`; every change takes a `Keyed` request.
 *
 * R17 CARDS lane: stage 1's draft is changed where an issuer's documented behaviour could not be expressed (the first adapter's pages, read
 * 10 Dec 2026, are cited in server/adapters/lithic/index.ts). Each change, and why:
 *   - 3-D Secure. An issuer ANSWERS a challenge the card network raised while its cardholder was at a merchant's checkout; it does not start
 *     one. The draft's `startChallenge(authorisationId, returnUrl)` was the merchant's side of 3-D Secure. Now: `getChallenge` and
 *     `answerChallenge` (approve or decline, out of band, in the cardholder's own app: where QED's passkey can be asked).
 *   - Tokenisation. A wallet token is made by the wallet and the card network; the issuer lists a card's tokens and removes one. Push
 *     provisioning (adding the card to a wallet from QED's page) needs the wallet's own page and the processor's set-up, and is not in this port.
 *   - Disputes carry the amount disputed and are followed after they are opened (`getDispute`).
 *   - A cardholder is enrolled from stated details (name, contact, address), which a processor needs. The details reach the adapter only when
 *     the request is sent: the outbox row holds a reference, resolved at send time (the lead, 10 Dec), never the details themselves.
 *   - Each change declares its direction (decision O-22): PROTECTIVE when it can only reduce what can move (freezing, declining an online
 *     check, removing a wallet token: what today's emergency stop needs, never a passkey), APPROVED otherwise (a signed approval). An online
 *     check is therefore two operations, approving it and declining it.
 *   - A card states its kind and its spending limit, and a card can be pending (a physical card before it is activated).
 *   - A test environment's own simulations (a purchase at a merchant, a 3-D Secure check, a wallet token) are methods here, so that the same
 *     adapter code runs them against the simulator and the provider's test environment. Every adapter refuses them in live.
 *
 * What QED never holds: a full card number, a security code, an expiry date or a PIN. Only the last four digits leave an adapter.
 */
import { definePort, type Amount, type DateText, type Keyed, type ProviderRef } from './common.ts'

export type CardState = 'active' | 'frozen' | 'cancelled' | 'pending' | 'unknown'
export type CardKind = 'virtual' | 'physical'
export type LimitPeriod = 'transaction' | 'month' | 'year' | 'ever'
export interface Card {
  readonly cardId: ProviderRef
  readonly last4: string
  readonly state: CardState
  readonly kind: CardKind | 'unknown'
  /** The most the card approves in one period; null where no limit is set. */
  readonly spendLimit: Amount | null
  readonly spendLimitPeriod: LimitPeriod | null
}

export type CardholderState = 'accepted' | 'pending' | 'rejected' | 'unknown'
export interface Cardholder { readonly cardholderId: ProviderRef; readonly accountRef: ProviderRef; readonly state: CardholderState }
export interface CardholderAddress { readonly line1: string; readonly line2: string | null; readonly city: string; readonly region: string | null; readonly postalCode: string | null; readonly country: string }
/** What a processor needs to enrol a cardholder: personal data, so it is never written in an outbox row (a reference is, resolved at send time). */
export interface CardholderDetails { readonly givenName: string; readonly familyName: string; readonly email: string; readonly phone: string; readonly address: CardholderAddress }
/**
 * An enrolment: the person, the details resolved from their reference at send time, and the hash of the details as the household approved them
 * (shared/sha256.ts contentHash). The approval binds the hash, and the adapter refuses details whose hash differs (the lead, round 2).
 */
export interface CardholderRequest { readonly personRef: string; readonly details: CardholderDetails; readonly detailsHash: string }

/** The card-authorisation machine of server/ports/states.ts, plus `unknown` for a provider state QED does not know. */
export type AuthorisationState = 'pending' | 'approved' | 'declined' | 'captured' | 'reversed' | 'expired' | 'unknown'
/** Why a purchase was declined, in QED's words; null when it was not declined. */
export type DeclineReason = 'card-frozen' | 'card-cancelled' | 'over-limit' | 'insufficient-funds' | 'suspected-fraud' | 'account-paused' | 'other'
export interface CardAuthorisation {
  readonly authorisationId: ProviderRef
  readonly cardId: ProviderRef
  readonly amount: Amount
  readonly merchant: string
  readonly state: AuthorisationState
  readonly declineReason: DeclineReason | null
  /** When the purchase was first asked for, an ISO 8601 time. */
  readonly at: string
}

export type ChallengeState = 'awaiting-cardholder' | 'approved' | 'declined' | 'expired' | 'unknown'
export interface CardChallenge {
  readonly challengeId: ProviderRef
  readonly cardId: ProviderRef
  /** What the merchant asks to be paid; null for a check that is not for a payment. */
  readonly amount: Amount | null
  readonly merchant: string
  readonly state: ChallengeState
  /** When the challenge can no longer be answered (about ten minutes after it started); null when the provider gives none. */
  readonly expiresAt: string | null
}

export type DisputeReason = 'not-recognised' | 'not-received' | 'not-as-described' | 'duplicate' | 'wrong-amount' | 'cancelled' | 'refund-not-processed' | 'other'
/** The merchants a test purchase or check may name: a closed list, so no free text of a person's reaches an outbox row (decision O-35). */
export const TEST_MERCHANTS: readonly string[] = ['COFFEE SHOP', 'ELECTRONICS', 'CHALLENGE SHOP', 'GROCER', 'BOOK STORE', 'CINEMA', 'SHOE STORE', 'BIG TICKET', 'KIOSK', 'PLAIN SHOP', 'LATE SHOP', 'CHALLENGE ONE', 'CHALLENGE TWO', 'SMALL']
export const DISPUTE_REASONS: readonly DisputeReason[] = ['not-recognised', 'not-received', 'not-as-described', 'duplicate', 'wrong-amount', 'cancelled', 'refund-not-processed', 'other']
export type DisputeState = 'opened' | 'needs-information' | 'submitted' | 'contested' | 'won' | 'closed' | 'unknown'
export interface CardDispute {
  readonly disputeId: ProviderRef
  readonly authorisationId: ProviderRef
  readonly amount: Amount
  readonly reason: DisputeReason
  readonly state: DisputeState
  /** When the issuer received the dispute, as the processor reports it (an exact time): the issuer's clock starts there. Null when it says nothing. */
  readonly filedAt: DateText | null
  /** How a closed dispute ended, in QED's words (for example "refunded", "withdrawn", "lost"); null while it is open. */
  readonly resolution: string | null
}

export type Wallet = 'apple-pay' | 'google-pay' | 'samsung-pay'
export const WALLETS: readonly Wallet[] = ['apple-pay', 'google-pay', 'samsung-pay']
export type TokenState = 'active' | 'paused' | 'removed' | 'pending' | 'unknown'
export interface CardToken { readonly tokenId: ProviderRef; readonly cardId: ProviderRef; readonly wallet: string; readonly state: TokenState }

export interface CardPort {
  createCardholder(req: Keyed<CardholderRequest>): Promise<Cardholder>
  issueCard(req: Keyed<{ cardholderId: ProviderRef; kind: CardKind; spendLimit: Amount | null; spendLimitPeriod: LimitPeriod | null }>): Promise<Card>
  freeze(req: Keyed<{ cardId: ProviderRef }>): Promise<Card>
  unfreeze(req: Keyed<{ cardId: ProviderRef }>): Promise<Card>
  getCard(cardId: ProviderRef): Promise<Card>
  listAuthorisations(cardId: ProviderRef): Promise<readonly CardAuthorisation[]>
  getChallenge(challengeId: ProviderRef): Promise<CardChallenge>
  approveChallenge(req: Keyed<{ challengeId: ProviderRef }>): Promise<CardChallenge>
  declineChallenge(req: Keyed<{ challengeId: ProviderRef }>): Promise<CardChallenge>
  openDispute(req: Keyed<{ authorisationId: ProviderRef; amount: Amount; reason: DisputeReason; learnedOn: DateText | null }>): Promise<CardDispute>
  getDispute(disputeId: ProviderRef): Promise<CardDispute>
  listTokens(cardId: ProviderRef): Promise<readonly CardToken[]>
  removeToken(req: Keyed<{ tokenId: ProviderRef }>): Promise<CardToken>
  testPurchase(req: Keyed<{ cardId: ProviderRef; amount: Amount; merchant: string }>): Promise<CardAuthorisation>
  testChallenge(req: Keyed<{ cardId: ProviderRef; amount: Amount; merchant: string }>): Promise<CardChallenge>
  testWalletToken(req: Keyed<{ cardId: ProviderRef; wallet: Wallet }>): Promise<CardToken>
}
/**
 * Each change's direction (decision O-22). `protective`: it can only reduce what can move, so it needs exactly what the emergency stop needs (an
 * approver's session), never less and never a passkey, and it is never held back by another request on its way. `approved`: it can raise what
 * can move, or it asks something of the issuer (a dispute, an enrolment), so it needs a signed approval. server/ports/card.test.ts holds that a
 * protective one names only the object it acts on, and that at the provider it can only close.
 */
export type Direction = 'protective' | 'approved'
export const DIRECTIONS = {
  createCardholder: 'approved', issueCard: 'approved', freeze: 'protective', unfreeze: 'approved', approveChallenge: 'approved', declineChallenge: 'protective',
  openDispute: 'approved', removeToken: 'protective', testPurchase: 'approved', testChallenge: 'approved', testWalletToken: 'approved',
} as const satisfies Record<string, Direction>
export const PROTECTIVE: readonly string[] = Object.entries(DIRECTIONS).filter(([, d]) => d === 'protective').map(([o]) => o)

/** The port, with its protective changes declared to the framework (ports/common.ts PortDef.protective: they go ahead of the queue, with an approver's session). */
export const PORT = definePort({
  id: 'card',
  reads: ['getCard', 'listAuthorisations', 'getChallenge', 'getDispute', 'listTokens'],
  changes: ['createCardholder', 'issueCard', 'freeze', 'unfreeze', 'approveChallenge', 'declineChallenge', 'openDispute', 'removeToken', 'testPurchase', 'testChallenge', 'testWalletToken'],
  protective: PROTECTIVE,
})

/** The changes a test environment offers for trying a card out, which every adapter refuses in live. */
export const TEST_ONLY: readonly string[] = ['testPurchase', 'testChallenge', 'testWalletToken']

/**
 * QED's own reference for one card change, stable across retries (an idempotency key): `card:<operation>:<target>:<nonce>`. A change made to
 * an object that exists already names it (the card, the challenge, the purchase disputed, the token), so that a call left in doubt can be
 * looked up by the reference alone (the worker asks with the key, never with the request). Letters, digits and `_ . : -` only.
 */
export function cardCallKey(operation: string, target: ProviderRef | null, nonce: string): string {
  if (!/^[a-zA-Z]{3,24}$/.test(operation)) throw new Error('A card operation is letters only.')
  if (target !== null && !/^[A-Za-z0-9_.-]{1,64}$/.test(target)) throw new Error('A card reference is letters, digits and _ . - only.')
  if (!/^[A-Za-z0-9]{6,40}$/.test(nonce)) throw new Error('A nonce is 6 to 40 letters and digits.')
  return `card:${operation}:${target ?? 'new'}:${nonce}`
}
/** The object a card change named, read back from its key; null for a key of another shape or a change that made something new. */
export function targetOfCardKey(key: string, operation: string): ProviderRef | null {
  const m = /^card:([a-zA-Z]{3,24}):([A-Za-z0-9_.-]{1,64}):[A-Za-z0-9]{6,40}$/.exec(key)
  if (!m || m[1] !== operation || m[2] === 'new') return null
  return m[2]!
}
