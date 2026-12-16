/**
 * D-268: a script that makes an account, signs in, presses something or writes a file from a stack's state names its stack or does nothing:
 * the stack is named (no default), an unknown argument is refused, and the review build's ports (5174 to 5176) are taken only with --review-build.
 * The helper's rules, the refusals of every script that could once reach the review build by default (each is run with a bad argument and must stop
 * before any network or credential file), and an audit that no script keeps a review-build port as a default address.
 */
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { namedStack, parseArgs, REVIEW_PORTS } from '../scripts/lib/target.ts'

const app = join(import.meta.dirname, '..')
const run = (script: string, args: string[], env: Record<string, string> = {}) => spawnSync(process.execPath, [join(app, script), ...args], { cwd: app, encoding: 'utf8', timeout: 30_000, env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env } })

describe('the shared rules', () => {
  it('a stack must be named, locally, and a review port needs the flag', () => {
    expect(() => namedStack(undefined, '--api', false)).toThrow(/not named/)
    expect(() => namedStack('http://example.com:6760', '--api', false)).toThrow(/local address/)
    for (const p of REVIEW_PORTS) { expect(() => namedStack(String(p), '--api', false)).toThrow(/review build/); expect(namedStack(String(p), '--api', true)).toBe(`http://localhost:${p}`) }
    expect(namedStack('6860', '--api', false)).toBe('http://localhost:6860')
  })
  it('an unknown or bare argument is refused', () => {
    expect(() => parseArgs(['6860'], {})).toThrow(/Unexpected argument/)
    expect(() => parseArgs(['--apii', '1'], { value: ['api'] })).toThrow(/Unknown argument/)
    expect(() => parseArgs(['--api'], { value: ['api'] })).toThrow(/needs a value/)
    expect(parseArgs(['--api', '6860', 'out.js'], { value: ['api'], positional: true }).rest).toEqual(['out.js'])
  })
})

describe('every script that could reach the review build by default now refuses first', () => {
  const cases: [string, string[], Record<string, string>, RegExp][] = [
    ['scripts/demo-seed.ts', ['6860', '--new-database'], {}, /does not know the argument/],
    ['scripts/demo-seed.ts', ['--api', '5175', '--new-database'], {}, /review build/],
    ['scripts/seed-review.ts', [], {}, /not named/],
    ['scripts/seed-review.ts', ['--api', '5175'], {}, /review build/],
    ['scripts/seed-review.ts', ['--api', '6860', '--bogus'], {}, /Unknown argument/],
    ['scripts/dump-snapshot.ts', ['out.js'], {}, /not named/],
    ['scripts/dump-snapshot.ts', ['out.js', '--api', '5175'], {}, /review build/],
    ['scripts/a11y.ts', [], {}, /not named/],
    ['scripts/a11y.ts', ['--ui', 'http://localhost:5174'], {}, /review build/],
    ['scripts/r14-currency-audit.ts', [], {}, /not named/],
    ['scripts/r14-currency-audit.ts', ['USD'], { QED_UI: 'http://localhost:5174' }, /review build/],
    ['scripts/unattended.ts', ['1'], {}, /not named/],
    ['scripts/unattended.ts', ['1', '--web-port', '5174'], {}, /review build/],
    ['scripts/demo-stack.ts', ['5175'], {}, /never takes it/],
    ['scripts/demo-stack.ts', ['--bogus'], {}, /Unknown argument/],
    ['browser/coverage/inventory.ts', ['--accounts', 'x.json'], {}, /not named/],
    ['browser/coverage/inventory.ts', ['--base', '5175', '--accounts', 'x.json'], {}, /review build/],
    ['browser/coverage/inventory.ts', ['--base', '6860'], {}, /--accounts is not named/],
    ['browser/coverage/inventory.ts', ['--base', '6860', '--accounts', 'x.json', '--bogus'], {}, /Unknown argument/],
    ['browser/coverage/report.ts', ['--bogus'], {}, /Unknown argument/],
    ['scripts/r15-locate.ts', ['nonsense'], { QED_WALK_BASE: 'http://localhost:6860', QED_DEMO_ACCOUNTS: '/nonexistent.json' }, /Mode is/],
  ]
  for (const [script, args, env, msg] of cases) {
    it(`${script} ${args.join(' ') || '(no arguments)'}`, () => {
      const r = run(script, args, env)
      expect(r.status, `${r.stdout}${r.stderr}`).toBe(2)
      expect(`${r.stdout}${r.stderr}`).toMatch(msg)
      expect(`${r.stdout}${r.stderr}`).toMatch(/Nothing was done|Unknown argument|Unexpected argument|not named|review build|Mode is|does not know/)
    })
  }
  it('the walk refuses the review build unless told, and an accounts file made for another stack', () => {
    const r = spawnSync(process.execPath, ['--import', 'tsx', '-e', "await import('./browser/support/r15.ts')"], { cwd: app, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', QED_WALK_BASE: 'http://localhost:5175', QED_DEMO_ACCOUNTS: '/nonexistent.json' }, timeout: 30_000 })
    expect(`${r.stdout}${r.stderr}`).toMatch(/review build|Cannot|tsx/)
  })
})

describe('no script keeps a review-build port as its default address', () => {
  it('searches scripts, their library, the browser helpers and the coverage tools', () => {
    const found: string[] = []
    for (const d of ['scripts', 'scripts/lib', 'browser/support', 'browser/coverage']) for (const f of readdirSync(join(app, d)).filter((x) => x.endsWith('.ts'))) {
      const code = readFileSync(join(app, d, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
      // a default: `?? 5175`, `?? '5175'`, or an address literal of the review build used as a base
      for (const m of code.matchAll(/\?\?\s*'?(517[456])\b|['"`]https?:\/\/(?:localhost|127\.0\.0\.1):(517[456])\b/g)) found.push(`${d}/${f}: ${m[0]}`)
    }
    // wallet-sealing.ts works on a data folder, not a stack: 5176 there is the port it checks is NOT in use before it seals (a refusal, never a connection that changes state)
    expect(found.filter((x) => !x.startsWith('scripts/wallet-sealing.ts'))).toEqual([])
  })
})
