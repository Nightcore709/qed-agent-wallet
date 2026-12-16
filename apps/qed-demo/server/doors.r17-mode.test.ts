/**
 * R17 MODE lane, R4-3: in a sandbox or live store a refusal happens AT THE DOOR, before any side effect; the ledger guard is the last line and never the first.
 * One table (server/mode.ts DOORS) names the doors to every outside posting site; each is exercised here against a sandbox store.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { canonicalAddress } from '../shared/instrument.ts'
import { routeTable, startApi } from './api.ts'
import { routeRefusal } from './door.ts'
import { chainBooksSchedule, syncChainBooks } from './chain-books.ts'
import { loadConfig, openDb, type Db } from './core.ts'
import { createAction, getAction, stepAction, stepAllActions } from './execute.ts'
import { openHousehold, emptySetup } from './household.ts'
import { balance, NoPartnerBacking, verifyLedger } from './ledger.ts'
import { bindStoreMode, classifyRoute, DOORS, doorFor, LEDGER_SITES } from './mode.ts'
import { FakeChain, FakeRail } from './rail-fake.ts'
import { saveVault } from './rail.ts'
import { testKeys } from './key-fixture.ts'
import { makeKit, type Kit } from './testkit.ts'
import { authenticatorFor, signIn } from '../scripts/lib/passkey-client.ts'

type J = Record<string, any>
const PW = 'a long enough pass phrase for this test'
const ZERO = { bank: 0, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }
const MONEY_TABLES = /action|order|fill|hold|approval|entr|posting|receipt|program|run|xb_|fx_|netting|clearing|chain_|earn_|escrow|quote|proposal|payment|vault|rail/i
const snapshot = (db: Db): Record<string, number> => Object.fromEntries(db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND LOWER(name) NOT LIKE LOWER('sqlite_%')").filter((t) => MONEY_TABLES.test(t.name)).map((t) => [t.name, db.get<{ n: number }>(`SELECT COUNT(*) n FROM "${t.name}"`)!.n]))

describe('the door table', () => {
  it('has a door for every outside kind of the ledger table, and each door has a way in', () => {
    const outside = Object.values(LEDGER_SITES).flatMap((s) => Object.entries(s.kinds).filter(([, v]) => v.cls === 'outside-paper').map(([k]) => k))
    const covered = new Set(DOORS.flatMap((d) => d.kinds))
    expect(outside.filter((k) => !covered.has(k))).toEqual([])
    for (const d of DOORS) { expect(d.routes.length + d.steps.length, d.id).toBeGreaterThan(0); expect(d.kinds.length, d.id).toBeGreaterThan(0) }
    expect(doorFor('POST', '/api/actions/preview')?.id).toBe('orders-and-payments')
    expect(doorFor('POST', '/api/vault/proposals/abc/execute')?.id).toBe('wallet-and-vault')
    expect(doorFor('GET', '/api/actions/preview')).toBeNull()
    expect(doorFor('POST', '/api/session')).toBeNull()
  })
})

describe('over HTTP in a sandbox store: refused at the door, nothing written', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-doors-'))
  const PORT = 20000 + Math.floor(Math.random() * 20000), DB = join(dir, 'qed.db')
  let api: ReturnType<typeof startApi>
  beforeAll(() => { api = startApi(loadConfig({ QED_DB: DB, QED_API_PORT: String(PORT), QED_MONEY_MODE: 'sandbox' })) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })
  function client() {
    let cookie = '', csrf = ''
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`http://127.0.0.1:${PORT}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': csrf } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
      const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]!
      const json = (await res.json().catch(() => ({}))) as J
      if (typeof json.csrf === 'string') csrf = json.csrf
      return { status: res.status, json }
    }
    return { call, ok: async (m: string, p: string, b?: unknown) => { const r = await call(m, p, b); if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status} ${JSON.stringify(r.json)}`); return r.json } }
  }
  let pk: ReturnType<typeof client>
  beforeAll(async () => {
    const first = client(), key = authenticatorFor(PORT)
    await first.ok('POST', '/api/auth/signup', { handle: 'door-owner', password: PW, displayName: 'Door' })
    const b = await first.ok('POST', '/api/security/passkeys/begin')
    await first.ok('POST', '/api/security/passkeys/finish', { challengeId: b.challengeId, response: key.create(b.options) })
    pk = client(); await signIn(pk.ok, key)
    await pk.ok('POST', '/api/household', emptySetup())
  })
  const dbSnapshot = (): Record<string, number> => { const db = openDb(DB); try { return snapshot(db) } finally { db.close() } }

  it('an order placed through the route is refused at the door: no order, no fill, no hold, no approval, no action', async () => {
    const before = dbSnapshot()
    const r = await pk.call('POST', '/api/actions/preview', { kind: 'order', venue: 'paper-crypto', params: { instrumentId: 'coindcx:BTCINR', side: 'buy', amount: '100000' } })
    expect(r.status).toBe(409)
    expect(r.json.error).toMatchObject({ code: 'no_partner_backing', message: expect.stringContaining('money arrives only from a linked account or a pay-in') })
    expect(dbSnapshot()).toEqual(before)
    const db = openDb(DB)
    try { for (const t of ['actions', 'approvals', 'holds', 'pv_orders', 'pv_fills']) expect(db.get<{ n: number }>(`SELECT COUNT(*) n FROM ${t}`)!.n, t).toBe(0) } finally { db.close() }
  })

  it('POST /api/vault/setup, which mints an opening grant of test tokens, is refused at the door: no vault, no chain, no entry', async () => {
    const before = dbSnapshot()
    const r = await pk.call('POST', '/api/vault/setup', {})
    expect(r.status).toBe(409); expect(r.json.error?.code).toBe('no_partner_backing')
    expect(dbSnapshot()).toEqual(before)
  })
  // every changing route of the API that is behind a door, read from the route table so that a route added later is covered (R5-2)
  const walked = routeTable().filter((r) => r.method !== 'GET').map((r) => ({ method: r.method, path: r.path })).filter((r) => classifyRoute(r.method, r.path.replace(/:[a-zA-Z]+/g, 'x'))?.kind === 'door')
  it('the walk finds the wallet routes the first review named', () => {
    const paths = walked.map((r) => `${r.method} ${r.path}`)
    for (const p of ['POST /api/vault/setup', 'POST /api/vault/approvals/:id/sign', 'POST /api/vault/scheduled/:id/apply', 'POST /api/vault/claims/release', 'POST /api/vault/ownership/transfer', 'POST /api/vault/language/:fn', 'POST /api/bounties/:id/claims', 'POST /api/bounties/:id/settle', 'POST /api/clearing/claims', 'POST /api/clearing/claims/:hash/accept', 'POST /api/earn/chain/milestones/:id/accept', 'POST /api/revocations/:id/chain', 'POST /api/chain-books/closing']) expect(paths, p).toContain(p)
  })
  it('a route that moves no money passes the door; a sign-in or settings route does too', async () => {
    const bills = await pk.call('POST', '/api/bills', {})
    expect(bills.json.error?.code).not.toBe('no_partner_backing')
    const prof = await pk.call('PATCH', '/api/profile', {})
    expect(prof.json.error?.code).not.toBe('no_partner_backing')
  })
  it('a changing route classified nowhere is refused in a sandbox store (default deny) and not in a paper store', () => {
    const sandbox = openDb(':memory:'); bindStoreMode(sandbox, 'sandbox'); const paper = openDb(':memory:'); bindStoreMode(paper, 'paper')
    expect(routeRefusal(sandbox, 'POST', '/api/brand-new-route')).toMatchObject({ code: 'no_partner_backing', door: 'unclassified' })
    expect(routeRefusal(paper, 'POST', '/api/brand-new-route')).toBeNull()
    expect(routeRefusal(sandbox, 'POST', '/api/bills')).toBeNull()
    expect(routeRefusal(sandbox, 'POST', '/api/vault/setup')).toMatchObject({ door: 'wallet-and-vault' })
  })
  for (const { method, path } of walked) {
    it(`${method} ${path} is refused with the typed refusal and writes nothing`, async () => {
      const before = dbSnapshot()
      const r = await pk.call(method, path.replace(/:[a-zA-Z]+/g, 'x'), {})
      expect(r.status, `${method} ${path}`).toBe(409)
      expect(r.json.error?.code, `${method} ${path}`).toBe('no_partner_backing')
      expect(dbSnapshot()).toEqual(before)
    })
  }
})

function sandboxKit(): Kit {
  const kit = makeKit({ user: false })
  bindStoreMode(kit.db, 'sandbox')
  for (const id of ['usr_a', 'usr_b']) { kit.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, id, id, 'x', kit.clock.now()); openHousehold(kit.db, id, ZERO, {}, kit.clock.now(), 'sandbox') }
  return kit
}
const order = { instrumentId: 'coindcx:BTCINR', side: 'buy', amount: '100000' }
const insertAction = (k: Kit, id: string, user: string, kind: 'order' | 'payment', params: unknown): void => { k.db.run('INSERT INTO actions (id, user_id, origin, kind, venue, economic_id, state, params_json, policy_json, times_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', id, user, 'owner', kind, kind === 'order' ? 'paper-crypto' : 'paper-rail', `eco-${id}`, 'planned', JSON.stringify(params), '{}', '{}', k.clock.now(), k.clock.now()) }

describe('the action engine refuses at submission and again in its policy step', () => {
  it('createAction in a sandbox store throws the typed refusal before an action row, a hold or an approval is touched', () => {
    const k = sandboxKit()
    const before = snapshot(k.db)
    for (const [kind, params] of [['order', order], ['order', { ...order, side: 'sell' }], ['payment', { payeeHandle: 'x@paper', payeeName: 'X', amount: '100', purpose: 'spend' }]] as const)
      expect(() => createAction(k.ctx, { userId: 'usr_a', origin: 'owner', kind, venue: kind === 'order' ? 'paper-crypto' : 'paper-rail', economicId: `e-${kind}-${Math.random()}`, params: params as never, approvalId: 'appr_x' }), kind).toThrow(NoPartnerBacking)
    expect(snapshot(k.db)).toEqual(before)
  })
  it('a venue takes no order in a sandbox store', () => {
    const k = sandboxKit()
    expect(() => k.venues.crypto.submit({ clientRef: 'c1', instrumentId: 'coindcx:BTCINR', side: 'buy', amount: '100000' } as never)).toThrow(NoPartnerBacking)
    expect(() => k.venues.rail.submit({ clientRef: 'p1', payeeHandle: 'x@paper', amount: '1' } as never)).toThrow(NoPartnerBacking)
  })
  it('two households with one refused action each: the policy step refuses each with plain words, and the second\'s work still runs', async () => {
    const k = sandboxKit()
    insertAction(k, 'act_one', 'usr_a', 'order', order)
    insertAction(k, 'act_two', 'usr_b', 'payment', { payeeHandle: 'x@paper', payeeName: 'X', amount: '100', purpose: 'spend' })
    const before = snapshot(k.db)
    const n = await stepAllActions(k.ctx)
    expect(n).toBe(2)
    for (const id of ['act_one', 'act_two']) {
      const a = getAction(k.db, id)!
      expect(a.state, id).toBe('blocked')
      expect(a.error, id).toContain('money arrives only from a linked account or a pay-in')
      expect(a.approval_id).toBeNull()
    }
    for (const t of ['holds', 'pv_orders', 'pv_fills', 'approvals']) expect(snapshot(k.db)[t] ?? 0, t).toBe(before[t] ?? 0)
    expect(k.db.get<{ n: number }>("SELECT COUNT(*) n FROM audit WHERE action = 'action.refused-no-partner'")!.n).toBe(2)
    expect(verifyLedger(k.db, 'usr_a')).toEqual([])
  })
  it('stepAction itself refuses an action that is not finished, in any state, before it plans, holds or submits', async () => {
    const k = sandboxKit()
    insertAction(k, 'act_x', 'usr_a', 'order', order)
    k.db.run("UPDATE actions SET state = 'working' WHERE id = 'act_x'")
    const a = await stepAction(k.ctx, 'act_x')
    expect(a.state).toBe('blocked')
  })
})

describe('the chain-books sync with movements waiting', () => {
  const fake = new FakeRail()
  const folders: string[] = []
  const keys = testKeys((() => { const d = mkdtempSync(join(tmpdir(), 'qed-doors-keys-')); folders.push(d); return d })())
  const keyBefore = process.env.QED_KEY_DIR
  beforeAll(async () => { process.env.QED_KEY_DIR = keys.dir; await fake.start() })
  afterAll(async () => { await fake.stop(); if (keyBefore === undefined) delete process.env.QED_KEY_DIR; else process.env.QED_KEY_DIR = keyBefore; for (const d of folders) rmSync(d, { recursive: true, force: true }) })
  beforeEach(() => fake.reset())
  const CFG = { dbPath: '/nowhere/qed.db' }
  const vaultFor = (db: Db, userId: string, now: number): FakeChain => {
    saveVault(db, userId, { railId: 'qed-books-000001', request: { workspaceId: 'qed-books-000001', owner: { signers: [], threshold: 1 }, rpIdHash: `0x${'00'.repeat(32)}`, origin: 'http://localhost:5175' }, credentialIds: [], createdAt: now } as never)
    return fake.addChain('qed-books-000001', Math.floor(now / 1000) - 3600)
  }
  it('records each refusal once, books nothing, moves its cursor and does not stall; a second sync repeats nothing', async () => {
    const k = sandboxKit()
    const c = vaultFor(k.db, 'usr_a', k.clock.now())
    c.tx([c.grant('treasury', 100_000n), c.grant('owner-account', 50_000n)], { jobId: 'job-provision' })
    c.tx([c.pay(350n)], { jobId: 'job-pay' })
    c.mine(2)
    k.clock.advance(60_000)
    const first = await syncChainBooks(CFG, k.db, 'usr_a', k.clock.now())
    expect(first).toMatchObject({ state: 'synced', posted: 0 })
    expect(first.refused).toBeGreaterThanOrEqual(3)
    const lines = () => k.db.get<{ n: number }>("SELECT COUNT(*) n FROM audit WHERE action = 'chain-books.movement-refused'")!.n
    expect(lines()).toBe(first.refused)
    expect(k.db.get<{ n: number }>("SELECT COUNT(*) n FROM entries WHERE LOWER(kind) LIKE LOWER('chain-%')")!.n).toBe(0)
    const cursor = k.db.get<{ cursor_block: number }>('SELECT cursor_block FROM chain_books WHERE user_id = ?', 'usr_a')!.cursor_block
    expect(cursor).toBeGreaterThanOrEqual(0)
    const second = await syncChainBooks(CFG, k.db, 'usr_a', k.clock.now())
    expect(second).toMatchObject({ state: 'synced', posted: 0, refused: 0 })
    expect(lines()).toBe(first.refused)
    expect(await chainBooksSchedule(CFG, k.db, k.clock.now())).toBeTypeOf('string')
    expect(balance(k.db, 'usr_a', 'bank')).toBe(0n)
    expect(verifyLedger(k.db, 'usr_a')).toEqual([])
    void canonicalAddress
  })
})
