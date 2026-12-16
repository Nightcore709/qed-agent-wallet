/**
 * The one way a shock turns a value into a loss (R15 stress lane). Integer minor units (paise), one rounding rule,
 * and the same arithmetic the worst case already uses (server/valuation.ts: `counted - (counted * round(fall * 1e6)) / 1e6`
 * in BigInt, which truncates): a loss is the value times the fall, TRUNCATED TOWARD ZERO to the paisa. So a fall is
 * rounded in the holder's favour by under one paisa, a gain is rounded down by under one paisa, and the value after a
 * shock equals what the worst case would call the value after that fall, to the paisa.
 *
 * `stress()` for one idea (shared/ideaEval.ts) and the whole-household stress test (server/stress-model.ts) both call
 * this, so they cannot disagree about the same shock on the same holding. Before R15 `stress()` used Math.round on a
 * floating-point product (a different paisa on half of all values); the worst case truncated. The worst case's rule won.
 */
export const PPM = 1_000_000n

/** A fraction (0.25 for 25%) as whole parts per million, the unit every shock is held in: no floating point enters the sum after this. */
export const ppmOf = (fraction: number): bigint => BigInt(Math.round(fraction * 1_000_000))

/**
 * The loss (positive) or gain (negative) of `value` when it is multiplied by each of `changesPpm` in turn, a change of
 * -200_000 being a fall of 20% and +100_000 a rise of 10%. Several changes compose multiplicatively (a US share's price
 * and the rupee's rate): the value times the product, truncated once, never rounded step by step.
 */
export function lossOf(value: bigint, changesPpm: readonly bigint[]): bigint {
  if (changesPpm.length === 0) return 0n
  let scale = 1n, product = 1n
  for (const c of changesPpm) { scale *= PPM; product *= PPM + c }
  return (value * (scale - product)) / scale
}

/** The loss in paise of a fall of `fall` (0.25 for 25%) on `amount` paise: the worst case's own arithmetic, for callers that hold numbers. */
export function fallLoss(amount: number, fall: number): number {
  return Number(lossOf(BigInt(Math.trunc(amount)), [-ppmOf(fall)]))
}
