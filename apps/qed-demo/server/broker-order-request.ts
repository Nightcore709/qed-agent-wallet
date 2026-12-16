/**
 * The request a household's order makes to the broker port (ADR-3, O-22). Whether it is a PROTECTIVE sale is stated here, from the order's own record, and never
 * defaulted: the framework judges a later cancel of the order by it (an ordinary order's cancel needs the owner's fresh confirmation, a protective sale's does not).
 * A protective sale is a program's own (a floor or stop program's) sale: `origin` 'program', side 'sell', and the action's `protective` flag, the same test policy.ts
 * applies to the emergency stop. A buy is never protective, and a flag on an order that did not come from a program is not trusted.
 */
import type { Amount } from './ports/common.ts'
import type { OrderRequest } from './ports/broker.ts'
import type { OrderParams } from './types.ts'

export function protectiveSaleOf(a: { origin: 'program' | 'owner' | 'commerce'; params: Pick<OrderParams, 'side' | 'protective'> }): boolean {
  return a.origin === 'program' && a.params.side === 'sell' && a.params.protective === true
}

export function brokerOrderRequest(
  a: { origin: 'program' | 'owner' | 'commerce'; params: OrderParams },
  f: { amount: Amount; instrument: string; quantity: string; account: string; maxSlippageBps: number | null; expiresAt: number | null; limit?: Amount | null },
): OrderRequest {
  const type = a.params.type === 'limit' ? 'limit' : 'market'
  return {
    protectiveSale: protectiveSaleOf(a), amount: f.amount, instrument: f.instrument, side: a.params.side === 'sell' ? 'sell' : 'buy', quantity: f.quantity, notional: null,
    type, limit: f.limit ?? null, maxSlippageBps: f.maxSlippageBps, expiresAt: f.expiresAt, account: f.account,
  }
}
