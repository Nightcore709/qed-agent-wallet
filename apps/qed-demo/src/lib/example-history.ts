/**
 * The opening form's example-spending option (R15, lane SPENDING). The server makes example history for the example figures
 * only (server/spending-history.ts isExampleFigures), so the form offers it as long as every figure is still the example for
 * the chosen home currency, switches it off and locks it when any figure is changed, and restores it when they are put back.
 * `wants` is what the person chose with the checkbox; it is applied only while the figures are the example's.
 */
export const EXAMPLE_LOCKED_WHY = 'Example spending is made for the example figures only, so it is off while any figure is changed.'

/** `also`: another value a figure may hold and still be the example's (R17 J-POLISH: the fixed deposit, which set-up's example figures
 * include and the figures before them did not; the server takes either). */
export function exampleOption(values: Record<string, number | null>, example: Record<string, number | null>, wants: boolean, also: Record<string, number> = {}): { checked: boolean; locked: boolean; reason: string | null } {
  const same = Object.keys(example).every((k) => values[k] === example[k] || (k in also && values[k] === also[k]))
  return same ? { checked: wants, locked: false, reason: null } : { checked: false, locked: true, reason: EXAMPLE_LOCKED_WHY }
}
