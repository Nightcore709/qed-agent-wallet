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
/**
 * R17 review (item 7): whether the China and Hong Kong desk takes an order from this household at all. Until the session tells the
 * desk's listing parts (the lead's decision D-a: the ACCESS lane's work; this then reads them), it follows today's parts table
 * (server/parts-table.ts): listings settled in offshore renminbi are open to rupee and offshore-renminbi households, those settled
 * in Hong Kong dollars to rupee and Hong Kong dollar households, and the mainland's own route to no household. closed-links.test.ts
 * holds this to the table. It only decides whether a link is drawn; the desk refuses an order whatever this says.
 */
export const deskOpen = (f: Pick<Features, 'home'>): boolean => DESK_HOMES.has(f.home)
const DESK_HOMES: ReadonlySet<string> = new Set(['INR', 'CNH', 'HKD'])

/** The one sentence: what the part is, that it works in rupees, and the household's own currency, named (R17 H-CLEAR: what QED does, never "not offered"). */
export const closedSentence = (what: string, f: Features): string => `${what} works in rupees, and your household runs in ${f.homeName}.`
/** The title over that sentence. */
export const CLOSED_TITLE = 'Works in rupees'
/** Whether an instruction kind may be written by this household. */
export const kindOpen = (kind: string, f: Features): boolean => f.kinds === null || f.kinds.includes(kind)

/** D-257: a household sees prices only of the markets open to it. An instrument quoted in rupees is a rupee market; a US exchange's is a US market. */
export const marketOpen = (i: { quote: string; venue?: string }, f: Features): boolean => (i.quote !== 'INR' || f.rupeeInstruments) && (i.venue !== 'paper-us-exchange' || f.usShares)
/** A watchlist row (no venue): a rupee quote needs the rupee markets, a dollar quote the US market. */
export const watchOpen = (w: { quote: string }, f: Features): boolean => (w.quote !== 'INR' || f.rupeeInstruments) && (w.quote !== 'USD' || f.usShares)

/**
 * A link to a part this household may not use is not drawn (server/features.ts: "neither linked nor asked of the server"; R17 DF-7).
 * Each address is closed by the same flag of the session's features that closes its page (App.tsx Routes): the blockchain wallet
 * and Settle up (which pays through it), the institutional desk, the services QED can buy, the bounties, the lab and testing an idea.
 * No list is kept here: a part with no flag in the features (the China and Hong Kong desk) cannot be told from here.
 */
export const closedLink = (to: string, f: Features): boolean => {
  const at = (base: string): boolean => to === base || to.startsWith(`${base}/`) || to.startsWith(`${base}?`) || to.startsWith(`${base}#`)
  return (f.closed.includes('vault') && (at('/vault') || at('/settle')))
    || (f.closed.includes('desk') && at('/workspace/desk'))
    || (f.closed.includes('commerce') && at('/business/services'))
    || (f.closed.includes('bounties') && at('/earn/bounties'))
    || (!f.lab && at('/holdings/lab'))
    || (!f.ideas && at('/holdings/idea'))
}

/**
 * Whether the card programme is offered to this household (G-WALK W-15): the parts table's own answer, as the session tells it
 * (server/features.ts `parts`): not closed to its home currency, and its country among the ones the part is offered in. A household
 * with no country on record is offered nothing that depends on one. A session that tells nothing offers nothing.
 */
export const cardsOffered = (f: Features, country: string | undefined): boolean => {
  const parts = (f as { parts?: { closed?: Record<string, string>; offeredIn?: Record<string, readonly string[]> } }).parts
  if (!parts || parts.closed?.cards !== undefined) return false
  const list = parts.offeredIn?.cards
  return list === undefined || (country !== undefined && list.includes(country))
}
/** The country a household said it lives in, from the session's profile; undefined when it was never asked. */
export const countryOf = (session: { profile?: unknown }): string | undefined => (session.profile as { jurisdiction?: string } | undefined)?.jurisdiction

/** A page of a rupee-only part, reached by a typed or kept address by a household that may not use it. */
export function ClosedPage({ title, what, back }: { title: string; what: string; back: { to: string; label: string } }): ReactNode {
  const f = useFeatures()
  return (
    <section className="gr-page" data-testid="closed-page" aria-labelledby="closed-h">
      <header className="page-head"><div><h1 id="closed-h">{title}</h1></div></header>
      <Note tone="wait" title={CLOSED_TITLE}><p>{closedSentence(what, f)}</p><p><Link to={back.to} className="btn">{back.label}</Link></p></Note>
    </section>
  )
}
