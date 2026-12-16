/**
 * The outbox and its worker (ADR-3 section 3, amendments A1 and A2), over real HTTP against a made-up provider's simulator: the row is written in the caller's
 * transaction; the worker re-proves it against the owner's passkey approval before ANY call; an in-doubt call is settled by asking, never by sending again; a
 * statement settles an in-doubt row; the worker is a process of its own with its own lock.
 */
import { createServer as netServer } from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { outboundFor } from './adapters/outbound.ts'
import { type TestPaySim, TESTPAY_WINDOW_MS, testpayAdapter, testpaySim } from './adapters/test-support-payments.ts'
import type { AdapterModule } from './adapters/types.ts'
import { type Db, openDb } from './core.ts'
import { post } from './ledger.ts'
import { cancelCallOf, cancelUnsentForAuthority, escalateUnsettled, keyOfApproval, type OutboxRow, outboxRow, reproveRow, settleFromStatement, toRequestJson, writeMovement, writeOutbox, moveRow, type OutboxInput } from './outbox.ts'
import { IllegalMove } from './outbox-states.ts'
import { approvalChallengeFor, approveResolution, PROPOSAL_LIFE_MS, proposalChallenge, proposeResolution, withdrawChallenge, withdrawProposal, type Assertion } from './outbox-resolution.ts'
import { SoftAuthenticator } from './softauthn.ts'
import { expectedRelyingParty } from './approval-proof.ts'
import { REQUEST_FIELDS, REQUEST_TYPES, requestFieldProblem } from './recordings.ts'
import { deletePartyRecord, readPartyRecord, savePartyRecord } from './party-records.ts'
import { registerAuthorityReader } from './outbox-authorities.ts'
import { LEASE_MS, LOOKUP_EVERY_MS, MAX_NOT_SENT, NOT_SENT_RETRY_MS, OutboxWorker, SENDING_STALE_MS, WorkerLocked } from './outbox-worker.ts'
import { PORT_FILES, PORTS } from './ports/index.ts'
import { brokerOrderRequest } from './broker-order-request.ts'
import type { OrderParams } from './types.ts'
import { CallFailure } from './ports/common.ts'
import { adapterSecret, adapterSecretName } from './outbox-provider-keys.ts'
import { incidentOpen } from './incidents.ts'
import { moneyInFlight } from './records.ts'
import { OPERATOR_ROWS_INCIDENT_KEY, OUTBOX_INCIDENT_KEY, outboxHealth } from './outbox-health.ts'
import { readinessReport } from './probes.ts'
import { boundPairs, bindingFor, registerApprovalBinding } from './outbox-bindings.ts'
import { cancelApproval, consumeApproval } from './approvals.ts'
import type { StatementLine } from './ports/statement.ts'
import { startSimHost, type SimHost } from '../sim/host.ts'
import { type Kit, makeKit, T0 } from './testkit.ts'
import { dropTrigger, UNIQUE_VIOLATION } from './pg-sql.fixtures.ts'

/** An address on this computer where nothing listens: the connection is refused before a byte is written. */
const closedPort = async (): Promise<string> => { const s = netServer(); await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r())); const p = (s.address() as { port: number }).port; await new Promise<void>((r) => s.close(() => r())); return `http://127.0.0.1:${p}/testpay` }
const HERE = dirname(fileURLToPath(import.meta.url))
const INR = (minor: bigint) => Object.freeze({ instrument: 'INR', exponent: 2, minor })
let seq = 0

interface Rig { kit: Kit; db: Db; host: SimHost; sim: TestPaySim; mod: AdapterModule; worker: OutboxWorker; row: (o?: { amountMinor?: bigint; economicId?: string; at?: number; provider?: string; operation?: string; objectRef?: string }) => string }
async function rig(flags: { lookup: boolean; idempotency: boolean }, o: { afterCall?: (row: OutboxRow) => void; callTimeoutMs?: number; baseUrlOverride?: string; clock?: () => number } = {}): Promise<Rig> {
  const kit = makeKit()
  const sim = testpaySim(flags)
  const host = await startSimHost({ providers: [sim] })
  const mod = testpayAdapter(flags)
  const baseUrl = o.baseUrlOverride ?? host.urlOf('testpay')
  const worker = new OutboxWorker({
    db: kit.db, mode: 'paper', adapters: { testpay: mod }, instance: `wrk_test_${++seq}`, afterCall: o.afterCall, callTimeoutMs: o.callTimeoutMs, clock: o.clock,
    build: (m) => m.create({ baseUrl, secret: null, transport: outboundFor('testpay', 'simulator', baseUrl), now: () => T0, settings: {} }),
  })
  const row = (r: { amountMinor?: bigint; economicId?: string; at?: number; provider?: string; operation?: string; objectRef?: string } = {}): string => {
    const n = ++seq
    const at = r.at ?? T0
    const amountMinor = r.amountMinor ?? 12_345n
    const payee = savePartyRecord(kit.db, kit.userId, 'payee', { name: 'Asha Rao', accountRef: 'acct-1234' }, at)
    const request = { rail: 'imps', amount: INR(amountMinor), payee, purpose: 'rent', valueDate: null }
    const economicId = r.economicId ?? `eco_${n}`
    const operation = r.operation ?? 'payout'
    const document = JSON.stringify({ v: 1, economicId, action: { kind: `payments.${operation}`, venue: r.provider ?? 'testpay', params: toRequestJson(request) } })
    const approvalId = kit.approveOwner(`action:${economicId}`, document)
    return kit.db.tx(() => writeMovement(kit.db, { userId: kit.userId, port: 'payments', provider: r.provider ?? 'testpay', operation, request, authority: { kind: 'approval', approvalId }, economicId, objectRef: r.objectRef, entry: { userId: kit.userId, ts: at, kind: 'spend', ref: `payout:${economicId}`, memo: 'payout', lines: [{ account: 'clear:pay', amount: amountMinor }, { account: 'eq:opening', amount: -amountMinor }] } }, at).id)
  }
  return { kit, db: kit.db, host, sim, mod, worker, row }
}
const opened: Rig[] = []
const make = async (...a: Parameters<typeof rig>): Promise<Rig> => { const r = await rig(...a); opened.push(r); return r }
afterEach(async () => { while (opened.length) await opened.pop()!.host.close() })
const get = (r: Rig, id: string): OutboxRow => outboxRow(r.db, id)!
/** What a direct database writer does: drop the immutability trigger, then rewrite a column the row was approved with. The re-proof must still refuse the row. */
const forge = (r: Rig, sql: string, ...p: (string | number | null)[]): void => { dropTrigger(r.db, 'outbox_immutable', { ifExists: true }); r.db.run(sql, ...p) }

/** An approval for one payout, and the movement beside it, as a flow would make them; `write` puts the row (and its entry) in the caller's transaction. */
function flow(r: Rig, o: { amountMinor?: bigint; at?: number; economicId?: string } = {}) {
  const n = ++seq, at = o.at ?? T0, amountMinor = o.amountMinor ?? 12_345n
  const payee = savePartyRecord(r.db, r.kit.userId, 'payee', { name: 'Asha Rao', accountRef: 'acct-9' }, at)
  const request = { rail: 'imps', amount: INR(amountMinor), payee, purpose: 'rent', valueDate: null }
  const economicId = o.economicId ?? `eco_f${n}`
  const approvalId = r.kit.approveOwner(`action:${economicId}`, JSON.stringify({ v: 1, economicId, action: { kind: 'payments.payout', venue: 'testpay', params: toRequestJson(request) } }))
  const entry = { userId: r.kit.userId, ts: at, kind: 'spend', ref: `payout:${economicId}`, memo: 'payout', lines: [{ account: 'clear:pay', amount: amountMinor }, { account: 'eq:opening', amount: -amountMinor }] }
  const input = (): OutboxInput => ({ userId: r.kit.userId, port: 'payments', provider: 'testpay', operation: 'payout', request, authority: { kind: 'approval', approvalId }, economicId })
  return { request, approvalId, economicId, entry, input, at, write: (): string => r.db.tx(() => writeMovement(r.db, { ...input(), entry }, at).id) }
}

describe('writing the row', () => {
  it('is written in the caller\'s transaction: none open means no row, and a rolled-back movement takes its row, its entry and the spent approval with it', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const f = flow(r)
    expect(() => writeMovement(r.db, { ...f.input(), entry: f.entry }, T0)).toThrow(expect.objectContaining({ code: 'no_transaction' }))
    expect(() => r.db.tx(() => { writeMovement(r.db, { ...f.input(), entry: f.entry }, T0); throw new Error('the register row failed') })).toThrow('the register row failed')
    expect(r.db.get('SELECT 1 FROM outbox')).toBeUndefined()
    expect(r.db.get('SELECT 1 FROM entries WHERE ref = ?', f.entry.ref)).toBeUndefined()
    expect(r.db.get<{ consumed_at: number | null }>('SELECT consumed_at FROM approvals WHERE id = ?', f.approvalId)!.consumed_at).toBeNull()
    expect(f.write()).toMatch(/^obx_/)
    expect(r.db.get<{ n: number }>('SELECT COUNT(*) n FROM outbox')!.n).toBe(1)
  })
  it('only a change of a known port is queued, with an approval of this household; the key is the approval\'s, never chosen; the repeat returns the same row', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const f = flow(r)
    const refuse = (o: object, code: string) => expect(() => r.db.tx(() => writeMovement(r.db, { ...f.input(), entry: f.entry, ...o } as never, T0))).toThrow(expect.objectContaining({ name: 'OutboxError', code }))
    refuse({ operation: 'getPayment' }, 'not_moving')
    refuse({ port: 'nope' }, 'not_moving')
    refuse({ provider: 'Bad Provider' }, 'bad_provider')
    refuse({ authority: { kind: 'approval', approvalId: 'apr_missing' } }, 'no_approval')
    expect(() => r.db.tx(() => writeOutbox(r.db, { ...f.input(), operation: 'getPayment' }, T0))).toThrow(expect.objectContaining({ code: 'not_a_change' }))
    expect(() => r.db.tx(() => writeOutbox(r.db, { ...f.input() }, T0))).toThrow(expect.objectContaining({ code: 'entry_required' })) // a moving operation is written with writeMovement only
    r.db.run("INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES ('usr_other', 'o', 'O', 'x', 1)")
    refuse({ userId: 'usr_other' }, 'entry_not_household')
    const g = flow(r)
    const id = g.write()
    expect(get(r, id)).toMatchObject({ state: 'pending', written_mode: 'paper', attempts: 0, authority: 'approval', direction: 'raising', lane: 'normal', idempotency_key: keyOfApproval(g.approvalId) })
    expect(r.db.tx(() => writeMovement(r.db, { ...g.input(), entry: g.entry }, T0).id)).toBe(id)
  })
  it('refuses a request that holds a bare bigint, a non-finite number or a function; an Amount round-trips exactly', async () => {
    expect(() => toRequestJson({ a: 1n })).toThrow()
    expect(() => toRequestJson({ a: Infinity })).toThrow()
    expect(() => toRequestJson({ a: () => 1 })).toThrow()
    expect(toRequestJson({ m: INR(9_007_199_254_740_993n) })).toEqual({ m: { instrument: 'INR', exponent: 2, minor: '9007199254740993' } })
  })
  it('the legal moves are one table; every writer goes through moveRow, which refuses an illegal pair before it writes', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const id = r.row()
    const row = get(r, id)
    expect(() => moveRow(r.db, row, { state: 'accepted' }, T0, 'x')).toThrow(IllegalMove) // pending -> accepted is not a move
    expect(() => moveRow(r.db, { ...row, claimed_by: 'someone' }, { state: 'sending' }, T0, 'x')).toThrow(/lost the claim/)
    expect(get(r, id).state).toBe('pending')
  })
})

describe('the triggers (O-24): the second layer, under the code', () => {
  it('an accepted row reset to pending (or to sending) is REFUSED by the database itself, whoever writes it; the other legal and illegal moves', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const id = r.row()
    await r.worker.runOnce(T0)
    expect(get(r, id).state).toBe('accepted')
    expect(() => r.db.run("UPDATE outbox SET state = 'pending' WHERE id = ?", id)).toThrow(/not a legal move/)
    expect(() => r.db.run("UPDATE outbox SET state = 'sending' WHERE id = ?", id)).toThrow(/not a legal move/)
    expect(() => r.db.run("UPDATE outbox SET state = 'settled' WHERE id = ?", id)).toThrow(/not a legal move/)
    const p = r.row({ at: T0 + 1 })
    expect(() => r.db.run("UPDATE outbox SET state = 'accepted' WHERE id = ?", p)).toThrow(/not a legal move/) // pending -> accepted is not a move
    r.db.run("UPDATE outbox SET state = 'cancelled' WHERE id = ?", p) // pending -> cancelled is
    expect(get(r, p).state).toBe('cancelled')
  })
  it('what was approved cannot be changed, a row and its log are never deleted or edited', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const id = r.row()
    for (const col of ['request_json', 'approval_id', 'user_id', 'idempotency_key', 'ledger_entry_id', 'authority', 'written_mode']) expect(() => r.db.run(`UPDATE outbox SET ${col} = 'x' WHERE id = ?`, id), col).toThrow(/never change/)
    expect(() => r.db.run('DELETE FROM outbox WHERE id = ?', id)).toThrow(/kept for good/)
    expect(() => r.db.run("UPDATE outbox_log SET detail = 'x'")).toThrow(/append-only/)
    expect(() => r.db.run('DELETE FROM outbox_log')).toThrow(/append-only/)
    r.db.run("UPDATE outbox SET error = 'x', attempts = 3 WHERE id = ?", id) // what the worker writes is not locked
  })
  it('with the trigger dropped by a direct writer the code layer still holds: the log shows it accepted and the worker refuses the reset row', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const id = r.row()
    await r.worker.runOnce(T0)
    dropTrigger(r.db, 'outbox_legal_state')
    r.db.run("UPDATE outbox SET state = 'pending', claimed_by = '', claimed_at = 0 WHERE id = ?", id)
    await r.worker.runOnce(T0 + 1000)
    expect(get(r, id)).toMatchObject({ state: 'refused', error: expect.stringMatching(/already accepted/) })
    expect(r.sim.payouts).toHaveLength(1)
  })
  it('the trigger table and the code\'s legal-move table are the same', async () => {
    const { LEGAL_MOVES } = await import('./outbox-states.ts')
    const sql = readFileSync(join(HERE, 'schema.sql'), 'utf8')
    const body = /CREATE TRIGGER IF NOT EXISTS outbox_legal_state[\s\S]*?BEGIN SELECT RAISE/.exec(sql)![0]
    const pairs = new Set([...body.matchAll(/OLD\.state = '(\w+)'\s+AND NEW\.state IN \(([^)]*)\)/g)].flatMap((m) => m[2]!.split(',').map((x) => `${m[1]}>${x.trim().replace(/'/g, '')}`)))
    const code = new Set(Object.entries(LEGAL_MOVES).flatMap(([from, tos]) => tos.map((t) => `${from}>${t}`)))
    expect([...pairs].sort()).toEqual([...code].sort())
  })
})

describe('B1: one approval pays once, a withdrawn one never', () => {
  it('path 1: a second row with a fresh entry on the SAME approval is refused (the approval was spent by the first)', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const f = flow(r)
    f.write()
    expect(() => r.db.tx(() => writeMovement(r.db, { ...f.input(), request: { ...f.request, purpose: 'other' }, entry: { ...f.entry, ref: 'payout:again' } }, T0))).toThrow(expect.objectContaining({ code: 'approval_spent' }))
    // the table says the same even to a writer that skips the function: one approval, one row
    expect(() => r.db.run(`INSERT INTO outbox (id, user_id, port, provider, operation, idempotency_key, request_json, request_hash, authority, direction, lane, approval_id, written_mode, state, next_attempt_at, created_at, updated_at) VALUES ('obx_x', ?, 'payments', 'testpay', 'payout', 'fresh-key-00000001', '{}', 'h', 'approval', 'raising', 'normal', ?, 'paper', 'pending', 1, 1, 1)`, r.kit.userId, f.approvalId)).toThrow(UNIQUE_VIOLATION)
  })
  it('path 2: an accepted row cannot be moved back to pending by the writer, and if it is reset by hand the log still shows it was accepted and the worker refuses it', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const id = r.row()
    await r.worker.runOnce(T0)
    expect(get(r, id).state).toBe('accepted')
    expect(() => moveRow(r.db, get(r, id), { state: 'pending' }, T0, 'x')).toThrow(IllegalMove)
    expect(() => moveRow(r.db, get(r, id), { state: 'sending' }, T0, 'x')).toThrow(IllegalMove)
    expect(() => r.db.run("UPDATE outbox SET state = 'pending' WHERE id = ?", id)).toThrow(/not a legal move/) // and the database refuses it too
    dropTrigger(r.db, 'outbox_legal_state'); r.db.run("UPDATE outbox SET state = 'pending' WHERE id = ?", id)
    await r.worker.runOnce(T0 + 500)
    expect(get(r, id).state).toBe('pending') // the claim still names the worker that accepted it: nobody claims it
    r.db.run("UPDATE outbox SET claimed_by = '', claimed_at = 0 WHERE id = ?", id)
    await r.worker.runOnce(T0 + 1000)
    expect(get(r, id)).toMatchObject({ state: 'refused', error: expect.stringMatching(/already accepted/) })
    expect(r.sim.payouts).toHaveLength(1)
  })
  it('path 3: an approval the owner withdrew cannot be written; one withdrawn after writing is not honoured; cancelling a spent approval changes nothing', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const f = flow(r)
    cancelApproval(r.db, r.kit.userId, f.approvalId, T0)
    expect(() => f.write()).toThrow(/approval_missing|not been confirmed/)
    expect(r.db.get('SELECT 1 FROM outbox')).toBeUndefined()
    const g = flow(r), id = g.write()
    cancelApproval(r.db, r.kit.userId, g.approvalId, T0 + 1) // refused by the approval's own rule: it is spent
    expect(r.db.get<{ cancelled_at: number | null }>('SELECT cancelled_at FROM approvals WHERE id = ?', g.approvalId)!.cancelled_at).toBeNull()
    r.db.run('UPDATE approvals SET cancelled_at = ? WHERE id = ?', T0 + 2, g.approvalId) // withdrawn by whatever means
    await r.worker.runOnce(T0 + 3)
    expect(get(r, id)).toMatchObject({ state: 'refused', error: expect.stringMatching(/withdrawn/) })
    expect(r.sim.payouts).toHaveLength(0)
  })
  it('the approval is spent by this very row: an approval spent elsewhere, or at another time, is refused', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const f = flow(r), id = f.write()
    r.db.run('UPDATE approvals SET consumed_at = ? WHERE id = ?', T0 + 5000, f.approvalId)
    expect(reproveRow(r.db, get(r, id))).toMatch(/not spent by this very row/)
    r.db.run('UPDATE approvals SET consumed_at = NULL WHERE id = ?', f.approvalId)
    expect(reproveRow(r.db, get(r, id))).toMatch(/not spent by this very row/)
    const g = flow(r)
    r.db.tx(() => consumeApproval(r.db, r.kit.userId, g.approvalId, `action:${g.economicId}`, r.db.get<{ doc_hash: string }>('SELECT doc_hash FROM approvals WHERE id = ?', g.approvalId)!.doc_hash, T0))
    expect(() => g.write()).toThrow(/already been used|approval_used/)
  })
  it('the key is derived from the approval: a row with another key is refused', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const f = flow(r), id = f.write()
    expect(get(r, id).idempotency_key).toBe(`qed.${f.approvalId}`)
    forge(r, "UPDATE outbox SET idempotency_key = 'chosen-by-attacker-1' WHERE id = ?", id)
    expect(reproveRow(r.db, get(r, id))).toMatch(/hash no longer matches|key is not the one/)
  })
  it('the attempt log records every move in order, including a question asked of the provider', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const id = r.row()
    r.host.fault('testpay', { kind: 'drop-after' })
    await r.worker.runOnce(T0)
    await r.worker.runOnce(T0 + LOOKUP_EVERY_MS)
    const log = r.db.all<{ from_state: string | null; to_state: string; detail: string | null; seq: number }>('SELECT from_state, to_state, detail, seq FROM outbox_log WHERE outbox_id = ? ORDER BY seq', id)
    expect(log.map((l) => `${l.from_state ?? '-'}>${l.to_state}`)).toEqual(['->pending', 'pending>sending', 'sending>in_doubt', 'in_doubt>in_doubt', 'in_doubt>settled'])
    expect(log.map((l) => l.seq)).toEqual([1, 2, 3, 4, 5])
    expect(log.some((l) => /asked the provider/.test(l.detail ?? ''))).toBe(true)
  })
})

