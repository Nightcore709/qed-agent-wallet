/** R17 I-MINOR 1: /readiness gives a person a plain version line; the revision hash, release id and manifest stay with the operator. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = readFileSync(join(import.meta.dirname, 'Readiness.tsx'), 'utf8').split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*\*)/.test(l)).join('\n')

describe('Readiness: This build', () => {
  it('shows no revision, release id, manifest or fingerprint', () => {
    expect(src).not.toMatch(/v\.build\.revision|v\.release\.id|v\.release\.files|manifestDigest|Revision|fingerprint/)
  })
  it('keeps one plain line on where the build comes from', () => {
    expect(src).toMatch(/<dt>Built from<\/dt>/)
  })
})
