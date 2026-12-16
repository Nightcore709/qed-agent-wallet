/**
 * The differential (R17, ENGINE lane, brief item 3). Over generated histories with seeds, the engine with its household sweeps
 * ('due': a household is visited only when something it depends on has changed or its time has come) leaves exactly what the
 * engine before R17 ('every': every household on every pass) leaves: every ledger entry and balance, reservation, receipt,
 * notice, incident, action, rail payment, event, downtime record and engine audit line, and each household's latest
 * reconciliation result. Only the number of reconciliation results kept differs, by design: the engine before R17 wrote one per
 * household every half minute whether or not anything had changed.
 *
 * Each history starts from one database (households of varied salary days, instalment days, loans, balances and time zones,
 * two not set up), copied twice; both engines run on the same fake clock, and the same operations are applied to both through
 * the application's own functions: spending and income, owner payments through a passkey approval to the paper rail's test
 * payees (decline, slow, timeout, a payment reversed after it settled, an ordinary one), profile changes, a household set up
 * later, reservations left behind, a balance tampered with and put back, notices dismissed, both engines restarted, and the
 * clock moved by seconds, minutes and days (a jump of more than 20 s is time the engine was not running, recorded as such).
 * The strict run switches off reconciliation's full visit after RECON_FULL_MS, so that the change count alone decides; the
 * default run keeps it. Generated ids and the rail's reference end in random characters: those are masked; hashes that cover
 * them are not compared, and each receipt chain is verified on its own instead.
 */
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createApproval } from './approvals.ts'
import { expectRelyingParty } from './approval-proof.ts'
import { type Db, FakeClock, openDb } from './core.ts'
import { Engine } from './engine.ts'
import { createAction, dismissNotice } from './execute.ts'
import { openHousehold, saveProfile } from './household.ts'
import { post } from './ledger.ts'
import { verifyChain } from './receipts.ts'
import { zonedInstant } from '../shared/zone.ts'
import { seedRegistry } from './registry.ts'
import { bindStoreMode } from './mode.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { sqliteOnly } from './pg-sql.fixtures.ts'
const only = sqliteOnly('it copies SQLite store files to compare the two engines\' books')

const SEEDS = (process.env.QED_DIFF_SEEDS ?? '1,2,3,4,5,6').split(',').map(Number)
const STEPS = Number(process.env.QED_DIFF_STEPS ?? 240)
/** Histories on a sandbox store (ADR-1): the paper bank's events are refused there and said so in the audit, the same in both. */
const SANDBOX_SEEDS = (process.env.QED_DIFF_SANDBOX_SEEDS ?? '11,12').split(',').filter(Boolean).map(Number)
const WHOLE = { sliceMs: Number.POSITIVE_INFINITY, burstMs: Number.POSITIVE_INFINITY, gapMs: 0 }
/** A disk with room to spare, read the same by both engines (the real one is read at moments that differ between them). */
const ROOMY = (): { freeBytes: number; totalBytes: number } => ({ freeBytes: 400 * 2 ** 30, totalBytes: 460 * 2 ** 30 })
const dirs: string[] = []
afterAll(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

function prng(seed: number): () => number {
  let s = (seed * 2_654_435_761) >>> 0 || 1
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4_294_967_296 }
}