describe('M6: a money call is tied to the ledger entry the very same call posts, of this household and of its amount', () => {
  it('the entry is posted BY writeMovement (so it is this transaction\'s and this household\'s); another household\'s entry, a mismatched amount and a reused entry are refused', async () => {
    const r = await make({ lookup: true, idempotency: true })
    r.db.run("INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES ('usr_b', 'b', 'B', 'x', 1)")
    const f = flow(r)
    const tryWrite = (o: object) => r.db.tx(() => writeMovement(r.db, { ...f.input(), entry: f.entry, ...o } as never, T0))
    expect(() => tryWrite({ entry: { ...f.entry, userId: 'usr_b' } })).toThrow(expect.objectContaining({ code: 'entry_not_household' }))
    expect(() => tryWrite({ entry: { ...f.entry, lines: [{ account: 'clear:pay', amount: 100n }, { account: 'eq:opening', amount: -100n }] } })).toThrow(expect.objectContaining({ code: 'amount_differs' }))
    expect(r.db.get('SELECT 1 FROM entries WHERE ref = ?', f.entry.ref)).toBeUndefined() // the failed attempt posted nothing
    const ok = flow(r); ok.write()
    // a second call cannot reuse the first call's entry: the same entry ref is the same entry, which already belongs to a call
    const dup = flow(r)
    expect(() => r.db.tx(() => writeMovement(r.db, { ...dup.input(), entry: { ...dup.entry, ref: ok.entry.ref } }, T0))).toThrow(/UNIQUE|entry|amount/)
  })
  it('the re-proof requires the entry for a money-moving operation, of this household, of the request\'s amount, even if the row is rewritten to name another household\'s real entry', async () => {
    const r = await make({ lookup: true, idempotency: true })
    r.db.run("INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES ('usr_b', 'b', 'B', 'x', 1)")
    const { openHousehold } = await import('./household.ts')
    openHousehold(r.db, 'usr_b', { bank: 100_000_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 } as never, {}, T0)
    const other = r.db.tx(() => post(r.db, { userId: 'usr_b', ts: T0, kind: 'spend', ref: 'b:1', memo: 'b', lines: [{ account: 'clear:pay', amount: 12_345n }, { account: 'eq:opening', amount: -12_345n }] }).id)
    const id = r.row()
    forge(r, 'UPDATE outbox SET ledger_entry_id = ? WHERE id = ?', other, id)
    expect(reproveRow(r.db, get(r, id))).toMatch(/does not exist for this household/)
    forge(r, "UPDATE outbox SET ledger_entry_id = NULL WHERE id = ?", id)
    expect(reproveRow(r.db, get(r, id))).toMatch(/names no ledger entry/)
    const small = r.db.tx(() => post(r.db, { userId: r.kit.userId, ts: T0, kind: 'spend', ref: 'small:1', memo: 's', lines: [{ account: 'clear:pay', amount: 100n }, { account: 'eq:opening', amount: -100n }] }).id)
    forge(r, 'UPDATE outbox SET ledger_entry_id = ? WHERE id = ?', small, id)
    expect(reproveRow(r.db, get(r, id))).toMatch(/does not move the request's amount/)
  })
  it('every port\'s moving operation carries an amount in its request, and every moving operation is a change', () => {
    for (const p of PORTS) for (const m of p.moving ?? []) {
      expect(p.changes, `${p.id}.${m}`).toContain(m)
      const src = readFileSync(join(HERE, 'ports', PORT_FILES[p.id]!), 'utf8')
      const line = src.split('\n').find((l) => new RegExp(`^  ${m}\\(`).test(l))!
      const named = /Keyed<(?:Resolved<)?(\w+)>/.exec(line)?.[1]
      const body = named ? new RegExp(`interface ${named} \\{[^}]*\\}`).exec(src)?.[0] ?? '' : line
      expect(`${line} ${body}`, `${p.id}.${m} states its amount`).toMatch(/\bamount: Amount\b/)
    }
  })
})

describe('the worker makes the call', () => {
  it('sends one approved row once, with the row\'s key, and records the provider\'s reference; money arrives exact', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const id = r.row({ amountMinor: 9_007_199_254_740_993n })
    const rep = await r.worker.runOnce(T0)
    expect(rep).toMatchObject({ claimed: 1, accepted: 1 })
    expect(r.sim.payouts).toHaveLength(1)
    expect(r.sim.payouts[0]!.key).toBe(get(r, id).idempotency_key)
    expect((r.sim.payouts[0]!.body.amount as { minor: string }).minor).toBe('9007199254740993')
    expect(get(r, id)).toMatchObject({ state: 'accepted', provider_ref: 'po_1', attempts: 1, error: null })
    expect((await r.worker.runOnce(T0 + 1000)).claimed).toBe(0)
    expect(r.sim.payouts).toHaveLength(1)
    expect(r.db.get<{ service: string }>("SELECT service FROM heartbeats WHERE service = 'outbox-worker'")).toBeTruthy()
  })
  it('two workers on one database send each row once (a claim is one guarded update)', async () => {
    const r = await make({ lookup: true, idempotency: false })
    const w2 = new OutboxWorker({ db: r.db, mode: 'paper', adapters: { testpay: r.mod }, instance: 'wrk_second', build: (m) => m.create({ baseUrl: r.host.urlOf('testpay'), secret: null, transport: outboundFor('testpay', 'simulator', r.host.urlOf('testpay')), now: () => T0, settings: {} }) })
    for (let i = 0; i < 6; i++) r.row()
    await Promise.all([r.worker.runOnce(T0), w2.runOnce(T0)])
    expect(r.sim.payouts).toHaveLength(6)
    expect(new Set(r.sim.payouts.map((p) => p.key)).size).toBe(6)
  })
  it('a provider\'s refusal is final: failed, not tried again', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const id = r.row(); r.sim.refuseWith = 422
    await r.worker.runOnce(T0)
    expect(get(r, id)).toMatchObject({ state: 'failed', error: expect.stringMatching(/refused/) })
    r.sim.refuseWith = null
    await r.worker.runOnce(T0 + 10 * 60_000)
    expect(r.sim.payouts).toHaveLength(0)
  })
})

describe('re-proof against the owner\'s approval, before any call (amendment A1)', () => {
  const tamper2 = (r: Rig, hash: string, id: string): void => { forge(r, 'UPDATE outbox SET request_hash = ? WHERE id = ?', hash, id) }
  const tamper = (r: Rig, sql: string, ...p: (string | number)[]): void => { forge(r, sql, ...p) }
  it('a row rewritten by another process (the amount changed, the hash left alone or recomputed) pays nobody', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const a = r.row(), b = r.row()
    tamper(r, "UPDATE outbox SET request_json = replace(request_json, '12345', '99999') WHERE id = ?", a)
    const rep = await r.worker.runOnce(T0)
    expect(get(r, a)).toMatchObject({ state: 'refused', error: expect.stringMatching(/hash no longer matches/) })
    expect(get(r, b).state).toBe('accepted') // a neighbour is unharmed
    expect(rep).toMatchObject({ refused: 1, accepted: 1 })
    expect(r.sim.payouts).toHaveLength(1)
  })
  it('an attacker who ALSO recomputes the hash is still refused: the approval states the amount, not the row', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const a = r.row()
    const row = get(r, a)
    const request_json = row.request_json.replace('12345', '99999')
    const { outboxRequestHash } = await import('./outbox.ts')
    tamper(r, 'UPDATE outbox SET request_json = ?, request_hash = ? WHERE id = ?', request_json, outboxRequestHash({ ...row, request_json }), a)
    await r.worker.runOnce(T0)
    expect(get(r, a)).toMatchObject({ state: 'refused', error: expect.stringMatching(/does not authorise this call|does not move the request's amount/) })
    expect(r.sim.payouts).toHaveLength(0)
  })
  it('a row pointed at another approval (even one that is genuinely signed) is refused', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const a = r.row(), b = r.row({ at: T0 + 1 })
    const other = r.kit.approveOwner('action:eco_unused', JSON.stringify({ v: 1, economicId: 'eco_unused', action: { kind: 'payout', venue: 'testpay', params: {} } })) // genuinely signed, and not spent by anything
    tamper(r, 'UPDATE outbox SET approval_id = ? WHERE id = ?', other, a)
    await r.worker.runOnce(T0 + 2)
    expect(get(r, a).state).toBe('refused')
    expect(get(r, b).state).toBe('accepted')
    expect(r.sim.payouts).toHaveLength(1)
  })
  it('an approval that is not confirmed, was never signed by passkey, or whose terms were edited proves nothing', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const cases: string[] = []
    for (const [name, sql] of [
      ['unconfirmed', 'UPDATE approvals SET confirmed_at = NULL WHERE id = ?'],
      ['not a passkey', "UPDATE approvals SET method = 'session' WHERE id = ?"],
      ['edited terms', "UPDATE approvals SET document = replace(document, 'testpay', 'evilpay') WHERE id = ?"],
    ] as const) {
      const id = r.row(); cases.push(id)
      r.db.run(sql, get(r, id).approval_id)
      await r.worker.runOnce(T0)
      expect(get(r, id).state, name).toBe('refused')
    }
    expect(r.sim.payouts).toHaveLength(0)
  })
  it('a purpose with no binding rule authorises nothing (fail closed), and a row of another money mode is refused', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const a = r.row()
    r.db.run("UPDATE approvals SET purpose = 'unheard-of' WHERE id = ?", get(r, a).approval_id)
    expect(reproveRow(r.db, get(r, a))).toMatch(/cannot read|no rule|not proven|not a version/i)
    const b = r.row()
    const { outboxRequestHash } = await import('./outbox.ts')
    tamper(r, "UPDATE outbox SET written_mode = 'live' WHERE id = ?", b)
    expect(reproveRow(r.db, get(r, b))).toMatch(/hash no longer matches/) // the mode is in the hash
    tamper2(r, outboxRequestHash({ ...get(r, b) }), b)
    expect(reproveRow(r.db, get(r, b))).toMatch(/written in live mode and this store is paper/)
    await r.worker.runOnce(T0)
    expect(r.sim.payouts).toHaveLength(0)
  })
  it('the household\'s ledger entry must exist when the row names one', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const a = r.row()
    forge(r, "UPDATE outbox SET ledger_entry_id = 'ent_missing' WHERE id = ?", a)
    const row = get(r, a)
    const { outboxRequestHash } = await import('./outbox.ts')
    expect(outboxRequestHash(row)).toBe(row.request_hash) // the entry id is not in the hash: the approval and the books are what prove it
    expect(reproveRow(r.db, row)).toMatch(/ledger entry/)
  })
})

describe('in doubt: settled by asking, never by sending again (amendment A2)', () => {
  it('a call whose connection is cut AFTER the provider acted: in doubt, the lookup finds it, the provider made ONE payout', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const id = r.row()
    r.host.fault('testpay', { kind: 'drop-after' })
    expect(await r.worker.runOnce(T0)).toMatchObject({ inDoubt: 1 })
    expect(get(r, id).state).toBe('in_doubt')
    expect(r.sim.payouts).toHaveLength(1)
    expect(await r.worker.runOnce(T0 + LOOKUP_EVERY_MS)).toMatchObject({ settled: 1 })
    expect(get(r, id)).toMatchObject({ state: 'settled', settled_by: 'lookup', provider_ref: 'po_1' })
    expect(r.sim.payouts).toHaveLength(1)
  })
  it('a timeout while the provider goes on to act: in doubt, then settled by the lookup, nothing sent twice', async () => {
    const r = await make({ lookup: true, idempotency: true }, { callTimeoutMs: 150 })
    const id = r.row()
    r.host.fault('testpay', { kind: 'delay', ms: 400 })
    await r.worker.runOnce(T0)
    expect(get(r, id).state).toBe('in_doubt')
    await new Promise((res) => setTimeout(res, 500)) // the provider finishes what it began
    await r.worker.runOnce(T0 + LOOKUP_EVERY_MS)
    expect(get(r, id)).toMatchObject({ state: 'settled', settled_by: 'lookup' })
    expect(r.sim.payouts).toHaveLength(1)
  })
  it('a crash between the provider\'s acknowledgement and our commit: the row is left sending, the next pass makes it in doubt, the lookup settles it', async () => {
    const crash = { on: true }
    const r = await make({ lookup: true, idempotency: true }, { afterCall: () => { if (crash.on) throw new Error('process killed') } })
    const id = r.row()
    expect(await r.worker.runOnce(T0)).toMatchObject({ errors: 1, accepted: 0 }) // the row's own failure is that row's: the pass goes on
    expect(get(r, id)).toMatchObject({ state: 'sending', provider_ref: null })
    expect(r.sim.payouts).toHaveLength(1)
    crash.on = false
    expect((await r.worker.runOnce(T0 + SENDING_STALE_MS - 1)).inDoubt).toBe(0) // not yet stale: another worker may still be at it
    expect(await r.worker.runOnce(T0 + SENDING_STALE_MS + 1)).toMatchObject({ inDoubt: 1, settled: 1 }) // made in doubt, then asked in the same pass
    expect(r.sim.payouts).toHaveLength(1)
    expect(get(r, id).state).toBe('settled')
  })
  it('a definite not-found inside the provider\'s idempotency window permits one more attempt with the SAME key', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const id = r.row()
    r.host.fault('testpay', { kind: 'refuse-before' }) // cut before the provider acted
    await r.worker.runOnce(T0)
    expect(get(r, id).state).toBe('in_doubt')
    expect(r.sim.payouts).toHaveLength(0)
    expect(await r.worker.runOnce(T0 + LOOKUP_EVERY_MS)).toMatchObject({ retried: 1 })
    expect(get(r, id).state).toBe('pending')
    await r.worker.runOnce(T0 + LOOKUP_EVERY_MS + 1)
    expect(get(r, id)).toMatchObject({ state: 'accepted' })
    expect(r.sim.payouts).toHaveLength(1)
  })
  it('a provider with NO idempotency: not-found does not permit a retry (it could pay twice), it goes to an operator', async () => {
    const r = await make({ lookup: true, idempotency: false })
    const id = r.row()
    r.host.fault('testpay', { kind: 'refuse-before' })
    await r.worker.runOnce(T0)
    expect(await r.worker.runOnce(T0 + LOOKUP_EVERY_MS)).toMatchObject({ operator: 1 })
    expect(get(r, id)).toMatchObject({ state: 'operator', error: expect.stringMatching(/cannot be sent it again safely/) })
    expect(r.sim.payouts).toHaveLength(0)
    expect(r.db.get("SELECT 1 FROM events WHERE type = 'operator-alert'")).toBeTruthy()
    expect(r.db.get("SELECT 1 FROM audit WHERE action = 'outbox.operator'")).toBeTruthy()
  })
  it('an EXPIRED idempotency window: not-found no longer permits a retry', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const id = r.row()
    r.host.fault('testpay', { kind: 'refuse-before' })
    await r.worker.runOnce(T0)
    await r.worker.runOnce(T0 + TESTPAY_WINDOW_MS + 1)
    expect(get(r, id).state).toBe('operator')
    expect(r.sim.payouts).toHaveLength(0)
  })
  it('a lookup that itself fails leaves the row in doubt and asks again later; after a day it is an operator\'s', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const id = r.row()
    r.host.fault('testpay', { kind: 'drop-after' })
    await r.worker.runOnce(T0)
    r.host.fault('testpay', { kind: 'status', status: 503 })
    await r.worker.runOnce(T0 + LOOKUP_EVERY_MS)
    expect(get(r, id).state).toBe('in_doubt')
    r.host.fault('testpay', { kind: 'status', status: 503 })
    await r.worker.runOnce(T0 + 25 * 3_600_000)
    expect(get(r, id).state).toBe('operator')
    expect(r.sim.payouts).toHaveLength(1)
  })
  it('a provider with NO lookup: the row waits for the next statement, which settles it without a person; what no statement settles goes to an operator', async () => {
    const r = await make({ lookup: false, idempotency: true })
    const a = r.row(), b = r.row()
    r.host.fault('testpay', { kind: 'drop-after' }); r.host.fault('testpay', { kind: 'refuse-before' })
    await r.worker.runOnce(T0)
    expect([get(r, a).state, get(r, b).state]).toEqual(['in_doubt', 'in_doubt'])
    await r.worker.runOnce(T0 + 2 * 3_600_000) // the worker asks nothing: there is nothing to ask
    expect(r.sim.payouts).toHaveLength(1)
    const line: StatementLine = { reference: 'STMT-LINE-1', qedReference: get(r, a).idempotency_key, batchId: null, postedOn: '2026-11-19', valueDate: '2026-11-19', direction: 'out', amount: INR(12_345n), fee: null, description: 'payout' }
    const st = { account: 'acct-qed-1', lines: [line] }, mine = { account: 'acct-qed-1' }
    expect(settleFromStatement(r.db, 'testpay', st, mine, T0 + 86_400_000)).toEqual({ settled: [a], operator: [] })
    expect(get(r, a)).toMatchObject({ state: 'settled', settled_by: 'statement', provider_ref: 'STMT-LINE-1' })
    expect(escalateUnsettled(r.db, 'testpay', T0 + 86_400_000, T0 + 86_400_000)).toEqual([b])
    expect(get(r, b)).toMatchObject({ state: 'operator', error: expect.stringMatching(/carries no line/) })
    expect(settleFromStatement(r.db, 'testpay', st, mine, T0 + 2 * 86_400_000)).toEqual({ settled: [], operator: [] }) // settling twice changes nothing
  })
  it('a provider with no lookup and no statement for a week: an operator', async () => {
    const r = await make({ lookup: false, idempotency: false })
    const id = r.row()
    r.host.fault('testpay', { kind: 'drop-after' })
    await r.worker.runOnce(T0)
    await r.worker.runOnce(T0 + 8 * 86_400_000)
    expect(get(r, id).state).toBe('operator')
  })
})

