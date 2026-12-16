/**
 * D-268 audit (QA lane): for every script and browser helper, the address it uses by default, the accounts or session file it reads, whether it can
 * change state, and what it does with an argument it does not know. Read-only; prints a Markdown table.
 *
 *   node scripts/target-audit.ts [--markdown]
 *
 * The classes: OWN = it starts a stack, database or server of its own (it never joins one); NAMED = the stack is an argument or a file's address,
 * guarded by scripts/lib/target.ts; FILE = the address and session come from a fixture file another script wrote (an isolated stack, never named by a
 * default); LIB = a helper that acts only on the stack its caller names; READS = no network: it reads or writes files of the repository only;
 * OPEN = it reaches a stack or a browser and none of the above applies (listed, and the test fails while any is listed).
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs, refuse } from './lib/target.ts'

try { parseArgs(process.argv.slice(2), { bare: ['markdown'] }) } catch (e) { refuse(e) }
const app = join(import.meta.dirname, '..')
const dirs = ['scripts', 'scripts/lib', 'browser/support', 'browser/coverage']
const rows: string[] = []
const open: string[] = []
for (const d of dirs) for (const f of readdirSync(join(app, d)).filter((x) => x.endsWith('.ts')).sort()) {
  const path = `${d}/${f}`
  const s = readFileSync(join(app, path), 'utf8')
  const code = s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const ports = [...new Set([...code.matchAll(/\?\?\s*'?(\d{4,5})\b|localhost:(\d{4,5})|127\.0\.0\.1:(\d{4,5})/g)].map((m) => (m[1] ?? m[2] ?? m[3])!))]
  const files = [...new Set([...code.matchAll(/(review-account|design-fixture|demo-accounts|rest-fixture|design-business|demo-stack)\.json|QED_FIXTURE_FILE|QED_DEMO_ACCOUNTS/g)].map((m) => m[0]))]
  const own = /startExtraStack|startStack\(|startRail\(|startApi\(|spawn\(|mkdtemp|openDb\(|loadConfig\(\{/.test(code)
  const network = /fetch\(|chromium\.launch|firefox\.launch|webkit\.launch|\.goto\(|createConnection|connect\(\{/.test(code)
  const changes = network && /'POST'|ok\('POST|call\('POST|\.click\(|\.fill\(|\.keyboard\.|\.goto\(/.test(code)
  const lib = d === 'scripts/lib' || (d === 'browser/support' && f !== 'stack.ts')
  const argv = /process\.argv/.test(code)
  const guarded = /lib\/target\.ts|Unknown argument|namedStack|parseArgs/.test(code)
  const reviewDefault = ports.some((p) => ['5174', '5175', '5176'].includes(p)) && !guarded && !/never touches|refused|belongs to the review build|\[5174/.test(s)
  const cls = guarded ? 'NAMED (guarded)' : own ? 'OWN' : lib ? 'LIB' : files.length && network ? 'FILE' : network ? 'OPEN' : 'READS'
  if (cls === 'OPEN' || reviewDefault) open.push(path)
  rows.push(`| ${path} | ${ports.join(', ') || '-'} | ${files.join(', ') || '-'} | ${changes ? 'yes' : 'no'} | ${argv ? (guarded ? 'refused' : 'not checked') : 'none taken'} | ${cls}${reviewDefault ? ' (review port default!)' : ''} |`)
}
console.log('| File | Ports in code | Accounts / session file | Can change state or write | Unknown argument | Class |\n|---|---|---|---|---|---|')
console.log(rows.join('\n'))
console.log(`\n${rows.length} files. Needing a decision (OPEN, or a review port default): ${open.length ? open.join(', ') : 'none'}`)
