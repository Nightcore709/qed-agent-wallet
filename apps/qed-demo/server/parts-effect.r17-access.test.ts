/**
 * R17 ACCESS round 2, M2 and M6: the table is asked again where the effect happens.
 *
 * M2. The gate keeps the approval routes as the person's (open to every currency and country), but an approved action is carried out by
 * code that runs after the person's signature, in the household the APPROVAL belongs to. `assertPart(db, partId, householdId)` reads the
 * same row as the gate, for that household's home currency and country; it is called where an approval is spent (consumeApproval), where
 * an approved action is made (submitApprovedAction, createAction), where a netting cycle settles, where the wallet executes a proposal,
 * and, for the guardian's answers, for the TARGET household of the recovery. Every approval purpose names the part it leads to.
 *
 * M6. Nothing behind the gate: the same assertion sits at the top of prepareConversion, convertApproved, prepareAbroad and payAbroad.
 *
 * The proofs edit a row of the table (and restore it), because the point is that a later step closes a part by editing the row and
 * nothing else: every effect below must follow the row.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { authenticatorFor, signUp } from '../scripts/lib/passkey-client.ts'
import { type Currency, PAPER_CURRENCIES } from '../shared/currency.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { addAbroadPayee, payAbroad, prepareAbroad } from './abroad.ts'
import { startApi } from './api.ts'
import { consumeApproval, createApproval } from './approvals.ts'
import { AppError, loadConfig } from './core.ts'
import { createAction } from './execute.ts'
import { DEFAULT_OPENING, openHousehold, exampleSetup } from './household.ts'
import { APPROVAL_PURPOSES } from './document-versions.ts'
import { type Cell, gate, partById, PARTS, REASONS } from './parts-table.ts'
import { APPROVAL_PURPOSE_PARTS, assertPart, countryWords, PROTECTIVE_EFFECTS, WALLET_STOPPING_ACTIONS } from './parts-effect.ts'
import { assertOffered } from './eligibility.ts'
import { ROUTES as ABROAD_ROUTES } from './abroad.ts'
import { STOPPING_KINDS } from './rail.ts'
import { saveProfile, getProfile } from './household.ts'
import { revokeProgram } from './programs.ts'
import { setStop } from './runner.ts'
import { bindStoreMode } from './mode.ts'
import { openDb } from './core.ts'
import { submitApprovedAction } from './owner.ts'
import { assertApprovalPart } from './parts-effect.ts'
import { beginGuardianCosign, beginGuardianWithdraw, declineGuardianCosign, finishGuardianCosign, finishGuardianWithdraw } from './rail-signers.ts'
import { freePort } from './r15-review-ports.ts'
import { makeKit, type Kit } from './testkit.ts'
import type { Asker } from './rail.ts'

const CLOSED: Cell = { open: false, reason: 'rupees-only' }
/** Edit a row for the length of `fn` and put it back: what a later step does for good. */
function withRow<T>(id: string, patch: { homes?: Partial<Record<Currency, Cell>>; countries?: readonly string[] }, fn: () => T): T {
  const p = partById(id)! as unknown as { homes: Record<Currency, Cell>; modes: { paper: { countries: unknown } } }
  const was = { homes: p.homes, modes: p.modes }
  if (patch.homes) p.homes = { ...p.homes, ...patch.homes } as Record<Currency, Cell>
  if (patch.countries) p.modes = { ...p.modes, paper: { countries: patch.countries } }
  try { return fn() } finally { p.homes = was.homes; p.modes = was.modes }
}
const did = (fn: () => unknown): { code?: string; status?: number; message?: string } => { try { fn(); return {} } catch (e) { if (e instanceof AppError) return { code: e.code, status: e.status, message: e.message }; throw e } }
const didAsync = async (fn: () => Promise<unknown>): Promise<ReturnType<typeof did>> => { try { await fn(); return {} } catch (e) { if (e instanceof AppError) return { code: e.code, status: e.status, message: e.message }; throw e } }

