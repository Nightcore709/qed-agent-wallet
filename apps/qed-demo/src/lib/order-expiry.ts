/**
 * How long a resting order stands, and what its end looked like, in the household's own zone and currency (R14, capability 13).
 * The terms are the order's own signed validity (server/validity.ts); the end is the engine's recorded result (server/execute.ts).
 * Money goes through fmt.money, never a typed currency sign.
 */
import { orderCurrency, orderMoney } from './order-money.ts'
import { fmt } from './core.ts'
import { zonedParts } from '../../shared/zone.ts'
import type { ActionView } from './types.ts'

type Validity = { kind: 'gtc' } | { kind: 'day' | 'until'; expiresAt: number }
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const num = (v: unknown): number => Number(v ?? 0)
const validityOf = (a: Pick<ActionView, 'params'>): Validity | null => {
  const v = a.params.validity as Validity | undefined
  return v && (v.kind === 'gtc' || (typeof v.expiresAt === 'number' && (v.kind === 'day' || v.kind === 'until'))) ? v : null
}
/** A moment with its zone ("18 Nov 2026, 11:00 IST"), the date always included. */
export const atText = (ms: number): string => fmt.at(ms)

/** "Stands until 18 Nov 2026, 11:00 IST" for a resting order still open; null when it is not a resting order or has ended. */
export function standsUntilLine(a: Pick<ActionView, 'kind' | 'state' | 'params'>): string | null {
  if (a.kind !== 'order' || a.params.type !== 'limit') return null
  if (!['planned', 'submitting', 'working', 'awaiting_approval'].includes(a.state)) return null
  const v = validityOf(a)
  // a resting order on a coin market ends at midnight; on a securities desk "today" ends with its session (the instant is the signed term)
  if (v && v.kind === 'day') {
    // R17 D-c: an Indian venue's day ends at India's midnight (server/validity.ts), so its date and its midnight are India's and are
    // named so, whatever zone the household keeps; the session's close is an instant, written in the household's zone
    const india = zonedParts(v.expiresAt, 'Asia/Kolkata'), last = zonedParts(v.expiresAt - 1, 'Asia/Kolkata')
    const midnight = india.minutes === 0 && v.expiresAt % 60_000 === 0
    return midnight ? `Stands until the end of ${last.d} ${MONTHS[last.m - 1]} ${last.y} (midnight IST)` : `Stands until the close of the session, ${atText(v.expiresAt)}`
  }
  return v && v.kind !== 'gtc' ? `Stands until ${atText(v.expiresAt)}` : 'Stands until you cancel it'
}

/**
 * "Expired at 18 Nov 2026, 11:00 IST, ₹3,269.18 filled before, ₹1,730.82 released". A sale says what it brought in, not what
 * "filled": the quantity set aside comes back, so that is what it names.
 */
export function expiredLine(a: Pick<ActionView, 'state' | 'result' | 'params' | 'instrument'>): string | null {
  if (a.result.expired !== true || (a.state !== 'expired' && a.state !== 'partial')) return null
  const at = num(a.result.expiredAt)
  const sale = a.result.releasedPaise === undefined || a.result.releasedPaise === null
  const cur = orderCurrency(a)
  const money = orderMoney(cur, num(a.result.filledQty) > 0 ? num(cur ? a.result.movedMinor : a.result.movedPaise) : 0)
  const released = !sale
    ? orderMoney(cur, num(a.result.releasedPaise))
    : `${(num(a.result.releasedQty) / 10 ** (a.instrument?.baseScale ?? 0)).toLocaleString('en-IN', { maximumFractionDigits: a.instrument?.baseScale ?? 0 })} ${a.instrument?.baseAsset ?? ''}`.trim()
  return `Expired at ${atText(at)}, ${money} ${sale ? 'brought in' : 'filled'} before, ${released} released`
}
