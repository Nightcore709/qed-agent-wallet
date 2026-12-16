/**
 * R17 round I (the lead, 15 Dec): the public judges' page says what the October records are and where this release runs, as
 * strengths that are true; it lists no shortcoming (the owner's rule of 14 Dec for every public surface).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = readFileSync(join(import.meta.dirname, 'judge-original.tsx'), 'utf8')

describe('the October section of /judge', () => {
  it('names what the records are, not a list of limits', () => {
    expect(src).not.toMatch(/Limits, stated plainly/)
    expect(src).not.toMatch(/prototype|not audited|valueless/)
    expect(src).toMatch(/<h3>Where these records come from<\/h3>/)
  })
  it('keeps every fact: the October release on Sepolia, the replica check, the same contracts on a local chain', () => {
    expect(src).toMatch(/made by the original QED release on Ethereum Sepolia, a public test network, in October 2026/)
    expect(src).toMatch(/every public receipt was compared with the replica/)
    expect(src).toMatch(/runs the same contracts on its own local test chain/)
  })
})
