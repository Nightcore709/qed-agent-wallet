/**
 * R17 LEDGER lane, ADR-2 decision 2 as amended by A4 (and decisions 3, 5, 15; A10): the house books are a projection of the
 * register, rebuildable to the byte. A property over generated histories (seeded): whatever the households do and however the
 * projection is interleaved with it, the house books verify, agree with the households' own books, and equal a rebuild from
 * the register alone. Also: the fault of draft 1 (B1), a rebuild after a chart change, a movement older than the cut-over, and
 * a projection that stops rather than skip.
 */
import { describe, expect, it } from 'vitest'
import { type Db } from './core.ts'
import { DEFAULT_OPENING, openHousehold } from './household.ts'
import { ensureAccount, post, verifyLedger } from './ledger.ts'
import { legsOf, stepByKey, verifyRegister } from './movements.ts'
import { HOUSE_OWNER } from './owners.ts'
import { CHART, CHART_V1, type ChartVersion, checkHouseLag, houseBooksImage, houseLag, projectHouseBooks, rebuildHouseBooks, verifyHouseBooks } from './house-books.ts'
import { makeKit } from './testkit.ts'
import { recordCutover } from './cutover.ts'

/** mulberry32: a small seeded generator, so a failing history can be replayed from its seed. */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
const bal = (db: Db, user: string, code: string): bigint => BigInt(db.get<{ t: string }>('SELECT b.amount_text t FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.user_id = ? AND a.code = ?', user, code)?.t ?? '0')
const POS = 'pos:coindcx:BTCINR'

function world(households = 3) {
  const k = makeKit()
  const users = [k.userId]
  for (let i = 1; i < households; i++) {
    const id = `usr_h${i}`
    k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, `house${i}`, `H${i}`, 'x', k.clock.now())
    openHousehold(k.db, id, DEFAULT_OPENING, {}, k.clock.now())
    users.push(id)
  }
  for (const u of users) {
    ensureAccount(k.db, u, POS, 'asset', 'BTC', 'Bitcoin', true, { instrumentId: 'coindcx:BTCINR' })
    ensureAccount(k.db, u, 'trade:BTC', 'trading', 'BTC', 'BTC exchanged', false)
  }
  return { k, users }
}