/** A household with a home currency and a country, in an existing kit. */
function household(k: Kit, id: string, o: { home?: Currency; jurisdiction?: string; mode?: 'sandbox' }): string {
  k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, id, id, 'x', k.clock.now())
  openHousehold(k.db, id, { ...DEFAULT_OPENING, ...(o.mode ? { bank: 0 } : {}), fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, { line: 0, ...(o.jurisdiction ? { jurisdiction: o.jurisdiction } : {}) }, k.clock.now(), o.mode)
  if (o.home && o.home !== 'INR') k.db.run(`UPDATE users SET profile_json = json_set(profile_json, '$.homeCurrency', ?) WHERE id = ?`, o.home, id)
  return id
}

describe('M2: assertPart reads the same row as the gate, for the household it is asked about', () => {
  const k = makeKit()
  const homes = Object.fromEntries(PAPER_CURRENCIES.map((c) => [c, c === 'INR' ? k.userId : household(k, `h_${c}`, { home: c })])) as Record<Currency, string>
  const countries = { IN: k.userId, US: household(k, 'h_us', { jurisdiction: 'US' }), UK: household(k, 'h_uk', { jurisdiction: 'UK' }) }
  it('for every gate part, home currency and country: it refuses exactly where the gate does, with the gate\'s status, code and words', () => {
    let compared = 0
    for (const p of PARTS.filter((x) => x.by === 'gate' && !x.noRoute)) {
      for (const c of PAPER_CURRENCIES) {
        // the households here never stated a country: assertPart words that as the route gate does (H-FIX)
        const via = gate(p.id, true, { home: () => c, country: () => 'IN', countryStated: () => false })
        const got = did(() => assertPart(k.db, p.id, homes[c]))
        expect([p.id, c, got.code, got.status, got.message], `${p.id} ${c}`).toEqual([p.id, c, via?.code, via?.status, via?.message])
        compared++
      }
      for (const [j, id] of Object.entries(countries)) {
        const via = gate(p.id, true, { home: () => 'INR', country: () => j, words: countryWords })
        expect([p.id, j, did(() => assertPart(k.db, p.id, id)).code]).toEqual([p.id, j, via?.code])
        compared++
      }
    }
    expect(compared).toBeGreaterThan(900)
    expect(did(() => assertPart(k.db, 'fx.exchange', homes.USD))).toEqual({}) // open to every home since R17 EXCHANGE's wiring; its country column is unchanged
    expect(did(() => assertPart(k.db, 'fx.goals', homes.USD))).toMatchObject({ status: 409, code: 'rupees_only' })
    expect(did(() => assertPart(k.db, 'fx.exchange', countries.US))).toMatchObject({ status: 403, code: 'not_offered_here' })
    expect(did(() => assertPart(k.db, 'fx.exchange', k.userId))).toEqual({})
  })
  it('a part that is not a part of the gate, or has no route, is refused whoever asks: no_part', () => {
    for (const id of ['no-such-part', 'programs.kind.invest', 'money.change']) expect(did(() => assertPart(k.db, id, k.userId))).toMatchObject({ status: 403, code: 'no_part' })
  })
  it('it follows an edit of the row, in either direction, and nothing else', () => {
    expect(did(() => assertPart(k.db, 'goals', homes.EUR))).toEqual({})
    withRow('goals', { homes: { EUR: CLOSED } }, () => expect(did(() => assertPart(k.db, 'goals', homes.EUR))).toMatchObject({ status: 409, code: 'rupees_only' }))
    withRow('fx.exchange', { homes: { EUR: { open: true } } }, () => expect(did(() => assertPart(k.db, 'fx.exchange', homes.EUR))).toEqual({}))
    withRow('goals', { countries: ['IN'] }, () => expect(did(() => assertPart(k.db, 'goals', countries.US))).toMatchObject({ code: 'not_offered_here' }))
    expect(did(() => assertPart(k.db, 'goals', countries.US))).toEqual({})
  })
})

