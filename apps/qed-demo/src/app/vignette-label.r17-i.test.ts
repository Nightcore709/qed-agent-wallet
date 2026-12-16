/**
 * R17 round I (the lead, after the judge's walk DELTA-I N-I-10): the first screen's picture uses illustrative figures, so it is not
 * labelled as the example household, whose own figures differ (a judge compares them).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

it("the first screen's picture is labelled as an illustration, not as the example household", () => {
  const src = readFileSync(join(import.meta.dirname, 'App.tsx'), 'utf8')
  expect(src).not.toMatch(/<span className="v-ex">Example household<\/span>/)
  expect(src).toMatch(/<span className="v-ex">Illustration<\/span>/)
})
