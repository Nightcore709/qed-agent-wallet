/**
 * The one way Spend and Earn offer Settle up (R15): when this installation does not offer it (QED_SETTLE_UP=off), nothing,
 * except to a member that still has debts to pay or may leave (review F-9: nothing is stranded);
 * a plain statement after the household has left (leaving is permanent on the clearing house), the link otherwise. With
 * `words` it is a sentence of its own; without, an inline link carrying `className` (a header row's).
 */
import { useData } from '../lib/core.ts'
import { Link } from './kit.tsx'

export function SettleUpLink({ words, className }: { words?: string; className?: string }) {
  const o = useData<{ offered: boolean; left: boolean; leftWords: string; closed?: boolean; closedWords?: string }>('/api/clearing/offer')
  // switched off on this installation: offered only to a member that still has something to pay or may leave
  if (o.data && !o.data.offered && o.data.closed) return words ? <p><Link to="/settle">Settle up is closed</Link>: {o.data.closedWords}</p> : <Link to="/settle" {...(className ? { className } : {})}>Settle up is closed: pay or leave</Link>
  if (!o.data?.offered) return null
  if (o.data.left) return words ? <p>{o.data.leftWords}</p> : <span className={className} title={o.data.leftWords}>You left Settle up for good</span>
  const link = <Link to="/settle" {...(className ? { className } : {})}>Settle up with other households</Link>
  return words ? <p>{link}: {words}</p> : link
}
