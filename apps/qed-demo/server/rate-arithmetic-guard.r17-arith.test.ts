/**
 * R17, exact arithmetic (ADR-5 decision 1, amendment A10): THE STRUCTURAL GUARD.
 *
 * Rule 1 (ratio parts). Outside the conversion module (shared/instrument.ts) and the rate module (server/fx-rates.ts), no production
 * file reads the numerator or the denominator of an exact ratio, in any way the compiler lets it: `x.n`, `x['d']`, a key held in a
 * const or a parenthesis (the key's TYPE is read, not its spelling), `const { n, d } = x`, `{ ...x }`; none builds one from `{ n, d }`;
 * none reads a look-alike (a type with both `n` and `d`, a generic whose constraint has them, the text form `RatioJson`); none casts a
 * ratio to anything else (`as any`, `as unknown as {...}`); none hands one to `Object.*`, `Reflect.*`, `JSON.*` or `structuredClone`;
 * none turns the text of a ratio back into a float (`Number(rateText(r))`).
 * Rule 2 (the helpers). A function the two allowed modules export that takes a ratio or a rate and returns a bare number, bigint or
 * string hands out a part of it; it is a violation unless it is on EXTRACTORS, the named list below (each a display or a comparison).
 * Rule 3 (the home currency). foreign-worst.ts `countedValue` has NO default for `home`: the compiler refuses a call that omits it,
 * passes undefined, aliases it or uses `.call`; the self-test shows each of those as a compiler diagnostic.
 *
 * WHY NOT A TEXT SEARCH. A search for `mid.n` misses `const m = rate.mid; … m.n * amount`. This test asks the TypeScript compiler
 * itself (`typescript/unstable/sync`, the installed package's own programmatic interface; TypeScript 7 has no other): it parses and
 * type-checks the project of tsconfig.json and asks the checker for the TYPE of every expression. A local name, a parameter, an
 * optional chain, a non-null assertion, a const key or a generic changes the text and not the type.
 * WHY NOT THE TYPE ALONE. `tsc` checks tests and production as one project, and tests recompute expected values from a ratio's
 * parts ON PURPOSE (a test must not take its answer from the function it checks). A test can scope by file; a type cannot. Tests
 * (`*.test.ts`, e2e/, browser/) are outside the rule, and the scan COUNTS what it skips there so the scope is seen to work.
 * shared/chain-assets.ts keeps its own private ratio (the chain package cannot import instrument.ts).
 *
 * WHAT IT STILL CANNOT SEE (stated; the lead records it in ADR-5): a ratio copied into a value the checker types `any` BEFORE it is
 * read (for example `JSON.parse(text)` of a stored rate, or an `any`-typed parameter); a part reached through a hand-written type
 * that does not have both `n` and `d` (say `{ num: bigint }` filled by position from `Object.values`, which is itself flagged, but
 * not from a tuple or an array the ratio was pushed into by an allowed helper); a float rate made from the text of a ratio through an
 * intermediate string that is not a direct argument or a `const` of the extractor's result (`Number(\`${rateText(r)}\`)`); a ratio
 * parsed from text and multiplied without the conversion module (`parseRatio` is allowed to exist); any file outside the
 * tsconfig project; and the tests, which are free to do ratio arithmetic. It stops accidents and the quick workaround; it does
 * not stop a person set on getting round it.
 *
 * The self-test plants each violation through the compiler's virtual file system (nothing is written to disk) and shows it caught:
 * the lane's five originals and the quantitative review's fourteen walk-arounds.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { type CallExpression, type ElementAccessExpression, type Node, type PropertyAccessExpression, SyntaxKind } from 'typescript/unstable/ast'
import { API, SignatureKind, type Symbol as TsSymbol, SymbolFlags, type Type, TypeFlags } from 'typescript/unstable/sync'

const APP = join(import.meta.dirname, '..')
const TSCONFIG = join(APP, 'tsconfig.json')
/** The two modules that may do arithmetic on a ratio's parts: the one conversion, and the rates themselves. */
const ALLOWED = ['shared/instrument.ts', 'server/fx-rates.ts']
/** The helpers of those modules that take a ratio or a rate and return a bare figure or text, each reviewed: a display, or a comparison. */
const EXTRACTORS = ['showRatio', 'cmpRatio', 'roundRatio', 'ratioDecimal', 'rateText', 'directionText']
/** Of those, the ones that return the text of a ratio: turning that text back into a number makes a float rate. */
const TEXT_EXTRACTORS = ['showRatio', 'ratioDecimal', 'rateText', 'directionText']
/**
 * Files with a ratio of their OWN, outside the application's money (the chain package and the coverage kernel cannot import
 * shared/instrument.ts): the guard holds the application's ratio, not theirs. Each does exact arithmetic of its own, tested there.
 */
