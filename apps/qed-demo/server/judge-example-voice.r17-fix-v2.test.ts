/**
 * R17 FIX-V2 (C-12, the lead's decision O-43): the judges' demonstration follows an invented rupee household. A household whose
 * home currency is not the rupee reads the same walk-through, with the same rupee figures, but it is never told that the example's
 * bank, wallet or money is its own ("Of the ₹1,08,000 now in your bank" was said to a Hong Kong dollar household), and it is told
 * once, at the top, that the page follows an example rupee household on paper.
 *
 * Held here, on the committed record (evidence/demo-rent-friday/demo.json):
 *   - the sentences a rupee household and a signed-out visitor read are unchanged (demo.json's own lines, byte for byte);
 *   - in the example voice no sentence, figure label or layer word says "you" or "your" outside quotation marks (a screen's own
 *     label, quoted, stays as the screen writes it), and every figure is the same;
 *   - the one sentence for the top of the page says what it must;
 *   - the two screens ask for the example voice from the household's features, and the follow link says "an example".
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEMO_EXAMPLE_NOTE, DEMO_FOLDER, DEMO_LAYERS, type DemoRecord, demoLabel, demoLayerWord, demoWords } from '../shared/judge.ts'

const ROOT = join(import.meta.dirname, '..')
const d = JSON.parse(readFileSync(join(ROOT, 'evidence', DEMO_FOLDER, 'demo.json'), 'utf8')) as DemoRecord

/** Every string of the words, with where it is. */
function strings(o: unknown, at = ''): [string, string][] {
  if (typeof o === 'string') return [[at, o]]
  if (Array.isArray(o)) return o.flatMap((v, i) => strings(v, `${at}[${i}]`))
  if (o && typeof o === 'object') return Object.entries(o).flatMap(([k, v]) => strings(v, at ? `${at}.${k}` : k))
  return []
}
/** The text with everything inside quotation marks taken out: a screen's own label, or the household's own question. */
const unquoted = (s: string): string => s.replace(/“[^”]*”/g, '').replace(/"[^"]*"/g, '')
const SECOND_PERSON = /\b(you|your|yours|yourself|I|me|my|mine)\b/i
const figures = (s: string): string[] => s.match(/₹[\d,]+(?:\.\d+)?|\d[\d,]*\.\d+ tINR|\d+ of \d+/g) ?? []

describe('the demonstration in the example voice (C-12)', () => {
  it('a rupee household and a signed-out visitor read what they read before: the record\'s own lines', () => {
    const own = demoWords(d)
    expect(demoWords(d, 'own')).toEqual(own)
    expect(d.steps.map((s) => s.line)).toEqual(d.steps.map((s) => own.lines[s.key]))
    expect(d.chain.steps.map((s) => s.line)).toEqual(d.chain.steps.map((s) => own.chain[s.key]))
    expect(own.consequence).toContain('now in your bank')
    expect(own.headline.find((f) => f.id === 'minimum')!.label).toBe('Your protected minimum')
    expect(demoLayerWord('owner', 'own')).toBe(DEMO_LAYERS.owner.word)
    expect(demoLabel('Above your floor', 'own')).toBe('Above your floor')
  })

  it('in the example voice nothing outside quotation marks says "you", "your" or "I"', () => {
    const w = demoWords(d, 'example')
    const said = strings(w).filter(([, s]) => SECOND_PERSON.test(unquoted(s)))
    expect(said).toEqual([])
    expect(w.consequence).toContain('now in the household\'s bank')
    expect(w.consequence).not.toMatch(/your bank/)
    for (const f of d.figures) expect(SECOND_PERSON.test(demoLabel(f.label, 'example')), f.label).toBe(false)
    for (const layer of Object.keys(DEMO_LAYERS) as (keyof typeof DEMO_LAYERS)[]) expect(SECOND_PERSON.test(demoLayerWord(layer, 'example')), layer).toBe(false)
  })

  it('the example voice changes whose it is and nothing else: every figure of every sentence is the same', () => {
    const own = strings(demoWords(d)), ex = strings(demoWords(d, 'example'))
    expect(ex.map(([at]) => at)).toEqual(own.map(([at]) => at))
    for (let i = 0; i < own.length; i++) expect(figures(ex[i]![1]), own[i]![0]).toEqual(figures(own[i]![1]))
  })

  it('the sentence for the top of the page says it is the recorded rupee household, on paper, and not the reader\'s', () => {
    // R17 I-WORDS (DELTA-I N-I-05): the recorded demonstration household, never "an example" beside the example that is open
    expect(DEMO_EXAMPLE_NOTE).toMatch(/recorded demonstration household, in rupees/)
    expect(DEMO_EXAMPLE_NOTE).toMatch(/on paper/)
    expect(DEMO_EXAMPLE_NOTE).toMatch(/not yours/)
  })

  it('the screens take the voice from the household\'s features', () => {
    const judge = readFileSync(join(ROOT, 'src/screens/Judge.tsx'), 'utf8')
    const demo = readFileSync(join(ROOT, 'src/screens/JudgeDemo.tsx'), 'utf8')
    const evidence = readFileSync(join(ROOT, 'src/screens/Evidence.tsx'), 'utf8')
    expect(judge).toMatch(/useFeatures\(\)/)
    expect(judge).toMatch(/<DemoSection voice="example"/)
    expect(judge.match(/DEMO_EXAMPLE_NOTE/g)?.length, 'imported once and said once').toBe(2)
    // every sentence of a step and of the chain is worked out in the page's voice, never read as recorded (the record's lines say "you")
    expect(demo).not.toMatch(/\{s\.line\}/)
    expect(demo).toMatch(/demoWords\(d, voice\)/)
    expect(evidence).toMatch(/Follow an example decision, end to end/)
  })
})
