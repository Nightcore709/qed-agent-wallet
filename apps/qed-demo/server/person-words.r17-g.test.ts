/**
 * R17 G-START (the brief's item 3): a person never sees an operator's instruction, a command, a file name or an internal code. Every
 * refusal the API can send a person (an AppError or its subclasses, `bad`, `refused`, in server/ and shared/) and every sentence the
 * interface shows (the text of src/) is read here, and any that names one fails, unless it is listed below with the reason a person
 * cannot reach it. The register's own refusals (RegisterRefusal, CutoverRefusal, KeyConflict) carry the operator's detail by design:
 * the API tells the person server/incident-watch.ts OPERATOR_FAULT_WORDS instead (server/cutover-start.r17-g.test.ts proves it).
 *
 *   npx vitest run server/person-words.r17-g.test.ts --maxWorkers=1
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { parseAst } from 'rolldown/parseAst'
import { describe, expect, it } from 'vitest'
import { isOperatorFault, OPERATOR_FAULT_WORDS } from './incident-watch.ts'
import { CutoverRefusal, KeyConflict, RegisterRefusal } from './movements.ts'
import { AppError } from './core.ts'

const APP = join(import.meta.dirname, '..')
/** A command, a file, an internal code, an environment variable, or a provider's own address. */
const NAMES = /`[^`]+`|\b(npm run|npx |node (server|scripts)\/)|\b(server|scripts|docs|src|chain|browser|tooling|shared|experiments)\/[\w./-]+|\b[\w-]+\.(ts|tsx|mjs|sh|md|sql|sol|py)\b|\b(O|F|RISK|ADR|EV|HO|SE)-\d+\b|\bQED_[A-Z0-9_]{2,}\b|\(decision \d+\)|\b(GET|POST) \/v\d\//
/**
 * A refusal never carries the research's own evidence label (W-18). The interface may: "NOT VERIFIED" is the stamp the China and Hong Kong
 * desk shows on a rule the research could not verify (src/screens/ChinaHk.tsx), a material label the mandate keeps.
 */
const REFUSAL_NAMES = new RegExp(`${NAMES.source}|\\bNOT VERIFIED\\b`)
/** The register's refusals: the operator's detail, never sent to a person (the API sends OPERATOR_FAULT_WORDS). */
const OPERATOR_FAULTS = new Set(['RegisterRefusal', 'CutoverRefusal', 'KeyConflict'])
/** Files whose refusals no person can reach, with why. */
const NOT_A_PERSON: Record<string, string> = {
  'server/ops/kinds.ts': 'the operator console: its readers are QED\'s operators, signed in with an operator\'s passkey',
  'server/synthetic.ts': 'assertPresentationDb stops the engine or the API at start-up, before any request is served',
}
/** Sentences of the interface that name one on purpose: they serve readers who verify (the lead, 14 Dec 14:30 IST). */
const INTERFACE_KNOWN: Record<string, string> = {
  'src/screens/judge-original.tsx': 'the original release\'s judge page names the commands a judge runs to re-derive its claims (npm run verify, forge test)',
  'src/screens/Evidence.tsx': '"Verify it yourself, offline" gives the command of the offline verifier (node scripts/verify-evidence.ts): checking a case without QED is that section\'s purpose',
}
/**
 * The recorded demonstration a signed-out visitor and every household read at /judge (evidence/demo-rent-friday/demo.json, written by
 * scripts/demo-record.ts). These of its strings point a verifier at the test or the source that holds a claim, on purpose.
 */
const DEMO_VERIFIER_POINTERS: Record<string, string> = {
  'chain.contractLevel': 'the test that holds the contract-level claim',
  'cannotProve[2]': 'the expert section on what the recording cannot prove: the source of the planner\'s input',
  'stack.passkey': 'what kind of authenticator signed the recording',
  'investment.capacity.source': 'the source of the capacity figure',
}

type N = { type: string; start: number; end: number; [k: string]: unknown }
const isNode = (x: unknown): x is N => typeof x === 'object' && x !== null && typeof (x as N).type === 'string'
function textOf(n: unknown): string | null {
  if (!isNode(n)) return null
  if (n.type === 'Literal' && typeof n.value === 'string') return n.value
  if (n.type === 'TemplateLiteral') return (n.quasis as { value: { cooked?: string; raw: string } }[]).map((q) => q.value.cooked ?? q.value.raw).join('…')
  if (n.type === 'BinaryExpression' && n.operator === '+') return `${textOf(n.left) ?? '…'}${textOf(n.right) ?? '…'}`
  if (n.type === 'ConditionalExpression') return `${textOf(n.consequent) ?? '…'} | ${textOf(n.alternate) ?? '…'}`
  return null
}
function files(dir: string, ext: RegExp): string[] {
  const out: string[] = []
  const walk = (d: string): void => {
    for (const n of readdirSync(d)) {
      const p = join(d, n)
      if (statSync(p).isDirectory()) { if (n !== 'node_modules') walk(p); continue }
      if (ext.test(n) && !/\.(test|spec)\.tsx?$|\.d\.ts$|fixtures?\.ts$|test-support\.ts$/.test(n)) out.push(p)
    }
  }
  walk(join(APP, dir))
  return out
}
function visit(n: unknown, f: (n: N) => void): void {
  if (Array.isArray(n)) { for (const x of n) visit(x, f); return }
  if (!isNode(n)) return
  f(n)
  for (const k of Object.keys(n)) if (k !== 'type' && k !== 'start' && k !== 'end') visit(n[k], f)
}
const lineOf = (src: string, pos: number): number => src.slice(0, pos).split('\n').length

/** Every refusal message literal in server/ and shared/ that names a command, a file or an internal code. */
function refusalsThatName(): string[] {
  const found: string[] = []
  for (const f of [...files('server', /\.ts$/), ...files('shared', /\.ts$/)]) {
    const rel = relative(APP, f)
    if (NOT_A_PERSON[rel]) continue
    const src = readFileSync(f, 'utf8')
    let ast: unknown
    try { ast = parseAst(src, { lang: 'ts' }, f) } catch { continue }
    visit(ast, (n) => {
      let msg: string | null = null
      const callee = n.callee as N | undefined
      if (n.type === 'NewExpression' && callee?.type === 'Identifier' && /^(AppError|AskModelError|EgressRefused|NoPartnerBacking|InsufficientFunds|RegisterRefusal|CutoverRefusal|KeyConflict)$/.test(String(callee.name))) {
        if (OPERATOR_FAULTS.has(String(callee.name))) return
        msg = (n.arguments as unknown[]).map(textOf).filter(Boolean).join(' ')
      } else if (n.type === 'CallExpression' && callee?.type === 'Identifier' && (callee.name === 'bad' || callee.name === 'refused')) {
        msg = (n.arguments as unknown[]).map(textOf).filter(Boolean).join(' ')
      }
      const m = msg ? REFUSAL_NAMES.exec(msg) : null
      if (m) found.push(`${rel}:${lineOf(src, n.start)} names "${m[0]}"`)
    })
  }
  return found
}

/** Every sentence of the interface (JSX text and string literals that read as a sentence) that names one. */
function interfaceThatNames(): string[] {
  const found: string[] = []
  for (const f of files('src', /\.tsx?$/)) {
    const rel = relative(APP, f)
    if (INTERFACE_KNOWN[rel]) continue
    const src = readFileSync(f, 'utf8')
    let ast: unknown
    try { ast = parseAst(src, { lang: f.endsWith('.tsx') ? 'tsx' : 'ts' }, f) } catch { continue }
    visit(ast, (n) => {
      const t = n.type === 'JSXText' ? String(n.value) : n.type === 'Literal' && typeof n.value === 'string' && / [a-z]+ /.test(n.value) ? n.value : null
      const m = t ? NAMES.exec(t) : null
      if (m) found.push(`${rel}:${lineOf(src, n.start)} names "${m[0]}"`)
    })
  }
  return found
}

/** Every string of the recorded demonstration that names one, with where it is, beyond the verifier's pointers. */
function demoThatNames(): string[] {
  const d = JSON.parse(readFileSync(join(APP, 'evidence', 'demo-rent-friday', 'demo.json'), 'utf8')) as unknown
  const found: string[] = []
  const walk = (o: unknown, at: string): void => {
    if (typeof o === 'string') { const m = NAMES.exec(o); if (m && !DEMO_VERIFIER_POINTERS[at]) found.push(`${at} names "${m[0]}"`); return }
    if (Array.isArray(o)) { o.forEach((v, i) => walk(v, `${at}[${i}]`)); return }
    if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) walk(v, at ? `${at}.${k}` : k)
  }
  walk(d, '')
  return found
}

describe('what a person reads names no command, file or internal code', () => {
  it('the recorded demonstration at /judge names none, beyond the verifier\'s pointers (W-16)', () => {
    expect(demoThatNames()).toEqual([])
  })
  it('no refusal the API can send a person names one (the register\'s own refusals are told as OPERATOR_FAULT_WORDS)', () => {
    expect(refusalsThatName()).toEqual([])
  })
  it('no sentence of the interface names one, beyond the known ones', () => {
    expect(interfaceThatNames()).toEqual([])
  })
  it('the register\'s refusals are QED\'s faults, and what a person is told for them names none and says what to do', () => {
    for (const e of [new RegisterRefusal('x'), new CutoverRefusal('x'), new KeyConflict('x')]) expect(isOperatorFault(e)).toBe(true)
    expect(isOperatorFault(new AppError(400, 'invalid', 'Name the goal.'))).toBe(false)
    expect(OPERATOR_FAULT_WORDS).not.toMatch(NAMES)
    expect(OPERATOR_FAULT_WORDS).toMatch(/Nothing was saved\./)
    expect(OPERATOR_FAULT_WORDS).toMatch(/QED has recorded the fault\. Please try again later\./) // R17 G-WORDS
  })
  it('SEEDED FAILURE: the scan finds a command in a refusal (the old cut-over sentence, as a person once read it)', () => {
    const old = 'The register\'s cut-over is not recorded, and this store has books from before the register: run `node server/main.ts migrate` (it records the cut-over and the opening baseline once) before the API and the engine start (O-26). Nothing was recorded.'
    expect(NAMES.test(old)).toBe(true)
    expect(NAMES.test('Only the accounts the configuration names by person id (QED_OPERATORS) may enrol as operators.')).toBe(true)
    expect(NAMES.test('The full record: docs/research/qed-quant-finance/20261129-forecasting-go-no-go.md')).toBe(true)
    expect(REFUSAL_NAMES.test('Exchange-traded funds are not in the instrument list in this build (NOT VERIFIED beyond that list)')).toBe(true)
    expect(NAMES.test('The wallet\'s payee book is fixed to one approved payee (chain/rail/treasury.ts: no address is accepted)')).toBe(true)
  })
})