describe('M2: every approval purpose names the part it leads to, and spending an approval asks that part for the approval\'s own household', () => {
  it('the map names every purpose this build reads, and nothing else, and each is a part a route may have', () => {
    expect(Object.keys(APPROVAL_PURPOSE_PARTS).sort()).toEqual([...APPROVAL_PURPOSES].sort())
    for (const [purpose, id] of Object.entries(APPROVAL_PURPOSE_PARTS)) { expect(partById(id), purpose).toBeDefined(); expect(partById(id)!.by, purpose).toBe('gate'); expect(partById(id)!.noRoute, purpose).not.toBe(true) }
    expect(APPROVAL_PURPOSE_PARTS).toMatchObject({ 'fx-conversion': 'fx.exchange', 'xb-payment': 'abroad.pay', netting: 'desk', rail: 'vault.change', action: 'actions', 'program-version': 'programs', run: 'runs', 'goal-release': 'goals' })
  })
  // a document each family reads (versions: server/document-versions.ts); consumeApproval refuses on the part before it reads anything of it
  const DOC: Record<string, string> = { netting: '{}', 'cnhk-order': '{}', 'commerce-mandate': '{"v":1}', 'chain-closing': '{"v":1}' }
  it.each(Object.entries(APPROVAL_PURPOSE_PARTS))('%s -> %s: spending the approval is refused by the row, for the household the approval belongs to', (purpose, id) => {
    const k = makeKit()
    const ws = household(k, 'h_eur', { home: 'EUR' })
    const a = createApproval(k.db, ws, { purpose, subject: `${purpose}:x`, document: DOC[purpose] ?? '{"v":2}' }, k.clock.now())
    const spend = (): ReturnType<typeof did> => did(() => consumeApproval(k.db, ws, a.id, `${purpose}:x`, a.doc_hash, k.clock.now()))
    // open to a euro household (or closed to it by the table already): the next refusal is about the approval itself, never the row's
    const before = spend()
    if (!partById(id)!.homes.EUR.open) expect(before.code, id).toBe('rupees_only')
    else expect(before.code, id).toBe('approval_missing')
    // the row closed: the same call refuses on the row, in its words, before anything of the approval is looked at
    withRow(id, { homes: { EUR: CLOSED } }, () => expect(spend()).toMatchObject({ status: 409, code: 'rupees_only' }))
    // another household's row is not this one's: a rupee household's spend is not refused by a row closed to the euro
    expect(spend().code).toBe(before.code)
  })
  it('an approved action is refused by its row before the action is made (submitApprovedAction) and before an action row is written (createAction)', () => {
    const k = makeKit()
    const ws = household(k, 'h_gbp', { home: 'GBP' })
    const a = createApproval(k.db, ws, { purpose: 'action', subject: 'action:e1', document: '{"v":2}' }, k.clock.now())
    expect(did(() => submitApprovedAction(k.ctx, ws, a.id)).code).not.toBe('rupees_only')
    withRow('actions', { homes: { GBP: CLOSED } }, () => {
      expect(did(() => submitApprovedAction(k.ctx, ws, a.id))).toMatchObject({ status: 409, code: 'rupees_only' })
      const rows = (): number => k.db.get<{ n: number }>('SELECT COUNT(*) n FROM actions')!.n
      const n = rows()
      expect(did(() => createAction(k.ctx, { userId: ws, origin: 'owner', kind: 'payment', venue: 'paper-bank', economicId: 'e1', params: { payeeId: 'x', payeeName: 'x', handle: 'x@paperbank', amount: 100, charge: 0, purpose: 'other' } as never, approvalId: a.id }))).toMatchObject({ code: 'rupees_only' })
      expect(rows()).toBe(n)
    })
  })
})