/** One generated history: money in, payments that settle, return or are reversed, fills both ways, and netting, with the projection run in random slices between. */
function history(seed: number, steps: number) {
  const r = rng(seed), { k, users } = world(3), db = k.db
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
  const open: { u: string; eid: string; x: bigint; filled: boolean }[] = [], settled: { u: string; eid: string; x: bigint }[] = []
  let n = 0
  for (let s = 0; s < steps; s++) {
    k.clock.advance(1000 + Math.floor(r() * 60_000))
    const now = k.clock.now(), u = pick(users), x = BigInt(1 + Math.floor(r() * 500_000))
    const op = r()
    if (op < 0.15) {
      post(db, { userId: u, ts: now, kind: 'paper-topup', ref: `in:${++n}`, memo: 'in', lines: [{ account: 'bank', amount: x }, { account: 'inc:other', amount: -x }], movement: { at: 'booked', source: 'route:money-in', kind: 'money-in', counterparty: 'paper-bank', rail: 'paper-bank', legs: { bank: 'paper-bank' } } })
    } else if (op < 0.35 && bal(db, u, 'bank') >= x) {
      const eid = `man_${++n}`
      post(db, { userId: u, ts: now, kind: 'payment-sent', ref: `pay:${eid}:out`, memo: 'out', lines: [{ account: 'clear:pay', amount: x }, { account: 'bank', amount: -x }], movement: { at: 'opened', source: 'action', key: eid, kind: 'payment', counterparty: 'paper-rail', rail: 'paper-rail', legs: { bank: 'paper-bank', 'clear:pay': 'transit:paper-rail' } } })
      open.push({ u, eid, x, filled: false })
    } else if (op < 0.45 && open.length) {
      const p = open[Math.floor(r() * open.length)]!
      if (!p.filled) { stepByKey(db, p.u, 'action', p.eid, { state: 'filled', at: now, outsideRef: `PAPER${p.eid}` }); p.filled = true }
    } else if (op < 0.6 && open.length) {
      const p = open.splice(Math.floor(r() * open.length), 1)[0]!
      if (r() < 0.75) {
        post(db, { userId: p.u, ts: now, kind: 'payment-settled', ref: `pay:${p.eid}:settle`, memo: 'paid', lines: [{ account: 'exp:spend', amount: p.x }, { account: 'clear:pay', amount: -p.x }], movement: { at: 'booked', source: 'action', key: p.eid, kind: 'payment', counterparty: 'paper-rail', rail: 'paper-rail', legs: { 'clear:pay': 'transit:paper-rail' } } })
        settled.push(p)
      } else {
        post(db, { userId: p.u, ts: now, kind: 'payment-returned', ref: `pay:${p.eid}:return`, memo: 'back', lines: [{ account: 'bank', amount: p.x }, { account: 'clear:pay', amount: -p.x }], movement: { compensate: { of: ['action', p.eid], ofEntry: `pay:${p.eid}:out`, type: 'payment-returned', source: 'action', counterparty: 'paper-rail', rail: 'paper-rail', legs: { bank: 'paper-bank', 'clear:pay': 'transit:paper-rail' } } } })
      }
    } else if (op < 0.65 && settled.length) {
      const p = settled.splice(Math.floor(r() * settled.length), 1)[0]!
      post(db, { userId: p.u, ts: now, kind: 'payment-reversed', ref: `pay:${p.eid}:reversal`, memo: 'reversed', lines: [{ account: 'exp:spend', amount: -p.x }, { account: 'bank', amount: p.x }], movement: { compensate: { of: ['action', p.eid], ofEntry: `pay:${p.eid}:out`, type: 'payment-reversed', source: 'engine:recon', key: p.eid, counterparty: 'paper-rail', rail: 'paper-rail', legs: { bank: 'paper-bank' } } } })
    } else if (op < 0.8 && bal(db, u, 'bank') >= x + 100n) {
      const q = BigInt(1 + Math.floor(r() * 1_000_000)), fee = x / 200n
      post(db, { userId: u, ts: now, kind: 'buy', ref: `fill:b${++n}`, memo: 'buy', lines: [{ account: POS, amount: q }, { account: 'trade:BTC', amount: -q }, { account: 'trade:INR', amount: x }, { account: 'exp:fees', amount: fee }, { account: 'bank', amount: -(x + fee) }], movement: { at: 'booked', source: 'action', kind: 'fill', counterparty: 'paper-crypto', rail: 'paper-crypto', legs: { [POS]: 'paper-crypto', bank: 'paper-bank' } } })
    } else if (op < 0.9 && bal(db, u, POS) > 0n) {
      const q = 1n + BigInt(Math.floor(r() * Number(bal(db, u, POS)))), fee = x / 200n, tds = x / 100n
      post(db, { userId: u, ts: now, kind: 'sell', ref: `fill:s${++n}`, memo: 'sell', lines: [{ account: 'trade:BTC', amount: q }, { account: POS, amount: -q }, { account: 'bank', amount: x - fee - tds }, { account: 'exp:fees', amount: fee }, { account: 'tds', amount: tds }, { account: 'trade:INR', amount: -x }], movement: { at: 'booked', source: 'action', kind: 'fill', counterparty: 'paper-crypto', rail: 'paper-crypto', legs: { [POS]: 'paper-crypto', bank: 'paper-bank', tds: 'tax:tds' } } })
    } else if (op < 0.97) {
      const [a, b] = [pick(users), pick(users)]
      if (a !== b && bal(db, a, 'bank') >= x) {
        const id = `ncy_${++n}`
        db.tx(() => {
          post(db, { userId: a, ts: now, kind: 'netting', ref: `netting:${id}`, memo: 'net', lines: [{ account: 'bank', amount: -x }, { account: 'exp:spend', amount: x }], movement: { at: 'booked', source: 'route:netting', kind: 'netting', counterparty: 'household', rail: 'internal', legs: { bank: 'paper-bank' }, group: `netting:${id}` } })
          post(db, { userId: b, ts: now, kind: 'netting', ref: `netting:${id}`, memo: 'net', lines: [{ account: 'bank', amount: x }, { account: 'inc:other', amount: -x }], movement: { at: 'booked', source: 'route:netting', kind: 'netting', counterparty: 'household', rail: 'internal', legs: { bank: 'paper-bank' }, group: `netting:${id}` } })
        })
      }
    } else projectHouseBooks(db, now, { limit: 1 + Math.floor(r() * 7) })
  }
  for (let guard = 0; guard < 10_000 && houseLag(db, k.clock.now()).behind > 0; guard++) expect(projectHouseBooks(db, k.clock.now()).stalled).toBeNull()
  return { k, users }
}

