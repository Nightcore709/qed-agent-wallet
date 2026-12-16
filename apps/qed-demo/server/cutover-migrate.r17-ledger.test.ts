/**
 * R17 LEDGER lane, decision O-26 (the lead, 11 Dec 2026): the register's cut-over and its opening baseline are recorded once, by
 * `main.ts migrate`, before the API and the engine start; never on a request and never inside an engine pass (the engine lane
 * measured it as one 4,582 ms transaction at 10,000 households). The cut-over row is the mark the engine checks
 * (`cutoverRecorded`; the engine side is the ENGINE lane's). In a store with older books and no mark, a register write is refused
 * and books nothing. A new store has nothing to place: its first register write records the empty mark, in constant time.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { type Db, openDb } from './core.ts'
import { cutoverRecorded, cutoverRow } from './cutover.ts'
import { ensureAccount, post, verifyLedger } from './ledger.ts'
import { verifyRegister } from './movements.ts'
import { sha256hex } from './receipts.ts'
import { seedRegistry } from './registry.ts'
import { makeKit } from './testkit.ts'
import { sqliteOnly } from './pg-sql.fixtures.ts'
const only = sqliteOnly('its migrate command runs in a process with an environment of its own, on the SQLite store file')

const APP = join(import.meta.dirname, '..')
const dir = mkdtempSync(join(tmpdir(), 'qed-cutover-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
/** The real command, as the supervisor runs it; its home and key folder are this test's own. */
const migrate = (path: string) => spawnSync(process.execPath, ['server/main.ts', 'migrate'], { cwd: APP, encoding: 'utf8', timeout: 120_000, env: { PATH: process.env.PATH ?? '', HOME: dir, QED_DB: path, QED_KEY_DIR: join(dir, 'keys') } })
/** Every row of the households' books, in order: what "the books are identical" compares. */
const books = (db: Db): string => sha256hex(JSON.stringify([
  db.all('SELECT id, user_id, seq, ts, effective_ts, kind, ref, memo, meta_json FROM entries ORDER BY user_id, seq'),
  db.all('SELECT entry_id, account_id, asset_id, amount_text FROM postings ORDER BY entry_id, account_id, amount_text'),
  db.all('SELECT id, user_id, code, kind, asset_id FROM accounts ORDER BY id'),
  db.all('SELECT account_id, amount_text FROM balances ORDER BY account_id'),
]))
const register = (db: Db) => ({ movements: db.get<{ n: number }>('SELECT COUNT(*) n FROM movements')!.n, events: db.get<{ n: number }>('SELECT COUNT(*) n FROM movement_events')!.n })
const moneyIn = (db: Db, ref: string, at: number) => post(db, { userId: 'usr_old', ts: at, kind: 'paper-topup', ref, memo: 'Money in', lines: [{ account: 'bank', amount: 1_000n }, { account: 'inc:other', amount: -1_000n }],
  movement: { at: 'booked', source: 'route:money-in', kind: 'money-in', counterparty: 'paper-bank', rail: 'paper-bank', legs: { bank: 'paper-bank' } } })

describe('the cut-over is recorded by migrate, once (O-26)', () => {
  describe.skipIf(only.skip)('SQLite file' + only.note, () => { it('a store with books from before the register: refused until migrate; migrate leaves the mark and the baseline; a second migrate changes nothing; the books are identical throughout', () => {
    const path = join(dir, 'older.db'), t = Date.now() - 86_400_000
    const db = openDb(path)
    seedRegistry(db)
    db.tx(() => db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES ('usr_old', 'old', 'Old', 'x', ?)`, t))
    for (const [code, kind] of [['bank', 'asset'], ['clear:pay', 'clearing'], ['eq:opening', 'equity'], ['inc:other', 'income']] as const) ensureAccount(db, 'usr_old', code, kind, 'INR', code)
    // books written before this build: no register step (as an older build posted them)
    post(db, { userId: 'usr_old', ts: t, kind: 'opening', ref: 'opening', memo: 'Opening', lines: [{ account: 'bank', amount: 500_000n }, { account: 'eq:opening', amount: -500_000n }] })
    post(db, { userId: 'usr_old', ts: t, kind: 'payment-sent', ref: 'pay:old-1:out', memo: 'Sent', lines: [{ account: 'clear:pay', amount: 40_000n }, { account: 'bank', amount: -40_000n }] })
    expect(cutoverRecorded(db)).toBe(false)
    expect(() => moneyIn(db, 'in:early', t + 1)).toThrow(/cut-over is not recorded.*main\.ts migrate.*Nothing was recorded/s)
    expect(db.get(`SELECT 1 FROM entries WHERE ref = 'in:early'`)).toBeUndefined()
    expect(register(db)).toEqual({ movements: 0, events: 0 })
    const before = books(db)
    db.close()

    const first = migrate(path)
    expect(first.status, first.stderr).toBe(0)
    expect(first.stdout + first.stderr).toMatch(/register cut-over/)
    const db2 = openDb(path)
    expect(cutoverRecorded(db2)).toBe(true)
    const cut = cutoverRow(db2)!
    expect(cut).toMatchObject({ households: 1, baseline_rows: 2, last_ord: 0 }) // the bank at the paper bank; the payment in transit on the rail
    expect(books(db2)).toBe(before)
    expect(verifyLedger(db2, 'usr_old')).toEqual([])
    expect(verifyRegister(db2)).toEqual([])
    const after = register(db2)
    expect(after).toEqual({ movements: 2, events: 2 })
    db2.close()

    const second = migrate(path)
    expect(second.status, second.stderr).toBe(0)
    const db3 = openDb(path)
    expect(cutoverRow(db3)).toEqual(cut)
    expect(register(db3)).toEqual(after)
    expect(books(db3)).toBe(before)
    moneyIn(db3, 'in:after', Date.now()) // the register takes writes now
    expect(register(db3)).toEqual({ movements: 3, events: 3 })
    db3.close()
  }, 120_000) })
  it('a new store has nothing to place: its first register write records the empty mark', () => {
    const k = makeKit() // the household's opening is the store's first register write
    expect(cutoverRecorded(k.db)).toBe(true)
    expect(cutoverRow(k.db)).toMatchObject({ baseline_rows: 0, last_ord: 0 })
    expect(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM movements WHERE kind = 'opening-baseline'`)!.n).toBe(0)
  })
  it('only migrate records a cut-over with books to place: no request, no engine pass and no other module calls it', () => {
    const dirOf = import.meta.dirname
    const callers = readdirSync(dirOf).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'cutover.ts' && /\brecordCutover\(/.test(readFileSync(join(dirOf, f), 'utf8')))
    expect(callers).toEqual(['main.ts'])
    expect(readFileSync(join(dirOf, 'main.ts'), 'utf8')).toMatch(/cmd === 'migrate'[\s\S]*recordCutover\(db, Date\.now\(\)\)[\s\S]*cmd === 'status'/)
  })
})
