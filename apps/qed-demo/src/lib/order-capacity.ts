/**
 * What the ticket's capacity line may say (R15). An answer is shown only if it is for exactly the instrument and side on the ticket now: useData keeps
 * the last answer while the next loads (and if the next request fails), so a change of instrument or side would otherwise show the previous figure
 * under another name. The server echoes instrumentId and side; this compares them, with no reliance on timing.
 */
export interface CapacityAnswer { instrumentId: string; side: 'buy' | 'sell'; text: string; homeText: string | null }
export type CapacityLine = { kind: 'answer'; text: string; homeText: string | null } | { kind: 'working'; text: string } | { kind: 'failed'; text: string } | { kind: 'none' }
export const CAPACITY_WORKING = 'Working out the most that can go in…'
export const CAPACITY_FAILED = 'The most that can go in could not be worked out just now. The estimate below still checks the order.'
export function capacityLine(r: { data: CapacityAnswer | null; error: unknown | null; loading: boolean }, id: string, side: 'buy' | 'sell', hasInstrument: boolean): CapacityLine {
  if (!hasInstrument) return { kind: 'none' }
  if (r.data && r.data.instrumentId === id && r.data.side === side) return { kind: 'answer', text: r.data.text, homeText: r.data.homeText }
  if (r.error) return { kind: 'failed', text: CAPACITY_FAILED }
  return { kind: 'working', text: CAPACITY_WORKING }
}
