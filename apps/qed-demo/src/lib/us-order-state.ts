/**
 * One vocabulary for a US order, the same in the sheet, the Record, Activity and Grow: pending, working (a resting limit), filled,
 * awaiting settlement (a sale: its date, 10:00 New York time), settled, cancelled, expired and rejected. "Partial" never appears for
 * US: the desk fills an order whole or not at all. The engine's action states map onto it.
 */
import { usSaleWait } from './us-sale.ts'

export type UsOrderStateKey = 'pending' | 'working' | 'filled' | 'awaiting-settlement' | 'settled' | 'cancelled' | 'expired' | 'rejected'
export const US_ORDER_LABELS: Record<UsOrderStateKey, string> = { pending: 'Pending', working: 'Working', filled: 'Filled', 'awaiting-settlement': 'Awaiting settlement', settled: 'Settled', cancelled: 'Cancelled', expired: 'Expired', rejected: 'Rejected' }
interface A { state: string; params: { side?: string; type?: string }; result: Record<string, unknown> }
export function usOrderState(a: A): { key: UsOrderStateKey; label: string; detail: string | null } {
  const mk = (key: UsOrderStateKey, detail: string | null = null) => ({ key, label: US_ORDER_LABELS[key], detail })
  const sale = usSaleWait(a)
  switch (a.state) {
    case 'cancelled': return mk('cancelled')
    case 'expired': return mk('expired')
    case 'rejected': case 'failed': case 'blocked': case 'missed': return mk('rejected')
    case 'working': return sale ? mk('awaiting-settlement', sale.replace(/^Sold; t/, 'T')) : mk('working')
    case 'done': case 'partial': return a.params.side === 'sell' ? mk('settled') : mk('filled')
    default: return mk('pending')
  }
}

const TONES: Record<UsOrderStateKey, 'ok' | 'wait' | 'void' | 'plain'> = { pending: 'wait', working: 'wait', filled: 'ok', 'awaiting-settlement': 'wait', settled: 'ok', cancelled: 'plain', expired: 'plain', rejected: 'void' }
/** A stamp for a US order (USD, an order), else null so the generic word is used. */
export function usStamp(a: A & { kind: string }): { tone: 'ok' | 'wait' | 'void' | 'plain'; word: string } | null {
  if (a.kind !== 'order' || (a.params as { currency?: string }).currency !== 'USD') return null
  const s = usOrderState(a)
  return { tone: TONES[s.key], word: s.label }
}

/**
 * The states a US order passes through, in the sheet's words, before anything is sent: it is Pending now (nothing is signed or sent), then
 * what follows if it goes through, or else what ends it. The same labels as the Record, Activity and Grow (US_ORDER_LABELS). A market
 * order fills at once or is Rejected; a limit order is Working until it fills, is Cancelled by you or Expires. A sale is paid on the next
 * US business day: Awaiting settlement, then Settled. "Partial" never appears: the desk fills whole or not at all.
 */
export function usSheetStates(side: 'buy' | 'sell', type: 'market' | 'limit'): { now: string; then: string[]; otherwise: string[] } {
  const L = US_ORDER_LABELS
  const then: UsOrderStateKey[] = [...(type === 'limit' ? ['working' as const] : []), ...(side === 'sell' ? ['awaiting-settlement' as const, 'settled' as const] : ['filled' as const])]
  const otherwise: UsOrderStateKey[] = type === 'limit' ? ['cancelled', 'expired', 'rejected'] : ['rejected']
  return { now: L.pending, then: then.map((k) => L[k]), otherwise: otherwise.map((k) => L[k]) }
}
