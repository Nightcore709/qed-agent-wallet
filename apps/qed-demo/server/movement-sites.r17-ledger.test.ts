/**
 * R17 LEDGER lane, ADR-2 decision 1 and A15's scan: every `post()` of the application is paired with a register write (its
 * `movement` field) or a stated exemption (server/movement-sites.ts). A posting site that reaches outside and writes no
 * register row fails here; so does a site that is not classified, and an exempt site that writes a row anyway.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FLOWS_OUTSIDE_THE_ENGINE, MOVEMENT_SITES, PENDING_INTEGRATION, RIGHTLY_DIFFER } from './movement-sites.ts'
import { KINDS, SOURCES } from './movements.ts'

const SERVER = import.meta.dirname
const APP = join(SERVER, '..')

/** Every production TypeScript file under server/, subfolders included (a site in a new folder cannot escape). */
function productionFiles(dir: string): string[] {
  const out: string[] = []
  for (const f of readdirSync(dir)) {
    const p = join(dir, f)
    if (statSync(p).isDirectory()) { out.push(...productionFiles(p)); continue }
    if (f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'ledger.ts') out.push(p)
  }
  return out
}

/** The text of a call from its opening parenthesis to the one that closes it: strings are skipped, template literals' code is read. */
export function callText(text: string, open: number): string {
  let depth = 0
  const stack: ('code' | 'tpl')[] = ['code']
  for (let i = open; i < text.length; i++) {
    const c = text[i]!
    const mode = stack[stack.length - 1]
    if (mode === 'tpl') {
      if (c === '\\') { i++; continue }
      if (c === '`') { stack.pop(); continue }
      if (c === '$' && text[i + 1] === '{') { stack.push('code'); i++; depth++; continue }
      continue
    }
    if (c === "'" || c === '"') { for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++; continue }
    if (c === '`') { stack.push('tpl'); continue }
    if (c === '/' && text[i + 1] === '/') { i = text.indexOf('\n', i); continue }
    if (c === '(' || c === '{' || c === '[') depth++
    else if (c === ')' || c === '}' || c === ']') {
      depth--
      if (c === '}' && stack.length > 1 && depth >= 0 && stack[stack.length - 1] === 'code' && stack[stack.length - 2] === 'tpl') { /* end of ${...} */ stack.pop() }
      if (depth === 0) return text.slice(open, i + 1)
    }
  }
  throw new Error('unbalanced call')
}

