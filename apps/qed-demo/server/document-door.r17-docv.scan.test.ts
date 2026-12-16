/**
 * R17 DOCV (review m8): the ONLY way to turn a stored document's text into an object is server/document-versions.ts (readApprovalDocument,
 * readDocument and their try- forms), which checks integrity, purpose and version. This test uses the TypeScript compiler's own parser
 * and fails on any other use of a stored document's text (a `.document` member, or a variable named `document`, `doc` or `doc_json`
 * handed to JSON.parse or to the `parse` helper, to a regular expression or any other call), in server/, shared/, scripts/, chain/ and src/.
 *
 *   npx vitest run server/document-door.r17-docv.scan.test.ts --maxWorkers=2
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { parseAst } from 'rolldown/parseAst'
import { describe, expect, it } from 'vitest'

// The parser is oxc's (through rolldown, which vite already carries): this repository's TypeScript 7 has no JavaScript parser API.
type N = { type: string; start: number; end: number; [k: string]: unknown }
const isNode = (x: unknown): x is N => typeof x === 'object' && x !== null && typeof (x as N).type === 'string'

/** Members that hold a stored document's text. */
const MEMBERS = new Set(['document', 'doc_json', 'document_json'])
/** Bare variables that may hold a stored document's text: judged only where handed to a parser. */
const BARE = new Set(['document', 'doc', 'doc_json', 'document_json'])
/** Calls a stored document's text may be handed to: the door itself, hashing it, and writing it to the database. */
const FINE_CALLEES = new Set(['readApprovalDocument', 'tryReadApprovalDocument', 'readDocument', 'tryReadDocument', 'approvalReadProblem', 'approvalDocumentProblem', 'approvalDocumentFormat', 'documentFormat', 'documentVersionProblem', 'sha256hex', 'createApproval', 'unreadableApproval', 'sizeOfApproval', 'canonical', 'stringify', 'String', 'resignWithPasskey', 'actionMatchesDocument', 'instructionDocument', 'preparedIn'])
/** Names allowed only in the files listed (a suffix of the path): database writes of a document, and the two reporters that sit beside the door. */
const FINE_IN: Record<string, string[]> = { run: ['server/approvals.ts', 'server/testkit.ts', 'server/programs.ts'], docOf: ['scripts/adversarial-ask.ts'], versionWord: ['scripts/document-versions-check.ts'] }
/** Calls that hand their argument on unchanged: a parse around one of them is still a parse of the document. */
const PASS_THROUGH = new Set(['String', 'canonical', 'stringify'])
const PARSERS = new Set(['parse', 'JSON.parse'])
const WRAPPERS = new Set(['TSAsExpression', 'TSNonNullExpression', 'TSSatisfiesExpression', 'ParenthesizedExpression', 'ChainExpression', 'LogicalExpression', 'ConditionalExpression', 'AwaitExpression', 'TSTypeAssertion'])

export interface Violation { line: number; form: string; text: string }

const nameOf = (e: unknown): string => {
  if (!isNode(e)) return ''
  if (e.type === 'Identifier') return String(e.name)
  if (e.type === 'MemberExpression' && !e.computed && isNode(e.property)) return `${isNode(e.object) && e.object.type === 'Identifier' ? String(e.object.name) + '.' : ''}${String((e.property as N).name)}`
  if (e.type === 'ChainExpression') return nameOf(e.expression)
  return ''
}
const last = (n: string): string => n.split('.').pop() ?? ''