/** What both engines must agree on, with the random tails of generated ids and of the rail's reference masked. */
function dump(db: Db): Record<string, string[]> {
  const mask = (s: string): string => s.replace(/\b([a-z]{2,5})_[0-9a-hjkmnp-tv-z]{19}\b/g, '$1_*').replace(/PAPER(\d{9})\d{3}/g, 'PAPER$1***')
  // sorted after masking: rows that differ only in a generated id (two escalations at one instant) come in id order, which is random
  const rows = (sql: string): string[] => db.all(sql).map((r) => mask(JSON.stringify(r))).sort()
  // each entry with its postings, and each incident with its events, joined here (the shared SQL has no string aggregate)
  const lines = new Map<string, string[]>()
  for (const p of db.all<{ entry_id: string; code: string; asset_id: string; amount_text: string }>('SELECT p.entry_id, a.code, p.asset_id, p.amount_text FROM postings p JOIN accounts a ON a.id = p.account_id ORDER BY p.id')) lines.set(p.entry_id, [...(lines.get(p.entry_id) ?? []), `${p.code}:${p.asset_id}:${p.amount_text}`])
  const happened = new Map<string, string[]>()
  for (const e of db.all<{ incident_id: string; ts: number; event: string; detail: string | null }>('SELECT incident_id, ts, event, detail FROM incident_events ORDER BY id')) happened.set(e.incident_id, [...(happened.get(e.incident_id) ?? []), `${e.ts} ${e.event} ${e.detail ?? ''}`])
  const latest = new Map<string, Record<string, unknown>>()
  for (const r of db.all<{ user_id: string; ts: number; ok: number; checked_json: string; breaks_json: string }>('SELECT user_id, ts, ok, checked_json, breaks_json FROM recon_runs ORDER BY user_id, ts')) latest.set(r.user_id, { user_id: r.user_id, ok: r.ok, checked_json: r.checked_json, breaks_json: r.breaks_json })
  return {
    entries: db.all<Record<string, unknown> & { id: string }>('SELECT id, user_id, seq, ts, effective_ts, kind, ref, memo, meta_json FROM entries').map(({ id, ...e }) => mask(JSON.stringify({ ...e, lines: lines.get(id) ?? [] }))).sort(),
    balances: rows('SELECT a.user_id, a.code, b.amount_text FROM balances b JOIN accounts a ON a.id = b.account_id'),
    holds: rows('SELECT user_id, ref, amount_text, reason, created_at, released_at FROM holds'),
    receipts: rows('SELECT user_id, seq, ts, kind, subject, body_json FROM receipts'),
    notices: rows('SELECT user_id, ts, level, kind, title, body, subject, dedupe, read_at, resolved_at FROM notices'),
    incidents: db.all<Record<string, unknown> & { id: string }>('SELECT id, key, source, title, opened_at, resolved_at, resolution, affected_json FROM incidents').map(({ id, ...i }) => mask(JSON.stringify({ ...i, events: happened.get(id) ?? [] }))).sort(),
    actions: rows('SELECT user_id, economic_id, state, error, recon_state, attempt, result_json, created_at, updated_at, receipt_id FROM actions'),
    payments: rows('SELECT client_ref, user_id, state, reason, reference, amount, created_at, updated_at FROM pv_payments'),
    bills: rows('SELECT id, state, action_id FROM bills'),
    downtime: rows('SELECT service, from_ts, to_ts, missed_runs, note FROM downtime'),
    engineAudit: rows(`SELECT ts, user_id, action, subject, detail_json FROM audit WHERE actor = 'engine'`),
    events: rows('SELECT ts, user_id, type, payload_json FROM events'),
    latestReconciliation: [...latest.values()].map((r) => mask(JSON.stringify(r))).sort(),
  }
}

interface Pair { a: Engine; b: Engine }
interface Stats { seed: number; strict: boolean; mode: 'paper' | 'sandbox'; steps: number; days: number; reconA: number; reconB: number; bankVisitsB: number; kinds: Record<string, number> }

