/**
 * ADR-6 decision 16 (test 13 of "What the tests show"): the inventory check by algorithm. The present tree passes; each
 * fixture the record names fails with a sentence naming the file and the algorithm: an Ed25519 key, createECDH, an
 * X25519 encapsulation, ML-DSA alone outside the hybrid module, a TLS 1.2 minimum, a dynamic import of node:crypto, and
 * cryptography under chain/accounts (a root the primitive inventory did not read). A listing the code no longer matches,
 * and a reason outside the closed list, fail too.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { algorithmsIn, compare, COMPOSITE_HALF_REASON, discover, HYBRID_MODULE, listPath, REASONS, type AlgorithmList } from '../scripts/crypto-algorithms.ts'

const app = join(import.meta.dirname, '..')
const list = JSON.parse(readFileSync(listPath(app), 'utf8')) as AlgorithmList
const found = discover(app)
/** The tree as it is, with one more file of the given text. */
const withFile = (path: string, text: string): string[] => compare({ ...found, [path]: algorithmsIn(text, path.endsWith('.sol')) }, list)

describe('the inventory check by algorithm', () => {
  it('passes on the tree as it is: every classical use is listed with a reason from the closed list', () => {
    expect(compare(found, list)).toEqual([])
    for (const l of Object.values(list.files)) expect(Object.keys(REASONS)).toContain(l.reason)
  })
  it('reads the roots the primitive inventory missed: chain/accounts and the scripts under chain/', () => {
    expect(found['chain/accounts/webauthn.ts']).toContain('node:crypto.createECDH')
    expect(Object.keys(found).some((f) => f.startsWith('chain/scripts/'))).toBe(true)
  })
  it('the hybrid module is the only place a post-quantum algorithm appears', () => {
    for (const [f, uses] of Object.entries(found)) if (uses.some((u) => u.startsWith('pq:'))) expect([...HYBRID_MODULE, ...(list.compositeHalves ?? [])]).toContain(f)
    expect(found['server/pq.ts']).toEqual(expect.arrayContaining(['pq:ml-kem-1024', 'pq:ml-dsa-65', 'pq:slh-dsa-sha2-192s']))
  })
  it('O-34: exactly the custody files and the KMS adapter may name ML-DSA-65, each for the composite half; a copy of their text elsewhere still fails', () => {
    expect([...(list.compositeHalves ?? [])].sort()).toEqual(['server/adapters/aws-kms/index.ts', 'server/custody/algorithms.ts', 'server/custody/router.ts', 'server/custody/sealed-file.ts'])
    expect(COMPOSITE_HALF_REASON).toBe('the ML-DSA-65 half of a composite key, signed by the custody provider; never alone')
    expect(withFile('server/custody/new-signer.ts', "import { generateKeyPairSync } from 'node:crypto'\nconst k = generateKeyPairSync('ml-dsa-65')").join('\n')).toMatch(/server\/custody\/new-signer\.ts uses ml-dsa-65 outside the hybrid module/)
  })
  const cases: [string, string, string, RegExp][] = [
    ['an Ed25519 key', 'server/new-signer.ts', "import { generateKeyPairSync, sign } from 'node:crypto'\nconst k = generateKeyPairSync('ed25519')", /server\/new-signer\.ts uses .*key type ed25519.*does not list with its reason/],
    ['createECDH', 'server/new-agree.ts', "import { createECDH } from 'node:crypto'\nconst e = createECDH('prime256v1')", /server\/new-agree\.ts uses node:crypto\.createECDH/],
    ['an X25519 encapsulation', 'server/new-kem.ts', "import { encapsulate, generateKeyPairSync } from 'node:crypto'\nconst k = generateKeyPairSync('x25519'); encapsulate(k.publicKey)", /server\/new-kem\.ts uses .*key type x25519.*node:crypto\.encapsulate/],
    ['ML-DSA alone outside the hybrid module', 'server/new-pq.ts', "import { generateKeyPairSync } from 'node:crypto'\nconst k = generateKeyPairSync('ml-dsa-65')", /server\/new-pq\.ts uses ml-dsa-65 outside the hybrid module/],
    ['a TLS 1.2 minimum', 'server/new-listener.ts', "import { createServer } from 'node:https'\nconst s = createServer({ minVersion: 'TLSv1.2' })", /server\/new-listener\.ts uses .*TLS minVersion TLSv1\.2/],
    ['a dynamic import of node:crypto', 'server/new-dynamic.ts', "const c = await import('node:crypto')\nc.sign(null, Buffer.alloc(1), key)", /server\/new-dynamic\.ts uses node:crypto, by a namespace, a dynamic import/],
    ['cryptography under chain/accounts', 'chain/accounts/new-helper.ts', "import { createSign } from 'node:crypto'\nexport const s = createSign('SHA256')", /chain\/accounts\/new-helper\.ts uses node:crypto\.createSign/],
    ['the bare name "crypto"', 'scripts/new-tool.ts', "import { verify } from 'crypto'", /scripts\/new-tool\.ts uses node:crypto, by a namespace, a dynamic import, require or the bare name/],
    ['a noble curve in the browser', 'src/lib/new-curve.ts', "import { ed25519 } from '@noble/curves/ed25519'", /src\/lib\/new-curve\.ts uses @noble\/curves\/ed25519/],
  ]
  for (const [what, path, text, sentence] of cases) {
    it(`fails on ${what}, naming the file and the algorithm`, () => {
      const diff = withFile(path, text)
      expect(diff.length).toBeGreaterThan(0)
      expect(diff.join('\n')).toMatch(sentence)
    })
  }
  it('fails on a listing the code no longer matches, and on a reason outside the closed list', () => {
    const stale: AlgorithmList = { files: { ...list.files, 'server/google.ts': { ...list.files['server/google.ts']!, uses: [...list.files['server/google.ts']!.uses, 'key type ec'] } } }
    expect(compare(found, stale).join('\n')).toMatch(/server\/google\.ts is listed with key type ec, which it no longer uses/)
    const badReason: AlgorithmList = { files: { ...list.files, 'server/google.ts': { ...list.files['server/google.ts']!, reason: 'convenient' } } }
    expect(compare(found, badReason).join('\n')).toMatch(/server\/google\.ts is listed with the reason "convenient", which is not one of/)
    const gone: AlgorithmList = { files: { ...list.files, 'server/nothing.ts': { reason: 'chain', uses: ['viem.signMessage'], why: 'a file that was moved away long ago' } } }
    expect(compare(found, gone).join('\n')).toMatch(/server\/nothing\.ts is listed but uses no classical public-key cryptography now/)
  })
})
