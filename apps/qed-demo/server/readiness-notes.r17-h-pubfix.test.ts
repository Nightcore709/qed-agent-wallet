/**
 * R17 H-PUBFIX (CLAIMS-H, item 1): the release publishes register/r7.json without its entries' working notes, where the
 * workspace's "NOT VERIFIED" stamps sit (tooling/scripts/release.sh; the workspace keeps them whole). The application reads
 * no note (server/readiness.ts requirements(): id, title, status, needs, level, section), so the operator's readiness and the
 * person's are identical with the notes and without them.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { personReadiness, readiness } from './readiness.ts'

const APP = join(import.meta.dirname, '..')
/** The workspace's release script; the published tree has none (and its register carries no notes already). */
const RELEASE = join(APP, '..', '..', 'tooling', 'scripts', 'release.sh')

describe('register/r7.json as the release publishes it', () => {
  it.skipIf(!existsSync(RELEASE))('the release removes every entry\'s note from the register, and nothing else', () => {
    const rel = readFileSync(RELEASE, 'utf8')
    expect(rel).toMatch(/for\(const e of j\.entries\)delete e\.note;[^\n]*apps\/qed-demo\/register\/r7\.json/)
    // the deploy runbook's step 1 builds the same tree by hand, so it strips the same notes before its wording check
    const strip = rel.split('\n').find((l) => l.startsWith('node -e ') && l.includes('delete e.note'))!
    const runbook = readFileSync(join(APP, '..', '..', 'docs', 'handoff', 'r17', 'deploy-runbook.md'), 'utf8')
    expect(runbook.split('\n').some((l) => l.startsWith(strip))).toBe(true)
  })

  it('leaves the operator\'s readiness and the person\'s identical, and carries no stamp', () => {
    const j = JSON.parse(readFileSync(join(APP, 'register', 'r7.json'), 'utf8'))
    // in the workspace the notes carry the stamps; in the published tree they are gone already
    if (existsSync(RELEASE)) expect(j.entries.filter((e: { note?: string }) => /NOT VERIFIED/.test(e.note ?? '')).length).toBeGreaterThan(0)
    const published = JSON.parse(JSON.stringify(j))
    for (const e of published.entries) delete e.note
    expect(JSON.stringify(published)).not.toMatch(/NOT VERIFIED/)
    const a = readiness({ requirements: j }), b = readiness({ requirements: published })
    expect(b).toEqual(a)
    expect(personReadiness(b)).toEqual(personReadiness(a))
  })
})
