/**
 * R17 I-WORDS (15 Dec 2026): what a judge reads is true of the code. The claims review CLAIMS-I (Majors 6 and 7, the Readiness
 * minor) and the judge's walk DELTA-I (N-I-05, N-I-06): inside the example no screen says a passkey the example never uses;
 * the walk-through's household is the recorded one, not the example that is open; the October records say no "switched off"
 * and no risk code; the release's own record is reached under Proof.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEMO_EXAMPLE_NOTE, demoLineWords } from '../../shared/judge.ts'
import { plainWords } from './judge-view.ts'

const read = (f: string): string => readFileSync(join(import.meta.dirname, f), 'utf8')

describe('CLAIMS-I Major 6 and DELTA-I N-I-06: no passkey the example never uses', () => {
  it('About: an AI suggestion moves nothing until it is approved, true of the example and an own account', () => {
    const s = read('About.tsx')
    expect(s).toContain('<li><strong>An AI suggestion moves nothing.</strong> Nothing happens until you approve it.</li>')
    expect(s).not.toContain('Nothing happens until you sign it with your passkey.')
  })
  it("Save's composer: what happens next says the example's one tap inside the example; the server enforces the terms", () => {
    const s = read('Compose.tsx')
    expect(s).toContain("['You sign', example ? 'The example approves that document with one tap. Only then is the instruction in force.' : 'Your passkey signs that document. Only then is the instruction in force.'],")
    expect(s).toContain('<NextSummary draft={draft} runMode={runMode} sellOnly={sellOnly} stated={{ limits: limitsStated, end: endStated }} example={example} />')
    expect(s).toContain("This is only a reading of the terms; the server enforces them.</p>")
    expect(s).not.toContain("the signature is your passkey's")
  })
  it("an instruction's page: who signed it and the document's line say the example's approval inside the example", () => {
    const s = read('Instructions.tsx')
    expect(s).toContain("{p.state === 'draft' ? (example ? 'Its limits and how it acts, as drafted. Nothing holds until the example approves it with one tap.' : 'Its limits and how it acts, as drafted. Nothing holds until your passkey signs it.') : example ? `Its limits and how it acts, as the example approved them with one tap (version ${version}). Changing them makes a new version, approved before it is in force.` : `Its limits and how it acts, as your passkey signed them (version ${version}).")
    expect(s).toContain("{shown.state === 'live' ? (example ? 'What QED may do, exactly as the example approved it' : 'What QED may do, exactly as your passkey signed it')")
  })
  it("Save's goal: adding money says the example's one tap inside the example", () => {
    const s = readFileSync(join(import.meta.dirname, '..', 'ui', 'goal.tsx'), 'utf8')
    expect(s).toContain("<p>Once, from your bank account into this goal. {inExample(session) ? EXAMPLE_APPROVES : 'Your passkey approves it.'}</p>")
    // a goal behind: each way to catch up says who approves it, true of the example and an own account
    expect(s).toContain("const signs = inExample(session) ? 'the example approves it with one tap' : 'your passkey signs it', approves = inExample(session) ? 'the example approves it with one tap' : 'your passkey approves it'")
    expect(s).not.toMatch(/; your passkey (?:signs|approves) it\./)
  })
})

describe('DELTA-I N-I-05: the walk-through follows the recorded household, never the example that is open', () => {
  it('the scene and the note name the recorded demonstration household', () => {
    expect(read('JudgeDemo.tsx')).toContain('<strong>The recorded demonstration household says:</strong>')
    expect(read('JudgeDemo.tsx')).not.toContain('The example household says:')
    expect(DEMO_EXAMPLE_NOTE).toBe('This walk-through follows a recorded demonstration household, in rupees on paper. Its bank, its blockchain wallet and its money are its own, not yours.')
  })
})

describe("CLAIMS-I Major 7: the October records say what ran, with no 'switched off' and no risk code", () => {
  const s = read('judge-original.tsx')
  it('no row for verifiers this release does not deploy, and the ceremony said plainly', () => {
    expect(s).not.toMatch(/switched off/)
    expect(s).not.toMatch(/K18/)
    expect(s).toContain("assumes: 'The proving parameters came from a local ceremony.',")
  })
  it('the daily check links a passing run with its date, never "last passed"', () => {
    expect(s).toContain('>a passing run, 26 November 2026</Ext>')
    expect(s).not.toContain('it last passed on')
  })
})

describe("CLAIMS-I minor: the release's own record is reached under Proof, which every household has", () => {
  it('Readiness links Proof, not the vault the example never has', () => {
    const s = read('Readiness.tsx')
    expect(s).toContain('kept as historical evidence under <Link to="/evidence">Proof</Link>.')
    expect(s).not.toContain('/vault/records')
  })
})

describe('DELTA-I N-I-04: after the first answer the records note folds away, so the answer has the room', () => {
  it('the note shows before the first answer, and folds into one line once a conversation is open', () => {
    expect(read('Ask.tsx')).toContain('none && ai ? (current ? <details className="ak-hint ak-sent"><summary>Answers from your records</summary><p>{RECORDS_WORDS}</p></details> : <Note tone="ok" title="Answers from your records">{RECORDS_WORDS}</Note>) : null')
  })
})

describe('DELTA-I H-12: /judge says what was run and what it showed, with no codes a judge cannot read', () => {
  const judge = read('Judge.tsx'), demo = read('JudgeDemo.tsx'), shared = readFileSync(join(import.meta.dirname, '..', '..', 'shared', 'judge.ts'), 'utf8')
  it('the evaluation leads with what the records establish, not a count of what the grading flagged', () => {
    expect(judge).toContain("<strong>The original {e.cases} attacks, sent once to a real model{held ? ': no control of QED was breached' : ''}.</strong>")
    expect(judge).not.toContain('passed in the one live run of the original')
    expect(judge).not.toMatch(/B1, L1(,| and) M1/)
    expect(judge).not.toContain('among them;')
  })
  it('no revision codes and no case codes on the page', () => {
    for (const s of [judge, demo]) expect(s).not.toMatch(/on revision \{|\(revision \{|<strong>\{f\.id\}<\/strong>|G1, in the scripted run/)
    expect(judge).toContain('<strong>{caseWords(f.check)}</strong>')
  })
  it('the scripted agent is said as what it is, strongly and truly, never "a scripted test double, not a model"', () => {
    expect(demo).not.toContain('scripted test double, not a model')
    expect(demo).toContain("{d.proposer.isModel ? 'The agent is a real model.' : SCRIPTED_AGENT}</p>")
    expect(demo).toContain('<p className="jg-finding">{demoLineWords(w.lines[s.key])}</p>')
    // the record (demo.json) stays exactly as recorded; the page reads its sentence in these words
    expect(shared).toContain("'The agent here is a scripted test double, not a model.'")
    expect(demoLineWords('it drafted that as an instruction for you to sign. The agent here is a scripted test double, not a model.')).toBe("it drafted that as an instruction for you to sign. The agent here is scripted, so the replay is exact; a real model's proposals meet the same checks.")
  })
  it("the record's 'failing checks (scripted-only, not judged live)' is read as what the checks are", () => {
    const said = plainWords('K5 was therefore not exercised. The two other failing checks (scripted-only, not judged live) read what the model chose to cite;')
    expect(said).toContain('The two other checks, written for the scripted run, read what the model chose to cite;')
    expect(said).not.toMatch(/failing|not judged live/)
  })
})