async function history(seed: number, strict: boolean, mode: 'paper' | 'sandbox' = 'paper', production = false): Promise<{ a: Record<string, string[]>; b: Record<string, string[]>; chains: [boolean, boolean]; stats: Stats }> {
  const rnd = prng(seed * 7919 + (strict ? 1 : 0) + (mode === 'sandbox' ? 2 : 0) + (production ? 4 : 0))
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!
  const dir = mkdtempSync(join(tmpdir(), 'qed-engine-diff-')); dirs.push(dir)
  const start = Date.parse('2026-11-27T18:00:00Z') // 27 Nov 23:30 IST: the month's turn, salaries and instalments within days
  const clock = new FakeClock(start)
  // the households
  const pathA = join(dir, 'a.db'), pathB = join(dir, 'b.db')
  const db0 = openDb(pathA)
  seedRegistry(db0)
  bindStoreMode(db0, mode) // a store holds its money mode for life, recorded before any household's data (ADR-1)
  expectRelyingParty(db0, { id: 'localhost', name: 'QED', origins: ['http://localhost:5175'] })
  const ids: string[] = []
  const k = 8 + (seed % 4)
  for (let i = 0; i < k; i++) {
    const id = `usr_dx${seed}_${String(i).padStart(2, '0')}`
    const created = start - Math.floor(rnd() * 40 * 86_400_000)
    db0.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, `dx${seed}h${i}`, `Household ${i}`, 'x', created)
    ids.push(id)
    if (i % 6 === 5) continue // not set up (yet)
    const zone = pick([undefined, undefined, 'America/New_York', 'Europe/London', 'Asia/Tokyo'] as const)
    const profile = { income: pick([0, 6_000_000, 18_000_000]), incomeDay: 1 + Math.floor(rnd() * 28), emiDay: 1 + Math.floor(rnd() * 28), personalLoanEmi: pick([0, 1_000_000, 60_000_000]), homeLoanEmi: pick([0, 2_000_000]), ...(zone ? { timeZone: zone } : {}) }
    // a sandbox store opens with nothing in it: no paper money exists there (ADR-1)
    const opening = mode === 'sandbox' ? { bank: 0, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 } : { bank: pick([300_000, 2_000_000, 80_000_000]), fd: 0, card: pick([0, 12_000_000]), personalLoan: pick([0, 30_000_000]), homeLoan: pick([0, 200_000_000]) }
    try { openHousehold(db0, id, opening, profile, created, mode) } catch { /* a combination set-up refuses: left not set up */ }
    // a sandbox household starts with no income and nothing owed; one that holds an income figure anyway (set around the route,
    // as server/engine-sandbox.r17-mode.test.ts does) is what the paper bank must refuse, and say so
    if (mode === 'sandbox') { try { saveProfile(db0, id, { income: 9_000_000 }) } catch { /* not set up */ } }
  }
  db0.close()
  copyFileSync(pathA, pathB)

  const engines = (): Pair => ({
    a: new Engine({ dbPath: pathA, moneyMode: mode }, { clock, live: false, sweeps: 'every', space: ROOMY }),
    b: new Engine({ dbPath: pathB, moneyMode: mode }, { clock, live: false, sweeps: 'due', space: ROOMY, ...(production ? {} : { pacing: { ...WHOLE, ...(strict ? { reconFullMs: Number.POSITIVE_INFINITY } : {}) } }) }),
  })
  let p = engines()
  let bankVisitsB = 0
  const tick = async (): Promise<void> => {
    await p.a.tick()
    const before = p.b.sweeps.finished.bank
    await p.b.tick()
    if (p.b.sweeps.finished.bank !== before && p.b.sweeps.finished.bank) bankVisitsB += p.b.sweeps.finished.bank.visited
  }
  /** The same operation on both databases: both succeed or both refuse, with the same words. */
  const both = (what: string, op: (e: Engine) => void): void => {
    let ea: unknown = null, eb: unknown = null
    try { op(p.a) } catch (e) { ea = e }
    try { op(p.b) } catch (e) { eb = e }
    expect(eb === null ? null : String(eb), `seed ${seed}: ${what}`).toBe(ea === null ? null : String(ea))
  }
  const tampered: { user: string; code: string; delta: number }[] = []
  /** A balance's cached figure moved by `by`, both of its columns (a bigint: node:sqlite binds a JavaScript number as a REAL). False: no such account. */
  const shift = (e: Engine, user: string, code: string, by: bigint): boolean => {
    const b = e.db.get<{ id: string; t: string }>('SELECT b.account_id id, b.amount_text t FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.user_id = ? AND a.code = ?', user, code)
    if (!b) return false
    const v = BigInt(b.t) + by
    e.db.run('UPDATE balances SET amount = ?, amount_text = ? WHERE account_id = ?', v, v.toString(), b.id)
    return true
  }
  let n = 0
  await tick()
  for (let step = 0; step < STEPS; step++) {
    const now = clock.now()
    const user = pick(ids)
    const r = rnd()
    n++
    if (r < 0.18) {
      const spend = rnd() < 0.7, amount = BigInt(1_000 + Math.floor(rnd() * 2_000_000))
      both('spending or income', (e) => post(e.db, { userId: user, ts: now, kind: spend ? 'spend' : 'income', ref: `dx-${seed}-${n}`, memo: spend ? 'Spending (test)' : 'Income (test)', lines: spend ? [{ account: 'exp:spend', amount }, { account: 'bank', amount: -amount }] : [{ account: 'bank', amount }, { account: 'inc:other', amount: -amount }] }))
    } else if (r < 0.27) {
      const handle = pick(['reverse@paper', 'reverse@paper', 'decline@paper', 'slow@paper', 'timeout@paper', 'shop.one@upi'] as const)
      const eco = `eco_dx${seed}_${n}`
      const params = { payeeHandle: handle, payeeName: 'Test payee', amount: String(10_000 + Math.floor(rnd() * 400_000)), purpose: 'spend' as const }
      both('an owner payment', (e) => {
        const document = JSON.stringify({ v: 1, economicId: eco, action: { kind: 'payment', venue: 'paper-rail', params } })
        const ap = createApproval(e.db, user, { purpose: 'action', subject: `action:${eco}`, document, requiresStepUp: false }, now)
        approveWithPasskey(e.db, user, ap.id, now)
        createAction(e.ctx, { userId: user, origin: 'owner', kind: 'payment', venue: 'paper-rail', economicId: eco, params, approvalId: ap.id })
      })
    } else if (r < 0.31) {
      const patch = pick([{ incomeDay: 1 + Math.floor(rnd() * 28) }, { emiDay: 1 + Math.floor(rnd() * 28) }, { personalLoanEmi: pick([0, 1_000_000, 60_000_000]) }, { income: pick([0, 6_000_000, 18_000_000]) }])
      both('a profile change', (e) => { saveProfile(e.db, user, patch) })
    } else if (r < 0.34) {
      const code = pick(['card', 'bank', 'loan:personal'] as const), delta = pick([7, -7, 1_000])
      both('a balance tampered with', (e) => { if (!shift(e, user, code, BigInt(delta))) throw new Error('no such account') })
      if (p.a.db.get(`SELECT 1 x FROM accounts WHERE user_id = ? AND code = ?`, user, code)) tampered.push({ user, code, delta })
    } else if (r < 0.38 && tampered.length) {
      const t = tampered.splice(Math.floor(rnd() * tampered.length), 1)[0]!
      both('a tampered balance put back', (e) => { shift(e, t.user, t.code, -BigInt(t.delta)) })
    } else if (r < 0.41) {
      both('a reservation left behind', (e) => { e.db.run(`INSERT INTO holds (id, user_id, account_id, amount, amount_text, reason, ref, created_at) SELECT ?, ?, id, ?, ?, 'left behind (test)', ?, ? FROM accounts WHERE user_id = ? AND code = 'bank'`, `hld_dx${seed}_${n}`, user, 5_000 + n, String(5_000 + n), `act:ghost${n}`, now, user) })
    } else if (r < 0.44) {
      const which = rnd()
      both('a notice dismissed', (e) => {
        const open = e.db.all<{ id: string }>(`SELECT id FROM notices WHERE user_id = ? AND level != 'action' AND resolved_at IS NULL ORDER BY dedupe NULLS FIRST, ts`, user)
        if (open.length) dismissNotice(e.db, user, open[Math.floor(which * open.length)]!.id, now)
      })
    } else if (r < 0.46) {
      both('a household set up later', (e) => { if (!(JSON.parse(e.db.get<{ p: string }>('SELECT profile_json p FROM users WHERE id = ?', user)!.p) as { setup?: boolean }).setup) openHousehold(e.db, user, mode === 'sandbox' ? { bank: 0, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 } : { bank: 5_000_000, fd: 0, card: 0, personalLoan: 30_000_000, homeLoan: 0 }, { income: 9_000_000, incomeDay: 1 + Math.floor((n * 7) % 28), emiDay: 1 + Math.floor((n * 3) % 28), personalLoanEmi: 1_000_000, homeLoanEmi: 0 }, now, mode) })
    } else if (r < 0.48) {
      // both engines restarted: what the 'due' engine knows of each household comes from the database alone
      p.a.stop(); p.b.stop()
      p = engines()
    }
    // the clock: mostly a tick or a few; now and then an hour to days during which the engine was not running
    const t = rnd()
    const ms = t < 0.75 ? 1_000 + Math.floor(rnd() * 9_000) : t < 0.95 ? 10_000 * (1 + Math.floor(rnd() * 12)) : 3_600_000 * (1 + Math.floor(rnd() * 96))
    if (ms <= 10_000) { clock.advance(ms); await tick() }
    else if (ms <= 120_000) { for (let s = 0; s < ms; s += 10_000) { clock.advance(10_000); await tick() } }
    else { clock.advance(ms); await tick() }
  }
  // a few quiet minutes at the end, so that what the last operations started is finished and reconciled by both
  for (let s = 0; s < 18; s++) { clock.advance(10_000); await tick() }

  const da = dump(p.a.db), dbb = dump(p.b.db)
  const chain = (e: Engine): boolean => ids.every((id) => verifyChain(e.db, id).ok)
  const kinds: Record<string, number> = {}
  for (const [label, sql] of [
    ['salaries', `SELECT COUNT(*) n FROM entries WHERE kind = 'income-salary'`], ['instalments', `SELECT COUNT(*) n FROM entries WHERE kind = 'loan-instalment'`],
    ['interest', `SELECT COUNT(*) n FROM entries WHERE kind IN ('card-interest', 'savings-interest')`], ['unpaidInstalments', `SELECT COUNT(*) n FROM notices WHERE kind = 'emi-unpaid'`],
    ['reversalsBooked', `SELECT COUNT(*) n FROM entries WHERE kind = 'payment-reversed'`], ['paymentsSettled', `SELECT COUNT(*) n FROM pv_payments WHERE state IN ('settled', 'reversed')`],
    ['paymentsFailed', `SELECT COUNT(*) n FROM pv_payments WHERE state = 'failed'`], ['reconIncidents', `SELECT COUNT(*) n FROM incidents WHERE key >= 'recon:' AND key < 'recon;'`],
    ['reconBreakNotices', `SELECT COUNT(*) n FROM notices WHERE kind = 'recon-break'`], ['reservationsReleased', `SELECT COUNT(*) n FROM holds WHERE ref >= 'act:ghost' AND ref < 'act:ghosu' AND NOT (released_at IS NULL)`],
    ['gaps', 'SELECT COUNT(*) n FROM downtime'], ['paperSourcesSkipped', `SELECT COUNT(*) n FROM audit WHERE action = 'engine.paper-source-skipped'`],
  ] as const) kinds[label] = p.a.db.get<{ n: number }>(sql)!.n
  const stats: Stats = { seed, strict, mode, steps: STEPS, days: Math.round((clock.now() - start) / 86_400_000), reconA: p.a.db.get<{ n: number }>('SELECT COUNT(*) n FROM recon_runs')!.n, reconB: p.b.db.get<{ n: number }>('SELECT COUNT(*) n FROM recon_runs')!.n, bankVisitsB, kinds }
  const chains: [boolean, boolean] = [chain(p.a), chain(p.b)]
  p.a.stop(); p.b.stop()
  return { a: da, b: dbb, chains, stats }
}