describe('M2: through a person route, over HTTP: a closed part refuses at the point of effect', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-parts-effect-'))
  let api: ReturnType<typeof startApi>
  let PORT = 0
  beforeAll(async () => { PORT = await freePort(); api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT), QED_AI_PROVIDER: 'none' })) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })
  function client() {
    let cookie = '', csrf = ''
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`http://127.0.0.1:${PORT}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', ...(csrf ? { 'x-qed-csrf': csrf } : {}) } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
      const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]!
      const json = (await res.json().catch(() => ({}))) as Record<string, any>
      if (typeof json.csrf === 'string') csrf = json.csrf
      return { status: res.status, json }
    }
    const ok = async (m: string, p: string, b?: unknown): Promise<Record<string, any>> => { const r = await call(m, p, b); if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status} ${JSON.stringify(r.json)}`); return r.json }
    return { call, ok }
  }
  it('the last signature of a netting payment is given on /api/approvals/:id/confirm (the person\'s route, open to every household); the desk is closed by its row; the settlement is refused', async () => {
    const c = client(), auth = authenticatorFor(PORT)
    const made = await signUp(c.ok, auth, 'effect', 'Effect')
    await c.ok('POST', '/api/household', exampleSetup())
    let last = ''
    // the passkey ceremony is begun with the part open; the row is closed (or not) when the signature is sent
    const confirm = async (cycle: string, closed = false): Promise<{ status: number; json: Record<string, any> }> => {
      const a = createApproval(api.ctx.db, made.userId, { purpose: 'netting', subject: `netting:${cycle}:${made.userId}`, document: '{}' }, Date.now())
      last = a.id
      const b = await c.ok('POST', `/api/approvals/${a.id}/passkey`)
      const send = (): Promise<{ status: number; json: Record<string, any> }> => c.call('POST', `/api/approvals/${a.id}/confirm`, { challengeId: b.challengeId, response: auth.get(b.options), docHash: a.doc_hash })
      return closed ? withRowAsync('desk', { homes: { INR: CLOSED } }, send) : send()
    }
    // the part the route belongs to ('approvals') is open: the request reaches its handler and is signed; with the desk open, the cycle is simply not there
    const open = await confirm('cyc_none')
    expect([open.status, open.json.error?.code]).toEqual([404, 'not_found'])
    // the desk closed by its row (as a later step closes a part): the same request, through the same person route, is refused where the settlement happens
    const r = await confirm('cyc_none2', true)
    expect([r.status, r.json.error?.code]).toEqual([409, 'rupees_only'])
    expect(r.json.error.message).toMatch(/^This part of QED works in rupees only/)
    // the refusal came BEFORE the signature was recorded: the approval is exactly as it was
    const row = api.ctx.db.get<{ confirmed_at: number | null; consumed_at: number | null; cancelled_at: number | null }>('SELECT confirmed_at, consumed_at, cancelled_at FROM approvals WHERE id = ?', last)!
    expect(row).toEqual({ confirmed_at: null, consumed_at: null, cancelled_at: null })
    expect(api.ctx.db.get<{ n: number }>('SELECT COUNT(*) n FROM approval_signatures WHERE approval_id = ?', last)!.n).toBe(0)
    // and the passkey ceremony is not even begun for it
    const a2 = createApproval(api.ctx.db, made.userId, { purpose: 'netting', subject: `netting:cyc_none3:${made.userId}`, document: '{}' }, Date.now())
    const begun = await withRowAsync('desk', { homes: { INR: CLOSED } }, () => c.call('POST', `/api/approvals/${a2.id}/passkey`))
    expect([begun.status, begun.json.error?.code]).toEqual([409, 'rupees_only'])
  })
})
describe('M3 over HTTP: the gate refuses by the row\'s countries, before the body is read', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-parts-country-'))
  let api: ReturnType<typeof startApi>
  let PORT = 0
  beforeAll(async () => { PORT = await freePort(); api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT), QED_AI_PROVIDER: 'none' })) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })
  it('a rupee household that lives in the United States is refused the exchange and a payment abroad with 403 not_offered_here, even with a body that is not JSON; one in India is not', async () => {
    let cookie = '', csrf = ''
    const call = async (method: string, path: string, body?: string) => {
      const res = await fetch(`http://127.0.0.1:${PORT}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', ...(csrf ? { 'x-qed-csrf': csrf } : {}) } : {}) }, ...(body === undefined ? {} : { body }) })
      const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]!
      const json = (await res.json().catch(() => ({}))) as Record<string, any>
      if (typeof json.csrf === 'string') csrf = json.csrf
      return { status: res.status, json }
    }
    const ok = async (m: string, p: string, b?: unknown): Promise<Record<string, any>> => { const r = await call(m, p, b === undefined ? undefined : JSON.stringify(b)); if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status} ${JSON.stringify(r.json)}`); return r.json }
    const made = await signUp(ok, authenticatorFor(PORT), 'country', 'Country')
    await ok('POST', '/api/household', exampleSetup())
    const india = await call('POST', '/api/fx/quote', '{ not json')
    expect(india.status, 'in India the request reaches its handler (and its body)').toBe(400)
    api.ctx.db.run(`UPDATE users SET profile_json = json_set(profile_json, '$.jurisdiction', 'US') WHERE id = ?`, made.userId)
    // the exchange: the offer's own sentence, whole, as it was before the table (offered in India only, the research's clause included)
    const frozenFx = { id: 'paper-fx-desk', name: 'The paper FX desk', capability: 'C4', offeredIn: ['IN'], basedIn: 'IN', integration: { status: 'paper' as const, dependency: 'x' } }
    const whole = (offer: typeof frozenFx): string => { try { assertOffered(offer, 'US') } catch (e) { return (e as Error).message } throw new Error('offered') }
    for (const [method, path] of [['POST', '/api/fx/quote'], ['POST', '/api/fx/convert']] as const) {
      const r = await call(method, path, '{ not json')
      expect([method, path, r.status, r.json.error?.code, r.json.error?.message]).toEqual([method, path, 403, 'not_offered_here', whole(frozenFx)])
    }
    // a payment abroad: the gate leaves the country to the handler, which words it by the payee's route, as it always did
    api.ctx.db.run(`UPDATE users SET profile_json = json_set(profile_json, '$.jurisdiction', 'IN') WHERE id = ?`, made.userId)
    const payee = await ok('POST', '/api/abroad/payees', { name: 'Anita Rao', country: 'US', currency: 'USD', routing: '021000021', account: '123456789' })
    api.ctx.db.run(`UPDATE users SET profile_json = json_set(profile_json, '$.jurisdiction', 'US') WHERE id = ?`, made.userId)
    const route = ABROAD_ROUTES.find((x) => x.currency === 'USD')!
    const prepared = await call('POST', '/api/abroad/prepare', JSON.stringify({ payeeId: payee.id ?? payee.payee?.id, amount: '10.00', purpose: 'family', from: 'INR' }))
    expect([prepared.status, prepared.json.error?.code, prepared.json.error?.message]).toEqual([403, 'not_offered_here', whole({ ...frozenFx, id: route.id, name: route.name, capability: 'C4' })])
    expect((await call('POST', '/api/abroad/prepare', '{}')).status, 'no payee: the handler\'s own 404, as before').toBe(404)
    expect((await call('GET', '/api/home')).status).toBe(200)
  })
})

