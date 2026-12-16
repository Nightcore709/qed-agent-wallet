/**
 * R17 MODE lane, R3-2: the ledger refuses what no partner backs. In a sandbox or live store a posting is accepted only if its kind is classified `own`
 * (every leg is one of the household's own accounts) AND its legs really are; no partner movement reference exists yet. In paper nothing changes.
 */
import { describe, expect, it } from 'vitest'
import { AppError, openDb, type Db } from './core.ts'
import { seedRegistry } from './registry.ts'
import { openHousehold } from './household.ts'
import { balance, ensureAccount, NoPartnerBacking, post, verifyLedger } from './ledger.ts'
import { bindStoreMode, LEDGER_SITES, MONEY_ARRIVES_WORDS, ownAccount, type MoneyMode } from './mode.ts'

const T = 1_700_000_000_000
const ZERO = { bank: 0, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }
function store(mode: MoneyMode): Db {
  const db = openDb(':memory:')
  seedRegistry(db)
  bindStoreMode(db, mode)
  db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_g', 'g', 'G', 'x', T)
  openHousehold(db, 'usr_g', ZERO, {}, T, mode)
  for (const code of ['goal:a', 'goal:b']) ensureAccount(db, 'usr_g', code, 'asset', 'INR', code, false)
  return db
}
const ALL_KINDS = [...new Set(Object.values(LEDGER_SITES).flatMap((s) => Object.keys(s.kinds)))]
const OUTSIDE = [{ account: 'bank', amount: 100n }, { account: 'inc:other', amount: -100n }]
const OWN = [{ account: 'goal:a', amount: 100n }, { account: 'goal:b', amount: -100n }]
let n = 0
const put = (db: Db, kind: string, lines: { account: string; amount: bigint }[]) => post(db, { userId: 'usr_g', ts: T + ++n, kind, ref: `g:${kind}:${n}`, memo: 'test', lines })

describe('the closed list of own accounts (R4-2)', () => {
  it('is the bank account and its earmarks, and nothing else', () => {
    for (const code of ['bank', 'goal:abc']) expect(ownAccount(code), code).toBe(true)
    for (const code of ['bank:USD', 'fd', 'card', 'loan:home', 'loan:personal', 'pos:coindcx:BTCINR', 'chain:treasury:eip155:31337/erc20:0xabc', 'inc:salary', 'exp:fees', 'trade:INR', 'clear:pay', 'recv:mf', 'tds', 'eq:opening', 'xb:USD', 'goalx']) expect(ownAccount(code), code).toBe(false)
  })
})

describe('the table, by counterparty', () => {
  it('has every kind classified own or outside-paper; nothing is partner yet; own is only what moves between the household\'s own accounts', () => {
    const own = ALL_KINDS.filter((k) => Object.values(LEDGER_SITES).some((s) => s.kinds[k]?.cls === 'own'))
    expect(own.sort()).toEqual(['goal-release'])
    for (const s of Object.values(LEDGER_SITES)) for (const [k, v] of Object.entries(s.kinds)) expect(['own', 'outside-paper'], k).toContain(v.cls)
  })
})

describe('in a sandbox store and in a live store the ledger refuses every kind that is not own', () => {
  for (const mode of ['sandbox', 'live'] as MoneyMode[]) {
    it(`${mode}: every kind in the table, posted with outside legs, is refused with the typed error and books nothing`, () => {
      const db = store(mode)
      for (const kind of ALL_KINDS) {
        let err: unknown
        try { put(db, kind, OUTSIDE) } catch (e) { err = e }
        expect(err, kind).toBeInstanceOf(NoPartnerBacking)
        expect(err, kind).toBeInstanceOf(AppError)
        expect((err as AppError).status).toBe(409)
        expect((err as Error).message).toContain(MONEY_ARRIVES_WORDS.replace(/\.$/, ''))
      }
      expect(db.get<{ n: number }>("SELECT COUNT(*) n FROM entries WHERE user_id = 'usr_g'")!.n).toBe(0)
      expect(balance(db, 'usr_g', 'bank')).toBe(0n)
      expect(verifyLedger(db, 'usr_g')).toEqual([])
    })
    it(`${mode}: an own kind between the household's own accounts is accepted; the same kind with an outside leg is refused (legs, not the label)`, () => {
      const db = store(mode)
      for (const kind of ['goal-release']) {
        expect(put(db, kind, OWN).duplicate, kind).toBe(false)
        expect(() => put(db, kind, OUTSIDE), `${kind} with an outside leg`).toThrow(NoPartnerBacking)
        expect(() => put(db, kind, [{ account: 'goal:a', amount: 5n }, { account: 'trade:INR', amount: -5n }]), `${kind} with a trading leg`).toThrow(NoPartnerBacking)
        expect(() => put(db, kind, [{ account: 'goal:a', amount: 5n }, { account: 'recv:mf', amount: -5n }]), `${kind} with a receivable from outside`).toThrow(NoPartnerBacking)
      }
      expect(balance(db, 'usr_g', 'goal:a')).toBe(100n)
      // R4-2: a card, a loan, a fixed deposit, a position and a chain account are not own, so an own kind touching one is refused
      for (const [code, kind, asset] of [['card', 'liability', 'INR'], ['loan:home', 'liability', 'INR'], ['fd', 'asset', 'INR'], ['pos:crypto:BTC', 'asset', 'INR'], ['chain:treasury:INR', 'asset', 'INR']] as const) {
        ensureAccount(db, 'usr_g', code, kind, asset, code, false)
        expect(() => put(db, 'goal-release', [{ account: 'goal:a', amount: 7n }, { account: code, amount: -7n }]), `goal-release touching ${code}`).toThrow(NoPartnerBacking)
      }
      expect(balance(db, 'usr_g', 'goal:a')).toBe(100n)
      // the bank account itself, and its set-aside, are own
      expect(put(db, 'goal-release', [{ account: 'goal:a', amount: -3n }, { account: 'goal:b', amount: 3n }]).duplicate).toBe(false)
    })
    it(`${mode}: an unknown kind is refused too, and a repeat of an accepted one is still idempotent`, () => {
      const db = store(mode)
      expect(() => put(db, 'invented-kind', OWN)).toThrow(NoPartnerBacking)
      const e = post(db, { userId: 'usr_g', ts: T, kind: 'goal-release', ref: 'same', memo: 'm', lines: OWN })
      expect(post(db, { userId: 'usr_g', ts: T, kind: 'goal-release', ref: 'same', memo: 'm', lines: OWN })).toEqual({ ...e, duplicate: true })
    })
  }
})

describe('in paper every kind is accepted exactly as today', () => {
  it('every kind in the table posts with outside legs in a paper store, and in a store with no row', () => {
    for (const make of [() => store('paper'), () => { const db = openDb(':memory:'); seedRegistry(db); db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_g', 'g', 'G', 'x', T); openHousehold(db, 'usr_g', ZERO, {}, T); return db }]) {
      const db = make()
      for (const kind of [...ALL_KINDS, 'invented-kind']) expect(put(db, kind, OUTSIDE).duplicate, kind).toBe(false)
      expect(verifyLedger(db, 'usr_g')).toEqual([])
    }
  })
})
