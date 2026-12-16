/**
 * The bank-link token store: sealed with household, provider and connection in the AAD; rotation never leaves none (a crash between the new write and the old drop, a torn new
 * write); removal leaves nothing readable; a copy under another household is refused; the token is in no error, no listing, no file in the clear; only the worker reads.
 */
import { existsSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { userInfo } from 'node:os'
import { inspect } from 'node:util'
import { afterAll, describe, expect, it } from 'vitest'
import { ConnectionTokens, outboxWorkerGrant, type TokenRef } from './connection-tokens.ts'
import { removeScratch, scratchDir, walletKeyring } from './test-support.ts'

afterAll(removeScratch)
const REF: TokenRef = { household: 'hh_alice', provider: 'plaid', connection: 'conn-1' }
const ME = userInfo().username
const grant = outboxWorkerGrant('outbox-worker', { workerUser: ME })
const SECRET = 'access-sandbox-0123456789-abcdef'
function world(onStep?: ConstructorParameters<typeof ConnectionTokens>[0]['onStep']) {
  const root = scratchDir('tokens')
  const dir = join(root, 'tokens')
  const sealer = walletKeyring(root)
  return { root, dir, store: new ConnectionTokens({ dir, sealer, ...(onStep ? { onStep } : {}) }), reopen: () => new ConnectionTokens({ dir, sealer }), sealer }
}
const files = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.tok')) : [])

describe('sealing', () => {
  it('stores a token sealed (not in the clear on disk), reads it back for the worker, and refuses a second put', () => {
    const { store, dir } = world()
    store.put(REF, SECRET)
    expect(store.read(REF, grant)).toBe(SECRET)
    for (const f of files(dir)) expect(readFileSync(join(dir, f)).includes(Buffer.from(SECRET))).toBe(false)
    expect(() => store.put(REF, 'another-token-0001')).toThrow(expect.objectContaining({ code: 'exists' }))
  })
  it('refuses refs and tokens that are not in their forms, with errors that name no token', () => {
    const { store } = world()
    for (const bad of [{ ...REF, household: '../x' }, { ...REF, provider: 'Plaid' }, { ...REF, connection: '' }]) expect(() => store.put(bad, SECRET)).toThrow(expect.objectContaining({ code: 'bad_ref' }))
    expect(() => store.put(REF, '')).toThrow(expect.objectContaining({ code: 'bad_token' }))
    expect(() => store.put(REF, 'line\nbreak')).toThrow(expect.objectContaining({ code: 'bad_token' }))
    try { store.put(REF, `${SECRET}\n`) } catch (e) { expect(String((e as Error).message)).not.toContain(SECRET) }
  })
  it('a copy under another household, provider or connection is refused (the context binds all three)', () => {
    const { store, dir } = world()
    store.put(REF, SECRET)
    const src = files(dir)[0]!
    for (const other of [{ ...REF, household: 'hh_bob' }, { ...REF, provider: 'truelayer' }, { ...REF, connection: 'conn-2' }]) {
      const before = new Set(files(dir))
      store.put(other, 'placeholder-token-0001') // learn where the other ref lives, then overwrite its file with the first one's sealed bytes
      const dst = files(dir).find((f) => !before.has(f))!
      writeFileSync(join(dir, dst), readFileSync(join(dir, src)))
      expect(() => store.read(other, grant)).toThrow(expect.objectContaining({ code: 'tampered' }))
    }
    expect(store.read(REF, grant)).toBe(SECRET)
  })
})

describe('rotation never leaves none', () => {
  it('rotates: the new token is read and the old is gone', () => {
    const { store, dir } = world()
    store.put(REF, 'refresh-1-aaaaaaaa'); store.rotate(REF, 'refresh-2-bbbbbbbb')
    expect(store.read(REF, grant)).toBe('refresh-2-bbbbbbbb')
    expect(files(dir)).toHaveLength(1)
  })
  it('a crash after the new token is committed and before the old is dropped: one usable token (the new), the old left for recover(), nothing lost', () => {
    const w = world((s) => { if (s === 'new-committed') throw new Error('killed') })
    w.store.put(REF, 'refresh-1-aaaaaaaa')
    expect(() => w.store.rotate(REF, 'refresh-2-bbbbbbbb')).toThrow('killed')
    expect(files(w.dir)).toHaveLength(2)
    const after = w.reopen() // a fresh process
    expect(after.read(REF, grant)).toBe('refresh-2-bbbbbbbb')
    after.recover(REF)
    expect(files(w.dir)).toHaveLength(1)
    expect(after.read(REF, grant)).toBe('refresh-2-bbbbbbbb')
  })
  it('a crash BEFORE the new token is written leaves the old one untouched', () => {
    const w = world()
    w.store.put(REF, 'refresh-1-aaaaaaaa')
    const broken = new ConnectionTokens({ dir: w.dir, sealer: { encrypt: () => { throw new Error('killed before write') }, decrypt: (b, c) => w.sealer.decrypt(b, c) } })
    expect(() => broken.rotate(REF, 'refresh-2-bbbbbbbb')).toThrow('killed before write')
    expect(w.reopen().read(REF, grant)).toBe('refresh-1-aaaaaaaa')
  })
  it('a torn new file (a write cut short) falls back to the older token; recover() clears it', () => {
    const w = world((s) => { if (s === 'new-committed') throw new Error('killed') })
    w.store.put(REF, 'refresh-1-aaaaaaaa')
    expect(() => w.store.rotate(REF, 'refresh-2-bbbbbbbb')).toThrow('killed')
    const newest = files(w.dir).sort().at(-1)!
    writeFileSync(join(w.dir, newest), readFileSync(join(w.dir, newest)).subarray(0, 20)) // torn
    const after = w.reopen()
    expect(after.read(REF, grant)).toBe('refresh-1-aaaaaaaa')
    after.recover(REF)
    expect(files(w.dir)).toHaveLength(1)
    expect(after.read(REF, grant)).toBe('refresh-1-aaaaaaaa')
  })
  it('rotating a connection with no token is refused', () => { expect(() => world().store.rotate(REF, 'x-token-00000001')).toThrow(expect.objectContaining({ code: 'no_token' })) })
})

describe('one writer for rotation', () => {
  it('a rotation started while another holds the connection is refused (busy), and the generations stay unique; a lock left by a dead process is taken over', () => {
    let inner: unknown = null
    let w!: ReturnType<typeof world>
    w = world((s) => { if (s === 'new-committed' && inner === null) { try { w.reopen().rotate(REF, 'refresh-9-concurrent') } catch (e) { inner = e } } })
    w.store.put(REF, 'refresh-1-aaaaaaaa')
    w.store.rotate(REF, 'refresh-2-bbbbbbbb')
    expect(inner).toMatchObject({ code: 'busy' })
    expect(w.store.read(REF, grant)).toBe('refresh-2-bbbbbbbb')
    expect(files(w.dir)).toHaveLength(1)
    const lock = readdirSync(w.dir, { recursive: true }).map(String).find((f) => f.endsWith('.lock'))
    expect(lock).toBeUndefined() // released
  })
  it('the lock is a lease: a fresh lock blocks even if its process is gone (a reused pid cannot fool it); one past its lease is taken over', () => {
    const w = world()
    w.store.put(REF, 'refresh-1-aaaaaaaa')
    const folder = readdirSync(w.dir, { recursive: true }).map(String).find((f) => f.endsWith('.tok'))!.split('/').slice(0, -1).join('/')
    const lock = join(w.dir, folder, '.lock')
    writeFileSync(lock, 'someone-else')
    expect(() => w.store.rotate(REF, 'refresh-2-bbbbbbbb')).toThrow(expect.objectContaining({ code: 'busy' }))
    const old = new Date(Date.now() - 120_000); utimesSync(lock, old, old)
    w.store.rotate(REF, 'refresh-2-bbbbbbbb')
    expect(w.store.read(REF, grant)).toBe('refresh-2-bbbbbbbb')
  })
})

describe('removal leaves nothing readable', () => {
  it('remove() withdraws one connection (every generation, its folders); the others stay; the household folder goes with the last', () => {
    const { store, dir } = world()
    const other = { ...REF, connection: 'conn-2' }
    store.put(REF, SECRET); store.put(other, 'other-token-00000001'); store.rotate(REF, 'refresh-2-bbbbbbbb')
    store.remove(REF)
    expect(store.has(REF)).toBe(false)
    expect(() => store.read(REF, grant)).toThrow(expect.objectContaining({ code: 'no_token' }))
    expect(store.read(other, grant)).toBe('other-token-00000001')
    store.remove(other)
    expect(readdirSync(dir)).toEqual([])
  })
  it('removeHousehold() removes every connection of one household and none of another\'s', () => {
    const { store, dir } = world()
    store.put(REF, SECRET); store.put({ ...REF, provider: 'truelayer' }, 'tl-token-0000001'); store.put({ ...REF, household: 'hh_bob' }, 'bob-token-00000001')
    store.removeHousehold('hh_alice')
    expect(store.has(REF)).toBe(false); expect(store.has({ ...REF, provider: 'truelayer' })).toBe(false)
    expect(store.read({ ...REF, household: 'hh_bob' }, grant)).toBe('bob-token-00000001')
    expect(files(dir)).toHaveLength(1)
  })
  it('the bytes of a removed token are not left on disk in any file under the store', () => {
    const { store, dir } = world()
    store.put(REF, SECRET); store.remove(REF)
    expect(readdirSync(dir, { recursive: true })).toEqual([]) // no file, no folder: nothing to recover
  })
})

describe('the token goes nowhere else, and only the worker reads', () => {
  it('only the outbox worker\'s role gets a grant; the store serialises to nothing; errors and listings name no token', () => {
    expect(() => outboxWorkerGrant('api', { workerUser: ME })).toThrow(expect.objectContaining({ code: 'not_worker' }))
    expect(() => outboxWorkerGrant('outbox-worker', { workerUser: `${ME}-not-me` })).toThrow(expect.objectContaining({ code: 'not_worker' })) // the role name alone is not enough: the OS user must be the worker's
    const { store } = world()
    store.put(REF, SECRET)
    expect(JSON.stringify(store)).toBe('{}')
    expect(JSON.stringify(Object.getOwnPropertyNames(store))).not.toContain(SECRET)
    expect(inspect(store)).not.toContain(SECRET)
    for (const f of [() => store.read({ ...REF, connection: 'conn-9' }, grant), () => store.rotate({ ...REF, connection: 'conn-9' }, SECRET)]) { try { f() } catch (e) { expect(String((e as Error).message)).not.toContain(SECRET) } }
  })
  it('no non-test file but the worker and the connections flow imports the store, and the store imports no logger, outbox or audit module', () => {
    const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.name === 'node_modules' || e.name === 'data' ? [] : e.isDirectory() ? walk(join(d, e.name)) : /\.tsx?$/.test(e.name) ? [join(d, e.name)] : []))
    const importers = [...walk(join(APP, 'server')), ...walk(join(APP, 'scripts'))].filter((f) => !/\.test\.tsx?$/.test(f) && !f.endsWith('custody/connection-tokens.ts') && /connection-tokens\.ts['"]/.test(readFileSync(f, 'utf8'))).map((f) => relative(APP, f)).sort()
    expect(importers.filter((f) => !['server/outbox-worker.ts', 'server/worker-main.ts'].includes(f))).toEqual([])
  })
  it('the module has no log, console, audit or emit call, no import of one, and no error text built from anything but a fixed string: nothing in it can carry a token to a log or an error', () => {
    const APP2 = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
    const src = readFileSync(join(APP2, 'server/custody/connection-tokens.ts'), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
    expect(src).not.toMatch(/\bconsole\b|\blog\w*\(|\baudit\(|\bemit\(|process\.std(out|err)|\.\.\/(log|outbox|core|audit)/)
    const errors = [...src.matchAll(/new TokenError\(([^)]*)\)/g)].map((m) => m[1]!)
    expect(errors.length).toBeGreaterThan(5)
    for (const e of errors) expect(e, e).toMatch(/^'[^'$`]*', '[^'$`]*'$|^'[^'$`]*', message$|^code, message$/)
    expect(src).not.toMatch(/throw (?!new TokenError)/)
    expect(src).not.toMatch(/\$\{[^}]*token/i)
  })
  it('the store is private to its user: a folder of mode 700 that only the worker\'s OS user can enter; until the platform\'s separate users land this is the one real barrier', () => {
    const { store, dir } = world()
    store.put(REF, SECRET)
    expect(statSync(dir).mode & 0o777).toBe(0o700)
    for (const f of files(dir)) expect(statSync(join(dir, f)).mode & 0o777).toBe(0o600)
  })
})