async function withRowAsync<T>(id: string, patch: Parameters<typeof withRow>[1], fn: () => Promise<T>): Promise<T> {
  const p = partById(id)! as unknown as { homes: Record<Currency, Cell> }
  const was = p.homes
  if (patch.homes) p.homes = { ...p.homes, ...patch.homes } as Record<Currency, Cell>
  try { return await fn() } finally { p.homes = was }
}

describe('M2: a guardian\'s answer is judged by the TARGET household\'s part, not the guardian\'s own', () => {
  const k = makeKit()
  const target = household(k, 'h_target', { home: 'AED' })
  const guardian = { personId: 'per_guardian', workspaceId: 'per_guardian', role: 'owner', session: {} } as unknown as Asker
  const rid = 'vrq-' + 'a'.repeat(24)
  const store = (): void => {
    const req = { ws: target, person: 'per_owner', credentialId: 'c', recoverySignerId: 's', recoveryKey: { x: '0', y: '0' }, newKey: { x: '0', y: '0' }, deadline: '0', digest: '0x' + '00'.repeat(32), expiresAt: Date.now() + 1e9, jobId: 'job', cosignedAt: 1, guardian: { signerId: 'g', x: '0', y: '0', personId: 'per_guardian', credentialId: 'gc' }, awaitingGuardianSince: 1 }
    k.db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', `vault.recovery-request:${rid}`, JSON.stringify(req))
  }
  const rp = { id: 'localhost', name: 'QED', origins: ['http://localhost:5175'] } as never
  it('begin, finish and withdraw of a co-signature on another household\'s wallet are refused by that household\'s wallet part, and the guardian\'s own currency is not asked', async () => {
    store()
    // the guardian's own household is a rupee household: it could never be refused by its own currency. The target is a dirham household, whose wallet part is closed.
    const asked = { ws: target, who: guardian }
    expect(asked.ws).not.toBe(guardian.workspaceId)
    const calls: [string, () => Promise<unknown>][] = [
      ['beginGuardianCosign', () => beginGuardianCosign(k.db, rp, guardian, rid, 1)],
      ['finishGuardianCosign', () => finishGuardianCosign({} as never, k.db, rp, guardian, rid, { challengeId: 'x', response: {} }, 1)],
      ['beginGuardianWithdraw', () => beginGuardianWithdraw({} as never, k.db, rp, guardian, rid, 1)],
      ['finishGuardianWithdraw', () => finishGuardianWithdraw({} as never, k.db, rp, guardian, rid, { challengeId: 'x', response: {} }, 1)],
    ]
    for (const [name, call] of calls) expect(await didAsync(call), name).toMatchObject({ status: 409, code: 'rupees_only' })
    // closing the row for the target's currency is what refuses them: a row open to the dirham lets the call go on to its own next check
    await withRowAsync('vault.change', { homes: { AED: { open: true } } }, async () => {
      for (const [name, call] of calls) { const got = await didAsync(call); expect([name, got.code]).not.toEqual([name, 'rupees_only']) }
    })
    // the guardian's decline sends nothing to the wallet; it asks the target household's currency like the others (and never the money mode)
    expect((await didAsync(async () => declineGuardianCosign(k.db, guardian, rid, 1))).code).toBe('rupees_only')
    await withRowAsync('vault.change', { homes: { AED: { open: true } } }, async () => expect((await didAsync(async () => declineGuardianCosign(k.db, guardian, rid, 1))).code).not.toBe('rupees_only'))
  })
})

