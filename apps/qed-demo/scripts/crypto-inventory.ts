/**
 * Cryptographic discovery (R13 hardening; ASVS 5.0 V11.1.3): every place in QED's own code that uses cryptography, found
 * by reading the code, compared with the inventory kept in docs/crypto-inventory.json (V11.1.2), which docs/CRYPTO.md
 * explains. server/crypto-inventory.test.ts fails when code uses a primitive the inventory does not describe, or a file
 * starts or stops using cryptography without the inventory saying so.
 *
 *   node scripts/crypto-inventory.ts           print what the code uses, as the inventory's `sites`
 *   node scripts/crypto-inventory.ts --check   compare with docs/crypto-inventory.json; exit 1 on a difference
 *
 * What counts: imports from node:crypto (or the bare name `crypto`) in every form (static, `export ... from`, dynamic
 * `import()`, `require`), WebCrypto (crypto.subtle, crypto.getRandomValues), WebAuthn libraries (@simplewebauthn), the
 * noble libraries (@noble/curves, @noble/hashes), viem's key, signing and hashing functions, and Solidity signature
 * checks (ecrecover, ECDSA, P-256, EIP-712). Tests are not counted; the vendored release (chain/vendor) is the release's
 * own code, inventoried by its hashes (chain/VENDORED.json), not here.
 *
 * Where it looks (R17 security lane): the whole application folder, minus the folders that hold other people's code or
 * output (SKIP_DIRS). There is no list of roots to fall behind: the earlier list (server, shared, src, chain/rail, three
 * contract folders, scripts) missed chain/accounts/webauthn.ts, chain/terms.ts and the scripts under chain/.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

export const ROOTS = ['.']
/** Other people's code (node_modules, the vendored release, generated third-party source), build output and records, not QED's own source. */
const SKIP_DIRS = new Set(['node_modules', 'vendor', 'third-party-source', '.build', 'out', 'cache', 'evidence', 'results', 'dist', 'docs', 'sbom', 'public', 'data', 'coverage', 'playwright-report', 'test-results', 'broadcast'])
/** Forge's dependency folders (lib under chain) are other projects' code; src/lib and scripts/lib are QED's own. A test folder under chain holds tests and their helpers, and `seeded` holds the contracts with a deliberate fault that the tests must catch (not deployed). */
const isForgeLib = (dir: string, name: string): boolean => /[\\/]chain([\\/]|$)/.test(dir) && (name === 'lib' || name === 'test' || name === 'seeded')
/** This file names the patterns it looks for; it uses no cryptography itself. */
const SELF = 'crypto-inventory.ts'
const VIEM = ['privateKeyToAccount', 'generatePrivateKey', 'signTypedData', 'signMessage', 'hashTypedData', 'recoverTypedDataAddress', 'recoverAddress', 'recoverMessageAddress', 'keccak256', 'sha256', 'verifyTypedData']

function files(app: string): string[] {
  const out: string[] = []
  const walk = (d: string): void => {
    let names: string[]
    try { names = readdirSync(d) } catch { return }
    for (const n of names) {
      const p = join(d, n)
      let st
      try { st = statSync(p) } catch { continue }
      if (st.isDirectory()) { if (!SKIP_DIRS.has(n) && !isForgeLib(d, n)) walk(p) } else if (/\.(ts|tsx|mts|mjs|cjs|js|jsx|sol)$/.test(n) && !/\.(test|spec)\.(ts|tsx|mts|mjs|cjs|js|jsx)$/.test(n) && !/\.t\.sol$/.test(n) && n !== SELF) out.push(p)
    }
  }
  for (const r of ROOTS) walk(join(app, r))
  return out.sort()
}

/** The module names that mean Node's crypto: `node:crypto`, the bare `crypto`, and `node:crypto/webcrypto`-style subpaths. */
const CRYPTO_MODULE = `["'](?:node:)?crypto(?:/[a-z]+)?["']`
const names = (list: string): string[] => list.split(',').map((raw) => raw.trim().replace(/^type\s+/, '').split(/\s+as\s+|\s*:\s*/)[0]!.trim()).filter(Boolean)