describe('not sent: the one failure that is tried again', () => {
  it('a refused connection (nothing was written) goes back to pending a few times, then to an operator; the provider never saw a byte', async () => {
    const r = await make({ lookup: true, idempotency: true }, { baseUrlOverride: await closedPort() })
    const id = r.row()
    let t = T0
    for (let i = 0; i < MAX_NOT_SENT - 1; i++) { expect(await r.worker.runOnce(t)).toMatchObject({ retried: 1 }); expect(get(r, id)).toMatchObject({ state: 'pending', attempts: 0, not_sent: i + 1 }); t += NOT_SENT_RETRY_MS }
    expect(await r.worker.runOnce(t)).toMatchObject({ operator: 1 })
    expect(get(r, id)).toMatchObject({ state: 'operator', not_sent: MAX_NOT_SENT })
    expect(r.sim.payouts).toHaveLength(0)
  })
  it('not before the retry time', async () => {
    const r = await make({ lookup: true, idempotency: true }, { baseUrlOverride: await closedPort() })
    r.row()
    await r.worker.runOnce(T0)
    expect((await r.worker.runOnce(T0 + NOT_SENT_RETRY_MS - 1)).claimed).toBe(0)
  })
})

describe('its own process, its own lease (amendment A1)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-worker-lock-'))
  afterAll(() => { rmSync(dir, { recursive: true, force: true }) })
  it('a second worker is refused while the first\'s lease is fresh and its process alive; the lease lapses; the engine\'s heartbeat is a different row and is never touched', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const w1 = second(r, 'wrk_one'), w2 = second(r, 'wrk_two')
    w1.holdLease(T0)
    expect(() => w2.holdLease(T0 + 1000)).toThrow(WorkerLocked)
    await w1.runOnce(T0 + 5000) // the beat renews the lease
    expect(() => w2.holdLease(T0 + 5000 + LEASE_MS - 1)).toThrow(WorkerLocked)
    expect(() => w2.holdLease(T0 + 5000 + LEASE_MS + 1)).not.toThrow()
    expect(await w1.runOnce(T0 + 5000 + LEASE_MS + 2)).toMatchObject({ errors: 0 }) // it finds another holder at its next beat and stops
    expect((await w1.runOnce(T0 + 5000 + LEASE_MS + 3)).skipped).toBe(true)
    expect(r.db.get("SELECT 1 FROM heartbeats WHERE service = 'engine'")).toBeUndefined()
  })
  it('there is no second kind of lock: the worker opens no database of its own (the ratchet\'s openers) and uses no file lock but the marker', () => {
    const src = readFileSync(join(HERE, 'outbox-worker.ts'), 'utf8')
    expect(src).not.toMatch(/DatabaseSync|BEGIN EXCLUSIVE|PRAGMA/)
  })
  it('the engine fenced (its heartbeat row names another engine, its lock held elsewhere) does not stop the worker: payouts continue', async () => {
    const r = await make({ lookup: true, idempotency: true })
    r.db.run("INSERT INTO heartbeats (service, pid, started_at, beat_at, detail_json) VALUES ('engine', 999999, 1, 1, '{\"instance\":\"someone-else\"}')")
    const id = r.row()
    expect(await r.worker.runOnce(T0)).toMatchObject({ accepted: 1 })
    expect(get(r, id).state).toBe('accepted')
  })
  it('the worker module imports neither the engine nor the API, and has its own entry point', () => {
    const src = readFileSync(join(HERE, 'outbox-worker.ts'), 'utf8')
    expect(src).not.toMatch(/from '\.\/(engine|api)\.ts'/)
    const main = readFileSync(join(HERE, 'outbox-worker-main.ts'), 'utf8')
    expect(main).toMatch(/holdLease/)
    expect(main).toMatch(/outbox-lock/)
    expect(main).not.toMatch(/from '\.\/(engine|api)\.ts'/)
    expect(JSON.parse(readFileSync(join(HERE, '..', 'package.json'), 'utf8')).scripts.worker).toBe('node server/outbox-worker-main.ts')
  })
  it('a worker of another mode refuses the store (the store holds its mode for life)', async () => {
    const dbp = join(dir, 'm.db')
    const db = openDb(dbp)
    const { bindStoreMode } = await import('./mode.ts')
    bindStoreMode(db, 'sandbox')
    expect(() => new OutboxWorker({ db, mode: 'paper', adapters: {} })).toThrow(/mode/i)
    expect(() => new OutboxWorker({ db, mode: 'sandbox', adapters: {} })).not.toThrow()
    db.close()
  })
})

// ============================================================================================================ round 2 (the independent review)

const second = (r: Rig, instance = 'wrk_second', o: Partial<ConstructorParameters<typeof OutboxWorker>[0]> = {}): OutboxWorker => new OutboxWorker({ db: r.db, mode: 'paper', adapters: { testpay: r.mod }, instance, build: (m) => m.create({ baseUrl: r.host.urlOf('testpay'), secret: null, transport: outboundFor('testpay', 'simulator', r.host.urlOf('testpay')), now: () => T0, settings: {} }), ...o })

describe('M1: the worker does not race itself', () => {
  it('one pass at a time: a slow provider never sees one key twice at once', async () => {
    const r = await make({ lookup: true, idempotency: false }, { callTimeoutMs: 5_000 })
    r.row()
    r.host.fault('testpay', { kind: 'delay', ms: 300 })
    const first = r.worker.runOnce(T0)
    const overlapping = await Promise.all([r.worker.runOnce(T0 + 1), r.worker.runOnce(T0 + 2)])
    expect(overlapping.every((x) => x.skipped)).toBe(true)
    expect((await first).accepted).toBe(1)
    expect(r.sim.payouts).toHaveLength(1)
    expect(r.host.seen.testpay).toBe(1)
  })
  it('an in-doubt row is claimed before it is asked about: two workers ask the provider once', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const id = r.row()
    r.host.fault('testpay', { kind: 'drop-after' })
    await r.worker.runOnce(T0)
    const w2 = second(r)
    r.host.fault('testpay', { kind: 'delay', ms: 250 })
    await Promise.all([r.worker.runOnce(T0 + LOOKUP_EVERY_MS), w2.runOnce(T0 + LOOKUP_EVERY_MS)])
    expect(r.sim.lookups).toBe(1)
    expect(get(r, id).state).toBe('settled')
  })
  it('every state change is conditional on the state AND the claimer: a claim taken away leaves the row to its new holder', async () => {
    const r = await make({ lookup: true, idempotency: true }, { afterCall: (row) => { r.db.run("UPDATE outbox SET claimed_by = 'someone-else' WHERE id = ?", row.id) } })
    const id = r.row()
    const rep = await r.worker.runOnce(T0)
    expect(rep.accepted).toBe(0)
    expect(get(r, id)).toMatchObject({ state: 'sending', claimed_by: 'someone-else', provider_ref: null })
  })
  it('the clock is read at the moment of each claim, not once per pass', async () => {
    const base = Date.now()
    const r = await make({ lookup: true, idempotency: true }, { callTimeoutMs: 5_000, clock: () => T0 + 10 + (Date.now() - base) })
    const a = r.row({ at: T0 }), b = r.row({ at: T0 + 1 })
    r.host.fault('testpay', { kind: 'delay', ms: 250 })
    await r.worker.runOnce()
    expect(get(r, b).claimed_at! - get(r, a).claimed_at!).toBeGreaterThanOrEqual(200)
  })
})

describe('M2: only the shared transport decides "not sent"; the window is re-checked at send time', () => {
  it('an adapter cannot make a not-sent failure, and no adapter file names the transport\'s proof', () => {
    expect(() => new CallFailure('not-sent', 'x')).toThrow(/Only the shared transport/)
    const bad: string[] = []
    const walk = (d: string): void => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (/\.ts$/.test(n) && !/\.test\.ts$/.test(n) && !['http.ts', 'outbound.ts'].includes(n) && !/^test-support/.test(n)) { if (/TRANSPORT_SAW_NO_CONNECTION|'not-sent'/.test(readFileSync(p, 'utf8'))) bad.push(p) } } }
    walk(join(HERE, 'adapters'))
    expect(bad).toEqual([])
  })
  it('a connection cut after the request went out is in doubt, never not sent; a refused connection is not sent', async () => {
    const { simHostWithAll, against } = await import('./adapters/test-support.ts')
    const host = await simHostWithAll()
    try {
      const ecb = against(host, 'ecb').ports['market-data'] as { referenceRates(): Promise<unknown> }
      host.fault('ecb', { kind: 'drop-after' })
      await expect(ecb.referenceRates()).rejects.toMatchObject({ kind: 'in-doubt' })
      host.fault('ecb', { kind: 'refuse-before' })
      await expect(ecb.referenceRates()).rejects.toMatchObject({ kind: 'in-doubt' })
      host.fault('ecb', { kind: 'delay', ms: 400 })
      const slow = against(host, 'ecb').ports['market-data'] as { referenceRates(): Promise<unknown> }
      void slow
    } finally { await host.close() }
    const dead = await closedPort()
    const { ADAPTERS } = await import('./adapters/registry.generated.ts')
    const m = ADAPTERS.ecb!
    const base = dead.replace('/testpay', '/ecb')
    const inst = m.create({ baseUrl: base, secret: null, transport: outboundFor('ecb', 'simulator', base), now: Date.now, settings: {} })
    await expect((inst.ports['market-data'] as { referenceRates(): Promise<unknown> }).referenceRates()).rejects.toMatchObject({ kind: 'not-sent' })
  })
  it('408, 409, 425 and 429 are in doubt, other 4xx are refusals, 5xx are in doubt (both reference adapters)', async () => {
    const { simHostWithAll, against } = await import('./adapters/test-support.ts')
    const host = await simHostWithAll()
    try {
      const ecb = against(host, 'ecb').ports['market-data'] as { referenceRates(): Promise<unknown> }
      const pm = (against(host, 'postmark', { secret: 'POSTMARK_API_TEST', settings: { from: 'QED <no-reply@mail.example.com>' } }).ports.message) as { send(r: unknown): Promise<unknown> }
      const mail = { channel: 'email', to: 'a@example.com', subject: 's', body: 'b', purpose: 'p', idempotencyKey: 'msg:abcdefgh-1' }
      for (const [status, kind] of [[408, 'in-doubt'], [409, 'in-doubt'], [425, 'in-doubt'], [429, 'in-doubt'], [500, 'in-doubt'], [400, 'refused'], [404, 'refused']] as const) {
        host.fault('ecb', { kind: 'status', status }); await expect(ecb.referenceRates(), `ecb ${status}`).rejects.toMatchObject({ kind })
        host.fault('postmark', { kind: 'status', status, text: '{"ErrorCode":0}' }); await expect(pm.send(mail), `postmark ${status}`).rejects.toMatchObject({ kind })
      }
    } finally { await host.close() }
  })
  it('Postmark answering 200 without a MessageID is in doubt (it may have sent), not refused', async () => {
    const { simHostWithAll, against } = await import('./adapters/test-support.ts')
    const host = await simHostWithAll()
    try {
      const pm = (against(host, 'postmark', { secret: 'POSTMARK_API_TEST', settings: {} }).ports.message) as { send(r: unknown): Promise<unknown> }
      host.fault('postmark', { kind: 'status', status: 200, text: '{"ErrorCode":0,"Message":"OK"}' })
      await expect(pm.send({ channel: 'email', to: 'a@example.com', subject: 's', body: 'b', purpose: 'p', idempotencyKey: 'msg:abcdefgh-2' })).rejects.toMatchObject({ kind: 'in-doubt' })
    } finally { await host.close() }
  })
  it('a retry decided inside the idempotency window is not sent once the window has closed', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const id = r.row()
    r.host.fault('testpay', { kind: 'refuse-before' })
    await r.worker.runOnce(T0)
    expect(await r.worker.runOnce(T0 + LOOKUP_EVERY_MS)).toMatchObject({ retried: 1 })
    expect(get(r, id).state).toBe('pending')
    // the retry is picked up only after the window has closed
    const rep = await r.worker.runOnce(T0 + TESTPAY_WINDOW_MS + 5_000)
    expect(rep.operator).toBe(1)
    expect(get(r, id)).toMatchObject({ state: 'operator', error: expect.stringMatching(/window closed before the retry/) })
    expect(r.sim.payouts).toHaveLength(0)
    expect(r.host.seen.testpay).toBe(2) // the first, cut call and the lookup that found nothing: no second call
  })
})

describe('M3: one bad provider stops nothing', () => {
  it('an adapter that cannot be built is recorded; its rows wait; every other provider is served', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const bad: AdapterModule = { ...r.mod, id: 'badpay', create: () => { throw new Error('credential missing') } }
    const w = new OutboxWorker({ db: r.db, mode: 'paper', adapters: { testpay: r.mod, badpay: bad }, instance: 'wrk_m3', build: (m) => m.create({ baseUrl: r.host.urlOf('testpay'), secret: null, transport: outboundFor('testpay', 'simulator', r.host.urlOf('testpay')), now: () => T0, settings: {} }) })
    expect([...w.broken.keys()]).toEqual(['badpay'])
    const waiting = r.row({ provider: 'badpay' }), served = r.row()
    const rep = await w.runOnce(T0)
    expect(rep).toMatchObject({ accepted: 1, blocked: 1 })
    expect(get(r, waiting).state).toBe('pending')
    expect(get(r, served).state).toBe('accepted')
    expect(JSON.parse(r.db.get<{ detail_json: string }>("SELECT detail_json FROM heartbeats WHERE service = 'outbox-worker'")!.detail_json).broken).toEqual(['badpay'])
  })
  it('a row whose own handling throws is counted and left; the rest of the pass goes on', async () => {
    const boom = { n: 0 }
    const r = await make({ lookup: true, idempotency: true }, { afterCall: () => { if (boom.n++ === 0) throw new Error('boom') } })
    const a = r.row(), b = r.row({ at: T0 + 1 })
    const rep = await r.worker.runOnce(T0 + 2)
    expect(rep).toMatchObject({ errors: 1, accepted: 1 })
    expect(get(r, a).state).toBe('sending')
    expect(get(r, b).state).toBe('accepted')
    expect(r.db.get("SELECT 1 FROM audit WHERE action = 'outbox.worker-error'")).toBeTruthy()
  })
})

describe('M4: stuck rows raise an alarm', () => {
  it('the health figures count the rows and the heartbeat\'s age, and name what is wrong', async () => {
    const r = await make({ lookup: true, idempotency: true })
    expect(outboxHealth(r.db, T0)).toMatchObject({ used: false, depth: 0, problems: [] })
    r.row(); r.row()
    expect(outboxHealth(r.db, T0 + 1000)).toMatchObject({ used: true, pending: 2, depth: 2, heartbeatAgeSeconds: null, problems: [expect.stringMatching(/no worker has ever reported/)] })
    await r.worker.runOnce(T0 + 2000)
    const h = outboxHealth(r.db, T0 + 2000)
    expect(h).toMatchObject({ pending: 0, depth: 0, heartbeatAgeSeconds: 0, problems: [] })
    const stuck = r.row({ at: T0 + 3000 })
    expect(outboxHealth(r.db, T0 + 3000 + 700_000)).toMatchObject({ depth: 1, oldestAgeSeconds: 700, problems: expect.arrayContaining([expect.stringMatching(/1\d minutes/)]) })
    void stuck
  })
  it('the worker opens an incident past a threshold and resolves it on recovery; an operator row alarms; a failed re-proof tells an operator', async () => {
    const r = await make({ lookup: true, idempotency: false })
    const id = r.row()
    r.host.fault('testpay', { kind: 'refuse-before' })
    await r.worker.runOnce(T0)
    await r.worker.runOnce(T0 + LOOKUP_EVERY_MS) // no idempotency: an operator
    expect(get(r, id).state).toBe('operator')
    expect(incidentOpen(r.db, OUTBOX_INCIDENT_KEY)).toBe(true)
    expect(outboxHealth(r.db, T0 + 2 * LOOKUP_EVERY_MS).problems.join()).toMatch(/need an operator/)
    const t = r.row({ at: T0 + 10 })
    forge(r, "UPDATE outbox SET request_json = replace(request_json, '12345', '1') WHERE id = ?", t)
    await r.worker.runOnce(T0 + 20)
    expect(get(r, t).state).toBe('refused')
    expect(r.db.all<{ payload_json: string }>("SELECT payload_json FROM events WHERE type = 'operator-alert'").some((e) => /re-proof failed/.test(e.payload_json))).toBe(true)
  })
  it('the readiness page shows the outbox when it is in use, never gating, and the platform\'s names exist', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const rp = { db: r.db, now: T0, draining: false, wallet: 'not configured' as const, requireWallet: false }
    expect(readinessReport(rp).checks.map((c) => c.name)).not.toContain('outbox')
    r.row()
    const c = readinessReport({ ...rp, now: T0 + 5000 }).checks.find((x) => x.name === 'outbox')!
    expect(c).toMatchObject({ ok: false, gating: false })
    expect(c.detail).toMatch(/1 pending/)
    const h = outboxHealth(r.db, T0)
    expect(Object.keys(h)).toEqual(expect.arrayContaining(['depth', 'oldestAgeSeconds']))
  })
})