const OWN_RATIO = ['chain/', 'shared/chain-assets.ts', 'shared/kernel/']
const isTestFile = (rel: string): boolean => /\.test\.tsx?$/.test(rel) || rel.startsWith('e2e/') || rel.startsWith('browser/')

type Rule = 'ratio-part-read' | 'ratio-built-by-hand' | 'ratio-cast' | 'ratio-to-reflection' | 'ratio-text-to-float' | 'ratio-part-helper'
interface Hit { file: string; line: number; text: string; rule: Rule }
interface Scan { hits: Hit[]; files: number; skippedInTests: number; skippedInAllowed: number; skippedInOwn: number; diagnostics: { file: string; line: number }[] }

const nameOf = (n: Node | undefined): string | null => (n && (n.kind === SyntaxKind.Identifier || n.kind === SyntaxKind.StringLiteral || n.kind === SyntaxKind.NoSubstitutionTemplateLiteral) ? (n as unknown as { text: string }).text : null)
const isPart = (s: unknown): boolean => s === 'n' || s === 'd'
const unparen = (n: Node): Node => { let x = n; while (x.kind === SyntaxKind.ParenthesizedExpression) x = (x as unknown as { expression: Node }).expression; return x }
type Any = any // the compiler's node types are a union too wide to narrow by hand here

