/**
 * No screen writes an escape sequence in JSX text (R15): inside a JSX element, a backslash-u-2019 escape is the six characters backslash, u, 2, 0, 1, 9, not an
 * apostrophe (the judge page showed "stack\\u2019s" literally, and no test saw it). Escapes belong in string and template literals, which JavaScript
 * reads; in JSX text a character is written as itself or as an entity (&rsquo;). The scan reads every src/**\/*.tsx file (see jsxTextEscapes).
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = join(import.meta.dirname, '..', 'src')
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.tsx') ? [join(dir, e.name)] : []))
const ESC = /\\(?:u[0-9a-fA-F]{4}|u\{[0-9a-fA-F]+\}|x[0-9a-fA-F]{2})/
/**
 * A scan, not a parser (TypeScript 7 here has no syntax-tree API): per line, string literals, template literals (followed across lines) and comments are
 * removed, and what is left (JSX text, tags, code) must hold no escape sequence. In the screens' code a backslash outside a literal appears nowhere
 * else, so a hit is JSX text written with an escape.
 */
export function jsxTextEscapes(name: string, text: string): string[] {
  const found: string[] = []
  let inTemplate = false
  text.split('\n').forEach((line, i) => {
    let rest = '', k = 0
    while (k < line.length) {
      const c = line[k]!
      if (inTemplate) { if (c === '\\') k++; else if (c === '`') inTemplate = false; k++; continue }
      if (c === '`') { inTemplate = true; k++; continue }
      if (c === '\'' || c === '"') { let j = k + 1; while (j < line.length && line[j] !== c) j += line[j] === '\\' ? 2 : 1; k = j + 1; continue }
      if (c === '/' && line[k + 1] === '/' && (k === 0 || /\s/.test(line[k - 1]!))) break
      rest += c; k++
    }
    if (ESC.test(rest)) found.push(`${name}:${i + 1}`)
  })
  return found
}
/**
 * A backslash before a quote in JSX text (R15): `<p>the wallet\'s balances</p>` shows the backslash on the page. Found twice on the blockchain
 * wallet's page by this scan and on /workspace by the QA walk (28 Nov 2026). Narrower than the scan above, which cannot tell an apostrophe in
 * text from the start of a string: a hit is a backslash-quote in a run of text that directly follows the end of a tag (`>`), where the line up to
 * that `>` has its quotes balanced (so the `>` is not inside a string), and the run itself holds no quote once `{…}` groups and ordinary
 * apostrophes (wallet's, don't) are set aside. It can miss a case; it should not cry wolf.
 */
export function jsxTextBackslashQuotes(name: string, text: string): string[] {
  const found: string[] = []
  const plain = (t: string): string => t.replace(/\{[^{}]*\}/g, '').replace(/(?<=[A-Za-z])'(?=(?:s|t|re|ve|ll|d|m)\b)/g, '')
  const balanced = (t: string): boolean => { const u = plain(t).replace(/\\./g, ''); return [`'`, '"', '`'].every((q) => u.split(q).length % 2 === 1) }
  text.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(/\\['"]/g)) {
      const before = line.slice(0, m.index), cut = before.lastIndexOf('>')
      if (cut < 0 || !balanced(before.slice(0, cut + 1))) continue
      const run = plain(before.slice(cut + 1))
      if (/['"`{}]/.test(run) || !/[A-Za-z]/.test(run)) continue
      found.push(`${name}:${i + 1}`)
    }
  })
  return found
}
describe('escape sequences in JSX text', () => {
  it('no screen has one', () => {
    const all = files(SRC)
    expect(all.length).toBeGreaterThan(40)
    expect(all.flatMap((f) => jsxTextEscapes(f.slice(SRC.length + 1), readFileSync(f, 'utf8')))).toEqual([])
  })
  it('no screen writes a backslash before a quote in JSX text', () => {
    expect(files(SRC).flatMap((f) => jsxTextBackslashQuotes(f.slice(SRC.length + 1), readFileSync(f, 'utf8')))).toEqual([])
  })
  it('that scan finds one after a tag and after an expression, and leaves strings, attributes and ordinary apostrophes alone', () => {
    expect(jsxTextBackslashQuotes('x.tsx', "<p className=\"a\">Nothing moved, so the wallet\\'s balances are as they were.</p>")).toHaveLength(1)
    expect(jsxTextBackslashQuotes('x.tsx', "<p>{n} of the wallet\\'s signers</p>")).toHaveLength(1)
    expect(jsxTextBackslashQuotes('x.tsx', "<p>{ok ? 'the wallet\\'s contract' : 'QED\\'s checks'}</p>")).toEqual([])
    expect(jsxTextBackslashQuotes('x.tsx', "const SHAPE = '{ \"calldata\": \"0x\" } or the fields of the judge\\'s claim'")).toEqual([])
    expect(jsxTextBackslashQuotes('x.tsx', "<Field hint={'As JSON: { \"a\": 1 }, or the judge\\'s claim'}>")).toEqual([])
    expect(jsxTextBackslashQuotes('x.tsx', "<p>It doesn't move the wallet's money.</p>")).toEqual([])
  })
  it('the scan finds one in JSX text and leaves strings and templates alone', () => {
    expect(jsxTextEscapes('x.tsx', 'const a = <p>the stack\\u2019s clock</p>')).toHaveLength(1)
    expect(jsxTextEscapes('x.tsx', "const a = <p title=\"a\\u2019b\">{'c\\u2019d'}{`e\\u2019f`}</p>")).toEqual([])
  })
})