describe.skipIf(only.skip)('the differential: the engine with household sweeps leaves the books the engine before R17 leaves' + only.note, () => {
  const all: Stats[] = []
  const runs: [number, boolean, 'paper' | 'sandbox'][] = [...[true, false].flatMap((strict) => SEEDS.map((seed) => [seed, strict, 'paper'] as [number, boolean, 'paper'])), ...SANDBOX_SEEDS.map((seed) => [seed, true, 'sandbox'] as [number, boolean, 'sandbox'])]
  for (const [seed, strict, mode] of runs) {
    {
      it(`seed ${seed}, ${mode}, ${strict ? 'by the change count alone' : 'with the full visit every 5 minutes'}: every entry, balance, reservation, receipt, notice, incident, action, payment, event and audit line is the same`, async () => {
        const { a, b, chains, stats } = await history(seed, strict, mode)
        all.push(stats)
        console.log(`[engine differential] ${JSON.stringify(stats)}`)
        for (const table of Object.keys(a)) expect(b[table], `seed ${seed} (${strict ? 'strict' : 'default'}): ${table}`).toEqual(a[table])
        expect(chains).toEqual([true, true]) // every receipt chain verifies in both
      }, 300_000)
    }
  }
  it('the histories were not empty: they posted salaries, instalments and interest, refused instalments, booked reversals, broke and mended reconciliation; and the sweeps did less', () => {
    const paper = all.filter((s) => s.mode === 'paper'), sandbox = all.filter((s) => s.mode === 'sandbox')
    const sum = (k: string, of: Stats[] = paper): number => of.reduce((t, s) => t + (s.kinds[k] ?? 0), 0)
    if (sandbox.length) { expect(sum('paperSourcesSkipped', sandbox), 'the sandbox histories refused paper-bank events').toBeGreaterThan(0); expect(sum('salaries', sandbox) + sum('instalments', sandbox) + sum('interest', sandbox)).toBe(0) }
    console.log(`[engine differential] totals over ${paper.length} paper histories: ${JSON.stringify(Object.fromEntries(Object.keys(all[0]?.kinds ?? {}).map((k) => [k, sum(k)])))}; over ${sandbox.length} sandbox histories: ${JSON.stringify(Object.fromEntries(Object.keys(all[0]?.kinds ?? {}).map((k) => [k, sum(k, sandbox)])))}; reconciliations before R17 ${all.reduce((t, s) => t + s.reconA, 0)}, with the sweeps ${all.reduce((t, s) => t + s.reconB, 0)}`)
    for (const k of ['salaries', 'instalments', 'interest', 'unpaidInstalments', 'reversalsBooked', 'paymentsSettled', 'paymentsFailed', 'reconIncidents', 'reconBreakNotices', 'reservationsReleased', 'gaps']) expect(sum(k), k).toBeGreaterThan(0)
    expect(sum('reconIncidents'), 'reconciliation broke in most histories, not once').toBeGreaterThanOrEqual(paper.length)
    expect(all.reduce((t, s) => t + s.reconB, 0)).toBeLessThan(all.reduce((t, s) => t + s.reconA, 0) / 3)
  })
})

