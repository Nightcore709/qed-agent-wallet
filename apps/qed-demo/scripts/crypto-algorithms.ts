/**
 * ADR-6 decision 16 (accepted 10 Dec 2026): the inventory check by ALGORITHM. scripts/crypto-inventory.ts lists which
 * primitives each file imports; this script asks what kind of public-key cryptography each file uses, and holds two rules:
 *
 *   1. A post-quantum algorithm (ML-KEM, ML-DSA, SLH-DSA, or the noble post-quantum library) appears only in the one module
 *      that builds QED's hybrids (server/pq.ts) and its self-test (server/pq-selftest.ts): never used alone elsewhere.
 *   2. Every other file that uses a classical public-key algorithm (an elliptic curve, RSA, Ed25519, X25519, ECDH, a
 *      WebAuthn library, the chain's signatures, TLS settings) is listed in docs/crypto-algorithms.json with the reason it
 *      cannot or need not be hybrid, from a closed list (decision 15's "what cannot move"). An unlisted use fails, and so
 *      does a listing the code no longer matches.
 *
 *   node scripts/crypto-algorithms.ts           print what the code uses, file by file
 *   node scripts/crypto-algorithms.ts --check   compare with docs/crypto-algorithms.json; exit 1 on a difference
 *
 * Roots: all of QED's own code in this app (wider than the primitive inventory's: chain/accounts, chain/terms.ts and the
 * scripts under chain/ included), every import form (by name, a namespace, a dynamic import(), require, the bare name
 * "crypto"). Tests are not counted; the vendored release (chain/vendor) and other projects' code (node_modules, Forge's
 * lib folders) are not QED's own. This file names the patterns it looks for and uses no cryptography itself.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

export const ROOTS = ['server', 'shared', 'src', 'scripts', 'chain']
const SKIP_DIRS = new Set(['node_modules', 'vendor', '.build', 'out', 'cache', 'evidence', 'results', 'dist', 'coverage', 'test', 'tests', 'broadcast', 'zk-build'])
/** This file and the primitive inventory's checker name the patterns they look for and use no cryptography themselves. */
const SCANNERS = new Set(['crypto-algorithms.ts', 'crypto-inventory.ts'])
/** The one module that builds hybrids, and its self-test (decision 16). */
export const HYBRID_MODULE = ['server/pq.ts', 'server/pq-selftest.ts']
/** O-34 (11 Dec 2026): the only other files that may name an ML-DSA algorithm, each for the one reason below. They are checked for the literal only; every other rule applies to them as to any file. */
export const COMPOSITE_HALF_REASON = 'the ML-DSA-65 half of a composite key, signed by the custody provider; never alone'
/** The files are named in docs/crypto-algorithms.json (`compositeHalves`), the one place a reviewer reads; the reason is this constant, never another. */
/** Why a classical public-key use stays classical: decision 15's reasons, one closed list. */
export const REASONS: Readonly<Record<string, string>> = {
  passkey: 'WebAuthn passkeys: the authenticator signs ES256, the one algorithm both the server and the owner account can check (decision 15)',
  'owner-account': 'the owner account\'s on-chain checks and the wallet recovery key: P-256 through the chain\'s precompile; movable only by a new version of QED\'s contract (decision 15)',
  chain: 'the chain\'s own signatures (secp256k1, EIP-191, EIP-712): fixed by the chain (decision 15)',
  vault: 'the co-signer\'s certificates, verified by the vendored vault contract run unmodified (D-052; decision 15)',
  google: 'Google\'s ID tokens: RS256, Google\'s keys (decision 15)',
  tls: 'TLS where QED ends it or calls out: the hybrid group is offered and preferred (decisions 10 and 11); certificates follow the public authorities (decision 15)',
  custody: 'key custody: the custodians (sealed file, PKCS #11 token, cloud key service) sign, verify and pin the halves of QED\'s own signing keys, and the web push adapter\'s keys are fixed by RFC 8292 and RFC 8291; the composite\'s halves are never signed alone (O-34)',
  'test-double': 'a stand-in for tests, rehearsals or the labelled demonstration issuer: never a person\'s key (inventory row 38)',
}

