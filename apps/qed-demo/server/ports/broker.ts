/** Broker port (ADR-3 section 2): orders, part fills, rejections, positions, corporate actions, dividends, settlement and contract notes. A broker fills partly and later. */
import { definePort, type Amount, type DateText, type Keyed, type ProviderRef } from './common.ts'

/**
 * `amount` is the money the order commits in the account's currency (the ledger entry's amount); when `notional` is stated it equals it. Exactly one of `quantity` and `notional`
 * is stated (a buy by amount is how the paper desks buy, and how Alpaca makes a fractional order; Upstox takes a quantity only). `limit` is a price the owner set, in the currency's
 * minor unit; for a MARKET order it is the worst price the household's tolerance allows, for a broker with no market protection of its own.
 * The household's signed terms travel with the order: `maxSlippageBps` (required for a market order: an unbounded one is refused) and `expiresAt` (null: the day).
 */
export interface OrderRequest { /** true when this order is a PROTECTIVE sale (a protective instruction's); recorded with the order, signed in its approval, and what a later cancel is judged by */ readonly protectiveSale: boolean; readonly amount: Amount; readonly instrument: string; readonly side: 'buy' | 'sell'; /** whole units or a fraction, as exact decimal text; null when `notional` is stated */ readonly quantity: string | null; /** an amount to spend or raise; null when `quantity` is stated */ readonly notional?: Amount | null; readonly type: 'market' | 'limit'; readonly limit: Amount | null; readonly maxSlippageBps: number | null; readonly expiresAt: number | null; /** the provider account this household holds (its own reference, resolved by the flow from QED's register, holding no personal data); the adapter never falls back to one fixed per installation */ readonly account: string }
/**
 * `price` is the price per unit exactly as the broker states it, as decimal text: a share can trade at four decimal places (a US stock under a dollar), which no
 * currency's minor unit holds, and a rounded price would be an invented one. `amount` is the gross money of the fill when the broker states it, else null.
 */
export interface Fill { readonly fillId: ProviderRef; readonly quantity: string; readonly price: string; readonly amount: Amount | null; readonly fee: Amount | null; /** true: a provider that states only the order's running total (quantity and average price so far) gives one fill per growth, with its own id, and the quantity is the TOTAL so far: book the difference from the last one */ readonly cumulative?: boolean; readonly at: number }
export interface Order { readonly orderId: ProviderRef; readonly state: 'created' | 'accepted' | 'partly-filled' | 'filled' | 'cancelled' | 'rejected' | 'expired' | 'in-doubt' | 'unknown'; readonly fills: readonly Fill[]; readonly reason: string | null }
export interface Position { readonly instrument: string; readonly quantity: string; readonly costBasis: Amount | null }
export interface BrokerPort {
  placeOrder(req: Keyed<OrderRequest>): Promise<Order>
  cancelOrder(req: Keyed<{ orderId: ProviderRef; account: string }>): Promise<Order>
  getOrder(orderId: ProviderRef, account: string): Promise<Order>
  positions(account: string): Promise<readonly Position[]>
  corporateActions(since: DateText): Promise<readonly { readonly instrument: string; readonly kind: string; readonly effectiveOn: DateText; readonly detail: string }[]>
  dividends(since: DateText, account: string): Promise<readonly { readonly instrument: string; readonly paidOn: DateText; readonly amount: Amount; readonly withheld: Amount | null }[]>
  contractNote(orderId: ProviderRef): Promise<{ readonly noteId: ProviderRef; readonly orderId: ProviderRef; readonly issuedOn: DateText }>
}
export const PORT = definePort({ id: 'broker', reads: ['getOrder', 'positions', 'corporateActions', 'dividends', 'contractNote'], changes: ['placeOrder', 'cancelOrder'], moving: ['placeOrder'], protective: ['cancelOrder'], protectiveLookup: { cancelOrder: { placedBy: 'placeOrder', refField: 'orderId', flagField: 'protectiveSale' } } })