/** The primitives one file's text uses. Every way of reaching the module counts: static import, `export ... from`, dynamic `import()`, `require`. */
export function primitivesIn(text: string, isSolidity = false): string[] {
  const found = new Set<string>()
  const named = (list: string): void => { for (const n of names(list)) found.add(`node:crypto.${n}`) }
  // import { a, b as c } from 'node:crypto'   /   export { a } from 'crypto'   /   import d, { a } from 'crypto'
  for (const m of text.matchAll(new RegExp(`(?:import|export)\\s+(?:type\\s+)?(?:[\\w$]+\\s*,\\s*)?\\{([^}]*)\\}\\s*from\\s*${CRYPTO_MODULE}`, 'g'))) named(m[1]!)
  // import * as c from 'node:crypto'   /   import c from 'crypto'   /   export * from 'crypto'
  if (new RegExp(`import\\s+\\*\\s+as\\s+[\\w$]+\\s+from\\s*${CRYPTO_MODULE}|import\\s+(?:type\\s+)?[\\w$]+\\s+from\\s*${CRYPTO_MODULE}|import\\s+(?:type\\s+)?[\\w$]+\\s*,\\s*\\{[^}]*\\}\\s*from\\s*${CRYPTO_MODULE}|export\\s+\\*\\s+from\\s*${CRYPTO_MODULE}`).test(text)) found.add('node:crypto.*')
  // const { a, b: c } = require('node:crypto')   /   const { a } = await import('crypto')
  const dynamicCall = `(?:require\\s*\\(\\s*${CRYPTO_MODULE}\\s*\\)|import\\s*\\(\\s*${CRYPTO_MODULE}\\s*\\))`
  let covered = 0
  for (const m of text.matchAll(new RegExp(`\\{([^{}]*)\\}\\s*=\\s*(?:await\\s+)?${dynamicCall}`, 'g'))) { named(m[1]!); covered++ }
  // require('crypto').createHash   /   (await import('node:crypto')).createHash
  for (const m of text.matchAll(new RegExp(`${dynamicCall}\\s*\\)?\\s*\\.\\s*([A-Za-z_$][\\w$]*)`, 'g'))) { if (m[1] !== 'then') { found.add(`node:crypto.${m[1]}`); covered++ } }
  // any other dynamic reach (const c = require('crypto'); import('node:crypto').then(...)) takes the whole module
  const calls = [...text.matchAll(new RegExp(dynamicCall, 'g'))].length
  if (calls > covered) found.add('node:crypto.*')
  if (/\bcrypto\.subtle\b/.test(text)) found.add('webcrypto.subtle')
  if (/\bcrypto\.getRandomValues\b/.test(text)) found.add('webcrypto.getRandomValues')
  if (/\bcrypto\.randomUUID\b/.test(text)) found.add('webcrypto.randomUUID')
  if (/["']@simplewebauthn\/server(\/[a-z]+)?["']/.test(text)) found.add('@simplewebauthn/server')
  if (/["']@simplewebauthn\/browser["']/.test(text)) found.add('@simplewebauthn/browser')
  for (const m of text.matchAll(/["'](@noble\/[a-z0-9-]+\/[a-z0-9-]+)(\.js)?["']/g)) found.add(m[1]!)
  if (/["']viem(\/accounts|\/utils)?["']/.test(text)) for (const n of VIEM) if (new RegExp(`\\b${n}\\b`).test(text)) found.add(`viem.${n}`)
  if (isSolidity && /\becrecover\b|\bECDSA\b|\bP256\b|EIP712|SignatureChecker|\bkeccak256\b/.test(text)) found.add('solidity.signatures-or-hashes')
  return [...found].sort()
}

/** Every file of QED's own code that uses cryptography, with what it uses. */
export function discover(app: string): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const f of files(app)) {
    const p = primitivesIn(readFileSync(f, 'utf8'), f.endsWith('.sol'))
    if (p.length) out[relative(app, f).split('\\').join('/')] = p
  }
  return out
}

export interface Inventory { primitives: Record<string, string>; sites: Record<string, string[]> }
/** Differences between what the code uses and the inventory: each a sentence. */
export function compare(found: Record<string, string[]>, inv: Inventory): string[] {
  const out: string[] = []
  for (const [f, ps] of Object.entries(found)) {
    const listed = inv.sites[f]
    if (!listed) { out.push(`${f} uses ${ps.join(', ')} and is not in the inventory`); continue }
    for (const p of ps) if (!listed.includes(p)) out.push(`${f} uses ${p}, which the inventory does not list for it`)
    for (const p of listed) if (!ps.includes(p)) out.push(`${f} is listed with ${p}, which it no longer uses`)
  }
  for (const f of Object.keys(inv.sites)) if (!found[f]) out.push(`${f} is in the inventory but uses no cryptography now (or was moved)`)
  for (const p of new Set(Object.values(found).flat())) if (!inv.primitives[p]) out.push(`${p} is used but the inventory does not say what for`)
  return out
}

if (import.meta.main) {
  const app = join(import.meta.dirname, '..')
  const found = discover(app)
  if (process.argv.includes('--check')) {
    const inv = JSON.parse(readFileSync(join(app, 'docs', 'crypto-inventory.json'), 'utf8')) as Inventory
    const diff = compare(found, inv)
    console.log(diff.length ? diff.join('\n') : `The inventory matches the code: ${Object.keys(found).length} files, ${new Set(Object.values(found).flat()).size} primitives.`)
    process.exit(diff.length ? 1 : 0)
  }
  console.log(JSON.stringify(found, null, 1))
}
