/**
 * R17 DOCV (ADR-5 amendment A1): only server/document-versions.ts may compare or switch on a signed document's version marker (`v`).
 * Every other file asks that module for the format. This scan fails when any other file in server/ reads a `.v` member (compares it,
 * switches on it, uses it in a ternary, aliases it, destructures it, defaults it, reads it by key), so a new reader cannot test
 * `doc.v === 2` again and read every other value as format 1.
 *
 *   npx vitest run server/document-versions.r17-docv.scan.test.ts --maxWorkers=2
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const MEMBER = String.raw`[\w$\])]\??\.v(?![\w$])`
export const DETECTORS: Record<string, RegExp> = {
  compare: new RegExp(String.raw`${MEMBER}\s*(?:===|!==|==|!=)(?!=)|(?:===|!==|==|!=)\s*[\w$.\]\)?]*\.v(?![\w$])`, 'g'),
  switch: new RegExp(String.raw`switch\s*\([^)]*\.v(?![\w$])`, 'g'),
  ternary: new RegExp(String.raw`${MEMBER}\s*\?(?![.?])`, 'g'),
  default: new RegExp(String.raw`${MEMBER}\s*(?:\?\?|\|\|)`, 'g'),
  alias: new RegExp(String.raw`(?:const|let|var)\s+[\w$]+\s*(?::[^=;]+)?=\s*[\w$.\])(?]*\.v(?![\w$])`, 'g'),
  destructure: new RegExp(String.raw`\{[^{}]*(?<![\w$.])v(?![\w$])[^{}]*\}\s*\)?\s*(?:=>|=(?!=))`, 'g'),
  bracket: new RegExp(String.raw`\[\s*['"]v['"]\s*\]`, 'g'),
  keycheck: new RegExp(String.raw`['"]v['"]\s+in\s|hasOwn\([^)]*['"]v['"]`, 'g'),
  read: new RegExp(String.raw`${MEMBER}`, 'g'),
}

/** The source with comments blanked (line numbers kept), so a sentence about `doc.v` is not a use of it. */
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (m, p1: string) => p1 + ' '.repeat(m.length - p1.length))

export interface Hit { detector: string; line: number; text: string }
/** Every place `source` tests, switches on, aliases, destructures or otherwise reads a `.v` member, with the first detector that names it. */
export function findVersionTests(source: string): Hit[] {
  const code = stripComments(source), lines = source.split('\n'), found = new Map<number, Hit>()
  for (const [name, re] of Object.entries(DETECTORS)) {
    for (const m of code.matchAll(new RegExp(re.source, 'g'))) {
      const line = code.slice(0, m.index).split('\n').length
      if (!found.has(line)) found.set(line, { detector: name, line, text: (lines[line - 1] ?? '').trim() })
    }
  }
  return [...found.values()].sort((a, b) => a.line - b.line)
}
/** The detectors that name a line (all of them, not only the first). */
export const detectorsFor = (source: string): string[] => Object.entries(DETECTORS).filter(([, re]) => new RegExp(re.source).test(stripComments(source))).map(([n]) => n)