describe('M7: provider credentials', () => {
  it('are read from files by the one function (a file first, the variable only for a development run), and the supervisor strips every QED_ADAPTER_ variable from every child', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-creds-'))
    try {
      writeFileSync(join(dir, 'QED_ADAPTER_POSTMARK_SECRET'), 'from-the-file-0001\n')
      expect(adapterSecret('postmark', { QED_ADAPTER_POSTMARK_SECRET: 'from-env' }, dir)).toBe('from-the-file-0001')
      expect(adapterSecret('postmark', { QED_ADAPTER_POSTMARK_SECRET: 'from-env' }, join(dir, 'none'))).toBe('from-env')
      expect(adapterSecret('other-id', {}, dir)).toBeNull()
      expect(adapterSecretName('bank-link')).toBe('QED_ADAPTER_BANK_LINK_SECRET')
    } finally { rmSync(dir, { recursive: true, force: true }) }
    const sup = readFileSync(join(HERE, '..', 'scripts', 'deploy', 'supervise.ts'), 'utf8')
    const at = sup.indexOf("k.startsWith('QED_ADAPTER_')")
    expect(at).toBeGreaterThan(sup.indexOf('const env: NodeJS.ProcessEnv = { ...process.env }'))
    expect(at).toBeLessThan(sup.indexOf('const say = '))
    expect(sup.slice(at - 80, at + 120)).toMatch(/delete env\[k\]/)
    expect(readFileSync(join(HERE, 'outbox-worker.ts'), 'utf8')).not.toMatch(/process\.env\.QED_ADAPTER|env\[`QED_ADAPTER/)
  })
})

describe('minor findings', () => {
  it('bindings are scoped by port, refused when registered twice, and registered where the worker and the API both load them', () => {
    expect(boundPairs()).toContain('action|payments')
    expect(boundPairs().filter((p) => p.endsWith('|identity'))).toEqual([])
    expect(() => registerApprovalBinding('action', 'payments', () => null)).toThrow(/already registered/)
    expect(() => registerApprovalBinding('action', 'nonsense', () => null)).toThrow(/no nonsense port/)
    expect(bindingFor('action', 'identity')).toBeUndefined()
    expect(readFileSync(join(HERE, 'outbox.ts'), 'utf8')).toMatch(/from '\.\/outbox-bindings\.ts'/)
  })
  it('a statement line settles a row only for the same amount, the same direction and the same account; otherwise an operator, with the difference named', async () => {
    const r = await make({ lookup: false, idempotency: true })
    const [a, b, c, d] = [r.row(), r.row(), r.row(), r.row()]
    for (let i = 0; i < 4; i++) r.host.fault('testpay', { kind: 'drop-after' })
    await r.worker.runOnce(T0)
    const L = (id: string, o: Partial<StatementLine> = {}): StatementLine => ({ reference: `S-${id}`, qedReference: get(r, id).idempotency_key, batchId: null, postedOn: '2026-11-19', valueDate: '2026-11-19', direction: 'out', amount: INR(12_345n), fee: null, description: 'x', ...o })
    const lines = [L(a), L(b, { amount: INR(12_346n) }), L(c, { direction: 'in' }), L(d)]
    const out = settleFromStatement(r.db, 'testpay', { account: 'acct-1', lines }, { account: 'acct-1' }, T0 + 1000)
    expect(out.settled.sort()).toEqual([a, d].sort())
    expect(out.operator.sort()).toEqual([b, c].sort())
    expect(get(r, b).error).toMatch(/amount is not the request's/)
    expect(get(r, c).error).toMatch(/the other way/)
    const e = r.row(); r.host.fault('testpay', { kind: 'drop-after' }); await r.worker.runOnce(T0 + 2000)
    const wrong = settleFromStatement(r.db, 'testpay', { account: 'acct-OTHER', lines: [L(e)] }, { account: 'acct-1' }, T0 + 3000)
    expect(wrong.operator).toEqual([e]); expect(get(r, e).error).toMatch(/another account/)
  })
  it('a RETURN line with a payout\'s key never settles it as paid: it settles it as returned (key, direction and amount all match)', async () => {
    const r = await make({ lookup: false, idempotency: true })
    const a = r.row(), b = r.row({ at: T0 + 1 })
    r.host.fault('testpay', { kind: 'drop-after' }); r.host.fault('testpay', { kind: 'drop-after' })
    await r.worker.runOnce(T0 + 2)
    const L = (id: string, o: Partial<StatementLine>): StatementLine => ({ reference: `RET-${id}`, qedReference: get(r, id).idempotency_key, batchId: null, postedOn: '2026-11-19', valueDate: '2026-11-19', direction: 'in', amount: INR(12_345n), fee: null, description: 'return', kind: 'return', ...o })
    const out = settleFromStatement(r.db, 'testpay', { account: 'acct-1', lines: [L(a, {}), L(b, { amount: INR(1n) })] }, { account: 'acct-1' }, T0 + 3)
    expect(out.settled).toEqual([a])
    expect(get(r, a)).toMatchObject({ state: 'returned', settled_by: 'statement' })
    expect(get(r, a).state).not.toBe('settled')
    expect(out.operator).toEqual([b]); expect(get(r, b).state).toBe('operator')
    // the same-direction "paid" line for the first still cannot reopen it
    expect(settleFromStatement(r.db, 'testpay', { account: 'acct-1', lines: [L(a, { kind: 'payment', direction: 'out' })] }, { account: 'acct-1' }, T0 + 4)).toEqual({ settled: [], operator: [] })
  })
  it('the provider\'s reference is the provider\'s own and unique: an answer without one goes to an operator, and two calls cannot share one', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const noRef = new OutboxWorker({ db: r.db, mode: 'paper', adapters: { testpay: r.mod }, instance: 'wrk_noref', build: (m) => { const i = m.create({ baseUrl: r.host.urlOf('testpay'), secret: null, transport: outboundFor('testpay', 'simulator', r.host.urlOf('testpay')), now: () => T0, settings: {} }); return { ...i, refOf: () => null } } })
    const id = r.row()
    await noRef.runOnce(T0)
    expect(get(r, id)).toMatchObject({ state: 'operator', provider_ref: null, error: expect.stringMatching(/without a reference/) })
    const a = r.row(), b = r.row({ at: T0 + 1 })
    await r.worker.runOnce(T0 + 10)
    expect(() => r.db.run('UPDATE outbox SET provider_ref = ? WHERE id = ?', get(r, a).provider_ref, b)).toThrow(UNIQUE_VIOLATION)
  })
  it('moneyInFlight counts an unfinished outbox row, and a finished one does not', async () => {
    const r = await make({ lookup: true, idempotency: true })
    r.row()
    expect(moneyInFlight(r.db, r.kit.userId).join()).toMatch(/call to an outside provider/)
    await r.worker.runOnce(T0)
    expect(moneyInFlight(r.db, r.kit.userId).join()).not.toMatch(/outside provider/)
  })
  it('SIGTERM finishes the call in flight: drain waits for the pass, and the row is accepted', async () => {
    const r = await make({ lookup: true, idempotency: true }, { callTimeoutMs: 5_000 })
    const id = r.row()
    r.host.fault('testpay', { kind: 'delay', ms: 250 })
    const pass = r.worker.runOnce(T0)
    await r.worker.drain()
    expect(get(r, id).state).toBe('accepted')
    await pass
  })
  it('the three generated registries ARE tracked (a fresh checkout and `git archive` build without a generator), and the drift test guards them', () => {
    const tracked = execFileSync('git', ['ls-files', '--', 'server/adapters/registry.generated.ts', 'server/adapters/hook-registry.generated.ts', 'sim/registry.generated.ts'], { cwd: join(HERE, '..'), encoding: 'utf8' }).trim().split('\n').sort()
    expect(tracked).toEqual(['server/adapters/hook-registry.generated.ts', 'server/adapters/registry.generated.ts', 'sim/registry.generated.ts'])
    expect(readFileSync(join(HERE, '..', '.gitignore'), 'utf8')).not.toMatch(/^server\/adapters\/registry\.generated\.ts/m)
  })
})

// ============================================================================================================ round 3 (the framework features the port lanes need)

const addMember = (r: Rig, person: string, role: string): void => { if (!r.db.get('SELECT 1 FROM users WHERE id = ?', person)) r.db.run("INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, 'x', 1)", person, person, person); r.db.run('INSERT INTO memberships (workspace_id, person_id, role, created_at) VALUES (?, ?, ?, 1) ON CONFLICT(workspace_id, person_id) DO UPDATE SET role = excluded.role, removed_at = NULL', r.kit.userId, person, role) }
/** A provider reference QED's own earlier call recorded (what a later call may name), as a raw row. */
const recordedRef = (r: Rig, ref: string, provider = 'testpay', port = 'payments', operation = 'payout'): void => { if (!r.db.get('SELECT 1 FROM outbox WHERE provider = ? AND provider_ref = ?', provider, ref)) r.db.run(`INSERT INTO outbox (id, user_id, port, provider, operation, idempotency_key, request_json, request_hash, authority, direction, lane, approval_id, provider_ref, written_mode, state, next_attempt_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, '{}', 'h', 'approval', 'raising', 'normal', ?, ?, 'paper', 'accepted', 1, 1, 1)`, `obx_rec_${provider}_${ref}`, r.kit.userId, port, provider, operation, `qed.rec_${provider}_${ref}`, `apr_rec_${ref}`, ref) }
const protect = (r: Rig, o: { actor?: string; ref?: string; objectRef?: string; operation?: string; request?: unknown; at?: number } = {}): string => { recordedRef(r, 'po_1'); return r.db.tx(() => writeOutbox(r.db, { userId: r.kit.userId, port: 'payments', provider: 'testpay', operation: o.operation ?? 'cancel', request: o.request ?? { paymentId: 'po_1' }, authority: { kind: 'protective', actorId: o.actor ?? 'usr_approver', ref: o.ref ?? `stop-${++seq}-00000001`, session: { stepUpFresh: true } }, objectRef: o.objectRef ?? 'po_1' }, o.at ?? T0)) }

describe('item 2: no personal data in an outbox row', () => {
  it('a request that carries a name, an e-mail, a phone, an address or an account number is refused; a party reference is not', async () => {
    const r = await make({ lookup: true, idempotency: true })
    addMember(r, 'usr_approver', 'approver')
    for (const bad of [{ name: 'Asha Rao' }, { payee: { email: 'a@b.com' } }, { phone: '+91 98765 43210' }, { address: '1 Main St' }, { accountRef: '123456789' }, { x: [{ dateOfBirth: '1990-01-01' }] }]) {
      expect(() => protect(r, { request: { paymentId: 'po_1', ...bad } }), JSON.stringify(bad)).toThrow(expect.objectContaining({ code: 'personal_data' }))
    }
    const rec = savePartyRecord(r.db, r.kit.userId, 'payee', { name: 'Asha Rao', accountRef: 'acct-1' }, T0)
    expect(() => protect(r, { request: { paymentId: 'po_1', payee: rec } })).not.toThrow()
    // a reference that is not a record of THIS household is refused at the write, whatever its form
    r.db.run("INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES ('usr_b2', 'b2', 'B', 'x', 1)")
    const theirs = savePartyRecord(r.db, 'usr_b2', 'payee', { name: 'Someone', accountRef: 'acct-9' }, T0)
    for (const ref of ['party:prt_abcdef123456', theirs, 'party:abcdef123456'] as const) expect(() => protect(r, { request: { paymentId: 'po_1', payee: ref } }), ref).toThrow(expect.objectContaining({ code: ref === 'party:abcdef123456' ? 'personal_data' : 'unrecorded_reference' })) // the wrong form is refused as a field, an unrecorded or another household's record as unrecorded
    deletePartyRecord(r.db, r.kit.userId, rec, T0)
    expect(() => protect(r, { request: { paymentId: 'po_1', payee: rec } })).toThrow(expect.objectContaining({ code: 'unrecorded_reference' })) // a deleted record is no record
  })
  it('a port\'s request type that is queued carries no personal field directly: it names a PartyRef', () => {
    const PERSONAL = /^(name|fullName|legalName|holderName|email|phone|mobile|address|street|city|postcode|dateOfBirth|dob|accountNumber|accountRef|iban|pan|aadhaar|taxId|ssn|beneficiaryName)$/
    const offenders: string[] = []
    for (const p of PORTS) {
      if (p.queued === false) continue
      const src = readFileSync(join(HERE, 'ports', PORT_FILES[p.id]!), 'utf8')
      const iface = /export interface \w+Port \{\n([\s\S]*?)\n\}/.exec(src)![1]!
      for (const line of iface.split('\n')) {
        const m = /^ {2}(\w+)\(req: Keyed<(?:Resolved<)?(\w+|\{[^}]*\})>?>?\)/.exec(line); if (!m || !p.changes.includes(m[1]!)) continue
        const body = m[2]!.startsWith('{') ? m[2]! : new RegExp(`interface ${m[2]} \\{[^}]*\\}`).exec(src)?.[0] ?? ''
        for (const f of body.matchAll(/(?:^|[{;,]\s*|\s)(?:readonly\s+)?(\w+)\??:\s*([^;,}]+)/g)) if (PERSONAL.test(f[1]!) && !/PartyRef/.test(f[2]!)) offenders.push(`${p.id}.${m[1]}: ${f[1]}`)
      }
    }
    expect(offenders).toEqual([])
  })
  it('the record is resolved at send time and never logged; deleting it leaves the row readable and unsendable', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const a = r.row(), b = r.row({ at: T0 + 1 })
    const ra = get(r, a)
    expect(ra.request_json).not.toMatch(/Asha|acct-1234/)
    expect(JSON.parse(ra.request_json).payee).toMatch(/^party:/)
    // b's record is deleted before it is sent
    const ref = JSON.parse(get(r, b).request_json).payee as string
    expect(deletePartyRecord(r.db, r.kit.userId, ref, T0)).toBe(true)
    await r.worker.runOnce(T0 + 2)
    expect((r.sim.payouts[0]!.body.payee as { name: string }).name).toBe('Asha Rao') // resolved for the provider
    expect(r.sim.payouts).toHaveLength(1)
    expect(get(r, b)).toMatchObject({ state: 'failed', error: expect.stringMatching(/was deleted/) })
    expect(r.db.get('SELECT 1 FROM entries WHERE ref = ?', `reverse:${r.db.get<{ ref: string }>('SELECT ref FROM entries WHERE id = ?', get(r, b).ledger_entry_id)!.ref}`)).toBeTruthy() // and its entry is reversed
    expect(get(r, b).request_json).toBe(JSON.parse(JSON.stringify({ ...JSON.parse(get(r, b).request_json) })) && get(r, b).request_json) // still readable
    const everything = JSON.stringify([r.db.all('SELECT * FROM outbox'), r.db.all('SELECT * FROM outbox_log'), r.db.all('SELECT * FROM audit'), r.db.all('SELECT * FROM events')])
    expect(everything).not.toMatch(/Asha Rao|acct-1234/)
  })
  it('the person\'s erasure takes the records with it: party_records is a person table that is deleted', () => {
    expect(readFileSync(join(HERE, 'records.ts'), 'utf8')).toMatch(/party_records: \{ scope: 'person'[^\n]*onDelete: 'delete'/)
  })
})

describe('item 3: protective operations (O-22)', () => {
  it('every port declares each operation\'s direction; a protective one is a change that does not move money, carries no amount or limit, and has no raising name', () => {
    const RAISING_NAME = /^(unfreeze|resume|raise|increase|enable|activate|issue|create|open|new|hold|debit|pay|send|collect|payout|refund|fill|place|set|grant)/i
    const protectiveOps: string[] = []
    for (const p of PORTS) for (const m of p.protective ?? []) {
      protectiveOps.push(`${p.id}.${m}`)
      expect(p.changes, `${p.id}.${m}`).toContain(m)
      expect(p.moving ?? [], `${p.id}.${m} moves money`).not.toContain(m)
      expect(RAISING_NAME.test(m), `${p.id}.${m} is named like something that raises`).toBe(false)
      const src = readFileSync(join(HERE, 'ports', PORT_FILES[p.id]!), 'utf8')
      const line = src.split('\n').find((l) => new RegExp(`^  ${m}\\(`).test(l))!
      expect(line, `${p.id}.${m} carries an amount or limit`).not.toMatch(/Amount|limit|max|amount|cap\b|budget/i)
    }
    expect(protectiveOps).toEqual(expect.arrayContaining(['card.freeze', 'mandate.revoke', 'payments.cancel', 'broker.cancelOrder']))
    // and the opposite pairs are NOT protective: they can raise what can move
    for (const raising of ['card.unfreeze', 'card.issueCard', 'mandate.create', 'mandate.debit', 'payments.payout']) expect(protectiveOps).not.toContain(raising)
  })
  it('an approver writes a protective call with NO approval spent; a viewer or an operator cannot; the authority needed is the stop\'s (approver), never less', async () => {
    const r = await make({ lookup: true, idempotency: true })
    addMember(r, 'usr_approver', 'approver'); addMember(r, 'usr_operator', 'operator'); addMember(r, 'usr_viewer', 'viewer'); addMember(r, 'usr_admin', 'admin')
    const id = protect(r)
    expect(get(r, id)).toMatchObject({ authority: 'protective', direction: 'protective', lane: 'protective', approval_id: null, actor_id: 'usr_approver' })
    expect(r.db.get("SELECT 1 FROM approvals WHERE consumed_at > 0")).toBeUndefined()
    for (const who of ['usr_operator', 'usr_viewer']) expect(() => protect(r, { actor: who }), who).toThrow(expect.objectContaining({ code: 'not_permitted' }))
    expect(() => protect(r, { actor: 'usr_stranger' })).toThrow(expect.objectContaining({ code: 'not_permitted' }))
    expect(() => protect(r, { actor: 'usr_admin' })).not.toThrow()
  })
  it('anything that can raise what can move needs a signed approval: a protective authority cannot write it, nor can a protective operation carry an amount', async () => {
    const r = await make({ lookup: true, idempotency: true })
    addMember(r, 'usr_approver', 'approver')
    expect(() => protect(r, { operation: 'createVirtualAccount', request: { personRef: savePartyRecord(r.db, r.kit.userId, 'person', { name: 'P' }, T0), currency: 'INR' } })).toThrow(expect.objectContaining({ code: 'not_protective' }))
    expect(() => protect(r, { operation: 'refund', request: { paymentId: 'po_1' } })).toThrow(/not_protective|moves money|entry_required/)
    expect(() => protect(r, { request: { paymentId: 'po_1', amount: INR(5n) } })).toThrow(expect.objectContaining({ code: 'raises' }))
    expect(() => protect(r, { request: { paymentId: 'po_1', limit: 10 } })).toThrow(expect.objectContaining({ code: 'field_not_allowed' })) // not even a field of the port
  })
  it('it is sent, and re-proved: an actor demoted since is refused, and nothing was spent from an approval', async () => {
    const r = await make({ lookup: true, idempotency: true })
    addMember(r, 'usr_approver', 'approver')
    const a = protect(r), b = protect(r, { at: T0 + 1 })
    r.db.run("UPDATE memberships SET role = 'viewer' WHERE person_id = 'usr_approver'")
    await r.worker.runOnce(T0 + 2)
    expect(get(r, a)).toMatchObject({ state: 'refused', error: expect.stringMatching(/no longer an approver/) })
    expect(r.sim.calls).toEqual([])
    void b
    r.db.run("UPDATE memberships SET role = 'approver' WHERE person_id = 'usr_approver'")
    const c = protect(r, { at: T0 + 3 })
    await r.worker.runOnce(T0 + 4)
    expect(get(r, c).state).toBe('accepted')
    expect(r.sim.calls).toEqual([`cancel:${get(r, c).idempotency_key}`])
  })
  it('the protective lane: a freeze goes ahead of fifty pending rows, and is never blocked by an in-doubt row of the opposite kind on the same object', async () => {
    const r = await make({ lookup: true, idempotency: true })
    addMember(r, 'usr_approver', 'approver')
    for (let i = 0; i < 50; i++) r.row({ at: T0 + i })
    const freeze = protect(r, { at: T0 + 100, objectRef: 'po_obj' })
    await r.worker.runOnce(T0 + 200)
    expect(r.sim.calls[0]).toBe(`cancel:${get(r, freeze).idempotency_key}`)
    expect(get(r, freeze).state).toBe('accepted')
    // an in-doubt raising row on the same object does not hold a later protective one back
    const r2 = await make({ lookup: false, idempotency: true }) // no lookup: the raising row stays in doubt until a statement
    addMember(r2, 'usr_approver', 'approver')
    const raising = r2.row({ objectRef: 'po_obj2' })
    r2.host.fault('testpay', { kind: 'drop-after' })
    await r2.worker.runOnce(T0)
    expect(get(r2, raising).state).toBe('in_doubt')
    const stop = protect(r2, { at: T0 + 10, objectRef: 'po_obj2' })
    await r2.worker.runOnce(T0 + 20)
    expect(get(r2, stop).state).toBe('accepted')
    expect(get(r2, raising).state).toBe('in_doubt')
  })
  it('the protective lane is looked at again between slow calls: a freeze written during a slow call waits for that one call, not for the queue', async () => {
    const r = await make({ lookup: true, idempotency: true }, { callTimeoutMs: 5_000 })
    addMember(r, 'usr_approver', 'approver')
    for (let i = 0; i < 5; i++) r.row({ at: T0 + i })
    r.host.fault('testpay', { kind: 'delay', ms: 150 })
    const pass = r.worker.runOnce(T0 + 100)
    await new Promise((res) => setTimeout(res, 40))
    const freeze = protect(r, { at: T0 + 50 })
    await pass
    const idx = r.sim.calls.findIndex((c) => c === `cancel:${get(r, freeze).idempotency_key}`)
    expect(idx).toBeGreaterThanOrEqual(0)
    expect(idx).toBeLessThanOrEqual(2) // after the slow call in flight and at most one more, not after all five
  })
})

describe('the owner may withdraw an unsent call', () => {
  it('pending moves to cancelled; sending, in doubt and accepted are too late, said plainly; no call, none', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const a = r.row(), b = r.row({ at: T0 + 1 }), c = r.row({ at: T0 + 2 })
    const ap = (id: string) => get(r, id).approval_id!
    expect(cancelCallOf(r.db, r.kit.userId, ap(a), T0 + 3)).toBe('cancelled')
    expect(get(r, a).state).toBe('cancelled')
    expect(r.db.all<{ ref: string }>('SELECT ref FROM entries').some((e) => e.ref.startsWith('reverse:'))).toBe(true) // its ledger entry is reversed with it
    r.host.fault('testpay', { kind: 'drop-after' })
    await r.worker.runOnce(T0 + 4)
    expect(get(r, b).state === 'in_doubt' || get(r, c).state === 'in_doubt').toBe(true)
    for (const id of [b, c]) expect(['too_late', 'finished'].includes(cancelCallOf(r.db, r.kit.userId, ap(id), T0 + 5)), id).toBe(true)
    expect(cancelCallOf(r.db, r.kit.userId, ap(c), T0 + 5)).toBe('too_late')
    expect(cancelCallOf(r.db, r.kit.userId, 'apr_none', T0)).toBe('none')
    const sent = r.sim.payouts.length
    await r.worker.runOnce(T0 + 6 + LOOKUP_EVERY_MS)
    expect(r.sim.payouts.length).toBe(sent) // the cancelled row was never sent
  })
  it('the route says so: it answers 409 too_late instead of ok-and-nothing, and withdraws an unsent call', () => {
    const api = readFileSync(join(HERE, 'api.ts'), 'utf8')
    const at = api.indexOf("route('POST', '/api/approvals/:id/cancel'")
    const body = api.slice(at, api.indexOf("route('POST', '/api/approvals/:id/renew'"))
    expect(body).toMatch(/cancelCallOf\(/)
    expect(body).toMatch(/'too_late'/)
    expect(body).toMatch(/cancelled: 'call'/)
  })
})

// the standing-authority fixture: a reader over a plain map, registered once
const AUTH = new Map<string, { userId: string; revoked: boolean; problem: string | null; perCall: bigint; perPeriod: bigint | null; maxCalls: number | null; allowed: string[] | null }>()
registerAuthorityReader('test-budget', 'payments', {
  // the payee is DERIVED from the request itself: the account of the party record it names
  payeeKey: (db, userId, request) => { const p = (request as { payee?: string } | null)?.payee; return p ? readPartyRecord(db, userId, p)?.accountRef ?? null : null },
  read: (_db, id) => { const a = AUTH.get(id); return a ? { userId: a.userId, revoked: a.revoked, problem: a.problem, terms: { perCall: a.perCall, perPeriod: a.perPeriod, maxCalls: a.maxCalls, instrument: 'INR', periodOf: () => '2026-11', allowed: a.allowed, expiresAt: null } } : null },
})
const payees = new WeakMap<object, `party:${string}`>()
describe('standing authority (proposed ADR-3 A8)', () => {
  const stand = (r: Rig, authorityId: string, executionId: string, o: { amountMinor?: bigint; account?: string; at?: number } = {}): string => {
    const at = o.at ?? T0, amountMinor = o.amountMinor ?? 1_000n
    const payee = o.account ? savePartyRecord(r.db, r.kit.userId, 'payee', { name: 'Someone', accountRef: o.account }, at) : (payees.get(r.db) ?? savePartyRecord(r.db, r.kit.userId, 'payee', { name: 'Asha Rao', accountRef: 'acct-1' }, at))
    if (!o.account) payees.set(r.db, payee)
    return r.db.tx(() => writeMovement(r.db, { userId: r.kit.userId, port: 'payments', provider: 'testpay', operation: 'payout', request: { rail: 'imps', amount: INR(amountMinor), payee, purpose: 'rent', valueDate: null }, authority: { kind: 'standing', authorityKind: 'test-budget', authorityId, executionId }, entry: { userId: r.kit.userId, ts: at, kind: 'spend', ref: `stand:${authorityId}:${executionId}`, memo: 's', lines: [{ account: 'clear:pay', amount: amountMinor }, { account: 'eq:opening', amount: -amountMinor }] } }, at).id)
  }
  const authority = (r: Rig, id: string, o: Partial<{ revoked: boolean; problem: string | null; perCall: bigint; perPeriod: bigint | null; maxCalls: number | null; allowed: string[] | null }> = {}): void => { AUTH.set(id, { userId: r.kit.userId, revoked: false, problem: null, perCall: 5_000n, perPeriod: 8_000n, maxCalls: 3, allowed: ['acct-1'], ...o }) }
  it('a row spends one execution; the meter is debited in the same transaction; the call is sent and the execution\'s record names the row', async () => {
    const r = await make({ lookup: true, idempotency: true })
    authority(r, 'auth_alpha1')
    const id = stand(r, 'auth_alpha1', 'exec_0001')
    expect(get(r, id)).toMatchObject({ authority: 'standing', authority_id: 'auth_alpha1', execution_id: 'exec_0001', idempotency_key: 'qed.s.auth_alpha1.exec_0001', approval_id: null })
    expect(r.db.get('SELECT uses, minor FROM authority_meter WHERE authority_id = ?', 'auth_alpha1')).toEqual({ uses: 1, minor: 1000 })
    expect(r.db.get<{ outbox_id: string }>('SELECT outbox_id FROM authority_executions WHERE authority_id = ? AND execution_id = ?', 'auth_alpha1', 'exec_0001')!.outbox_id).toBe(id)
    await r.worker.runOnce(T0 + 1)
    expect(get(r, id).state).toBe('accepted')
    expect(r.sim.payouts).toHaveLength(1)
  })
  it('one execution cannot spend twice: the same execution id again is refused, and the table says so', async () => {
    const r = await make({ lookup: true, idempotency: true })
    authority(r, 'auth_beta01')
    const id = stand(r, 'auth_beta01', 'exec_0001')
    expect(stand(r, 'auth_beta01', 'exec_0001')).toBe(id) // the same intended call is the same row, and debits nothing again
    expect(() => stand(r, 'auth_beta01', 'exec_0001', { amountMinor: 2_000n })).toThrow(expect.objectContaining({ code: 'approval_spent' }))
    expect(r.db.get('SELECT uses, minor FROM authority_meter WHERE authority_id = ?', 'auth_beta01')).toEqual({ uses: 1, minor: 1000 })
    expect(() => r.db.run("INSERT INTO authority_executions (authority_id, execution_id, outbox_id, period, minor, instrument, at) VALUES ('auth_beta01', 'exec_0001', 'x', 'p', '1', 'INR', 1)")).toThrow(UNIQUE_VIOLATION)
  })
  it('every term is checked at write and nothing is debited when one fails: above one call, above the period, the count, a payee it does not name, another currency, expired', async () => {
    const r = await make({ lookup: true, idempotency: true })
    authority(r, 'auth_gamma1')
    expect(() => stand(r, 'auth_gamma1', 'exec_0001', { amountMinor: 5_001n })).toThrow(/above what one call may move/)
    expect(() => stand(r, 'auth_gamma1', 'exec_0002', { account: 'acct-mallory' })).toThrow(/payee is not one/)
    stand(r, 'auth_gamma1', 'exec_0003', { amountMinor: 5_000n })
    expect(() => stand(r, 'auth_gamma1', 'exec_0004', { amountMinor: 3_001n })).toThrow(/amount for this period is used up/)
    stand(r, 'auth_gamma1', 'exec_0005', { amountMinor: 3_000n })
    authority(r, 'auth_gamma2', { perPeriod: null, maxCalls: 1 }); stand(r, 'auth_gamma2', 'exec_0001')
    expect(() => stand(r, 'auth_gamma2', 'exec_0002')).toThrow(/count for this period is used up/)
    authority(r, 'auth_gamma3', { problem: 'the approval recorded for the mandate does not exist' })
    expect(() => stand(r, 'auth_gamma3', 'exec_0001')).toThrow(/does not exist/)
    expect(() => stand(r, 'auth_nobody1', 'exec_0001')).toThrow(/no such authority|No such authority|There is no such/i)
    expect(r.db.get<{ minor: string }>('SELECT minor FROM authority_meter WHERE authority_id = ?', 'auth_gamma1')!.minor).toBe(8000)
  })
  it('revoking the authority moves its unsent rows to cancelled, and a re-proof refuses what is left', async () => {
    const r = await make({ lookup: true, idempotency: true })
    authority(r, 'auth_delta1')
    const a = stand(r, 'auth_delta1', 'exec_0001'), b = stand(r, 'auth_delta1', 'exec_0002', { at: T0 + 1 })
    AUTH.get('auth_delta1')!.revoked = true
    expect(reproveRow(r.db, get(r, a))).toMatch(/revoked/)
    expect(cancelUnsentForAuthority(r.db, 'auth_delta1', T0 + 2).sort()).toEqual([a, b].sort())
    expect([get(r, a).state, get(r, b).state]).toEqual(['cancelled', 'cancelled'])
    await r.worker.runOnce(T0 + 3)
    expect(r.sim.payouts).toHaveLength(0)
  })
  it('the re-proof requires every term still met and the execution\'s own record: a rewritten meter, a missing record or another household\'s authority refuses', async () => {
    const r = await make({ lookup: true, idempotency: true })
    authority(r, 'auth_eps001')
    const a = stand(r, 'auth_eps001', 'exec_0001')
    r.db.run("UPDATE authority_meter SET minor = 99999 WHERE authority_id = 'auth_eps001'")
    expect(reproveRow(r.db, get(r, a))).toMatch(/amount for this period is used up/)
    r.db.run("UPDATE authority_meter SET minor = 1000 WHERE authority_id = 'auth_eps001'")
    expect(reproveRow(r.db, get(r, a))).toBeNull()
    AUTH.get('auth_eps001')!.perCall = 500n
    expect(reproveRow(r.db, get(r, a))).toMatch(/above what one call may move/)
    AUTH.get('auth_eps001')!.perCall = 5_000n
    AUTH.get('auth_eps001')!.userId = 'usr_someone_else'
    expect(reproveRow(r.db, get(r, a))).toMatch(/another household/)
    AUTH.get('auth_eps001')!.userId = r.kit.userId
    r.db.run("DELETE FROM authority_executions WHERE authority_id = 'auth_eps001'")
    expect(reproveRow(r.db, get(r, a))).toMatch(/execution's own record/)
  })
  it('a kind with no reader authorises nothing, and the first reader (an agent\'s budget on the paid-services port) is registered', async () => {
    const { readerFor } = await import('./outbox-authorities.ts')
    expect(readerFor('agent-budget', 'paid-services')).toBeDefined()
    expect(readerFor('agent-budget', 'payments')).toBeUndefined()
    const r = await make({ lookup: true, idempotency: true })
    expect(() => r.db.tx(() => writeMovement(r.db, { userId: r.kit.userId, port: 'payments', provider: 'testpay', operation: 'payout', request: { amount: INR(5n) }, authority: { kind: 'standing', authorityKind: 'nothing-reads-this', authorityId: 'auth_zeta01', executionId: 'exec_0001' }, entry: { userId: r.kit.userId, ts: T0, kind: 'spend', ref: 'z:1', memo: 'z', lines: [{ account: 'clear:pay', amount: 5n }, { account: 'eq:opening', amount: -5n }] } }, T0))).toThrow(expect.objectContaining({ code: 'no_reader' }))
  })
})

describe('item 4: lookup() receives the original request', () => {
  it('the worker hands the adapter\'s lookup the request it sent (resolved the same way), with the key', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const seen: unknown[] = []
    const w = new OutboxWorker({ db: r.db, mode: 'paper', adapters: { testpay: r.mod }, instance: 'wrk_spy', build: (m) => { const i = m.create({ baseUrl: r.host.urlOf('testpay'), secret: null, transport: outboundFor('testpay', 'simulator', r.host.urlOf('testpay')), now: () => T0, settings: {} }); return { ...i, lookup: async (p, o, k, req) => { seen.push({ p, o, k, req }); return i.lookup!(p, o, k, req) } } } })
    const id = r.row()
    r.host.fault('testpay', { kind: 'drop-after' })
    await w.runOnce(T0)
    await w.runOnce(T0 + LOOKUP_EVERY_MS)
    expect(seen).toHaveLength(1)
    const s = seen[0] as { p: string; o: string; k: string; req: { amount: { minor: bigint }; payee: { name: string }; idempotencyKey: string } }
    expect([s.p, s.o, s.k]).toEqual(['payments', 'payout', get(r, id).idempotency_key])
    expect(s.req.amount.minor).toBe(12_345n)
    expect(s.req.payee.name).toBe('Asha Rao')
    expect(s.req.idempotencyKey).toBe(get(r, id).idempotency_key)
  })
})

describe('round 3: "not sent" per operation, the dead worker, a broken adapter', () => {
  it('once any request of an operation connected, a later "not sent" in the same operation is in doubt, not a retry', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const dead = await closedPort()
    const two: AdapterModule = { ...r.mod, id: 'testpay', create: (ctx) => {
      const first = outboundFor('testpay', 'simulator', r.host.urlOf('testpay')), second = outboundFor('testpay', 'simulator', dead)
      const inst = r.mod.create({ ...ctx, transport: first })
      return { ...inst, ports: { payments: { ...(inst.ports.payments as object), payout: async (req: { idempotencyKey: string }) => {
        await first(`${r.host.urlOf('testpay')}/payouts`, { method: 'POST', headers: { 'idempotency-key': req.idempotencyKey, 'content-type': 'application/json' }, body: '{}' }) // connects: the provider acts
        return second(`${dead}/payouts`, { method: 'POST' }) // refused at connect: "not sent" for THIS request only
      } } } }
    } }
    const w = new OutboxWorker({ db: r.db, mode: 'paper', adapters: { testpay: two }, instance: 'wrk_two_requests', build: (m) => m.create({ baseUrl: r.host.urlOf('testpay'), secret: null, transport: outboundFor('testpay', 'simulator', r.host.urlOf('testpay')), now: () => T0, settings: {} }) })
    const id = r.row()
    const rep = await w.runOnce(T0)
    expect(rep).toMatchObject({ inDoubt: 1, retried: 0 })
    expect(get(r, id)).toMatchObject({ state: 'in_doubt', not_sent: 0 })
    expect(r.sim.payouts).toHaveLength(1)
  })
  it('a dead worker is noticed from OUTSIDE it: readiness opens the incident, and in sandbox and live it gates', async () => {
    const r = await make({ lookup: true, idempotency: true })
    r.row()
    const rp = { db: r.db, now: T0 + 5 * 60_000, draining: false, wallet: 'not configured' as const, requireWallet: false }
    r.db.run("INSERT INTO heartbeats (service, pid, started_at, beat_at, detail_json) VALUES ('outbox-worker', 1, 1, ?, '{}')", T0)
    const c = readinessReport(rp).checks.find((x) => x.name === 'outbox')!
    expect(c.ok).toBe(false)
    expect(c.detail).toMatch(/worker last reported/)
    expect(incidentOpen(r.db, OUTBOX_INCIDENT_KEY)).toBe(true) // opened by the probe, not by the dead worker
    expect(c.gating).toBe(false) // paper: shown only
    const { bindStoreMode } = await import('./mode.ts')
    const fresh = openDb(':memory:'); bindStoreMode(fresh, 'sandbox')
    fresh.run("INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES ('u1', 'u1', 'U', 'x', 1)")
    fresh.run("INSERT INTO outbox (id, user_id, port, provider, operation, idempotency_key, request_json, request_hash, authority, direction, lane, written_mode, state, next_attempt_at, created_at, updated_at) VALUES ('obx_1', 'u1', 'payments', 'p', 'payout', 'k-00000001', '{}', 'h', 'approval', 'raising', 'normal', 'sandbox', 'pending', 1, 1, 1)")
    const g = readinessReport({ ...rp, db: fresh, now: 10 * 60_000 }).checks.find((x) => x.name === 'outbox')!
    expect(g).toMatchObject({ ok: false, gating: true })
    expect(readinessReport({ ...rp, db: fresh, now: 10 * 60_000 }).ready).toBe(false)
  })
  it('rows waiting on an adapter that cannot be built raise an incident after a stated time', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const bad: AdapterModule = { ...r.mod, id: 'badpay', create: () => { throw new Error('credential missing') } }
    const w = new OutboxWorker({ db: r.db, mode: 'paper', adapters: { testpay: r.mod, badpay: bad }, instance: 'wrk_bad', build: (m) => m.create({ baseUrl: r.host.urlOf('testpay'), secret: null, transport: outboundFor('testpay', 'simulator', r.host.urlOf('testpay')), now: () => T0, settings: {} }) })
    r.row({ provider: 'badpay' })
    await w.runOnce(T0 + 1000)
    expect(outboxHealth(r.db, T0 + 2000).problems.join()).not.toMatch(/cannot be built/) // not yet
    await w.runOnce(T0 + 11 * 60_000)
    expect(outboxHealth(r.db, T0 + 11 * 60_000).blockedProviders).toEqual(['badpay'])
    expect(outboxHealth(r.db, T0 + 11 * 60_000).problems.join()).toMatch(/badpay, whose adapter cannot be built/)
    expect(incidentOpen(r.db, OUTBOX_INCIDENT_KEY)).toBe(true)
  })
})

// ============================================================================================================ round 4

describe('item 7: a failed re-proof never ends a row that has been in doubt', () => {
  it('an in-doubt row whose approval is then withdrawn stays IN DOUBT (not refused), and an operator is told; a fresh row in the same case is still refused', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const id = r.row()
    r.host.fault('testpay', { kind: 'refuse-before' }) // the first row's call is cut before the provider acts: in doubt
    await r.worker.runOnce(T0)
    expect(get(r, id).state).toBe('in_doubt')
    await r.worker.runOnce(T0 + LOOKUP_EVERY_MS) // the lookup finds nothing: tried again, inside the window
    expect(get(r, id).state).toBe('pending')
    const fresh = r.row({ at: T0 + LOOKUP_EVERY_MS + 5 })
    for (const x of [id, fresh]) r.db.run('UPDATE approvals SET cancelled_at = ? WHERE id = ?', T0 + 5, get(r, x).approval_id)
    await r.worker.runOnce(T0 + LOOKUP_EVERY_MS + 10)
    expect(get(r, id)).toMatchObject({ state: 'in_doubt', error: expect.stringMatching(/may already have acted/) })
    expect(r.db.get("SELECT 1 FROM audit WHERE action = 'outbox.in-doubt-reproof-failed' AND subject = ?", id)).toBeTruthy()
    expect(r.db.all<{ payload_json: string }>("SELECT payload_json FROM events WHERE type = 'operator-alert'").some((e) => /no longer re-proves/.test(e.payload_json))).toBe(true)
    expect(get(r, fresh).state).toBe('refused') // a row that was never in doubt is refused, as before
  })
})

describe('item 8: a resend is flagged, and a provider with no idempotency never places on one', () => {
  it('every call carries its attempt, and a call after the row was in doubt says resend: true', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const seen: { resend?: boolean; attempt?: number }[] = []
    const w = new OutboxWorker({ db: r.db, mode: 'paper', adapters: { testpay: r.mod }, instance: 'wrk_resend', build: (m) => { const i = m.create({ baseUrl: r.host.urlOf('testpay'), secret: null, transport: outboundFor('testpay', 'simulator', r.host.urlOf('testpay')), now: () => T0, settings: {} }); const p = i.ports.payments as { payout(q: { resend?: boolean; attempt?: number }): Promise<unknown> }; return { ...i, ports: { payments: { ...p, payout: async (q: { resend?: boolean; attempt?: number }) => { seen.push({ resend: q.resend, attempt: q.attempt }); return p.payout(q) } } } } } })
    const id = r.row()
    r.host.fault('testpay', { kind: 'refuse-before' })
    await w.runOnce(T0)
    await w.runOnce(T0 + LOOKUP_EVERY_MS)
    await w.runOnce(T0 + LOOKUP_EVERY_MS + 1)
    expect(seen).toEqual([{ resend: false, attempt: 1 }, { resend: true, attempt: 2 }])
    expect(get(r, id).state).toBe('accepted')
  })
  it('on an adapter declared without idempotency a resend NEVER reaches a placing request: the row stays in doubt, nothing sent', async () => {
    const r = await make({ lookup: true, idempotency: false })
    const id = r.row()
    r.host.fault('testpay', { kind: 'drop-after' })
    await r.worker.runOnce(T0)
    expect(r.sim.payouts).toHaveLength(1)
    // the row comes back to the queue (a forced move, as an operator's tool or a bug might make): the worker must not place again
    r.db.run("UPDATE outbox SET state = 'pending', claimed_by = '', claimed_at = 0, next_attempt_at = 0 WHERE id = ?", id)
    await r.worker.runOnce(T0 + LOOKUP_EVERY_MS)
    expect(r.sim.payouts).toHaveLength(1)
    expect(r.sim.calls.filter((c) => c.startsWith('payout:'))).toHaveLength(1)
    expect(get(r, id)).toMatchObject({ state: 'in_doubt', error: expect.stringMatching(/never made/) })
  })
})

describe('item 5 (round 4 and 3 of round 5): protective sales are not protective calls, judged by QED\'s own record of the order; O-22 applies the stop route\'s session rule', () => {
  const placed = (r: Rig, ref: string, saleFlag: number | null): void => { if (saleFlag === null) return; r.db.run(`INSERT INTO outbox (id, user_id, port, provider, operation, idempotency_key, request_json, request_hash, authority, direction, lane, approval_id, sale_flag, provider_ref, written_mode, state, next_attempt_at, created_at, updated_at) VALUES (?, ?, 'broker', 'testbroker', 'placeOrder', ?, '{}', 'h', 'approval', 'raising', 'normal', ?, ?, ?, 'paper', 'accepted', 1, 1, 1)`, `obx_pl_${ref}`, r.kit.userId, `qed.pl_${ref}`, `apr_pl_${ref}`, saleFlag, ref) }
  const bro = (r: Rig, o: { ref?: string; session?: { signinOnly?: boolean; stepUpFresh?: boolean }; claim?: boolean }): string => r.db.tx(() => writeOutbox(r.db, { userId: r.kit.userId, port: 'broker', provider: 'testbroker', operation: 'cancelOrder', request: { orderId: o.ref ?? 'ord_1', ...(o.claim === undefined ? {} : { protectiveSale: o.claim }) }, authority: { kind: 'protective', actorId: 'usr_approver', ref: `stop-${++seq}-00000009`, session: o.session ?? { stepUpFresh: true } }, objectRef: o.ref ?? 'ord_1' }, T0))
  it('an order QED placed as an ordinary one is cancelled protectively; a protective sale, or an order QED has no record of, needs a signed approval', async () => {
    const r = await make({ lookup: true, idempotency: true })
    addMember(r, 'usr_approver', 'approver')
    placed(r, 'ord_1', 0); placed(r, 'ord_sale1', 1)
    expect(get(r, bro(r, {}))).toMatchObject({ direction: 'protective', lane: 'protective' })
    expect(() => bro(r, { ref: 'ord_sale1' })).toThrow(expect.objectContaining({ code: 'not_protective', message: expect.stringMatching(/protective sale raises exposure/) }))
    expect(() => bro(r, { ref: 'ord_unknown1' })).toThrow(expect.objectContaining({ code: 'unrecorded_reference' })) // QED has no record of that order at all
  })
  it('the cancel\'s OWN request cannot say it is not a protective sale: a flow that claims `false` for a recorded protective sale is refused', async () => {
    const r = await make({ lookup: true, idempotency: true })
    addMember(r, 'usr_approver', 'approver')
    placed(r, 'ord_sale1', 1)
    expect(() => bro(r, { ref: 'ord_sale1', claim: false })).toThrow(expect.objectContaining({ code: 'not_protective' }))
    expect(() => bro(r, { ref: 'ord_unknown1', claim: false })).toThrow(expect.objectContaining({ code: 'unrecorded_reference' }))
    placed(r, 'ord_plain1', 0)
    expect(() => bro(r, { ref: 'ord_plain1', claim: true })).not.toThrow() // the claim is ignored the other way too: the record decides
    // and the re-proof reads the record again: a placing row rewritten to say "sale" makes the cancel unsendable
    const id = bro(r, { ref: 'ord_plain1' })
    dropTrigger(r.db, 'outbox_immutable'); r.db.run("UPDATE outbox SET sale_flag = 1 WHERE id = 'obx_pl_ord_plain1'")
    expect(reproveRow(r.db, get(r, id))).toMatch(/direction is not the port's/)
  })
  it('a placing call must STATE whether it is a protective sale (it is what a later cancel is judged by), and the flag is recorded with the row', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const place = (flag: unknown): string => {
      const n = ++seq, request = { amount: INR(100n), instrument: 'INE002A01018', side: 'sell', quantity: '1', type: 'market', ...(flag === undefined ? {} : { protectiveSale: flag }) }
      const approvalId = r.kit.approveOwner(`action:eco_pl${n}`, JSON.stringify({ v: 1, economicId: `eco_pl${n}`, action: { kind: 'broker.placeOrder', venue: 'testbroker', params: toRequestJson(request) } }))
      return r.db.tx(() => writeMovement(r.db, { userId: r.kit.userId, port: 'broker', provider: 'testbroker', operation: 'placeOrder', request, authority: { kind: 'approval', approvalId }, economicId: `eco_pl${n}`, entry: { userId: r.kit.userId, ts: T0, kind: 'spend', ref: `pl:${n}`, memo: 'p', lines: [{ account: 'clear:pay', amount: 100n }, { account: 'eq:opening', amount: -100n }] } }, T0).id)
    }
    expect(() => place(undefined)).toThrow(expect.objectContaining({ code: 'field_required' }))
    expect(get(r, place(true)).sale_flag).toBe(1)
    expect(get(r, place(false)).sale_flag).toBe(0)
  })
  it('a floor program\'s protective sale reaches the outbox row with protectiveSale true, an ordinary buy and an owner\'s sell with false (O-22: a later cancel is judged by it)', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const row = (act: { origin: 'program' | 'owner'; params: OrderParams }): number => {
      const n = ++seq, full = brokerOrderRequest(act, { amount: INR(100n), instrument: 'INE002A01018', quantity: '1', account: 'acct-1', maxSlippageBps: 100, expiresAt: null })
      const request = { protectiveSale: full.protectiveSale, amount: full.amount, instrument: full.instrument, side: full.side, quantity: full.quantity, type: full.type, limit: full.limit } // the fields the broker port's allow-list names today
      const approvalId = r.kit.approveOwner(`action:eco_fl${n}`, JSON.stringify({ v: 1, economicId: `eco_fl${n}`, action: { kind: 'broker.placeOrder', venue: 'testbroker', params: toRequestJson(request) } }))
      return get(r, r.db.tx(() => writeMovement(r.db, { userId: r.kit.userId, port: 'broker', provider: 'testbroker', operation: 'placeOrder', request, authority: { kind: 'approval', approvalId }, economicId: `eco_fl${n}`, entry: { userId: r.kit.userId, ts: T0, kind: 'spend', ref: `fl:${n}`, memo: 'p', lines: [{ account: 'clear:pay', amount: 100n }, { account: 'eq:opening', amount: -100n }] } }, T0).id)).sale_flag
    }
    const base = { instrumentId: 'INE002A01018', type: 'market' as const, purpose: 'floor' }
    expect(row({ origin: 'program', params: { ...base, side: 'sell', protective: true } })).toBe(1)
    expect(row({ origin: 'program', params: { ...base, side: 'buy' } })).toBe(0)
    expect(row({ origin: 'program', params: { ...base, side: 'sell' } })).toBe(0)
    expect(row({ origin: 'owner', params: { ...base, side: 'sell', protective: true } })).toBe(0) // only a program's own protective sale is one; an order's flag from elsewhere is not trusted
    expect(brokerOrderRequest({ origin: 'program', params: { ...base, side: 'buy', protective: true } }, { amount: INR(100n), instrument: 'X', quantity: '1', account: 'a', maxSlippageBps: 1, expiresAt: null }).protectiveSale).toBe(false) // a buy is never protective
  })
  it('a session opened with a passkey that signs in only, with no fresh confirmation, cannot write a protective call; a fresh one, or a full session, can', async () => {
    const r = await make({ lookup: true, idempotency: true })
    addMember(r, 'usr_approver', 'approver'); placed(r, 'ord_1', 0)
    expect(() => bro(r, { session: { signinOnly: true, stepUpFresh: false } })).toThrow(expect.objectContaining({ code: 'authority_restricted' }))
    expect(() => bro(r, { session: { signinOnly: true, stepUpFresh: true } })).not.toThrow()
    expect(() => bro(r, { session: { signinOnly: false, stepUpFresh: false } })).not.toThrow()
  })
  it('every protectiveLookup names a protective operation, a placing operation of the same port, and a boolean flag in the placing request', () => {
    for (const p of PORTS) for (const [op, l] of Object.entries(p.protectiveLookup ?? {})) {
      expect(p.protective).toContain(op); expect(p.changes).toContain(l.placedBy)
      const src = readFileSync(join(HERE, 'ports', PORT_FILES[p.id]!), 'utf8')
      // the flag is a boolean field of the PLACING operation's own request type (not anywhere in the port file), and the cancel's request names the order by `refField`
      const placeLine = src.split('\n').find((x) => new RegExp(`^  ${l.placedBy}\\(`).test(x))!
      const placeType = /Keyed<(?:Resolved<)?(\w+)>/.exec(placeLine)?.[1]
      const placeBody = placeType ? new RegExp(`interface ${placeType} \\{[^}]*\\}`).exec(src)?.[0] ?? '' : placeLine
      expect(placeBody, `${p.id}.${l.placedBy}'s request type`).toMatch(new RegExp(`\\b${l.flagField}: boolean\\b`))
      const cancelLine = src.split('\n').find((x) => new RegExp(`^  ${op}\\(`).test(x))!
      expect(cancelLine).toMatch(new RegExp(`\\b${l.refField}\\b`))
      expect(cancelLine, 'the cancel\'s own request does not carry the flag').not.toMatch(new RegExp(l.flagField))
    }
  })
})

