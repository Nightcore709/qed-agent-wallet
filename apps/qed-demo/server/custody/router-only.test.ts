/** Round 3: custodians enforce no purpose and no pin source of their own, so nothing may use one except through the router. No non-test file but `router.ts` imports a custodian. */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { removeScratch, scratchDir } from './test-support.ts'

afterAll(removeScratch)

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const CUSTODIANS = ['server/custody/sealed-file.ts', 'server/custody/pkcs11.ts', 'server/adapters/aws-kms/index.ts']
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return n === 'node_modules' || n === 'data' ? [] : statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) ? [p] : [] })
const importersOf = (target: string, files: string[]): string[] => files.filter((f) => {
  const rel = relative(APP, f)
  if (/\.test\.tsx?$/.test(rel) || CUSTODIANS.includes(rel)) return false
  return [...readFileSync(f, 'utf8').matchAll(/(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g)].some((m) => relative(APP, resolve(dirname(f), m[1]!)) === target.replace(/\.ts$/, '') || relative(APP, resolve(dirname(f), m[1]!)) === target)
}).map((f) => relative(APP, f)).sort()

describe('custodians are reached through the router only', () => {
  const files = [...walk(join(APP, 'server')), ...walk(join(APP, 'scripts')), ...walk(join(APP, 'sim'))]
  it('the only non-test importers of the sealed-file and PKCS#11 custodians are router.ts; nothing imports the KMS adapter but the worker\'s registry', () => {
    for (const c of ['server/custody/sealed-file.ts', 'server/custody/pkcs11.ts']) expect(importersOf(c, files), c).toEqual(['server/custody/router.ts'])
    expect(importersOf('server/adapters/aws-kms/index.ts', files)).toEqual(['server/adapters/registry.generated.ts'])
  })
  it('the check fails what it should: a made-up importer is found', () => {
    const fake = join(scratchDir('scan'), 'user.ts'); writeFileSync(fake, "import { SealedFileCustodian } from '../../../server/custody/sealed-file.ts'\n")
    expect(importersOf('server/custody/sealed-file.ts', [...files, fake]).length).toBe(2)
  })
})

describe('round 4: no export path reaches a raw custodian', () => {
  it('router.ts exports the router and a factory that returns a router; no export is a custodian class or an object that makes one', async () => {
    const mod = await import('./router.ts')
    expect(Object.keys(mod).sort()).toEqual(['CustodyRouter', 'buildCustody'])
    const root = scratchDir('factory')
    const { PinStore } = await import('./pin-store.ts')
    const { SealedFileCustodian } = await import('./sealed-file.ts')
    const { walletKeyring } = await import('./test-support.ts')
    const sealer = walletKeyring(root), pins = PinStore.memory()
    const admin = new SealedFileCustodian({ dir: `${root}/custody`, sealer, pins })
    const k = await admin.generate('rent/a', 'ed25519')
    const built = mod.buildCustody([{ kind: 'sealed-file', keyRef: 'rent/a', algorithm: 'ed25519', publicKeyHex: k.publicKeyHex, dir: `${root}/custody`, sealer, pins }])
    expect(built).toBeInstanceOf(mod.CustodyRouter)
    expect(built).not.toBeInstanceOf(SealedFileCustodian)
    // what the factory returns enforces the purpose and the pin: an unprefixed message is refused
    await expect(built.sign({ keyRef: 'rent/a', messageHex: '6162', idempotencyKey: 'sign:factory-0001' as never })).rejects.toMatchObject({ detail: { code: 'wrong_purpose' } })
    expect(Object.getOwnPropertyNames(built).filter((n) => /custodian/i.test(n) && (built as never as Record<string, unknown>)[n] instanceof SealedFileCustodian)).toEqual([])
  })
})