/** Parse and type-check the project (with `overlay` files replacing those on disk, by path relative to the app) and apply the rules. */
function scan(overlay: Record<string, string> = {}): Scan {
  const planted = new Map(Object.entries(overlay).map(([rel, text]) => [join(APP, rel).toLowerCase(), text]))
  const api = new API({ cwd: APP, ...(planted.size ? { fs: { readFile: (name: string) => planted.get(name.toLowerCase()) } } : {}) })
  try {
    const project = api.updateSnapshot({ openProject: TSCONFIG }).getProject(TSCONFIG)
    if (!project) throw new Error('the compiler did not open tsconfig.json')
    const { program, checker } = project
    const conversion = program.getSourceFile(join(APP, ALLOWED[0]!))
    const exportsOf = conversion ? checker.getExportsOfModule(checker.getSymbolAtLocation(conversion)!) : []
    const declared = (name: string): Type => { const sym = exportsOf.find((e) => e.name === name); if (!sym) throw new Error(`shared/instrument.ts no longer exports ${name}: the guard has nothing to guard`); return checker.getDeclaredTypeOfSymbol(sym) }
    const ratioTypes = [declared('Ratio'), declared('RatioJson')]
    /**
     * A ratio, its text form, or anything the compiler takes for one: a type assignable to either (so a look-alike with both parts,
     * and a generic whose constraint has both). The compiler's own assignability is asked, never the members of a union (the
     * programmatic interface panics when it lists a union that holds a tuple).
     */
    const isRatio = (t: Type | undefined): boolean => {
      if (!t || t.flags & (TypeFlags.Any | TypeFlags.Never | TypeFlags.Unknown)) return false
      const u = checker.getNonNullableType(t) ?? t
      if (u.flags & (TypeFlags.Any | TypeFlags.Never | TypeFlags.Unknown)) return false
      return ratioTypes.some((r) => checker.isTypeAssignableTo(u, r))
    }
    const isRate = (t: Type | undefined): boolean => !!t && !!(t.flags & TypeFlags.Object) && !!checker.getPropertyOfType(t, 'mid') && isRatio(checker.getTypeOfSymbol(checker.getPropertyOfType(t, 'mid')!))
    const scalar = (t: Type | undefined): boolean => !!t && ((t.isUnionType() ? (t.getTypes() ?? []).every(scalar) : !!(t.flags & (TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BigIntLike))))
    const keyIsPart = (t: Type | undefined): boolean => !!t && (t.isUnionType() ? (t.getTypes() ?? []).some(keyIsPart) : !!(t.flags & TypeFlags.StringLiteral) && isPart((t as unknown as { value: unknown }).value))

    const out: Scan = { hits: [], files: 0, skippedInTests: 0, skippedInAllowed: 0, skippedInOwn: 0, diagnostics: [] }
    const calleeSymbol = (c: CallExpression): TsSymbol | undefined => {
      const callee = c.expression.kind === SyntaxKind.PropertyAccessExpression ? (c.expression as PropertyAccessExpression).name : c.expression
      let symbol = checker.getSymbolAtLocation(callee)
      if (symbol && symbol.flags & SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol)
      return symbol
    }
    const inAllowed = (symbol: TsSymbol | undefined, names: string[]): boolean => !!symbol && names.includes(symbol.name) && symbol.declarations.some((d) => ALLOWED.some((a) => d.path.toLowerCase() === join(APP, a).toLowerCase()))
    /** The text of a ratio: a direct call of a text extractor, or a name some const of this file is initialised with such a call (by name: a stated heuristic). */
    let inits = new Map<string, Node[]>()
    const isRatioText = (e: Node, depth = 0): boolean => {
      const x = unparen(e)
      if (x.kind === SyntaxKind.CallExpression) return inAllowed(calleeSymbol(x as CallExpression), TEXT_EXTRACTORS)
      if (x.kind === SyntaxKind.Identifier && depth === 0) return (inits.get(nameOf(x) ?? '') ?? []).some((i) => isRatioText(i, 1))
      return false
    }

    for (const name of program.getSourceFileNames()) {
      if (!name.toLowerCase().startsWith(`${APP.toLowerCase()}/`) || name.includes('/node_modules/') || name.endsWith('.d.ts')) continue
      const rel = name.slice(APP.length + 1)
      const sf = program.getSourceFile(name)
      if (!sf) continue
      out.files++
      // candidates by SHAPE (cheap, local); the checker then says which are a ratio by TYPE
      const reads: { node: Node; of: Node; key?: Node }[] = [], literals: Any[] = [], casts: Any[] = [], reflect: { node: Node; args: Node[] }[] = [], floatCalls: { node: Node; arg: Node }[] = []
      inits = new Map()
      const visit = (node: Node): void => {
        const k = node.kind
        if (k === SyntaxKind.PropertyAccessExpression) { const p = node as PropertyAccessExpression; if (isPart(nameOf(p.name))) reads.push({ node, of: p.expression }) }
        else if (k === SyntaxKind.ElementAccessExpression) { const e = node as ElementAccessExpression; reads.push({ node, of: e.expression, key: e.argumentExpression }) }
        else if (k === SyntaxKind.ObjectBindingPattern) { const b = node as Any; if (b.elements.some((el: Any) => !!el.dotDotDotToken || isPart(nameOf(el.propertyName ?? el.name)))) reads.push({ node, of: node }) }
        else if (k === SyntaxKind.SpreadAssignment) reads.push({ node, of: (node as Any).expression })
        else if (k === SyntaxKind.ObjectLiteralExpression) { const names = (node as Any).properties.map((p: Any) => nameOf(p.name)); if (names.includes('n') && names.includes('d')) literals.push(node) }
        else if (k === SyntaxKind.AsExpression || k === SyntaxKind.TypeAssertionExpression) casts.push(node)
        else if (k === SyntaxKind.CallExpression) {
          const c = node as CallExpression, f = unparen(c.expression)
          const host = f.kind === SyntaxKind.PropertyAccessExpression ? nameOf(((f as PropertyAccessExpression).expression)) : null
          if ((host === 'Object' || host === 'Reflect' || host === 'JSON') || (f.kind === SyntaxKind.Identifier && nameOf(f) === 'structuredClone')) reflect.push({ node, args: [...c.arguments] })
          if (f.kind === SyntaxKind.Identifier && ['Number', 'parseFloat', 'parseInt', 'BigInt'].includes(nameOf(f) ?? '') && c.arguments.length > 0) floatCalls.push({ node, arg: c.arguments[0]! })
        }
        else if (k === SyntaxKind.VariableDeclaration) { const v = node as Any; const nm = nameOf(v.name); if (nm && v.initializer) inits.set(nm, [...(inits.get(nm) ?? []), v.initializer])        }
        node.forEachChild(visit)
      }
      visit(sf)
      const floats = floatCalls.filter((f) => isRatioText(f.arg)).map((f) => f.node)
      const where = (node: Node, rule: Rule): Hit => ({ file: rel, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text: node.getText(sf).replace(/\s+/g, ' ').slice(0, 80), rule })
      const found: Hit[] = []
      if (reads.length) {
        const types = checker.getTypeAtLocation(reads.map((r) => r.of))
        const keys = reads.filter((r) => r.key).map((r) => r.key!)
        const keyTypes = keys.length ? checker.getTypeAtLocation(keys) : []
        let ki = 0
        reads.forEach((r, i) => { const keyOk = r.key ? keyIsPart(keyTypes[ki++]) : true; if (keyOk && isRatio(types[i])) found.push(where(r.node, 'ratio-part-read')) })
      }
      for (const o of literals) if (isRatio(checker.getContextualType(o))) found.push(where(o, 'ratio-built-by-hand'))
      for (const c of casts) {
        const from = checker.getTypeAtLocation(c.expression), to = c.type ? checker.getTypeFromTypeNode(c.type) : undefined
        if (isRatio(from) && !(to && to.id === from!.id)) found.push(where(c, 'ratio-cast'))
      }
      for (const r of reflect) { const t = r.args.length ? checker.getTypeAtLocation(r.args) : []; if (t.some(isRatio)) found.push(where(r.node, 'ratio-to-reflection')) }
      for (const f of floats) found.push(where(f, 'ratio-text-to-float'))
      // rule 2: a helper of an allowed module that gives a part back
      if (ALLOWED.includes(rel)) {
        const modSym = checker.getSymbolAtLocation(sf)
        for (const e of modSym ? checker.getExportsOfModule(modSym) : []) {
          const t = checker.getTypeOfSymbol(e)
          for (const sig of t ? checker.getSignaturesOfType(t, SignatureKind.Call) : []) {
            const takes = sig.parameters.some((_p, pi) => { const pt = checker.getParameterType(sig, pi); return isRatio(pt) || isRate(pt) })
            if (takes && scalar(checker.getReturnTypeOfSignature(sig)) && !EXTRACTORS.includes(e.name)) out.hits.push({ file: rel, line: 0, text: e.name, rule: 'ratio-part-helper' })
          }
        }
      }
      if (OWN_RATIO.some((o) => rel.startsWith(o))) { out.skippedInOwn += found.length; continue }
      if (isTestFile(rel)) out.skippedInTests += found.length
      else if (ALLOWED.includes(rel)) out.skippedInAllowed += found.filter((h) => h.rule === 'ratio-part-read' || h.rule === 'ratio-built-by-hand').length
      else out.hits.push(...found)
      if (!isTestFile(rel) && planted.has(name.toLowerCase())) for (const d of program.getSemanticDiagnostics(name)) out.diagnostics.push({ file: rel, line: sf.getLineAndCharacterOfPosition(d.pos).line + 1 })
    }
    return out
  } finally { api.close() }
}