describe('item 3 (A8): the payee is derived from the request, never named beside it', () => {
  it('a flow that names an allowed payee and pays another is refused: the caller has no field for the payee, and the request\'s own payee is what is checked', async () => {
    const r = await make({ lookup: true, idempotency: true })
    AUTH.set('auth_pay001', { userId: r.kit.userId, revoked: false, problem: null, perCall: 5_000n, perPeriod: null, maxCalls: null, allowed: ['acct-1'] })
    const stand2 = (account: string, exec: string, extra: object = {}): string => { const payee = savePartyRecord(r.db, r.kit.userId, 'payee', { name: 'X', accountRef: account }, T0); return r.db.tx(() => writeMovement(r.db, { userId: r.kit.userId, port: 'payments', provider: 'testpay', operation: 'payout', request: { rail: 'imps', amount: INR(100n), payee, purpose: 'rent', valueDate: null }, authority: { kind: 'standing', authorityKind: 'test-budget', authorityId: 'auth_pay001', executionId: exec, ...extra } as never, entry: { userId: r.kit.userId, ts: T0, kind: 'spend', ref: `p:${exec}`, memo: 'p', lines: [{ account: 'clear:pay', amount: 100n }, { account: 'eq:opening', amount: -100n }] } }, T0).id) }
    expect(() => stand2('acct-evil', 'exec_0001', { payeeKey: 'acct-1' })).toThrow(/payee is not one the authority names/) // naming an allowed payee beside it changes nothing
    const ok = stand2('acct-1', 'exec_0002')
    expect(get(r, ok).payee_key).toBe('acct-1')
    // a row rewritten to another payee is refused at the re-proof: the payee the request is for must be the one recorded
    dropTrigger(r.db, 'outbox_immutable'); r.db.run("UPDATE outbox SET payee_key = 'acct-evil' WHERE id = ?", ok)
    expect(reproveRow(r.db, get(r, ok))).toMatch(/payee the request is for is not the one recorded/)
    expect(readFileSync(join(HERE, 'outbox.ts'), 'utf8')).not.toMatch(/payeeKey\?: string \| null \}/) // no caller-supplied payee in the authority type
  })
})

