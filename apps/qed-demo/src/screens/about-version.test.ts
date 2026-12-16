/** R17 I-MINOR: /about gives a person no revision hash; the operator keeps it. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const src = readFileSync(join(import.meta.dirname, 'About.tsx'), 'utf8').split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*\*)/.test(l)).join('\n')
it('About reads no revision and shows none', () => {
  expect(src).not.toMatch(/revision|Revision|api\/readiness/)
})
