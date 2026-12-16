/**
 * R17 H-PUBFIX (DELTA-H H-12, on the head after H-CLEAR2): the judges' page leads with what was tested. Its recorded runs
 * stay true and complete (the recorded list of what a run covers is shown whole); the sentences a judge reads first say what
 * each run did, never lead with what it did not.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const said = (f: string): string => readFileSync(join(import.meta.dirname, f), 'utf8').split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*\*)/.test(l)).join('\n').replace(/\{\/\*[\s\S]*?\*\/\}/g, '')

describe('the judges\' page says what each recorded run did', () => {
  const page = said('Judge.tsx')
  it('no heading or line leads with what a run cannot prove, did not exercise or can no longer show', () => {
    for (const p of [/cannot prove/, /was not exercised/, /no longer exists/, /can no longer be re-read/, /not running now/]) expect(page, String(p)).not.toMatch(p)
  })
  it('the recorded list stays whole, under a heading that names it', () => {
    expect(page).toMatch(/<summary>This run's scope, as recorded with it<\/summary><ul className="small">\{r\.cannotProve\.map/)
    expect(page).toMatch(/Read from its recorded files/)
    expect(page).toMatch(/so it proposed neither; the steps above show QED refusing both when they are proposed\./)
  })
})
