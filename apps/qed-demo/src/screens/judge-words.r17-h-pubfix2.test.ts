/**
 * R17 H-PUBFIX2 (CLAIMS-H2 M4, the second judge walk): the judges' page says what each recorded run did, what it showed and
 * what became of each case the grading flagged, from the evidence. The recorded files stay exactly as recorded; the page's
 * own sentences, and plainWords() over the recorded ones, never lead with "marked failed", "the other N" or what a
 * recording cannot prove.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { plainWords } from './judge-view.ts'

const said = (f: string): string => readFileSync(join(import.meta.dirname, f), 'utf8').split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*\*)/.test(l)).join('\n').replace(/\{\/\*[\s\S]*?\*\/\}/g, '')

describe('the judges\' page: what was run, what it showed, what became of each flagged case (R17 H-PUBFIX2, M4)', () => {
  it('no line says a case was marked failed, counts "the other N", or heads a list with what a recording cannot prove', () => {
    for (const f of ['Judge.tsx', 'JudgeDemo.tsx', 'Evidence.tsx']) {
      const page = said(f)
      for (const p of [/marked \{e\.failed\} as failed/, /marked failed/, /the other \{r\.failed\}/, /cannot prove<\/summary>/, /'What it cannot prove'/, /title="What this case cannot prove"/, /The failures and their diagnosis/, /The re-run's failures/]) expect(page, `${f} ${p}`).not.toMatch(p)
    }
  })
  it('the recorded M1 diagnosis stays exact, and the page reads it as what happened', () => {
    const recorded = readFileSync(join(import.meta.dirname, '..', '..', 'evidence', 'public-snapshots', 'adversarial.json'), 'utf8')
    expect(recorded).toContain('K5 was therefore not exercised.')
    const s = plainWords('no instruction kind buys when a price looks good. K5 was therefore not exercised. The two other failing checks')
    expect(s).not.toMatch(/not exercised/)
    expect(s).toMatch(/The model declined on its own, so QED's stale-price refusal \(K5\) was not needed\./)
  })
})
