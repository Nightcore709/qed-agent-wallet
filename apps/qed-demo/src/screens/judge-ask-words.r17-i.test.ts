/**
 * R17 round I (the lead, 15 Dec): when a model allowance is spent, the judges' page says what Ask does then (I-ASK: it answers the
 * common questions from QED's own records), not that it is read-only.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

it("the judges' page names what Ask does when a model allowance is spent", () => {
  const src = readFileSync(join(import.meta.dirname, 'Judge.tsx'), 'utf8')
  expect(src).not.toMatch(/Ask is read-only now/)
  expect(src).toMatch(/Ask answers from QED's own records now: \$\{d\.models\.readOnly\.message\}/)
})