export function findViolations(source: string, file = 'x.ts'): Violation[] {
  const fine = (callee: string): boolean => FINE_CALLEES.has(callee) || (FINE_IN[callee]?.some((f) => file.endsWith(f)) ?? false)
  const ast = parseAst(source, { lang: file.endsWith('x') ? 'tsx' : 'ts' }, file) as unknown as N
  const out: Violation[] = []
  const lineOf = (pos: number): number => source.slice(0, pos).split('\n').length
  const add = (n: N, form: string): void => { out.push({ line: lineOf(n.start), form, text: source.slice(n.start, n.end).slice(0, 120).replace(/\s+/g, ' ') }) }
  const visit = (n: N, parents: N[]): void => {
    const here = [...parents, n]
    const member = n.type === 'MemberExpression' && isNode(n.property) && (n.computed ? n.property.type === 'Literal' && MEMBERS.has(String(n.property.value)) : MEMBERS.has(String((n.property as N).name)))
    const bare = n.type === 'Identifier' && BARE.has(String(n.name))
    if (member || bare) {
      // climb to the node that consumes the value
      let child: N = n, i = here.length - 2
      while (i >= 0 && WRAPPERS.has(here[i]!.type)) { child = here[i]!; i-- }
      const p = here[i]
      const isMemberProp = p && p.type === 'MemberExpression' && p.property === child && !p.computed && !member
      const isKey = p && p.type === 'Property' && p.key === child && !p.computed && p.value !== child
      const isDecl = p && ((p.type === 'VariableDeclarator' && p.id === child) || p.type === 'ImportSpecifier' || p.type === 'FunctionDeclaration' || p.type === 'TSPropertySignature')
      if (p && !isMemberProp && !isKey && !isDecl && !(bare && p.type === 'Property')) {
        if (p.type === 'CallExpression' || p.type === 'NewExpression') {
          if ((p.arguments as unknown[]).includes(child)) {
            const callee = nameOf(p.callee)
            if (member) {
              if (!fine(last(callee))) add(p, `a stored document handed to ${callee || 'a call'}`)
              else if (PASS_THROUGH.has(last(callee))) { // a parse wrapped around a pass-through call
                let q: N = p, j = here.indexOf(p) - 1
                while (j >= 0 && WRAPPERS.has(here[j]!.type)) { q = here[j]!; j-- }
                const outer = here[j]
                if (outer && outer.type === 'CallExpression' && (outer.arguments as unknown[]).includes(q) && (PARSERS.has(nameOf(outer.callee)) || PARSERS.has(last(nameOf(outer.callee))) && nameOf(outer.callee).startsWith('JSON'))) add(outer, `a parse around ${callee}(…) of a stored document`)
              }
            }
            else if (PARSERS.has(callee) || PARSERS.has(last(callee)) && callee.startsWith('JSON')) add(p, `a variable that may hold a stored document handed to ${callee}`)
          }
        } else if (member) {
          if (p.type === 'MemberExpression' && p.object === child && !(isNode(p.property) && ['text', 'sha256', 'length'].includes(String((p.property as N).name))) && !source.slice(n.start, n.end).includes('provenance')) add(p, "a member, method or key read on a stored document's text")
          else if (p.type === 'TemplateLiteral' && !source.slice(n.start, n.end).includes('provenance')) add(p, 'a stored document in a template')
          else if (p.type === 'VariableDeclarator' && p.init === child) add(p, 'a stored document aliased')
          else if (p.type === 'AssignmentExpression' && p.right === child) add(p, 'a stored document aliased')
          else if (p.type === 'SpreadElement') add(p, 'a stored document spread')
          else if (p.type === 'ArrayExpression') add(p, 'a stored document placed in an array')
        }
      }
    }
    if ((n.type === 'Literal' || n.type === 'TemplateElement') && /\bdocument\s+(?:as\s+)?(?!from\b)[a-z_]\w*\s*[,\s]|json_extract\([^)]*\bdocument\b|\bdocument\b[^;]*->>?/i.test(source.slice(n.start, n.end)) && /\bselect\b/i.test(source.slice(n.start, n.end))) add(n, 'a SQL select that aliases the document column or reads inside it')
    if (n.type === 'ObjectPattern') {
      const parent = here[here.length - 2]
      for (const prop of (n.properties as N[])) {
        const key = prop.key as N | undefined
        const keyName = key && key.type === 'Identifier' ? String(key.name) : key && key.type === 'Literal' ? String(key.value) : ''
        const valueName = isNode(prop.value) && prop.value.type === 'Identifier' ? String(prop.value.name) : ''
        if (MEMBERS.has(keyName) && (valueName !== keyName || (parent && parent.type === 'VariableDeclarator'))) add(prop, 'a stored document taken out by destructuring')
      }
    }
    for (const [k, v] of Object.entries(n)) {
      if (k === 'parent') continue
      if (Array.isArray(v)) for (const c of v) { if (isNode(c)) visit(c, here) }
      else if (isNode(v)) visit(v, here)
    }
  }
  visit(ast, [])
  return out.filter((v, i) => out.findIndex((w) => w.line === v.line && w.form === v.form && w.text === v.text) === i)
}

