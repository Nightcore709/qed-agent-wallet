/**
 * India's rules, said once on a page to a household whose home currency is not the rupee (R17 DF-8).
 *
 * QED does not yet ask a household where it lives: every household is given India's jurisdiction (server/household.ts
 * jurisdictionOf). Its clock is asked once, at set-up (R17: India Standard Time unless it chooses another; zoneOf), and a
 * household opened before that, or that kept the default, is on India's clock. So a household in dollars or pounds reads
 * India's tax statement and India's dispute deadlines, and may read India's clock. Each page that shows one of them says so in
 * one plain line: once on the page, never beside each figure. A rupee household reads nothing new, and a household that does
 * keep another clock is not told it keeps India's.
 *
 * This only names what is shown. It changes no figure, deadline or time, and asks the household nothing.
 */
import type { ReactNode } from 'react'
import { DEFAULT_ZONE } from '../../shared/zone.ts'
import { getDisplayZone } from '../lib/core.ts'
import { Link } from './kit.tsx'
import { zoneTimeWords } from './zone-choice.ts'
import { useFeatures } from './closed.tsx'

/** A household in another currency that is kept on India's clock (the zone every household has until set-up asks for one). */
export function useIndiaClock(): boolean {
  return !useFeatures().rupeeHome && getDisplayZone() === DEFAULT_ZONE
}

/** The pages that say it themselves, with what else on them is India's: the shell's line about the clock is left out there. */
export const saysIndiaItself = (path: string): boolean => path === '/tax' || /^\/record\/[^/]+\/pack$/.test(path)

/** The one line. Nothing for a rupee household. `foot` is the shell's, under the page: air and a hairline above it. */
export function IndiaRules({ children, foot }: { children: ReactNode; foot?: boolean }): ReactNode {
  if (useFeatures().rupeeHome) return null
  return <p className={`india-rules small muted${foot ? ' foot' : ''}`} data-testid="india-rules">{children}</p>
}

/**
 * The shell's line, once under every page that does not say it itself: whose clock the times and days are on. R17 G-SETUP (walk fault
 * W-14): it names the household's own home time zone (set-up records the device's; Safeguards changes it), never "India's clock,
 * whatever your home currency". A rupee household on India time reads nothing new; every other household is told its zone, and that a
 * market's or a bank's own hours say whose they are (NSE's, a fund's cut-off, a rail's).
 */
export function IndiaClockLine({ path }: { path: string }): ReactNode {
  const rupeeHome = useFeatures().rupeeHome
  if (saysIndiaItself(path)) return null
  const zone = getDisplayZone()
  if (rupeeHome && zone === DEFAULT_ZONE) return null
  return <p className="india-rules zone-line small muted foot" data-testid="zone-line">Times and days in QED are on {zoneTimeWords(zone)}, your household&rsquo;s home time zone. A market&rsquo;s or a bank&rsquo;s own hours say whose they are. <Link to="/safeguards#time-zone">Change it</Link></p>
}
