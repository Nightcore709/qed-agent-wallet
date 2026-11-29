/**
 * What this household may use (R15, D-197). The session says (server/features.ts); the screens are built from it and keep no list of
 * their own. A household whose home currency is not the rupee is not offered what works in rupees only: it is named once, with the
 * household's own currency, and a way back, and the page shows none of its rupee content and asks the server for nothing refused.
 */
import type { ReactNode } from 'react'
import { Link, Note, useSession } from './kit.tsx'

export type Features = NonNullable<ReturnType<typeof useSession>['session']['features']>
/** The household's features; a household with none stated (signed out, an older server) is a rupee household with everything open. */
export function useFeatures(): Features {
  return useSession().session.features ?? { home: 'INR', homeName: 'Indian rupee (INR)', rupeeHome: true, closed: [], kinds: null, rupeeInstruments: true, usShares: true, ideas: true, lab: true }
}
/** The one sentence: what the part is, that it works in rupees only, and the household's currency, named. */
export const closedSentence = (what: string, f: Features): string => `${what} works in rupees only, and your home currency is ${f.homeName}, so it is not offered.`
/** Whether an instruction kind may be written by this household. */
export const kindOpen = (kind: string, f: Features): boolean => f.kinds === null || f.kinds.includes(kind)

/** D-257: a household sees prices only of the markets open to it. An instrument quoted in rupees is a rupee market; a US exchange's is a US market. */
export const marketOpen = (i: { quote: string; venue?: string }, f: Features): boolean => (i.quote !== 'INR' || f.rupeeInstruments) && (i.venue !== 'paper-us-exchange' || f.usShares)
/** A watchlist row (no venue): a rupee quote needs the rupee markets, a dollar quote the US market. */
export const watchOpen = (w: { quote: string }, f: Features): boolean => (w.quote !== 'INR' || f.rupeeInstruments) && (w.quote !== 'USD' || f.usShares)

/** A link to a rupee-only part (the blockchain wallet, the institutional desk) is not drawn for a household that may not use it. */
export const closedLink = (to: string, f: Features): boolean => (f.closed.includes('vault') && (to === '/vault' || to.startsWith('/vault/'))) || (f.closed.includes('desk') && to === '/workspace/desk')

/** A page of a rupee-only part, reached by a typed or kept address by a household that may not use it. */
export function ClosedPage({ title, what, back }: { title: string; what: string; back: { to: string; label: string } }): ReactNode {
  const f = useFeatures()
  return (
    <section className="gr-page" data-testid="closed-page" aria-labelledby="closed-h">
      <header className="page-head"><div><h1 id="closed-h">{title}</h1></div></header>
      <Note tone="wait" title="Not offered for your home currency"><p>{closedSentence(what, f)}</p><p><Link to={back.to}>{back.label}</Link></p></Note>
    </section>
  )
}