describe('self-test: one planted violation per form is caught, and the door itself is not', () => {
  const planted: [string, string][] = [
    ['JSON.parse of a.document', 'const d = JSON.parse(a.document)'],
    ['JSON.parse with a cast', 'const d = JSON.parse(a.document as string) as { v: number }'],
    ['the parse helper', 'const d = parse<Row>(v.document, {})'],
    ['a bare variable', 'const d = JSON.parse(document)'],
    ['a variable named doc', 'const d = JSON.parse(doc)'],
    ['a sql result', "const d = JSON.parse(db.get<{ document: string }>('SELECT document FROM approvals')?.document ?? '{}')"],
    ['a regular expression on the raw text', 'const m = /"v":\\s*2/.test(a.document)'],
    ['exec on the raw text', 'const m = re.exec(a.document)'],
    ['a method on the text', "const m = a.document.includes('\"v\":2')"],
    ['a computed key', 'const x = a.document[k]'],
    ['an alias', 'const text = a.document'],
    ['an assignment alias', 'let t; t = a.document'],
    ['a template', 'const s = `${a.document}`'],
    ['Reflect.get on the parsed document', "const v = Reflect.get(JSON.parse(a.document), 'v')"],
    ['a split member access', 'const d = JSON.parse(a\n  .document)'],
    ['a handed-on call', 'save(a.document)'],
    ['a SQL select that aliases the column', "db.get('SELECT document d FROM approvals WHERE id = ?', id)"],
    ['a SQL json_extract on the document', "db.get(`SELECT json_extract(a.document, '$.v') v FROM approvals a`)"],
    ['a new RegExp on the text', 'const re = new RegExp(a.document)'],
    ['bracket access', "const t = a['document']"],
    ['bracket access then parsed', "const d = JSON.parse(a['document'])"],
    ['a renamed destructure', 'const { document: t } = a\nconst d = JSON.parse(t)'],
    ['a destructure', 'const { document } = row'],
    ['a parse around String()', 'const d = JSON.parse(String(a.document))'],
    ['a parse around canonical()', 'const d = JSON.parse(canonical(a.document))'],
    ['a parse around stringify()', 'const d = JSON.parse(JSON.stringify(a.document))'],
    ['run outside its files', 'db.run(\'UPDATE approvals SET document = ?\', a.document)'],
    ['docOf outside its file', 'const d = docOf(\'action\', a.document)'],
    ['versionWord outside its file', 'const w = versionWord(a.document)'],
  ]
  for (const [form, code] of planted) it(`catches ${form}`, () => expect(findViolations(code).length, code).toBeGreaterThan(0))
  const fine = [
    'const r = readApprovalDocument(a)', 'const r = tryReadApprovalDocument(a)', "const r = readDocument('instruction', v.document)", 'if (sha256hex(a.document) !== a.doc_hash) x()',
    'const o = { document: a.document, hash: a.doc_hash }', "const doc = readDocument('action', t).doc", 'const x = { document }',
  ]
  it('the names allowed only in listed files are allowed there and nowhere else', () => {
    expect(findViolations("db.run('UPDATE approvals SET document = ?', a.document)", 'server/approvals.ts')).toEqual([])
    expect(findViolations("const d = docOf('action', a.document)", 'scripts/adversarial-ask.ts')).toEqual([])
    expect(findViolations('const w = versionWord(a.document)', 'scripts/document-versions-check.ts')).toEqual([])
    expect(findViolations("db.run('UPDATE approvals SET document = ?', a.document)", 'server/api.ts').length).toBeGreaterThan(0)
    expect(findViolations("const d = docOf('action', a.document)", 'server/api.ts').length).toBeGreaterThan(0)
  })
  for (const code of fine) it(`passes ${code}`, () => expect(findViolations(code), code).toEqual([]))
})