describe('the scan\'s own self-test: one failing sample per way of writing a version test', () => {
  const samples: [string, string][] = [
    ['compare', 'if (doc.v === 2) return x'],
    ['compare', 'if (doc.v !== 2) return x'],
    ['compare', 'if (doc.v == 2) return x'],
    ['compare', 'if (doc.v != 2) return x'],
    ['compare', 'if (2 === doc.v) return x'],
    ['compare', 'if (doc?.v === 2) return x'],
    ['compare', 'const stated = (JSON.parse(t) as { v?: number }).v === 2 ? a : b'],
    ['switch', 'switch (doc.v) {\n  case 1: break\n}'],
    ['ternary', "const f = doc.v ? 'new' : 'old'"],
    ['default', 'const format = doc.v ?? 1'],
    ['default', 'const format = doc.v || 1'],
    ['alias', 'const version = doc.v'],
    ['alias', 'let ver: number | undefined = parsed.v;'],
    ['destructure', 'const { v } = doc'],
    ['destructure', 'const { kind, v: version, ...rest } = JSON.parse(text)'],
    ['destructure', 'const {\n  kind,\n  v,\n} = doc'],
    ['destructure', 'rows.map(({ v }) => v)'],
    ['bracket', "const x = doc['v']"],
    ['keycheck', "if ('v' in doc) return 1"],
    ['keycheck', "if (Object.hasOwn(doc, 'v')) return 1"],
    ['read', 'check(doc.v)'],
    ['read', 'const label = `format ${doc.v}`'],
  ]
  for (const [det, code] of samples) {
    it(`flags (${det}): ${code.replace(/\n/g, ' ')}`, () => {
      expect(detectorsFor(code)).toContain(det)
      expect(findVersionTests(code).length).toBeGreaterThan(0)
    })
  }
  const clean: string[] = [
    "const format = documentFormat('action', a.document)",
    'const stated = format === 2 ? doc.currency : "INR"',
    "canonical({ v: 2, kind: 'fx-conversion', what })",
    '// doc.v === 2 is what this scan forbids',
    '/* if (doc.v === 2) */ const x = 1',
    "const document = JSON.stringify({ v: 1, economicId: 'x' })",
    'const version = run.version, v2 = other',
    'for (const [k, v] of Object.entries(o)) if (v !== 0) bad(k)',
  ]
  for (const code of clean) it(`passes: ${code}`, () => expect(findVersionTests(code)).toEqual([]))
})

// ---------------------------------------------------------------------------------------------------- the scan itself

/** `.v` reads in server/ that are not a document's version marker. Each is matched by file and exact code, so an edit asks again. */
const NOT_A_DOCUMENT: { file: string; code: RegExp; why: string }[] = [
  { file: 'views.ts', code: /SELECT MAX\(version\) v FROM program_versions/, why: 'a SQL alias for a row\'s highest version number' },
  { file: 'institutional.ts', code: /SELECT MAX\(version\) v FROM model_portfolios/, why: 'a SQL alias for a row\'s highest version number' },
  { file: 'commerce.ts', code: /SELECT MAX\(version\) v FROM commerce_mandates/, why: 'a SQL alias for a row\'s highest version number' },
  { file: 'benchmark.ts', code: /\{ d: r\.value_date, v: Number\(r\.value\) \}/, why: 'a price point {d, v}: a value, not a document' },
  { file: 'vault-watch.ts', code: /v: parse<VaultRecord \| null>/, why: 'a vault record held beside its workspace {ws, v}' },
  { file: 'rail.ts', code: /v: parse<VaultRecord \| null>/, why: 'a vault record held beside its workspace {ws, v}' },
]

const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(join(dir, e.name)) : e.name.endsWith('.ts') && !/\.test\.ts$/.test(e.name) && !/\.fixtures\.ts$/.test(e.name) && e.name !== 'document-versions.ts' ? [join(dir, e.name)] : []))

describe('no file but server/document-versions.ts reads a document\'s version marker', () => {
  const files = sources(join(import.meta.dirname))
  const allowed = (file: string, text: string): boolean => NOT_A_DOCUMENT.some((a) => file.endsWith(`/${a.file}`) && a.code.test(text))
  it('scans the server\'s sources', () => expect(files.length).toBeGreaterThan(100))
  it('finds no `.v` read outside the one module, except the listed ones that are not documents', () => {
    const offenders: string[] = []
    for (const f of files) for (const h of findVersionTests(readFileSync(f, 'utf8'))) if (!allowed(f, h.text)) offenders.push(`${f.split('/server/')[1]}:${h.line} (${h.detector}) ${h.text.slice(0, 140)}`)
    expect(offenders, `route these through documentFormat / documentVersionProblem (server/document-versions.ts):\n${offenders.join('\n')}`).toEqual([])
  })
  it('every allowance still matches a line (none is left behind)', () => {
    for (const a of NOT_A_DOCUMENT) {
      const hit = files.filter((f) => f.endsWith(`/${a.file}`)).some((f) => findVersionTests(readFileSync(f, 'utf8')).some((h) => a.code.test(h.text)))
      expect(hit, `${a.file}: ${a.why}`).toBe(true)
    }
  })
})