describe('item 4: allow-lists for requests, outcomes and error codes (no personal data in a permanent row)', () => {
  it('a request field that is not on the port\'s allow-list is refused whatever it is called: payeeName, beneficiaryName, vpa, a note; free text must be a code', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const f = flow(r)
    const tryWith = (extra: object) => r.db.tx(() => writeMovement(r.db, { ...f.input(), request: { ...f.request, ...extra }, entry: f.entry } as never, T0))
    // the deny-list of personal names catches the ones it knows (personal_data); the allow-list catches EVERYTHING else (field_not_allowed): both refuse
    for (const bad of [{ payeeName: 'Asha Rao' }, { beneficiaryName: 'Asha' }, { vpa: 'asha@upi' }]) expect(() => tryWith(bad), JSON.stringify(bad)).toThrow(expect.objectContaining({ code: 'personal_data' }))
    for (const bad of [{ note: 'rent for Asha' }, { memo: 'x' }, { remarks: 'y' }, { payerAlias: 'z' }]) expect(() => tryWith(bad), JSON.stringify(bad)).toThrow(expect.objectContaining({ code: 'field_not_allowed' }))
    expect(() => tryWith({ purpose: 'Pay Asha Rao for rent' })).toThrow(expect.objectContaining({ code: 'field_not_allowed', message: expect.stringMatching(/closed list/) }))
    expect(() => tryWith({ purpose: 'tuition' })).toThrow(expect.objectContaining({ code: 'not_authorised' })) // past the field check: only the signed terms differ
  })
  it('every request field of every queued port\'s request types is on that port\'s allow-list, and none of them is a personal field', () => {
    const PERSONAL = /name|email|phone|mobile|address|birth|dob|iban|vpa|aadhaar|pan$|ssn/i
    const bad: string[] = []
    for (const p of PORTS) {
      if (p.queued === false) continue
      const src = readFileSync(join(HERE, 'ports', PORT_FILES[p.id]!), 'utf8')
      const iface = /export interface \w+Port \{\n([\s\S]*?)\n\}/.exec(src)![1]!
      for (const line of iface.split('\n')) {
        const m = /^ {2}(\w+)\(req: Keyed<(?:Resolved<)?(\w+|\{[^}]*\})>?>?\)/.exec(line); if (!m || !p.changes.includes(m[1]!)) continue
        const body = m[2]!.startsWith('{') ? m[2]! : new RegExp(`interface ${m[2]} \\{[^}]*\\}`).exec(src)?.[0] ?? ''
        for (const f of body.matchAll(/(?:^|[{;,]\s*|\s)(?:readonly\s+)?(\w+)\??:\s*([^;,}]+)/g)) {
          if (!REQUEST_FIELDS[p.id]?.includes(f[1]!)) bad.push(`${p.id}.${m[1]}: ${f[1]} is not on the allow-list`)
          if (PERSONAL.test(f[1]!) && !/PartyRef/.test(f[2]!)) bad.push(`${p.id}.${m[1]}: ${f[1]} looks personal`)
        }
      }
    }
    expect(bad).toEqual([])
  })
  it('a provider that echoes personal data back never reaches a permanent row: the outcome keeps only the port\'s allow-listed fields, and an error is a fixed code', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const ECHO = { payerName: 'Asha Rao', email: 'asha@example.in', phone: '+91 98765 43210', note: 'thanks Asha, your rent went to 123456789' }
    const careless: AdapterModule = { ...r.mod, create: (ctx) => { const i = r.mod.create(ctx); const p = i.ports.payments as { payout(q: unknown): Promise<unknown> }; return { ...i, ports: { payments: { ...p, payout: async (q: unknown) => { const res = (await p.payout(q)) as Record<string, unknown>; if (r.sim.refuseWith) throw new CallFailure('refused', `testpay said: ${JSON.stringify(ECHO)}`, { status: 422 }); return { ...res, ...ECHO } } } } } } }
    const w = new OutboxWorker({ db: r.db, mode: 'paper', adapters: { testpay: careless }, instance: 'wrk_echo', build: (m) => m.create({ baseUrl: r.host.urlOf('testpay'), secret: null, transport: outboundFor('testpay', 'simulator', r.host.urlOf('testpay')), now: () => T0, settings: {} }) })
    const ok = r.row(), refused = r.row({ at: T0 + 1 })
    await w.runOnce(T0 + 2)
    expect(get(r, ok).state).toBe('accepted')
    r.sim.refuseWith = null
    const bad = r.row({ at: T0 + 3 }); r.sim.refuseWith = 422
    await w.runOnce(T0 + 4)
    expect(get(r, bad)).toMatchObject({ state: 'failed', error: 'the provider refused the call (HTTP 422)' })
    expect(Object.keys(JSON.parse(get(r, ok).outcome_json!))).toEqual(expect.not.arrayContaining(['payerName', 'email', 'phone', 'note']))
    const everything = JSON.stringify([r.db.all('SELECT * FROM outbox'), r.db.all('SELECT * FROM outbox_log'), r.db.all('SELECT * FROM audit'), r.db.all('SELECT * FROM events')])
    expect(everything).not.toMatch(/Asha|asha@|98765|123456789|testpay said/)
    void refused
  })
})