const SKIP = new Set(['node_modules', 'vendor', 'out', 'dist', 'data', 'evidence', 'cache', '.git'])
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (SKIP.has(e.name) ? [] : walk(join(dir, e.name))) : /\.(ts|tsx)$/.test(e.name) && !/\.(test|fixtures)\.tsx?$/.test(e.name) && e.name !== 'document-versions.ts' && !e.name.endsWith('.d.ts') ? [join(dir, e.name)] : []))

/** Sites in another lane's file, to be routed after that lane merges; each is matched by exact code. */
export const OTHER_LANE: { file: string; code: string; why: string }[] = [
  { file: 'server/api.ts', code: 'JSON.parse(a.document)', why: 'api.ts is another lane\'s file: goal release, whose reader (releaseSetAside) is behind the door' },
  { file: 'scripts/judge-journey.ts', code: 'JSON.parse(', why: 'the judge journey script reads the document text the API served over HTTP (not a stored row), to match words in it' },
  { file: 'scripts/adversarial-ask.ts', code: 'docText =', why: 'the adversarial harness reads the document text the API served, to match words in it' },
  { file: 'src/screens/Commerce.tsx', code: 'JSON.parse(', why: 'src/ belongs to another lane: the browser reads the text the API serves (which now carries `unreadable: true` and no document for a request this build cannot read)' },
  { file: 'src/screens/Home.tsx', code: 'JSON.parse(', why: 'src/ belongs to another lane (as above)' },
  { file: 'src/screens/Vault.tsx', code: 'JSON.parse(', why: 'src/ belongs to another lane (as above)' },
  { file: 'src/screens/Workspace.tsx', code: 'JSON.parse(', why: 'src/ belongs to another lane (as above)' },
  { file: 'src/ui/instrument.tsx', code: 'JSON.parse(', why: 'src/ belongs to another lane (as above)' },
]

describe('no stored document is parsed or read outside the one module', () => {
  const root = join(import.meta.dirname, '..')
  const files = ['server', 'shared', 'scripts', 'chain', 'src'].flatMap((d) => { try { return walk(join(root, d)) } catch { return [] } })
  it('scans server/, shared/, scripts/, chain/ and src/', () => expect(files.length).toBeGreaterThan(300))
  it('finds none', () => {
    const offenders: string[] = []
    for (const f of files) for (const v of findViolations(readFileSync(f, 'utf8'), f)) if (!OTHER_LANE.some((o) => f.endsWith(o.file) && v.text.includes(o.code))) offenders.push(`${relative(root, f)}:${v.line} (${v.form}) ${v.text}`)
    expect(offenders, offenders.join('\n')).toEqual([])
  })
  it('every allowance for another lane\'s file still matches (none is left behind)', () => {
    for (const o of OTHER_LANE) {
      const f = files.find((x) => x.endsWith(o.file))!
      expect(f && findViolations(readFileSync(f, 'utf8'), f).some((v) => v.text.includes(o.code)) || /docText =/.test(o.code) && readFileSync(f, 'utf8').includes(o.code), `${o.file}: ${o.why}`).toBe(true)
    }
  })
})
