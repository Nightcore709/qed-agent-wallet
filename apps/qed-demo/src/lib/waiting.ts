/**
 * D-236 (a): the worst case counts a buy resting at a desk as filled, at its worst, from the moment it rests. Where the figure is
 * shown it names what is waiting (server/valuation.ts waitingOrders), in one clause, through the money formatter given.
 */
export interface WaitingPart { waiting?: number; waitingOrders?: unknown[] }
export function waitingClause(w: WaitingPart, money: (paise: number) => string): string | null {
  const n = w.waitingOrders?.length ?? 0
  if (!n || !w.waiting) return null
  return `includes ${money(w.waiting)} for ${n === 1 ? 'an order' : `${n} orders`} waiting to fill, counted as if ${n === 1 ? 'it had filled, at its' : 'they had filled, at their'} worst`
}