const show = (hits: Hit[]): string[] => hits.map((h) => `${h.file}:${h.line} ${h.rule}: ${h.text}`)
/** A scan parses and checks the whole project (about a second and a half on a quiet machine): a few are made, each once. */
const SCAN_TIMEOUT = 180_000
let realScan: Scan | undefined
/** The project as it is on disk, scanned once for both blocks below. */
const realOnce = (): Scan => (realScan ??= scan())

describe('the structural guard: a rate\'s numerator and denominator stay inside the conversion and rate modules', () => {
  let real: Scan
  beforeAll(() => { real = realOnce() }, SCAN_TIMEOUT)

  it('no production file reads, builds, casts, reflects or floats a ratio, and no allowed module hands out a part by an unlisted helper', () => {
    expect(show(real.hits)).toEqual([])
  })

  it('it looked: the whole project was parsed, the two modules do hold the arithmetic, and the tests it leaves alone do read ratios by hand', () => {
    expect(real.files).toBeGreaterThan(500)
    expect(real.skippedInAllowed).toBeGreaterThan(20) // the conversion and the rates: where the arithmetic lives
    expect(real.skippedInTests).toBeGreaterThan(10)   // tests recompute expected values by hand, on purpose
  })
})

describe('the guard\'s self-test: planted violations are caught, by type and not by spelling', () => {
  const RATE = `import('../shared/instrument.ts').Rate`, RATIO = `import('../shared/instrument.ts').Ratio`
  /** One planted line each, appended to a production file through the compiler's virtual file system; with the rules that must fire on it. */
  const PLANTS: { what: string; code: string; caught: Rule[]; compiler?: boolean }[] = [
    { what: 'a local name for a rate\'s mid, multiplied into an amount: the case a search for `mid.n` cannot see',
      code: `export function planted1(cents: bigint, rate: ${RATE}): bigint { const m = rate.mid; return (cents * m.n) / m.d }`, caught: ['ratio-part-read'] },
    { what: 'a bare ratio parameter, an optional chain and a non-null assertion',
      code: `export const planted2 = (x: bigint, mid: ${RATIO}, r?: ${RATE}): bigint => (x * mid.n) / mid.d + (r?.mid.n ?? 0n) + r!.hi.d`, caught: ['ratio-part-read'] },
    { what: 'taking the parts out by destructuring, by a quoted name, or by copying the ratio',
      code: `export function planted3(x: bigint, mid: ${RATIO}): bigint { const { n, d: den } = mid; const copy = { ...mid }; return (x * n * mid['n']) / (den * copy.d) }`, caught: ['ratio-part-read'] },
    { what: 'a ratio written out by hand where one is expected (a moved rate, as the stress view built it)',
      code: `export const planted4 = (r: ${RATE}): ${RATE} => ({ ...r, mid: { n: 11n, d: 10n } })`, caught: ['ratio-built-by-hand'] },
    { what: 'W1: through `any`',
      code: `export const w1 = (x: bigint, r: ${RATIO}): bigint => (x * (r as any).n) / (r as any).d`, caught: ['ratio-cast'] },
    { what: 'W2: `as unknown as` a look-alike',
      code: `export const w2 = (x: bigint, r: ${RATIO}): bigint => { const q = r as unknown as { n: bigint; d: bigint }; return (x * q.n) / q.d }`, caught: ['ratio-cast', 'ratio-part-read'] },
    { what: 'W3: a JSON round trip',
      code: `export const w3 = (x: bigint, r: ${RATIO}): bigint => { const o = JSON.parse(JSON.stringify(r, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))); return (x * BigInt(o.n)) / BigInt(o.d) }`, caught: ['ratio-to-reflection'] },
    { what: 'W4: the text form ratioParts hands out',
      code: `export const w4 = (x: bigint, r: ${RATIO}): bigint => (x * BigInt(rpParts(r).n)) / BigInt(rpParts(r).d)`, caught: ['ratio-part-read'] },
    { what: 'W5: a generic look-alike parameter',
      code: `export function w5<T extends { n: bigint; d: bigint }>(x: bigint, r: T): bigint { return (x * r.n) / r.d }`, caught: ['ratio-part-read'] },
    { what: 'W6: a computed key held in a const',
      code: `export const w6 = (x: bigint, r: ${RATIO}): bigint => { const k = 'n' as const, j = 'd' as const; return (x * r[k]) / r[j] }`, caught: ['ratio-part-read'] },
    { what: 'W7: Object.values',
      code: `export const w7 = (x: bigint, r: ${RATIO}): bigint => { const [a, b] = Object.values(r) as bigint[]; return (x * a!) / b! }`, caught: ['ratio-to-reflection'] },
    { what: 'W8: a parenthesised key',
      code: `export const w8 = (x: bigint, r: ${RATIO}): bigint => (x * r[('n')]) / r[('d')]`, caught: ['ratio-part-read'] },
    { what: 'W9: Reflect.get',
      code: `export const w9 = (x: bigint, r: ${RATIO}): bigint => (x * (Reflect.get(r, 'n') as bigint)) / (Reflect.get(r, 'd') as bigint)`, caught: ['ratio-to-reflection'] },
    { what: 'W10: a helper planted in an ALLOWED module, used here (the helper itself is the violation)',
      code: `export const w10 = (x: bigint, r: ${RATIO}): bigint => (x * plantedNum(r)) / plantedDen(r)`, caught: [] },
    { what: 'W11: countedValue with undefined passed as the home (a compiler error)',
      code: `export const w11 = (cents: bigint, now: number): bigint => countedValue(referenceRates(null, now), 'USD', cents, now, undefined).counted`, caught: [], compiler: true },
    { what: 'W12: countedValue through an alias (a compiler error)',
      code: `const cvAlias = countedValue; export const w12 = (cents: bigint, now: number): bigint => cvAlias(referenceRates(null, now), 'USD', cents, now).counted`, caught: [], compiler: true },
    { what: 'W13: countedValue through .call (a compiler error)',
      code: `export const w13 = (cents: bigint, now: number): bigint => countedValue.call(null, referenceRates(null, now), 'USD', cents, now).counted`, caught: [], compiler: true },
    { what: 'W14: a float rate from the text of a ratio',
      code: `export const w14 = (cents: bigint, r: ${RATE}): number => Math.round(Number(cents) * Number(rateTextPlanted(r.mid)))`, caught: ['ratio-text-to-float'] },
    { what: 'W14b: the same, through a const',
      code: `export const w14b = (cents: bigint, r: ${RATE}): number => { const t = rateTextPlanted(r.mid); return Math.round(Number(cents) * parseFloat(t)) }`, caught: ['ratio-text-to-float'] },
    { what: 'a count of a foreign balance that does not say whose home currency it is in (a compiler error)',
      code: `export const planted5 = (cents: bigint, now: number): bigint => countedValue(referenceRates(null, now), 'USD', cents, now).counted`, caught: [], compiler: true },
  ]
  const victim = 'server/us-money.ts' // it already imports countedValue and referenceRates
  const base = readFileSync(join(APP, victim), 'utf8')
  const instBase = readFileSync(join(APP, 'shared/instrument.ts'), 'utf8')
  const extraImports = `import { ratioParts as rpParts } from '../shared/instrument.ts'\nimport { plantedNum, plantedDen } from '../shared/instrument.ts'\nimport { rateText as rateTextPlanted } from './fx-rates.ts'`
  const first = base.split('\n').length + 1 // the planted code starts on the line after the file's last
  let planted: Scan, real: Scan, inTest: Scan
  beforeAll(() => {
    real = realOnce()
    planted = scan({
      [victim]: `${base}\n${PLANTS.map((p) => p.code).join('\n')}\n${extraImports}\n`,
      'shared/instrument.ts': `${instBase}\nexport const plantedNum = (r: Ratio): bigint => r.n\nexport const plantedDen = (r: Ratio): bigint => r.d\n`,
    })
    const testFile = 'server/fx.test.ts'
    inTest = scan({ [testFile]: `${readFileSync(join(APP, testFile), 'utf8')}\n${PLANTS[0]!.code}\n` })
  }, 3 * SCAN_TIMEOUT)

  PLANTS.forEach((p, i) => it(p.what, () => {
    const line = first + i
    const rules = [...new Set(planted.hits.filter((h) => h.file === victim && h.line === line).map((h) => h.rule))]
    expect([...rules].sort()).toEqual([...p.caught].sort())
    if (p.compiler) expect(planted.diagnostics.filter((d) => d.file === victim && d.line === line).length, 'the compiler refuses it').toBeGreaterThan(0)
  }))
  it('a helper in an allowed module that returns a part is itself a violation (W10), and only the planted ones are', () => {
    expect(planted.hits.filter((h) => h.rule === 'ratio-part-helper').map((h) => h.text).sort()).toEqual(['plantedDen', 'plantedNum'])
  })
  it('nothing but the planted lines is reported, and nothing is written to disk', () => {
    expect(planted.hits.filter((h) => h.rule !== 'ratio-part-helper' && (h.file !== victim || h.line < first))).toEqual([])
    expect(readFileSync(join(APP, victim), 'utf8')).toBe(base)
    expect(readFileSync(join(APP, 'shared/instrument.ts'), 'utf8')).toBe(instBase)
  })
  it('the same planted line in a test file is left alone (tests recompute by hand), and is counted as skipped', () => {
    expect(show(inTest.hits)).toEqual([])
    expect(inTest.skippedInTests).toBeGreaterThan(real.skippedInTests)
  })
})
