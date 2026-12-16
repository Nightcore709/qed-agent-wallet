/**
 * R17 MODE lane, stage 2 item 3 (ADR-2 decision 8, A7): every NEW ledger entry and receipt carries the store's money mode; rows written before stay as they are. The receipt's
 * mode is inside what its hash covers, and its wording is produced from the mode by one template (in live no template can say no real money moved). Signed approval documents
 * are not this lane's: the exchange lane owns their next format.
 */
import { describe, expect, it } from 'vitest'
import { openDb, type Db } from './core.ts'
import { DEFAULT_OPENING, openHousehold } from './household.ts'
import { ensureAccount, listEntries, post } from './ledger.ts'
import { bindStoreMode, executionWords, MODES, type MoneyMode } from './mode.ts'
import { getReceipt, issueReceipt, listReceipts, receiptHash, verifyChain } from './receipts.ts'
import { seedRegistry } from './registry.ts'
import { dropTrigger } from './pg-sql.fixtures.ts'

const T = 1_700_000_000_000
/** The append-only triggers are the product's; a test that must play an OLDER or a TAMPERED row removes them from its own in-memory database first. */
const unguard = (db: Db): void => { for (const t of db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'trigger' AND (tbl_name = 'receipts' OR tbl_name = 'entries')")) dropTrigger(db, t.name) }
function store(mode: MoneyMode | null): Db {
  const db = openDb(':memory:'); seedRegistry(db)
  if (mode) bindStoreMode(db, mode)
  db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_r', 'r', 'R', 'x', T)
  openHousehold(db, 'usr_r', mode === null || mode === 'paper' ? DEFAULT_OPENING : { bank: 0, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, {}, T, mode ?? 'paper')
  for (const c of ['goal:a', 'goal:b']) ensureAccount(db, 'usr_r', c, 'asset', 'INR', c, false)
  return db
}

describe('a new ledger entry carries the store\'s mode', () => {
  for (const mode of MODES.filter((m) => m !== 'live')) it(`${mode}: meta.moneyMode is the store's`, () => {
    const db = store(mode)
    const own = [{ account: 'goal:a', amount: 5n }, { account: 'goal:b', amount: -5n }]
    post(db, { userId: 'usr_r', ts: T + 1, kind: 'goal-release', ref: 'r1', memo: 'm', meta: { goalId: 'x' }, lines: own })
    const e = listEntries(db, 'usr_r', { limit: 1 })[0]!
    expect(e.meta).toMatchObject({ goalId: 'x', moneyMode: mode })
  })
  it('a store with no recorded mode is paper, and an entry\'s own meta cannot name another mode', () => {
    const db = store(null)
    post(db, { userId: 'usr_r', ts: T + 1, kind: 'goal-release', ref: 'r1', memo: 'm', meta: { moneyMode: 'live' }, lines: [{ account: 'goal:a', amount: 5n }, { account: 'goal:b', amount: -5n }] })
    expect(listEntries(db, 'usr_r', { limit: 1 })[0]!.meta.moneyMode).toBe('paper')
  })
  it('entries written before stay as they are: no row is rewritten when the code that adds the field is present', () => {
    const db = store('paper'); unguard(db)
    db.run("UPDATE entries SET meta_json = '{\"paper\":true}'")
    const before = db.all<{ id: string; meta_json: string }>('SELECT id, meta_json FROM entries')
    post(db, { userId: 'usr_r', ts: T + 2, kind: 'goal-release', ref: 'r2', memo: 'm', lines: [{ account: 'goal:a', amount: 1n }, { account: 'goal:b', amount: -1n }] })
    for (const b of before) expect(db.get<{ meta_json: string }>('SELECT meta_json FROM entries WHERE id = ?', b.id)!.meta_json).toBe(b.meta_json)
  })
})

describe('a new receipt carries the store\'s mode inside its hash', () => {
  for (const mode of MODES.filter((m) => m !== 'live')) it(`${mode}`, () => {
    const db = store(mode)
    const r = issueReceipt(db, 'usr_r', 'test', 'subject', { what: 'x' }, T + 3); unguard(db)
    expect(r.body.receipt).toMatchObject({ moneyMode: mode, execution: executionWords(mode) })
    expect(verifyChain(db, 'usr_r').ok).toBe(true)
    // the mode is covered by the hash: edit it in the stored body and the chain breaks
    const stored = db.get<{ body_json: string }>('SELECT body_json FROM receipts WHERE id = ?', r.id)!.body_json
    db.run('UPDATE receipts SET body_json = ? WHERE id = ?', stored.replace(`"moneyMode":"${mode}"`, '"moneyMode":"live"'), r.id)
    expect(verifyChain(db, 'usr_r').ok).toBe(false)
    expect(receiptHash(r.prev_hash, r.body)).toBe(r.hash)
    void getReceipt; void listReceipts
  })
  it('one template makes the wording: paper keeps its words exactly; sandbox says test money; live can never say no real money moved', () => {
    expect(executionWords('paper')).toBe('paper: no real money moved')
    expect(executionWords('sandbox')).toMatch(/test money/); expect(executionWords('sandbox')).not.toMatch(/paper/)
    expect(executionWords('live')).not.toMatch(/no real money|not real|paper|test|practice|simulat|sandbox|valueless/i)
  })
  it('receipts written before stay as they are and still verify beside new ones', () => {
    const db = store('paper')
    const first = issueReceipt(db, 'usr_r', 'k', 's', { what: 'a' }, T + 4); unguard(db)
    // make it an OLD receipt: no moneyMode, hashed as the older code hashed it, then chain a new one after it
    const { moneyMode: _m, ...receiptOld } = first.body.receipt as Record<string, unknown>
    const old = { ...first.body, receipt: receiptOld }
    db.run('UPDATE receipts SET body_json = ?, hash = ? WHERE id = ?', JSON.stringify(old), receiptHash(first.prev_hash, old), first.id)
    expect(verifyChain(db, 'usr_r').ok).toBe(true)
    const next = issueReceipt(db, 'usr_r', 'k', 's2', { what: 'b' }, T + 5)
    expect(next.body.receipt).toMatchObject({ moneyMode: 'paper' })
    expect(verifyChain(db, 'usr_r')).toMatchObject({ ok: true, count: 2 })
  })
})
