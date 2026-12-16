/**
 * Cryptographic discovery against the inventory (R13 hardening; ASVS 5.0 V11.1.2, V11.1.3): every primitive QED's own code
 * uses is in docs/crypto-inventory.json with what it is for, and every file that uses one is listed with exactly what it
 * uses. A new use of cryptography fails here until the inventory (and docs/CRYPTO.md) say what it is. The check is shown
 * able to fail: a file it has not seen, and a primitive it cannot explain, are both reported.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { compare, discover, type Inventory, primitivesIn } from '../scripts/crypto-inventory.ts'

const app = join(import.meta.dirname, '..')
const inventory = JSON.parse(readFileSync(join(app, 'docs', 'crypto-inventory.json'), 'utf8')) as Inventory

describe('the cryptographic inventory', () => {
  it('matches what the code uses, file by file', () => {
    expect(compare(discover(app), inventory)).toEqual([])
  })

  it('reports a file it has not seen and a primitive it cannot explain (the check can fail)', () => {
    const found = { ...discover(app), 'server/new-feature.ts': ['node:crypto.createHash', 'node:crypto.pbkdf2'] }
    expect(compare(found, inventory)).toEqual(['server/new-feature.ts uses node:crypto.createHash, node:crypto.pbkdf2 and is not in the inventory', 'node:crypto.pbkdf2 is used but the inventory does not say what for'])
  })

  it('reads imports in both quote styles, renamed ones, WebCrypto and the WebAuthn and noble libraries', () => {
    expect(primitivesIn(`import { createHash, randomBytes as rb, type KeyObject } from "node:crypto"\nconst x = crypto.subtle.digest\nimport { p256 } from '@noble/curves/p256'\nimport { startRegistration } from '@simplewebauthn/browser'`))
      .toEqual(['@noble/curves/p256', '@simplewebauthn/browser', 'node:crypto.KeyObject', 'node:crypto.createHash', 'node:crypto.randomBytes', 'webcrypto.subtle'])
  })

  // R17 (security lane): the inventory's roots missed chain/accounts/webauthn.ts, chain/terms.ts and the scripts under chain/,
  // and its patterns knew only the static `from "node:crypto"` form.
  it('looks at the whole application, so no folder can fall outside it (chain/accounts, chain/terms.ts, chain/scripts)', () => {
    const found = discover(app)
    for (const f of ['chain/accounts/webauthn.ts', 'chain/terms.ts', 'chain/scripts/verify-vendored.mjs', 'chain/scripts/fork-cosigner.mjs', 'chain/zk-optional/enable.mjs', 'browser/support/r15.ts']) expect(Object.keys(found), f).toContain(f)
    expect(Object.keys(found).filter((f) => /^chain\/(vendor|third-party-source)\/|node_modules|\.test\.|\.t\.sol$/.test(f))).toEqual([])
  })

  it('reads every way of reaching node:crypto: dynamic import(), require, the bare name, export-from, a default import', () => {
    expect(primitivesIn(`const { createHash, randomBytes: rb } = await import('node:crypto')`)).toEqual(['node:crypto.createHash', 'node:crypto.randomBytes'])
    expect(primitivesIn(`const { createHmac } = require("node:crypto")`)).toEqual(['node:crypto.createHmac'])
    expect(primitivesIn(`const h = (await import('node:crypto')).createHash('sha256')`)).toEqual(['node:crypto.createHash'])
    expect(primitivesIn(`const h = require('crypto').createHash('sha256')`)).toEqual(['node:crypto.createHash'])
    expect(primitivesIn(`const c = require('node:crypto'); c.sign(null, d, k)`)).toEqual(['node:crypto.*'])
    expect(primitivesIn(`const c = await import('crypto')`)).toEqual(['node:crypto.*'])
    expect(primitivesIn(`import { createHash } from 'crypto'`)).toEqual(['node:crypto.createHash'])
    expect(primitivesIn(`import crypto from 'node:crypto'`)).toEqual(['node:crypto.*'])
    expect(primitivesIn(`import crypto, { createHash } from 'node:crypto'`)).toEqual(['node:crypto.*', 'node:crypto.createHash'])
    expect(primitivesIn(`export { createHash } from 'node:crypto'`)).toEqual(['node:crypto.createHash'])
    expect(primitivesIn(`import type { KeyObject } from 'node:crypto'`)).toEqual(['node:crypto.KeyObject'])
    expect(primitivesIn(`const { privateKeyToAccount } = await import('viem/accounts')`)).toEqual(['viem.privateKeyToAccount'])
    expect(primitivesIn(`const { p256 } = await import('@noble/curves/p256')`)).toEqual(['@noble/curves/p256'])
    // an unrelated block before a destructuring must not be read as its names
    expect(primitivesIn(`const p = person(key)\nconst s = p.passkey\nconst { createPrivateKey } = await import('node:crypto')`)).toEqual(['node:crypto.createPrivateKey'])
    expect(primitivesIn(`import { thing } from './crypto-helpers.ts'\nconst x = require('./crypto')`)).toEqual([])
  })
})