interface Call { file: string; line: number; text: string; kinds: string[]; movement: boolean; exemption: string | null }
function calls(): Call[] {
  const out: Call[] = []
  for (const p of productionFiles(SERVER)) {
    const text = readFileSync(p, 'utf8')
    if (!/from '(\.\.?\/)+ledger\.ts'/.test(text)) continue
    for (const m of text.matchAll(/(?<![\w.])post\(/g)) {
      const ls = text.lastIndexOf('\n', m.index) + 1
      if (/^\s*(\/\/|\*|\/\*)/.test(text.slice(ls, text.indexOf('\n', m.index)))) continue
      const t = callText(text, m.index! + 4)
      const k = /\bkind:\s*([^,\n]+),/.exec(t)
      const kinds = [...(k?.[1] ?? '').replace(/^[\w.]+\s*===\s*'[^']*'\s*\?/, '').matchAll(/'([a-z][a-z-]*)'/g)].map((x) => x[1]!)
      // a directive, or a stated exemption (movement: { exempt: '…' }, server/movements.ts NO_MOVEMENT): every call states one or the other
      out.push({ file: relative(APP, p), line: text.slice(0, m.index).split('\n').length, text: t, kinds, movement: /\bmovement:(?!\s*\{\s*exempt:)/.test(t), exemption: /\bmovement:\s*\{\s*exempt:\s*'([\w-]+)'\s*\}/.exec(t)?.[1] ?? null })
    }
  }
  return out
}

describe('every posting site is paired with a register write or a stated exemption', () => {
  const found = calls()
  it('finds the sites it should (the scan itself works)', () => {
    expect(found.length).toBeGreaterThanOrEqual(50)
    for (const c of found) expect(c.text.endsWith(')'), `${c.file}:${c.line}`).toBe(true)
  })
  it('the table holds every file that posts, with the number of its sites, and every kind it posts', () => {
    const byFile = new Map<string, Call[]>()
    for (const c of found) byFile.set(c.file, [...(byFile.get(c.file) ?? []), c])
    expect([...byFile.keys()].sort()).toEqual(Object.keys(MOVEMENT_SITES).sort())
    for (const [file, cs] of byFile) {
      expect(cs.length, `${file}: a posting site was added or removed; classify it in server/movement-sites.ts`).toBe(MOVEMENT_SITES[file]!.count)
      for (const c of cs) for (const k of c.kinds) expect(Object.keys(MOVEMENT_SITES[file]!.kinds), `${c.file}:${c.line} posts ${k}`).toContain(k)
    }
  })
  it('a site that moves money writes its movement; an exempt site writes none and states its exemption', () => {
    const pending = new Set(PENDING_INTEGRATION.map((p) => p.file))
    for (const f of pending) expect(found.filter((c) => c.file === f).length, `${f}: PENDING_INTEGRATION names each of its sites`).toBe(PENDING_INTEGRATION.filter((p) => p.file === f).length)
    for (const c of found) {
      if (pending.has(c.file)) continue // the lead's integration step (server/movement-sites.ts PENDING_INTEGRATION)
      const cls = c.kinds.map((k) => MOVEMENT_SITES[c.file]!.kinds[k]!)
      const exempt = cls.length > 0 && cls.every((x) => x.step === 'exempt')
      if (exempt) {
        expect(c.movement, `${c.file}:${c.line} is exempt (${cls[0]!.why}) yet writes a movement`).toBe(false)
        // the application's exempt sites say which exemption they are; a fixture's say so once the lead's controlled codemod has run
        if (/fixture/.test(c.file)) expect([null, 'fixture'], `${c.file}:${c.line}`).toContain(c.exemption)
        else expect(c.exemption, `${c.file}:${c.line} is exempt (${cls[0]!.why}) and must say which: movement: { exempt: '…' }`).toBe(c.file === 'server/house-books.ts' ? 'house-books' : 'own')
      } else {
        expect(c.movement, `${c.file}:${c.line} (${c.kinds.join(', ') || 'kind chosen in code'}) reaches outside and writes no register row`).toBe(true)
        expect(c.exemption, `${c.file}:${c.line} moves money and states an exemption`).toBeNull()
      }
    }
  })
  it('the step a site writes is the one the table says', () => {
    for (const c of found) {
      if (!c.movement || !c.kinds.length) continue // a kind chosen in code (the chain's booking): its call is checked for a movement above
      const steps = new Set(c.kinds.map((k) => MOVEMENT_SITES[c.file]!.kinds[k]!.step))
      const said = new Set([...c.text.matchAll(/\bat: '(opened|booked)'/g)].map((m) => m[1]!).concat(/\bcompensate:/.test(c.text) ? ['compensate'] : []))
      // a call that chooses between two directives (the exchange desk books a conversion, or opens a payment abroad for the abroad flow) is held to its file's classes
      const allowed = said.size > 1 ? new Set(Object.values(MOVEMENT_SITES[c.file]!.kinds).map((x) => x.step)) : steps
      if (said.size) for (const s of said) expect(allowed.has(s as never) || /\bmv\(/.test(c.text), `${c.file}:${c.line} writes ${s}; the table says ${[...allowed].join(', ')}`).toBe(true)
    }
  })
  it('every class names a known movement kind and source, and says why', () => {
    for (const [file, f] of Object.entries(MOVEMENT_SITES)) for (const [kind, c] of Object.entries(f.kinds)) {
      expect(c.why.length, `${file} ${kind}`).toBeGreaterThan(10)
      if (c.step === 'exempt') { expect(c.movement).toBeNull(); continue }
      expect(Object.keys(KINDS), `${file} ${kind}`).toContain(c.movement)
      expect(Object.keys(SOURCES), `${file} ${kind}`).toContain(c.source)
    }
  })
  it('the seven flows outside the action engine are each named with how they reach the register', () => {
    expect(FLOWS_OUTSIDE_THE_ENGINE).toHaveLength(7)
    for (const f of FLOWS_OUTSIDE_THE_ENGINE) expect(Object.keys(MOVEMENT_SITES).some((file) => f.where.startsWith(file))).toBe(true)
  })
  it('decision 7: the calls that rightly differ the second time are a short named list, each with why', () => {
    expect(RIGHTLY_DIFFER.map((r) => r.call.split(' (')[0])).toEqual(['a new preview', 'sell-all', 'money in by hand without a client key'])
    for (const r of RIGHTLY_DIFFER) expect(r.why.length).toBeGreaterThan(30)
  })
  it('counts: 47 production sites in 15 files (R17 K-EXAMPLE: the example\'s months, ten sites in server/example-months.ts), one for the house books, 14 in test fixtures, two pending the outbox\'s integration', () => {
    const fixtures = found.filter((c) => /fixture/.test(c.file)).length
    const house = found.filter((c) => c.file === 'server/house-books.ts').length
    const pending = found.filter((c) => PENDING_INTEGRATION.some((p) => p.file === c.file)).length
    const app = found.filter((c) => !/fixture/.test(c.file) && c.file !== 'server/house-books.ts' && !PENDING_INTEGRATION.some((p) => p.file === c.file))
    expect({ production: app.length, files: new Set(app.map((c) => c.file)).size, house, fixtures, pending }).toEqual({ production: 47, files: 15, house: 1, fixtures: 14, pending: 2 })
  })
})