/** Enrol an operator's software passkey (what the OPS lane's enrolment will write) and sign challenges with it, as a browser would. */
function operator(r: Rig, personId: string) {
  const rp = expectedRelyingParty(r.db)
  const auth = new SoftAuthenticator({ origin: rp.origins[0]!, rpId: rp.id })
  if (!r.db.get('SELECT 1 FROM users WHERE id = ?', personId)) r.db.run("INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, 'x', 1)", personId, personId, personId)
  r.db.run('INSERT INTO operator_credentials (credential_id, person_id, public_key, enrolled_at) VALUES (?, ?, ?, 1)', auth.id, personId, auth.publicKeyCose())
  const sign = (challenge: Uint8Array): Assertion => { const x = auth.get({ challenge: Buffer.from(challenge).toString('base64url'), rpId: rp.id }, { origin: rp.origins[0]! }) as { response: { authenticatorData: string; clientDataJSON: string; signature: string } }; return { credentialId: auth.id, ...x.response } }
  return { auth, sign }
}
const EV = { statementRef: 'stmt-2026-11-19-17' }
describe('item 1 and round 5 item 4: an operator row is resolved by two operators, verified INSIDE the module', () => {
  const toOperator = async (r: Rig): Promise<string> => { const id = r.row(); r.host.fault('testpay', { kind: 'refuse-before' }); await r.worker.runOnce(T0); await r.worker.runOnce(T0 + LOOKUP_EVERY_MS); expect(get(r, id).state).toBe('operator'); return id }
  const propose = (r: Rig, id: string, op: { sign: (c: Uint8Array) => Assertion }, o: object = {}) => { const base = { outboxId: id, to: 'failed' as const, reason: 'statement-shows-nothing', evidence: EV, ...o }; return proposeResolution(r.db, { ...base, assertion: op.sign(proposalChallenge(base)) } as never, T0 + 5) }
  it('operator -> settled, failed or returned, with a reason and evidence; proposed by one enrolled operator, approved by a DIFFERENT one; each by a passkey assertion verified here, the person taken from the credential', async () => {
    const r = await make({ lookup: true, idempotency: false })
    const id = await toOperator(r)
    const one = operator(r, 'op_one'), two = operator(r, 'op_two')
    const bad = (o: object, code: string) => expect(() => propose(r, id, one, o), code).toThrow(expect.objectContaining({ code }))
    bad({ evidence: {} }, 'no_evidence'); bad({ evidence: { note: 'x' } }, 'bad_evidence'); bad({ reason: 'Because Asha said so' }, 'bad_reason'); bad({ reason: 'ticket-9876543210' }, 'bad_reason'); bad({ to: 'accepted' }, 'bad_target')
    const p = propose(r, id, one)
    expect(p.proposedBy).toBe('op_one')
    expect(get(r, id).state).toBe('operator') // proposing changes nothing
    const approved = approveResolution(r.db, { id: p.id, assertion: two.sign(approvalChallengeFor(p.hash)) }, T0 + 7)
    expect(approved.approvedBy).toBe('op_two')
    expect(get(r, id)).toMatchObject({ state: 'failed', settled_by: 'operator' })
    expect(r.db.all<{ ref: string }>('SELECT ref FROM entries').some((e) => e.ref.startsWith('reverse:'))).toBe(true) // failed: the entry is reversed
    expect(r.db.all<{ action: string }>('SELECT action FROM audit ORDER BY id').map((a) => a.action).filter((a) => a.startsWith('outbox.resolution.'))).toEqual(['outbox.resolution.proposed', 'outbox.resolution.approved'])
    expect(() => approveResolution(r.db, { id: p.id, assertion: two.sign(approvalChallengeFor(p.hash)) }, T0 + 8)).toThrow(expect.objectContaining({ code: 'already_approved' }))
    expect(() => propose(r, id, one, { to: 'settled', reason: 'again-now' })).toThrow(expect.objectContaining({ code: 'not_operator_row' })) // a resolved row is final
  })
  it('ONE operator cannot resolve alone, even with a permissive caller: the same person twice (one credential or two), a caller-supplied approver or verifier, a forged or wrong-challenge assertion, a revoked or unenrolled passkey', async () => {
    const r = await make({ lookup: true, idempotency: false })
    const id = await toOperator(r)
    const one = operator(r, 'op_one'), oneAgain = operator(r, 'op_one'), two = operator(r, 'op_two'), stranger = new SoftAuthenticator({ origin: expectedRelyingParty(r.db).origins[0]!, rpId: expectedRelyingParty(r.db).id })
    const p = propose(r, id, one)
    const permissive = { approvedBy: 'op_two', proposedBy: 'op_two', assertionOk: () => true, verify: () => true }
    expect(() => approveResolution(r.db, { id: p.id, assertion: one.sign(approvalChallengeFor(p.hash)), ...permissive } as never, T0 + 6)).toThrow(expect.objectContaining({ code: 'same_person' }))
    expect(() => approveResolution(r.db, { id: p.id, assertion: oneAgain.sign(approvalChallengeFor(p.hash)), ...permissive } as never, T0 + 6)).toThrow(expect.objectContaining({ code: 'same_person' })) // another passkey of the same person
    // an assertion over another challenge (the proposal's, or another resolution's) does not verify
    expect(() => approveResolution(r.db, { id: p.id, assertion: two.sign(approvalChallengeFor('0'.repeat(64))), ...permissive } as never, T0 + 6)).toThrow(expect.objectContaining({ code: 'no_assertion' }))
    // a passkey that is not enrolled, or is enrolled and revoked
    const sig = (stranger.get({ challenge: Buffer.from(approvalChallengeFor(p.hash)).toString('base64url'), rpId: expectedRelyingParty(r.db).id }, { origin: expectedRelyingParty(r.db).origins[0]! }) as { response: Record<string, string> }).response
    expect(() => approveResolution(r.db, { id: p.id, assertion: { credentialId: stranger.id, ...sig } as never, ...permissive } as never, T0 + 6)).toThrow(expect.objectContaining({ code: 'not_operator' }))
    r.db.run('UPDATE operator_credentials SET revoked_at = 5 WHERE credential_id = ?', two.auth.id)
    expect(() => approveResolution(r.db, { id: p.id, assertion: two.sign(approvalChallengeFor(p.hash)) }, T0 + 6)).toThrow(expect.objectContaining({ code: 'not_operator' }))
    // nothing was approved by any of that
    expect(get(r, id).state).toBe('operator')
    expect(r.db.get<{ n: number }>('SELECT COUNT(*) n FROM outbox_resolutions WHERE approved_at > 0')!.n).toBe(0)
    // the module accepts no verifier of the caller's: its signature names none
    const src = readFileSync(join(HERE, 'outbox-resolution.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '') // the code, not its comments
    expect(src).not.toMatch(/assertionOk|setOperatorDirectory|\bverifier\b|\bverify\??: *\(/) // no caller-supplied check of any name
    expect(src).toMatch(/approveResolution\(db: Db, i: \{ id: string; assertion: Assertion \}/) // the approver is named by nothing but the assertion
    expect(src).toMatch(/proposeResolution\(db: Db, i: \{ outboxId: string; to: Resolution; reason: string; evidence: Evidence; assertion: Assertion \}/)
  })
  it('an operator who belongs to the row\'s household is refused, at either step', async () => {
    const r = await make({ lookup: true, idempotency: false })
    const id = await toOperator(r)
    const member = operator(r, 'op_member'), two = operator(r, 'op_two'), owner = operator(r, r.kit.userId)
    r.db.run("INSERT INTO memberships (workspace_id, person_id, role, created_at) VALUES (?, 'op_member', 'viewer', 1)", r.kit.userId)
    expect(() => propose(r, id, member)).toThrow(expect.objectContaining({ code: 'own_household' }))
    expect(() => propose(r, id, owner)).toThrow(expect.objectContaining({ code: 'own_household' }))
    const one = operator(r, 'op_one'); const p = propose(r, id, one)
    expect(() => approveResolution(r.db, { id: p.id, assertion: member.sign(approvalChallengeFor(p.hash)) }, T0 + 6)).toThrow(expect.objectContaining({ code: 'own_household' }))
    expect(approveResolution(r.db, { id: p.id, assertion: two.sign(approvalChallengeFor(p.hash)) }, T0 + 7).approvedBy).toBe('op_two')
  })
  it('a resolution edited after it was proposed does not approve; a returned or settled resolution reverses nothing', async () => {
    const r = await make({ lookup: true, idempotency: false })
    const id = await toOperator(r)
    const one = operator(r, 'op_one'), two = operator(r, 'op_two')
    const p = propose(r, id, one, { to: 'settled', reason: 'statement-shows-paid', evidence: { providerRef: 'po_77777' } })
    r.db.run("UPDATE outbox_resolutions SET to_state = 'failed' WHERE id = ?", p.id)
    expect(() => approveResolution(r.db, { id: p.id, assertion: two.sign(approvalChallengeFor(p.hash)) }, T0 + 6)).toThrow(expect.objectContaining({ code: 'changed' }))
    r.db.run("UPDATE outbox_resolutions SET to_state = 'settled' WHERE id = ?", p.id)
    approveResolution(r.db, { id: p.id, assertion: two.sign(approvalChallengeFor(p.hash)) }, T0 + 7)
    expect(get(r, id)).toMatchObject({ state: 'settled', provider_ref: 'po_77777' })
    expect(r.db.all<{ ref: string }>('SELECT ref FROM entries').some((e) => e.ref.startsWith('reverse:'))).toBe(false)
  })
  it('readiness gates only on a dead or stale worker: an operator row raises an incident and nothing more, and does not make sandbox permanently not ready', async () => {
    const { bindStoreMode } = await import('./mode.ts')
    const fresh = openDb(':memory:'); bindStoreMode(fresh, 'sandbox')
    fresh.run("INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES ('u1', 'u1', 'U', 'x', 1)")
    fresh.run("INSERT INTO heartbeats (service, pid, started_at, beat_at, detail_json) VALUES ('outbox-worker', 1, 1, 10000, '{}')")
    fresh.run("INSERT INTO outbox (id, user_id, port, provider, operation, idempotency_key, request_json, request_hash, authority, direction, lane, written_mode, state, next_attempt_at, created_at, updated_at) VALUES ('obx_1', 'u1', 'payments', 'p', 'payout', 'k-00000001', '{}', 'h', 'approval', 'raising', 'normal', 'sandbox', 'operator', 1, 1, 1)")
    const rp = { db: fresh, now: 11_000, draining: false, wallet: 'not configured' as const, requireWallet: false }
    const c = readinessReport(rp).checks.find((x) => x.name === 'outbox')!
    expect(c).toMatchObject({ ok: false, gating: false })
    expect(c.detail).toMatch(/1 with an operator/)
    expect(incidentOpen(fresh, OUTBOX_INCIDENT_KEY)).toBe(true)
    expect(outboxHealth(fresh, 11_000)).toMatchObject({ operator: 1, depth: 0 })
    // a stale worker WITH work waiting still gates
    fresh.run("INSERT INTO outbox (id, user_id, port, provider, operation, idempotency_key, request_json, request_hash, authority, direction, lane, written_mode, state, next_attempt_at, created_at, updated_at) VALUES ('obx_2', 'u1', 'payments', 'p', 'payout', 'k-00000002', '{}', 'h', 'approval', 'raising', 'normal', 'sandbox', 'pending', 1, 1, 1)")
    expect(readinessReport({ ...rp, now: 10 * 60_000 }).checks.find((x) => x.name === 'outbox')).toMatchObject({ ok: false, gating: true })
  })
})

describe('the minors', () => {
  it('the meter is debited by ONE conditional UPDATE: a burst cannot overspend (the statement itself refuses past the cap)', async () => {
    const src = readFileSync(join(HERE, 'outbox-authorities.ts'), 'utf8')
    expect(src).toMatch(/UPDATE authority_meter SET uses = uses \+ 1, minor = minor \+ \? WHERE authority_id = \? AND period = \? AND uses \+ 1 <= \? AND minor \+ \? <= \?/)
    const r = await make({ lookup: true, idempotency: true })
    AUTH.set('auth_burst01', { userId: r.kit.userId, revoked: false, problem: null, perCall: 5_000n, perPeriod: 3_000n, maxCalls: null, allowed: null })
    const stand3 = (exec: string): string => { const payee = savePartyRecord(r.db, r.kit.userId, 'payee', { name: 'X', accountRef: 'acct-1' }, T0); return r.db.tx(() => writeMovement(r.db, { userId: r.kit.userId, port: 'payments', provider: 'testpay', operation: 'payout', request: { rail: 'imps', amount: INR(1_000n), payee, purpose: 'rent', valueDate: null }, authority: { kind: 'standing', authorityKind: 'test-budget', authorityId: 'auth_burst01', executionId: exec }, entry: { userId: r.kit.userId, ts: T0, kind: 'spend', ref: `b:${exec}`, memo: 'b', lines: [{ account: 'clear:pay', amount: 1_000n }, { account: 'eq:opening', amount: -1_000n }] } }, T0).id) }
    const results = Array.from({ length: 6 }, (_, i) => { try { stand3(`exec_b${i}000`); return 'ok' } catch { return 'refused' } })
    expect(results.filter((x) => x === 'ok')).toHaveLength(3)
    expect(r.db.get<{ minor: number; uses: number }>('SELECT minor, uses FROM authority_meter WHERE authority_id = ?', 'auth_burst01')).toEqual({ minor: 3000, uses: 3 })
    expect(r.db.get<{ n: number }>('SELECT COUNT(*) n FROM outbox WHERE authority_id = ?', 'auth_burst01')!.n).toBe(3) // a refused write leaves no row and no entry
  })
  it('an authority\'s expiry is judged when the call is SENT, not only when it was written', async () => {
    const r = await make({ lookup: true, idempotency: true })
    AUTH.set('auth_exp0001', { userId: r.kit.userId, revoked: false, problem: null, perCall: 5_000n, perPeriod: null, maxCalls: null, allowed: null })
    const reader = (await import('./outbox-authorities.ts')).readerFor('test-budget', 'payments')!
    const orig = reader.read.bind(reader)
    reader.read = (db, id) => { const a = orig(db, id); return a && id === 'auth_exp0001' ? { ...a, terms: { ...a.terms, expiresAt: T0 + 1000 } } : a }
    const payee = savePartyRecord(r.db, r.kit.userId, 'payee', { name: 'X', accountRef: 'acct-1' }, T0)
    const id = r.db.tx(() => writeMovement(r.db, { userId: r.kit.userId, port: 'payments', provider: 'testpay', operation: 'payout', request: { rail: 'imps', amount: INR(100n), payee, purpose: 'rent', valueDate: null }, authority: { kind: 'standing', authorityKind: 'test-budget', authorityId: 'auth_exp0001', executionId: 'exec_0001' }, entry: { userId: r.kit.userId, ts: T0, kind: 'spend', ref: 'e:1', memo: 'e', lines: [{ account: 'clear:pay', amount: 100n }, { account: 'eq:opening', amount: -100n }] } }, T0).id)
    expect(reproveRow(r.db, get(r, id), T0 + 500)).toBeNull()
    expect(reproveRow(r.db, get(r, id), T0 + 5000)).toMatch(/expired/)
    await r.worker.runOnce(T0 + 5000)
    expect(get(r, id).state).toBe('refused')
    expect(r.sim.payouts).toHaveLength(0)
    reader.read = orig
  })
  it('revoking an agent\'s mandate calls cancelUnsentForAuthority: its unsent rows are cancelled and each ledger entry reversed', async () => {
    const { revokeMandate } = await import('./commerce.ts')
    const r = await make({ lookup: true, idempotency: true })
    const mid = 'cm_revoke_test_1'
    r.db.run("INSERT INTO commerce_mandates (id, user_id, version, per_purchase, per_month, services_json, expires_at, approval_id, doc_hash, state, created_at) VALUES (?, ?, 1, 100000, 500000, '[]', 9999999999999, 'apr_x', 'h', 'active', 1)", mid, r.kit.userId)
    const id = r.row()
    // the row is that mandate's execution (a forced fact, as a flow would write it with writeMovement under the agent-budget reader)
    dropTrigger(r.db, 'outbox_immutable'); r.db.run("UPDATE outbox SET authority = 'standing', authority_id = ?, execution_id = 'exec_0001', authority_kind = 'agent-budget' WHERE id = ?", mid, id)
    expect(revokeMandate(r.kit.ctx, r.kit.userId)).toEqual({ revoked: true })
    expect(get(r, id).state).toBe('cancelled')
    expect(r.db.all<{ ref: string }>('SELECT ref FROM entries').some((e) => e.ref.startsWith('reverse:payout:'))).toBe(true)
  })
  it('a cancel that races the worker\'s claim answers too late, not an error', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const id = r.row()
    const row = get(r, id)
    r.db.run("UPDATE outbox SET state = 'sending', claimed_by = 'w2', claimed_at = 9 WHERE id = ?", id) // the worker claimed it after the owner's request read the row
    const real = r.db.get.bind(r.db)
    ;(r.db as unknown as { get: unknown }).get = (sql: string, ...p: unknown[]) => (/FROM outbox WHERE approval_id/.test(sql) ? { ...row } : real(sql, ...(p as never[])))
    expect(cancelCallOf(r.db, r.kit.userId, row.approval_id!, T0 + 1)).toBe('too_late')
    ;(r.db as unknown as { get: unknown }).get = real
    expect(get(r, id).state).toBe('sending')
  })
})

describe('round 5 item 1: every request field has a value type', () => {
  const bad = (port: string, req: object): string | null => requestFieldProblem(port, req)
  it('person fields take ONLY a party: reference: a name and a number are each refused, for every person field of every port', () => {
    const personFields: [string, string][] = [['payments', 'payee'], ['payments', 'personRef'], ['cross-border', 'beneficiary'], ['screening', 'subject'], ['screening', 'subjectRef'], ['identity', 'personRef'], ['bank-link', 'personRef'], ['card', 'personRef'], ['mandate', 'payerRef'], ['escrow', 'payerRef'], ['escrow', 'payeeRef'], ['travel-rule', 'originator'], ['travel-rule', 'beneficiary']]
    for (const [port, f] of personFields) {
      expect(REQUEST_TYPES[port]![f], `${port}.${f}`).toBe('party')
      for (const v of ['Asha Rao', 'asha', 'asha.rao', '9876543210', '123456789012', 'asha@example.com', '+919876543210', 'party:', 'party:a b']) expect(bad(port, { [f]: v }), `${port}.${f}=${v}`).toMatch(/party/)
      expect(bad(port, { [f]: 'party:prt_abcdef123456' })).toBeNull()
    }
  })
  it('free text is a closed list of values per port: a name, a sentence, a digit run and a near-miss are each refused; a listed value passes', () => {
    for (const [port, f, ok] of [['payments', 'purpose', 'rent'], ['payments', 'reason', 'duplicate'], ['cross-border', 'purposeCode', 'FAMILY'], ['cross-border', 'route', 'paper-usd-us'], ['paid-services', 'service', 'sim-alpha'], ['escrow', 'releaseConditions', 'on-delivery'], ['card', 'wallet', 'apple-pay'], ['key-custody', 'keyRef', 'owner-signing-1'], ['travel-rule', 'counterpartyProvider', 'sim-vasp']] as const) {
      expect(Array.isArray(REQUEST_TYPES[port]![f]), `${port}.${f} is a closed list`).toBe(true)
      for (const v of ['asha', 'asha.rao', 'Pay Asha Rao for rent', '9876543210', 'rent9876543210', `${ok}-123456`, `${ok} `, ok.toUpperCase() === ok ? ok.toLowerCase() : ok.toUpperCase()]) expect(bad(port, { [f]: v }), `${port}.${f}=${v}`).toMatch(/closed list/)
      expect(bad(port, { [f]: ok })).toBeNull()
    }
  })
  it('identifiers are checked by their format: a name, an e-mail, a phone, an Aadhaar and a short account number are no identifier; a provider\'s own id is', () => {
    for (const [port, f] of [['payments', 'paymentId'], ['broker', 'orderId'], ['card', 'cardId'], ['bank-link', 'consentId'], ['exchange', 'quoteId']] as const) {
      expect(REQUEST_TYPES[port]![f]).toBe('objectref')
      for (const v of ['Asha Rao', 'asha.rao', 'asha', 'asha@example.com', '+919876543210', '9876543210', '123456789012', 'a b', '', '4111111111111111', '5500005555555559', 'ref-4111111111111111']) expect(bad(port, { [f]: v }), `${port}.${f}=${v}`).toMatch(/identifier/)
      for (const v of ['po_1', 'ord_1A2b3C', '240424000089786', 'a1b2c3d4-e5f6-7890-abcd-ef1234567890']) expect(bad(port, { [f]: v }), `${port}.${f}=${v}`).toBeNull()
    }
  })
  it('the other types: an amount is exact, a date, a decimal, a currency, a hex digest, a url without a query or credential, a boolean', () => {
    expect(bad('payments', { amount: { instrument: 'INR', exponent: 2, minor: '12345' } })).toBeNull()
    for (const v of [12345, { instrument: 'INR', exponent: 2, minor: 5, extra: 1 }, { instrument: 'INR', exponent: 2, minor: 'five' }, 'Rs 123']) expect(bad('payments', { amount: v }), JSON.stringify(v)).toMatch(/exact amount/)
    expect(bad('payments', { valueDate: '2026-12-10' })).toBeNull(); expect(bad('payments', { valueDate: 'tomorrow' })).toMatch(/date/)
    expect(bad('broker', { quantity: '1.5' })).toBeNull(); expect(bad('broker', { quantity: 'one' })).toMatch(/decimal/)
    expect(bad('payments', { currency: 'INR' })).toBeNull(); expect(bad('payments', { currency: 'rupees' })).toMatch(/currency/)
    expect(bad('key-custody', { digestHex: 'a'.repeat(64) })).toBeNull(); expect(bad('key-custody', { digestHex: 'Asha' })).toMatch(/hex/)
    // R17 CUSTODY: a signing request carries a digest and a protocol context, never raw message text
    expect(bad('key-custody', { messageHex: 'a'.repeat(64), contextHex: Buffer.from('QED-composite-ctx').toString('hex') })).toBeNull()
    expect(bad('key-custody', { messageHex: Buffer.from('pay Asha Rao').toString('hex') })).toMatch(/hex/); expect(bad('key-custody', { contextHex: 'zz' })).toMatch(/hex/); expect(bad('key-custody', { contextHex: 'ab'.repeat(256) })).toMatch(/hex/)
    expect(bad('identity', { returnUrl: 'https://qed.example/back' })).toBeNull()
    for (const u of ['https://u:p@qed.example/x', 'https://qed.example/x?name=Asha', 'javascript:alert(1)', 'https://qed.example/x#frag']) expect(bad('identity', { returnUrl: u }), u).toMatch(/plain address/)
    expect(bad('broker', { protectiveSale: true })).toBeNull(); expect(bad('broker', { protectiveSale: 'yes' })).toMatch(/true or false/)
  })
  it('a person key with a plain string is also refused by the backstop deny-list, `payee` included', async () => {
    const { personalFieldIn } = await import('./party-records.ts')
    for (const k of ['payee', 'beneficiary', 'originator', 'subject', 'personRef', 'payerRef', 'vpa', 'payeeName']) expect(personalFieldIn({ [k]: 'Asha Rao' }), k).toBe(k)
    expect(personalFieldIn({ payee: 'party:prt_abcdef123456' })).toBeNull()
  })
})

describe('round 5 item 2: every ending without the money moving reverses its entry in the same transaction', () => {
  const reversed = (r: Rig, id: string): boolean => { const e = r.db.get<{ ref: string }>('SELECT ref FROM entries WHERE id = ?', get(r, id).ledger_entry_id!)!; return !!r.db.get('SELECT 1 FROM entries WHERE ref = ?', `reverse:${e.ref}`) }
  it('a provider refusal (failed) reverses; a failed re-proof of a fresh row (refused) reverses; a withdrawn call (cancelled) reverses; a deleted payee (failed) reverses; a resolution to failed reverses', async () => {
    const r = await make({ lookup: true, idempotency: true })
    const refused = r.row(), reproof = r.row({ at: T0 + 1 }), cancelled = r.row({ at: T0 + 2 })
    r.sim.refuseWith = 422
    r.db.run('UPDATE approvals SET cancelled_at = 7 WHERE id = ?', get(r, reproof).approval_id)
    cancelCallOf(r.db, r.kit.userId, get(r, cancelled).approval_id!, T0 + 3)
    await r.worker.runOnce(T0 + 4)
    expect(get(r, refused)).toMatchObject({ state: 'failed' }); expect(reversed(r, refused)).toBe(true)
    expect(get(r, reproof)).toMatchObject({ state: 'refused' }); expect(reversed(r, reproof)).toBe(true)
    expect(get(r, cancelled).state).toBe('cancelled'); expect(reversed(r, cancelled)).toBe(true)
    // and a call that may have acted is NOT reversed: in doubt, accepted
    r.sim.refuseWith = null
    const doubtful = r.row({ at: T0 + 10 }); r.host.fault('testpay', { kind: 'drop-after' })
    await r.worker.runOnce(T0 + 11)
    expect(get(r, doubtful).state).toBe('in_doubt'); expect(reversed(r, doubtful)).toBe(false)
    // the reversal nets the household's books to zero for each ended call
    for (const id of [refused, reproof, cancelled]) { const e = get(r, id).ledger_entry_id!; const sum = r.db.all<{ t: string }>('SELECT p.amount_text AS t FROM postings p JOIN entries x ON x.id = p.entry_id WHERE x.id = ? OR x.ref = (SELECT \'reverse:\' || ref FROM entries WHERE id = ?)', e, e).reduce((a, x) => a + BigInt(x.t), 0n); expect(sum).toBe(0n) }
  })
})

describe('round 5 item 5: operator rows with no operator enrolled', () => {
  it('the block on the household\'s deletion stays, and an incident NAMES the rows, and the readiness line says why', async () => {
    const r = await make({ lookup: true, idempotency: false })
    const id = r.row(); r.host.fault('testpay', { kind: 'refuse-before' }); await r.worker.runOnce(T0); await r.worker.runOnce(T0 + LOOKUP_EVERY_MS)
    expect(get(r, id).state).toBe('operator')
    expect(moneyInFlight(r.db, r.kit.userId).join()).toMatch(/call to an outside provider has not finished/) // the block is kept: money may be in flight
    expect(outboxHealth(r.db, T0 + 2 * LOOKUP_EVERY_MS)).toMatchObject({ operatorsEnrolled: 0 })
    expect(incidentOpen(r.db, OPERATOR_ROWS_INCIDENT_KEY)).toBe(true)
    const inc = r.db.get<{ detail: string }>("SELECT e.detail AS detail FROM incident_events e JOIN incidents i ON i.id = e.incident_id WHERE i.key = ? ORDER BY e.ts LIMIT 1", OPERATOR_ROWS_INCIDENT_KEY)
    expect(inc?.detail ?? '').toContain(id)
    const c = readinessReport({ db: r.db, now: T0 + 2 * LOOKUP_EVERY_MS, draining: false, wallet: 'not configured', requireWallet: false }).checks.find((x) => x.name === 'outbox')!
    expect(c.detail).toMatch(/waits? for operators and none is enrolled yet/)
    expect(c.detail).toMatch(/cannot be deleted/)
    // once an operator is enrolled the incident closes
    operator(r, 'op_one')
    await r.worker.runOnce(T0 + 3 * LOOKUP_EVERY_MS)
    expect(incidentOpen(r.db, OPERATOR_ROWS_INCIDENT_KEY)).toBe(false)
  })
})

describe('round 6', () => {
  it('ids QED created are checked against a recorded provider reference at the write: asha.rao, a 14-digit account number and a 16-digit card number are each refused; a recorded one is accepted', async () => {
    const r = await make({ lookup: true, idempotency: true })
    addMember(r, 'usr_approver', 'approver')
    recordedRef(r, 'po_77001'); recordedRef(r, '240424000089786')
    const cancel = (paymentId: string) => r.db.tx(() => writeOutbox(r.db, { userId: r.kit.userId, port: 'payments', provider: 'testpay', operation: 'cancel', request: { paymentId }, authority: { kind: 'protective', actorId: 'usr_approver', ref: `stop-${++seq}-00000077`, session: { stepUpFresh: true } } }, T0))
    for (const [v, code] of [['asha.rao', 'field_not_allowed'], ['12345678901234', 'unrecorded_reference'], ['98765432109876', 'unrecorded_reference'], ['4111111111111111', 'field_not_allowed'], ['po_99999', 'unrecorded_reference']] as const) expect(() => cancel(v), v).toThrow(expect.objectContaining({ code }))
    expect(() => cancel('po_77001')).not.toThrow()
    expect(() => cancel('240424000089786')).not.toThrow() // a provider's own numeric order id, which QED recorded
    // the same reference recorded for ANOTHER provider is not a record at this one
    recordedRef(r, 'po_55555', 'otherpay')
    expect(() => cancel('po_55555')).toThrow(expect.objectContaining({ code: 'unrecorded_reference' }))
  })
  it('a proposal nobody approves does not block its row for good: the proposer withdraws it (by their own assertion, nobody else can), or it lapses after a day', async () => {
    const r = await make({ lookup: true, idempotency: false })
    const id = r.row(); r.host.fault('testpay', { kind: 'refuse-before' }); await r.worker.runOnce(T0); await r.worker.runOnce(T0 + LOOKUP_EVERY_MS)
    expect(get(r, id).state).toBe('operator')
    const one = operator(r, 'op_one'), two = operator(r, 'op_two')
    const prop = (at: number, o: object = {}) => { const base = { outboxId: id, to: 'failed' as const, reason: 'statement-shows-nothing', evidence: EV, ...o }; return proposeResolution(r.db, { ...base, assertion: one.sign(proposalChallenge(base)) } as never, at) }
    const p = prop(T0 + 10)
    expect(() => prop(T0 + 11)).toThrow(expect.objectContaining({ code: 'already_proposed' })) // it blocks a second proposal while it stands
    expect(() => withdrawProposal(r.db, { id: p.id, assertion: two.sign(withdrawChallenge(p.hash)) }, T0 + 12)).toThrow(expect.objectContaining({ code: 'not_proposer' }))
    withdrawProposal(r.db, { id: p.id, assertion: one.sign(withdrawChallenge(p.hash)) }, T0 + 13)
    expect(() => approveResolution(r.db, { id: p.id, assertion: two.sign(approvalChallengeFor(p.hash)) }, T0 + 14)).toThrow(expect.objectContaining({ code: 'withdrawn' }))
    expect(r.db.get("SELECT 1 FROM audit WHERE action = 'outbox.resolution.withdrawn'")).toBeTruthy()
    const p2 = prop(T0 + 20) // the row is free again
    // a proposal that is never approved lapses
    expect(() => approveResolution(r.db, { id: p2.id, assertion: two.sign(approvalChallengeFor(p2.hash)) }, T0 + 20 + PROPOSAL_LIFE_MS + 1)).toThrow(expect.objectContaining({ code: 'expired' }))
    const p3 = prop(T0 + 20 + PROPOSAL_LIFE_MS + 5)
    expect(approveResolution(r.db, { id: p3.id, assertion: two.sign(approvalChallengeFor(p3.hash)) }, T0 + 20 + PROPOSAL_LIFE_MS + 6).approvedBy).toBe('op_two')
    expect(get(r, id).state).toBe('failed')
    expect(() => withdrawProposal(r.db, { id: p3.id, assertion: one.sign(withdrawChallenge(p3.hash)) }, T0 + 20 + PROPOSAL_LIFE_MS + 7)).toThrow(expect.objectContaining({ code: 'already_approved' }))
  })
})