function files(app: string): string[] {
  const out: string[] = []
  const walk = (d: string): void => {
    let names: string[]
    try { names = readdirSync(d) } catch { return }
    for (const n of names) {
      const p = join(d, n)
      let st
      try { st = statSync(p) } catch { continue }
      if (st.isDirectory()) { if (!SKIP_DIRS.has(n) && !(n === 'lib' && /[\\/]chain[\\/]/.test(p))) walk(p) } else if (/\.(ts|tsx|mts|mjs|cjs|sol)$/.test(n) && !/\.(test|spec)\.(ts|tsx|mjs)$/.test(n) && !/\.t\.sol$/.test(n) && !/\.d\.ts$/.test(n) && !SCANNERS.has(n)) out.push(p)
    }
  }
  for (const r of ROOTS) walk(join(app, r))
  return out.sort()
}

const NODE_ASYMMETRIC = ['generateKeyPairSync', 'generateKeyPair', 'createSign', 'createVerify', 'sign', 'verify', 'diffieHellman', 'createECDH', 'createDiffieHellman', 'encapsulate', 'decapsulate', 'publicEncrypt', 'privateDecrypt', 'privateEncrypt', 'publicDecrypt', 'X509Certificate']
const VIEM_SIGNING = ['privateKeyToAccount', 'generatePrivateKey', 'signMessage', 'signTypedData', 'recoverMessageAddress', 'recoverAddress', 'recoverTypedDataAddress', 'verifyTypedData', 'verifyMessage']