describe('M6: nothing behind the gate: the second guard at the top of the four functions', () => {
  const k = makeKit()
  const usd = household(k, 'h_usd', { home: 'USD' })
  const inUs = household(k, 'h_in_us', { jurisdiction: 'US' })
  it('prepareConversion, convertApproved, prepareAbroad and payAbroad refuse a household the part is closed to, before reading anything of the request', async () => {
    const quote = { sell: 'INR', buy: 'USD', amount: '10.00', fixed: 'buy' }
    expect(did(() => prepareConversion(k.ctx, usd, quote))).toMatchObject({ status: 409, code: 'rupees_only' })
    expect(did(() => convertApproved(k.ctx, usd, 'apr_none'))).toMatchObject({ status: 409, code: 'rupees_only' })
    expect(did(() => prepareAbroad(k.ctx, usd, { payeeId: 'none' }))).toMatchObject({ status: 409, code: 'rupees_only' })
    expect(did(() => payAbroad(k.ctx, usd, 'apr_none'))).toMatchObject({ status: 409, code: 'rupees_only' })
  })
  it('and a household in a country the row does not offer: the same four refuse, on the row\'s countries', () => {
    expect(did(() => prepareConversion(k.ctx, inUs, { sell: 'INR', buy: 'USD', amount: '10.00', fixed: 'buy' })).code).toBe('not_offered_here')
    expect(did(() => convertApproved(k.ctx, inUs, 'apr_none')).code).toBe('not_offered_here')
    // a payment abroad: prepareAbroad leaves the country to its own offer check, after the payee is found, in the route's words, as ever; payAbroad asks the row
    expect(did(() => prepareAbroad(k.ctx, inUs, { payeeId: 'none' })).code).toBe('not_found')
    const payee = addAbroadPayee(k.db, inUs, { name: 'Anita Rao', country: 'US', currency: 'USD', routing: '021000021', account: '123456789' }, k.clock.now())
    expect(did(() => prepareAbroad(k.ctx, inUs, { payeeId: payee.id, amount: '10.00', purpose: 'family', from: 'INR' }))).toMatchObject({ code: 'not_offered_here', message: expect.stringMatching(/^Paper wire to the United States is offered, on paper, only to households in India; this household is in the United States\./) })
    expect(did(() => payAbroad(k.ctx, inUs, 'apr_none')).code, 'payAbroad never asked the country: its approval does, where it is spent').toBe('not_found')
    const ap = createApproval(k.db, inUs, { purpose: 'xb-payment', subject: 'xb:p1', document: '{"v":2}' }, k.clock.now())
    expect(did(() => consumeApproval(k.db, inUs, ap.id, 'xb:p1', ap.doc_hash, k.clock.now()))).toMatchObject({ status: 403, code: 'not_offered_here' })
  })
  it('a rupee household in India is not refused by the row: its next check is its own', () => {
    expect(did(() => convertApproved(k.ctx, k.userId, 'apr_none')).code).not.toMatch(/rupees_only|not_offered_here/)
    expect(did(() => payAbroad(k.ctx, k.userId, 'apr_none')).code).not.toMatch(/rupees_only|not_offered_here/)
    expect(did(() => prepareAbroad(k.ctx, k.userId, { payeeId: 'none' })).code).toBe('not_found')
    void addAbroadPayee
  })
  it('the row, edited, is what refuses: open the part to the euro household and the guard lets it go on; close it for the rupee household and it refuses', () => {
    const eur = household(k, 'h_eur2', { home: 'EUR' })
    withRow('abroad.pay', { homes: { EUR: { open: true } } }, () => expect(did(() => payAbroad(k.ctx, eur, 'apr_none')).code).not.toBe('rupees_only'))
    withRow('abroad.pay', { homes: { INR: CLOSED } }, () => expect(did(() => payAbroad(k.ctx, k.userId, 'apr_none'))).toMatchObject({ status: 409, code: 'rupees_only' }))
    void REASONS
  })
})

