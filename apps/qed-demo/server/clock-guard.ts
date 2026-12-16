/**
 * A clock that disagrees with the files' own stamps prunes nothing (R17 hygiene, C). The ids of backups, migration copies and archives
 * carry the time they were made. If the newest of them lies in the future by more than a few minutes, the clock is behind what it
 * was (it was stepped, or the files came from a machine ahead): every age computed from it is wrong, so no file of that kind is removed.
 */
export const CLOCK_TOLERANCE_MS = 5 * 60_000

/** The reason to refuse pruning `kind`, or null when the clock and the newest stamp agree. */
export function clockRefusal(stamps: (number | null)[], now: number, kind: string): string | null {
  const known = stamps.filter((t): t is number => t !== null)
  if (!known.length) return null
  const newest = Math.max(...known)
  if (newest <= now + CLOCK_TOLERANCE_MS) return null
  return `Nothing of the ${kind} kind was pruned: the clock says ${new Date(now).toISOString()}, but the newest ${kind} is stamped ${new Date(newest).toISOString()}, later. The clock stepped or the files came from elsewhere; retention waits until they agree.`
}