/** The kinds of public-key cryptography one file's text uses. Post-quantum kinds start with "pq:". */
export function algorithmsIn(text: string, isSolidity = false): string[] {
  const found = new Set<string>()
  const crypto = /from\s*["'](node:)?crypto["']|import\(\s*["'](node:)?crypto["']\s*\)|require\(\s*["'](node:)?crypto["']\s*\)/.test(text)
  if (/from\s*["']crypto["']|import\(\s*["'](node:)?crypto["']\s*\)|require\(\s*["'](node:)?crypto["']\s*\)|import\s+\*\s+as\s+\w+\s+from\s*["']node:crypto["']|import\s+\w+\s+from\s*["']node:crypto["']/.test(text)) found.add('node:crypto, by a namespace, a dynamic import, require or the bare name')
  for (const imp of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']node:crypto["']/g)) {
    for (const raw of imp[1]!.split(',')) { const n = raw.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]!.trim(); if (NODE_ASYMMETRIC.includes(n)) found.add(`node:crypto.${n}`) }
  }
  if (crypto || /crypto\.subtle/.test(text)) {
    for (const m of text.matchAll(/generateKeyPair(?:Sync)?\(\s*["']([a-z0-9-]+)["']/g)) found.add(m[1]!.startsWith('ml-') || m[1]!.startsWith('slh-') ? `pq:${m[1]}` : `key type ${m[1]}`)
    for (const m of text.matchAll(/asymmetricKeyType\s*(?:===|!==|:)\s*["']([a-z0-9-]+)["']/g)) found.add(m[1]!.startsWith('ml-') || m[1]!.startsWith('slh-') ? `pq:${m[1]}` : `key type ${m[1]}`)
    for (const m of text.matchAll(/namedCurve\s*:\s*["']([A-Za-z0-9-]+)["']/g)) found.add(`curve ${m[1]}`)
  }
  for (const m of text.matchAll(/["'](ml-kem-(?:512|768|1024)|ml-dsa-(?:44|65|87)|slh-dsa-(?:sha2|shake)-(?:128|192|256)[sf])["']/g)) found.add(`pq:${m[1]}`)
  if (/crypto\.subtle\.(sign|verify|generateKey|deriveBits|deriveKey|importKey|encapsulate\w*|decapsulate\w*)\b/.test(text) && /["'](ECDSA|ECDH|Ed25519|X25519|RSASSA-PKCS1-v1_5|RSA-PSS|RSA-OAEP|ML-KEM-\d+|ML-DSA-\d+)["']/.test(text)) for (const m of text.matchAll(/["'](ECDSA|ECDH|Ed25519|X25519|RSASSA-PKCS1-v1_5|RSA-PSS|RSA-OAEP|ML-KEM-\d+|ML-DSA-\d+)["']/g)) found.add(m[1]!.startsWith('ML-') ? `pq:webcrypto ${m[1]}` : `webcrypto ${m[1]}`)
  for (const m of text.matchAll(/["']@noble\/(curves|post-quantum)\/([a-z0-9-]+)(\.js)?["']/g)) found.add(m[1] === 'post-quantum' ? `pq:@noble/post-quantum/${m[2]}` : `@noble/curves/${m[2]}`)
  if (/["']@simplewebauthn\/(server|browser)(\/[a-z]+)?["']/.test(text)) found.add('WebAuthn (@simplewebauthn)')
  if (/from\s*["']viem(\/accounts|\/utils)?["']/.test(text)) for (const n of VIEM_SIGNING) if (new RegExp(`\\b${n}\\b`).test(text)) found.add(`viem.${n}`)
  if (isSolidity) { if (/\becrecover\b|\bECDSA\b|SignatureChecker/.test(text)) found.add('solidity secp256k1 signatures'); if (/\bP256\b/.test(text)) found.add('solidity P-256 (EIP-7951)') }
  for (const m of text.matchAll(/minVersion\s*:\s*["'](TLSv1(?:\.[0-3])?)["']/g)) found.add(`TLS minVersion ${m[1]}`)
  if (/\becdhCurve\s*:/.test(text)) found.add('TLS ecdhCurve')
  if (/\bcreateHttpsServer\b|\bhttps\.createServer\b|\btls\.createServer\b|\btls\.connect\b|from\s*["']node:(tls|https)["']/.test(text)) found.add('TLS')
  return [...found].sort()
}

/** Every file of QED's own code that uses public-key cryptography, with what it uses. */
export function discover(app: string): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const f of files(app)) {
    const a = algorithmsIn(readFileSync(f, 'utf8'), f.endsWith('.sol'))
    if (a.length) out[relative(app, f).split('\\').join('/')] = a
  }
  return out
}

export interface Listing { reason: string; uses: string[]; why: string }
export interface AlgorithmList { about?: string; compositeHalves?: string[]; files: Record<string, Listing> }
/** Each difference between the code and the list, as a sentence naming the file and the algorithm. */
export function compare(found: Record<string, string[]>, list: AlgorithmList): string[] {
  const out: string[] = []
  for (const [f, uses] of Object.entries(found)) {
    const pq = uses.filter((u) => u.startsWith('pq:'))
    if (HYBRID_MODULE.includes(f)) { if (list.files[f]) out.push(`${f} is the hybrid module and is not listed as a classical use`); continue }
    if (pq.length && !(list.compositeHalves ?? []).includes(f)) out.push(`${f} uses ${pq.map((u) => u.slice(3)).join(', ')} outside the hybrid module (server/pq.ts): a post-quantum algorithm is never used alone`)
    const classical = uses.filter((u) => !u.startsWith('pq:'))
    if (!classical.length) continue
    const l = list.files[f]
    if (!l) { out.push(`${f} uses ${classical.join(', ')}, a classical public-key use that docs/crypto-algorithms.json does not list with its reason`); continue }
    if (!REASONS[l.reason]) out.push(`${f} is listed with the reason "${l.reason}", which is not one of: ${Object.keys(REASONS).join(', ')}`)
    if (!l.why || l.why.length < 20) out.push(`${f} is listed without saying why`)
    for (const u of classical) if (!l.uses.includes(u)) out.push(`${f} uses ${u}, which its listing does not name`)
    for (const u of l.uses) if (!classical.includes(u)) out.push(`${f} is listed with ${u}, which it no longer uses`)
  }
  for (const f of Object.keys(list.files)) if (!found[f] || !found[f]!.some((u) => !u.startsWith('pq:'))) out.push(`${f} is listed but uses no classical public-key cryptography now (or was moved)`)
  return out
}

export const listPath = (app: string): string => join(app, 'docs', 'crypto-algorithms.json')
if (import.meta.main) {
  const app = join(import.meta.dirname, '..')
  const found = discover(app)
  if (process.argv.includes('--check')) {
    const diff = compare(found, JSON.parse(readFileSync(listPath(app), 'utf8')) as AlgorithmList)
    console.log(diff.length ? diff.join('\n') : `Every public-key use is the hybrid module's or is listed with its reason: ${Object.keys(found).length} files.`)
    process.exit(diff.length ? 1 : 0)
  }
  console.log(JSON.stringify(found, null, 1))
}
