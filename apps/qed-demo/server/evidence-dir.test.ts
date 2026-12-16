/**
 * Browser specs must not overwrite tracked evidence by default (R17 specs lane): the helper's two answers, and a scan
 * that no spec names the tracked evidence folder except through the helper.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { evidenceDir } from '../browser/support/evidence-dir.ts'

const APP = join(import.meta.dirname, '..')
const SPECS = join(APP, 'browser', 'tests')

describe('evidenceDir', () => {
  it('writes under the git-ignored results folder unless QED_WRITE_EVIDENCE=1', () => {
    expect(evidenceDir(['design', 'x'], {})).toBe(join(APP, 'browser', 'results', 'shots', 'design', 'x'))
    expect(evidenceDir(['design', 'x'], { QED_WRITE_EVIDENCE: '0' })).toBe(join(APP, 'browser', 'results', 'shots', 'design', 'x'))
    expect(evidenceDir(['design', 'x'], { QED_WRITE_EVIDENCE: '1' })).toBe(join(APP, 'evidence', 'design', 'x'))
  })
  it('no spec joins the tracked evidence design folder itself', () => {
    const bad = readdirSync(SPECS).filter((f) => f.endsWith('.spec.ts')).filter((f) => /'evidence',\s*'design'/.test(readFileSync(join(SPECS, f), 'utf8')))
    expect(bad).toEqual([])
  })
  it('seeded failure: the scan pattern does catch a direct join', () => {
    expect(/'evidence',\s*'design'/.test("join(APP, 'evidence', 'design', 'r15-ask')")).toBe(true)
  })
})
