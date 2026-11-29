/**
 * The opening form's example-spending option (R15, lane SPENDING). The server makes example history for the example figures
 * only (server/spending-history.ts isExampleFigures), so the form offers it as long as every figure is still the example for
 * the chosen home currency, switches it off and locks it when any figure is changed, and restores it when they are put back.
 * `wants` is what the person chose with the checkbox; it is applied only while the figures are the example's.
 */
export const EXAMPLE_LOCKED_WHY = 'Example spending is made for the example figures only, so it is off while any figure is changed.'

export function exampleOption(values: Record<string, number | null>, example: Record<string, number | null>, wants: boolean): { checked: boolean; locked: boolean; reason: string | null } {
  const same = Object.keys(example).every((k) => values[k] === example[k])
  return same ? { checked: wants, locked: false, reason: null } : { checked: false, locked: true, reason: EXAMPLE_LOCKED_WHY }
}