describe.skipIf(only.skip)('R17 round 1 review, item 4: what the generated histories cannot reach, and production pacing' + only.note, () => {
  it('one run with the pacing production uses (bursts, pauses and a slice per tick): the same books as the engine before R17', async () => {
    const { a, b, chains } = await history(21, false, 'paper', true)
    for (const table of Object.keys(a)) expect(b[table], `production pacing: ${table}`).toEqual(a[table])
    expect(chains).toEqual([true, true])
  }, 300_000)

  it('an instalment refused for lack of ₹100, then the same visit credits the month\'s interest: both engines take it at the next pass; and a posting added by SQL to an old entry is reconciled by both', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-engine-diff-')); dirs.push(dir)
    const clock = new FakeClock(Date.parse('2026-10-31T22:30:00Z')) // 1 Nov 04:00 IST
    const pathA = join(dir, 'a.db'), pathB = join(dir, 'b.db')
    const db0 = openDb(pathA)
    seedRegistry(db0)
    bindStoreMode(db0, 'paper')
    expectRelyingParty(db0, { id: 'localhost', name: 'QED', origins: ['http://localhost:5175'] })
    const id = 'usr_dxfp'
    db0.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, 'dxfp', 'Fixed point', 'x', clock.now())
    openHousehold(db0, id, { bank: 6_000_000, fd: 0, card: 0, personalLoan: 30_000_000, homeLoan: 0 }, { income: 0, incomeDay: 2, emiDay: 28, personalLoanEmi: 1_000_000, homeLoanEmi: 0 }, clock.now(), 'paper')
    db0.close()
    copyFileSync(pathA, pathB)
    const a = new Engine({ dbPath: pathA, moneyMode: 'paper' }, { clock, live: false, sweeps: 'every', space: ROOMY })
    const b = new Engine({ dbPath: pathB, moneyMode: 'paper' }, { clock, live: false, sweeps: 'due', space: ROOMY, pacing: WHOLE })
    const both = async (ms: number): Promise<void> => { for (let t = 0; t < ms; t += 10_000) { clock.advance(Math.min(10_000, ms - t)); await a.tick(); await b.tick() } }
    const at = (d: string, hm: string): number => zonedInstant(d, hm, 'Asia/Kolkata')
    await both(10_000)
    clock.set(at('2026-11-28', '08:00') - 20_000); await both(30_000) // a day's gap, then the engines run again
    for (const e of [a, b]) post(e.db, { userId: id, ts: clock.now(), kind: 'spend', ref: 'dxfp-spend', memo: 'test', lines: [{ account: 'exp:spend', amount: 5_010_000n }, { account: 'bank', amount: -5_010_000n }] })
    clock.set(at('2026-11-28', '09:00') - 5_000); await both(30_000) // refused: ₹9,900 free of ₹10,000
    clock.set(at('2026-12-01', '00:10') - 55_000); await both(120_000) // the turn of the month credits the interest in the same visit
    await both(120_000)
    // a posting added by SQL to the oldest entry: found by both at the next pass
    for (const e of [a, b]) {
      const entry = e.db.get<{ id: string }>('SELECT id FROM entries WHERE user_id = ? ORDER BY seq LIMIT 1', id)!.id
      const bank = e.db.get<{ id: string; asset_id: string }>('SELECT id, asset_id FROM accounts WHERE user_id = ? AND code = ?', id, 'bank')!
      e.db.run(`INSERT INTO postings (entry_id, account_id, asset_id, amount, amount_text) VALUES (?, ?, ?, 7, '7')`, entry, bank.id, bank.asset_id)
    }
    await both(120_000)
    const da = dump(a.db), db = dump(b.db)
    expect(a.db.get<{ n: number }>(`SELECT COUNT(*) n FROM entries WHERE kind = 'loan-instalment'`)!.n, 'the instalment was taken').toBe(1)
    expect(a.db.get<{ n: number }>(`SELECT COUNT(*) n FROM entries WHERE kind = 'savings-interest'`)!.n).toBe(1)
    expect(a.db.get<{ n: number }>(`SELECT COUNT(*) n FROM recon_runs WHERE ok = 0`)!.n, 'the posting is a break both reconciliations found').toBeGreaterThan(0)
    for (const table of Object.keys(da)) expect(db[table], table).toEqual(da[table])
    a.stop(); b.stop()
  }, 120_000)
})