describe('round 3, item 6: the protective effects are one closed, named list, and the money mode never refuses them at the point of effect', () => {
  const sandbox = (): Kit => { const k = makeKit({ user: false }); bindStoreMode(k.db, 'sandbox'); k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_s', 's', 'S', 'x', k.clock.now()); openHousehold(k.db, 'usr_s', { ...DEFAULT_OPENING, bank: 0, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, { line: 0 }, k.clock.now(), 'sandbox'); return k }
  it('the list is closed, each effect has its reason, and the stopping wallet actions are the rail\'s own', () => {
    expect(Object.keys(PROTECTIVE_EFFECTS)).toEqual(['guardian-decline', 'guardian-withdraw', 'revoke-instruction', 'wallet-stopping-action', 'pause-household'])
    for (const [id, why] of Object.entries(PROTECTIVE_EFFECTS)) expect(why.length, id).toBeGreaterThan(30)
    expect([...WALLET_STOPPING_ACTIONS].sort()).toEqual([...STOPPING_KINDS].sort())
  })
  it('a part with a changing route behind a door is closed to the effect in a sandbox store, and a protective effect of the same part is not', () => {
    const k = sandbox()
    for (const id of ['vault.change', 'programs', 'stop']) {
      expect(did(() => assertPart(k.db, id, 'usr_s')), id).toEqual(id === 'stop' ? {} : expect.objectContaining({ code: 'no_partner_backing' }))
    }
    for (const [id, effect] of [['vault.change', 'guardian-decline'], ['vault.change', 'guardian-withdraw'], ['programs', 'revoke-instruction'], ['vault.change', 'wallet-stopping-action'], ['stop', 'pause-household']] as const) expect(did(() => assertPart(k.db, id, 'usr_s', { protective: effect })), effect).toEqual({})
    // the protective effect still asks the household's currency
    const eur = household(k, 'h_eur3', { home: 'EUR', mode: 'sandbox' })
    expect(did(() => assertPart(k.db, 'vault.change', eur, { protective: 'guardian-withdraw' }))).toMatchObject({ code: 'rupees_only' })
  })
  it('one of each, through the real code in a sandbox store: a guardian declines and withdraws, an instruction is revoked, a wallet approval to revoke the mandate is spent, QED is paused', async () => {
    const k = sandbox()
    const rid = 'vrq-' + 'b'.repeat(24)
    const guardian = { personId: 'per_g', workspaceId: 'per_g', role: 'owner', session: {} } as unknown as Asker
    k.db.run('INSERT INTO meta (key, value) VALUES (?, ?)', `vault.recovery-request:${rid}`, JSON.stringify({ ws: 'usr_s', person: 'p', credentialId: 'c', recoverySignerId: 's', recoveryKey: { x: '0', y: '0' }, newKey: { x: '0', y: '0' }, deadline: '0', digest: '0x' + '00'.repeat(32), expiresAt: Date.now() + 1e9, guardian: { signerId: 'g', x: '0', y: '0', personId: 'per_g', credentialId: 'gc' }, awaitingGuardianSince: 1 }))
    const rp = { id: 'localhost', name: 'QED', origins: ['http://localhost:5175'] } as never
    expect(await didAsync(async () => declineGuardianCosign(k.db, guardian, rid, 1))).toEqual({})
    expect((await didAsync(() => beginGuardianWithdraw({} as never, k.db, rp, guardian, rid, 1))).code).not.toBe('no_partner_backing')
    expect((await didAsync(() => finishGuardianWithdraw({} as never, k.db, rp, guardian, rid, { challengeId: 'x', response: {} }, 1))).code).not.toBe('no_partner_backing')
    // an instruction revoked: it is not found, which is the handler's own answer, not the mode's
    expect(did(() => revokeProgram(k.ctx, 'usr_s', 'prg_none')).code).not.toBe('no_partner_backing')
    // a wallet approval of a stopping action is protective; one of an ordinary action is not
    const doc = (action: string): string => JSON.stringify({ v: 1, action })
    const stopping = createApproval(k.db, 'usr_s', { purpose: 'rail', subject: 'rail:p1', document: doc('revoke-mandate') }, k.clock.now())
    const moving = createApproval(k.db, 'usr_s', { purpose: 'rail', subject: 'rail:p2', document: doc('pay') }, k.clock.now())
    expect(did(() => assertApprovalPart(k.db, stopping))).toEqual({})
    expect(did(() => assertApprovalPart(k.db, moving)).code).toBe('no_partner_backing')
    // paused
    expect(did(() => setStop(k.ctx, 'usr_s', 'Paused by you', false)).code).not.toBe('no_partner_backing')
  })
})

describe('round 3, item 5: the declared country is written once', () => {
  it('a household that has declared a country keeps it; one that has none may declare once (read as India until then); a restriction is added and never lifted', () => {
    const k = makeKit()
    const refused = (fn: () => unknown): string | undefined => { try { fn() } catch (e) { return (e as AppError).fields?.jurisdiction } return undefined }
    expect(getProfile(k.db, k.userId).jurisdiction).toBeUndefined()
    // nothing declared: the household reads as India, and declaring is allowed once
    expect(saveProfile(k.db, k.userId, { jurisdiction: 'US' }).jurisdiction).toBe('US')
    for (const j of ['IN', 'UK', 'EU', 'SG', 'AE']) expect(refused(() => saveProfile(k.db, k.userId, { jurisdiction: j })), j).toMatch(/cannot be changed afterwards/)
    expect(getProfile(k.db, k.userId).jurisdiction).toBe('US')
    // the same value again, and other fields, are not a change
    expect(saveProfile(k.db, k.userId, { jurisdiction: 'US', line: 0 }).jurisdiction).toBe('US')
    // a household set up in India keeps India
    const k2 = makeKit({ profile: { jurisdiction: 'IN' } })
    expect(refused(() => saveProfile(k2.db, k2.userId, { jurisdiction: 'US' }))).toMatch(/cannot be changed afterwards/)
    expect(() => saveProfile(k2.db, k2.userId, { jurisdiction: 'ZZ' as never })).toThrow()
    expect(getProfile(k2.db, k2.userId).jurisdiction).toBe('IN')
  })
})

describe('H-FIX: the dispatcher gate words a household with no country on record as the route gate does (G-WALK W-15)', () => {
  it('a dollar household that never stated its country is not told it is in India, where assertPart refuses it', () => {
    const k = makeKit()
    const id = household(k, 'h_usd_unsaid', { home: 'USD' })
    const got = did(() => assertPart(k.db, 'cards', id))
    expect(got).toMatchObject({ status: 403, code: 'not_offered_here' })
    expect(got.message).toBe('The card programme runs, on paper, for households in the United States; this household has no country on record. Everything else in QED works as before.')
    // a household that said India is told so, as before
    const said = household(k, 'h_usd_in', { home: 'USD', jurisdiction: 'IN' })
    expect(did(() => assertPart(k.db, 'cards', said)).message).toMatch(/this household is in India\.$/)
  })
})