describe('a property over generated histories: the house books are the register\'s projection, rebuilt to the byte', () => {
  for (const seed of [1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144, 233]) {
    it(`seed ${seed}: verifies, agrees with the households, and a rebuild from the register alone is identical`, () => {
      const { k, users } = history(seed, 80)
      expect(verifyRegister(k.db)).toEqual([])
      for (const u of users) expect(verifyLedger(k.db, u), u).toEqual([])
      expect(verifyHouseBooks(k.db, k.clock.now())).toEqual([])
      const again = rebuildHouseBooks(k.db)
      try { expect(houseBooksImage(again)).toBe(houseBooksImage(k.db)) } finally { again.close() }
      // decision 5: across every netting group, the households' sides sum to zero (a transfer inside QED)
      const sums = new Map<string, bigint>()
      for (const r of k.db.all<{ g: string; legs: string }>('SELECT mg.group_id g, e.legs_json legs FROM movement_groups mg JOIN movement_events e ON e.movement_id = mg.movement_id')) for (const l of legsOf(r.legs)) sums.set(r.g, (sums.get(r.g) ?? 0n) + l.amount)
      for (const [g, s] of sums) expect(s, g).toBe(0n)
    })
  }
})

describe('the house books', () => {
  it('B1: two households posting the same reference of their own both reach the house books', () => {
    const { k, users } = world(2)
    for (const u of users) post(k.db, { userId: u, ts: k.clock.now(), kind: 'income-salary', ref: 'salary:2026-12', memo: 'Salary (paper)', lines: [{ account: 'bank', amount: 7_000_00n }, { account: 'inc:salary', amount: -7_000_00n }], movement: { at: 'booked', source: 'engine:bank', kind: 'salary', counterparty: 'paper-bank', rail: 'paper-bank', legs: { bank: 'paper-bank' } } })
    projectHouseBooks(k.db, k.clock.now())
    const salaries = k.db.all<{ memo: string }>('SELECT memo FROM entries WHERE user_id = ?', HOUSE_OWNER).filter((e) => e.memo.startsWith('booked: salary'))
    expect(salaries).toHaveLength(2)
    expect(verifyHouseBooks(k.db, k.clock.now())).toEqual([])
  })
  it('a payment\'s life: set aside onto the rail, then booked at the payee; the house books follow each step and nothing else', () => {
    const { k } = world(1)
    const t = k.clock.now()
    post(k.db, { userId: k.userId, ts: t, kind: 'payment-sent', ref: 'pay:e1:out', memo: 'out', lines: [{ account: 'clear:pay', amount: 500n }, { account: 'bank', amount: -500n }], movement: { at: 'opened', source: 'action', key: 'e1', kind: 'payment', counterparty: 'paper-rail', rail: 'paper-rail', legs: { bank: 'paper-bank', 'clear:pay': 'transit:paper-rail' } } })
    stepByKey(k.db, k.userId, 'action', 'e1', { state: 'filled', at: t + 1, outsideRef: 'PAPER1' })
    projectHouseBooks(k.db, t + 2)
    const code = (c: string) => bal(k.db, HOUSE_OWNER, c)
    expect(code('transit:paper-rail:INR')).toBe(500n)
    const owedBefore = code('owed:INR')
    post(k.db, { userId: k.userId, ts: t + 3, kind: 'payment-settled', ref: 'pay:e1:settle', memo: 'paid', lines: [{ account: 'exp:spend', amount: 500n }, { account: 'clear:pay', amount: -500n }], movement: { at: 'booked', source: 'action', key: 'e1', kind: 'payment', counterparty: 'paper-rail', rail: 'paper-rail', legs: { 'clear:pay': 'transit:paper-rail' } } })
    projectHouseBooks(k.db, t + 4)
    expect(code('transit:paper-rail:INR')).toBe(0n)
    expect(code('owed:INR')).toBe(owedBefore + 500n) // a liability is stored as a credit (negative): what is owed fell by the payment, so its raw value rose
    expect(verifyHouseBooks(k.db, t + 4)).toEqual([])
  })
  it('ids, sequence and times come from the register (A4): the same entry id for the same step, whenever it is projected', () => {
    const { k } = world(1)
    post(k.db, { userId: k.userId, ts: 1_000, kind: 'paper-topup', ref: 'in:a', memo: 'in', lines: [{ account: 'bank', amount: 9n }, { account: 'inc:other', amount: -9n }], movement: { at: 'booked', source: 'route:money-in', kind: 'money-in', counterparty: 'paper-bank', rail: 'paper-bank', legs: { bank: 'paper-bank' } } })
    projectHouseBooks(k.db, 9_999_999)
    const e = k.db.get<{ id: string; ts: number; ref: string }>(`SELECT id, ts, ref FROM entries WHERE user_id = ? ORDER BY seq DESC LIMIT 1`, HOUSE_OWNER)!
    const ord = k.db.get<{ ord: number }>(`SELECT e.ord FROM movement_events e JOIN movements m ON m.id = e.movement_id WHERE m.source_key = 'in:a'`)!.ord
    expect(e).toEqual({ id: `hen_${String(ord).padStart(12, '0')}`, ts: 1_000, ref: `house:${ord}` })
  })
  it('a rebuild after a chart change is still exact: each step is booked under the version in force at its own time', () => {
    const { k, users } = world(2)
    const T = k.clock.now() + 50_000
    const V2: ChartVersion = { ...CHART_V1, version: 2, from: T, held: (h, m, a) => (m === 'none' ? { code: `paperdesk:${h}:${a}`, kind: 'asset', name: `Paper desk ${h} (chart 2)`, nonneg: true } : CHART_V1.held(h, m, a)) }
    const money = (u: string, i: number) => post(k.db, { userId: u, ts: k.clock.now(), kind: 'paper-topup', ref: `in:c${i}`, memo: 'in', lines: [{ account: 'bank', amount: 100n + BigInt(i) }, { account: 'inc:other', amount: -(100n + BigInt(i)) }], movement: { at: 'booked', source: 'route:money-in', kind: 'money-in', counterparty: 'paper-bank', rail: 'paper-bank', legs: { bank: 'paper-bank' } } })
    for (let i = 0; i < 5; i++) { k.clock.advance(5_000); money(users[i % 2]!, i) }
    projectHouseBooks(k.db, k.clock.now(), { chart: CHART }) // the running books, before chart 2 exists
    k.clock.set(T + 1)
    for (let i = 5; i < 10; i++) { k.clock.advance(5_000); money(users[i % 2]!, i) }
    projectHouseBooks(k.db, k.clock.now(), { chart: [CHART_V1, V2] }) // chart 2 is published, in force from T
    expect(k.db.all<{ code: string }>('SELECT code FROM accounts WHERE user_id = ?', HOUSE_OWNER).some((a) => a.code.startsWith('paperdesk:'))).toBe(true)
    const again = rebuildHouseBooks(k.db, [CHART_V1, V2])
    try { expect(houseBooksImage(again)).toBe(houseBooksImage(k.db)) } finally { again.close() }
  })
  it('a household with books from before the register: the cut-over records its baseline, and a compensation of an older payment is marked and keeps the books whole (decision 15, A10)', () => {
    const k = makeKit({ user: false })
    k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_old', 'old', 'Old', 'x', k.clock.now())
    // books written before this build: no register step (the opening is posted as the old code did, by hand here)
    ensureAccount(k.db, 'usr_old', 'bank', 'asset', 'INR', 'Bank account', true)
    ensureAccount(k.db, 'usr_old', 'clear:pay', 'clearing', 'INR', 'Payments in progress', false)
    ensureAccount(k.db, 'usr_old', 'inc:other', 'income', 'INR', 'Other income', false)
    ensureAccount(k.db, 'usr_old', 'exp:spend', 'expense', 'INR', 'Spending', false)
    post(k.db, { userId: 'usr_old', ts: k.clock.now(), kind: 'paper-topup', ref: 'in:old', memo: 'old money', lines: [{ account: 'bank', amount: 10_000n }, { account: 'inc:other', amount: -10_000n }] })
    post(k.db, { userId: 'usr_old', ts: k.clock.now(), kind: 'payment-sent', ref: 'pay:old1:out', memo: 'old payment', lines: [{ account: 'clear:pay', amount: 4_000n }, { account: 'bank', amount: -4_000n }] })
    expect(k.db.get('SELECT 1 FROM register_cutover')).toBeUndefined()
    // this build: migrate records the cut-over and its baseline (O-26), then the old payment comes back
    k.clock.advance(60_000)
    recordCutover(k.db, k.clock.now())
    post(k.db, { userId: 'usr_old', ts: k.clock.now(), kind: 'payment-returned', ref: 'pay:old1:return', memo: 'back', lines: [{ account: 'bank', amount: 4_000n }, { account: 'clear:pay', amount: -4_000n }], movement: { compensate: { of: ['action', 'old1'], ofEntry: 'pay:old1:out', type: 'payment-returned', source: 'action', counterparty: 'paper-rail', rail: 'paper-rail', legs: { bank: 'paper-bank', 'clear:pay': 'transit:paper-rail' } } } })
    const cut = k.db.get<{ baseline_rows: number; households: number }>('SELECT baseline_rows, households FROM register_cutover')!
    expect(cut).toEqual({ baseline_rows: 2, households: 1 }) // the bank at the paper bank, and the payment in transit on the rail
    expect(k.db.get<{ before_cutover: number; compensates: string | null }>(`SELECT before_cutover, compensates FROM movements WHERE comp_type = 'payment-returned'`)).toEqual({ before_cutover: 1, compensates: null })
    projectHouseBooks(k.db, k.clock.now())
    expect(houseLag(k.db, k.clock.now()).stalled).toBeNull()
    expect(bal(k.db, HOUSE_OWNER, 'transit:paper-rail:INR')).toBe(0n)
    expect(bal(k.db, HOUSE_OWNER, 'desk:paper-bank:INR')).toBe(10_000n)
    expect(verifyHouseBooks(k.db, k.clock.now())).toEqual([])
  })
  it('a step it cannot post stops the projection where it is, never skips it, and says why; the lag check raises the alarm at once', () => {
    const { k } = world(1)
    projectHouseBooks(k.db, k.clock.now())
    // a register step that would take more from the paper bank than the house books say households hold there (a broken history)
    k.db.run(`INSERT INTO movements (id, user_id, source, source_key, kind, flow, counterparty, rail, asset_id, amount_text, direction, written_mode, opened_ord, opened_at) VALUES ('mov_bad', ?, 'route:money-in', 'bad', 'money-in', 'money-in', 'paper-bank', 'paper-bank', 'INR', '1', 'out', 'paper', (SELECT MAX(ord) + 1 FROM movement_events), 0)`, k.userId)
    k.db.run(`INSERT INTO movement_events (ord, movement_id, state, at, effective_at, legs_json, written_mode) VALUES ((SELECT MAX(ord) + 1 FROM movement_events), 'mov_bad', 'booked', 1, 1, '[{"holder":"paper-bank","asset":"INR","amount":"-999999999999"}]', 'paper')`)
    const before = houseLag(k.db, k.clock.now()).cursor
    const r = projectHouseBooks(k.db, k.clock.now())
    expect(r.stalled).toMatch(/below zero/)
    expect(r.cursor).toBe(before)
    expect(checkHouseLag(k.db, k.clock.now()).alarm).toBe(true)
    expect(k.db.get(`SELECT 1 FROM incidents WHERE key = 'house-books-lag' AND resolved_at IS NULL`)).toBeTruthy()
  })
})
