/**
 * Business and advanced (/business): the one home of what a household that never runs a business, or deals with other
 * households, does not need: who may sign for a workspace, the institutional desk (netting between workspaces, quotes
 * for a large order, client reports) and settling up with other households. Each page keeps its own address; this page
 * only says what is there. Nothing here is a separate capability: each row opens the page that was always its home.
 * The engineering record (/readiness) is not listed here: it sits behind the reviewers' link on About this version (R16).
 */
import { Building2, Handshake, ShoppingBag, Users } from 'lucide-react'
import { closedLink, useFeatures } from '../ui/closed.tsx'
import { LinkRows } from '../ui/kit.tsx'
import { Commerce } from './Commerce.tsx'

export function BusinessScreen() {
  const features = useFeatures()
  const rows: [string, string, string, typeof Users][] = [
    ['/workspace', 'Members and signing', 'Who belongs to a workspace, who must sign a request, and what each role may do', Users],
    ['/workspace/desk', 'Institutional desk', 'Offset what workspaces owe each other, ask for quotes on a large order, report to clients', Building2],
    ['/business/services', 'Services QED can buy', 'Give QED a small budget to buy from services you allow, inside a mandate you sign', ShoppingBag],
    ['/settle', 'Settle up with other households', 'What households owe each other, cancelled in a circle on the test chain', Handshake],
  ]
  return (
    <div className="more">
      <header className="page-head"><div><h1>Business and advanced</h1><p>For a business, or a household that deals with others. Everyday money does not need any of it.</p></div></header>
      <LinkRows rows={rows.filter(([to]) => !closedLink(to, features) && !(to === '/settle' && features.closed.includes('vault')))} />
    </div>
  )
}

/** Services QED can buy (/business/services): delegated purchasing, moved here from Spend. The mandate and its limits are the same ones, enforced the same way. */
export function ServicesScreen() {
  return (
    <div className="more">
      <header className="page-head"><div><h1>Services QED can buy</h1><p>QED buys only inside the mandate you sign with your passkey.</p></div></header>
      <Commerce />
    </div>
  )
}
