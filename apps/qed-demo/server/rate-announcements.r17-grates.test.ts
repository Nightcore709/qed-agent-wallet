/**
 * R17 G-RATES: the two changes of 14 Dec 2026 are ANNOUNCED IN THE APP. The change of reference set is told to every household that
 * existed before it, once, with its date. The measured haircuts are told to the households that hold the currencies they apply to,
 * with what changes for them: each balance's count before and now, in exact paise. A household made after the change is told nothing:
 * nothing changed for it.
 */
import { describe, expect, it } from 'vitest'
import { dismissNotice } from './execute.ts'
import { ensureCurrencyAccounts } from './fx.ts'
import { referenceRates } from './fx-rates.ts'
import { post } from './ledger.ts'
import { announceRateChanges, HAIRCUT_NOTICE, SET_NOTICE } from './rate-announcements.ts'
import { makeKit } from './testkit.ts'
import { noticesView } from './views.ts'

type Kit = ReturnType<typeof makeKit>
const BEFORE = Date.parse('2026-12-01T05:00:00Z'), NOW = Date.parse('2026-12-14T14:30:00Z')
let n = 0
const hold = (k: Kit, c: 'USD' | 'EUR' | 'GBP' | 'JPY' | 'HKD' | 'BHD' | 'AED', minor: bigint): void => {
  ensureCurrencyAccounts(k.db, k.userId, c)
  post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'test', ref: `ra:${n++}`, memo: 'a balance for the test', lines: [{ account: `bank:${c}`, amount: minor }, { account: `fx:${c}`, amount: -minor }] })
}
const rows = (k: Kit, kind: string) => k.db.all<{ id: string; level: string; title: string; body: string }>('SELECT id, level, title, body FROM notices WHERE user_id = ? AND kind = ?', k.userId, kind)
/** A household that existed before the change, seen at an instant after it. */
const older = (): Kit => { const k = makeKit({ start: BEFORE }); k.clock.set(NOW); return k }

describe('the change of reference set is announced to every household once, with its date', () => {
  it('a household that existed before the change is told on its next visit (shown with its next digest, as it chose for information): the ECB named, the date, what was kept', () => {
    const k = older()
    noticesView(k.db, k.userId, NOW) // the visit writes it
    expect(rows(k, SET_NOTICE)).toHaveLength(1)
    expect(rows(k, SET_NOTICE)[0]!.level).toBe('info')
    const seen = noticesView(k.db, k.userId, NOW + 2 * 86_400_000).filter((x) => x.kind === SET_NOTICE) // and its list shows it by the next digest
    expect(seen).toHaveLength(1)
    const body = String(seen[0]!.body)
    expect(String(seen[0]!.title)).toBe('QED\'s reference rates are now the European Central Bank\'s')
    expect(body).toMatch(/From 14 Dec 2026/)
    expect(body).toMatch(/euro foreign exchange reference rates of the European Central Bank, never a mix of days/) // R17 G-WORDS: how the set is chosen
    expect(body).toMatch(/otherwise the day QED keeps on record, 9 Dec 2026/)
    expect(body).toMatch(/Bahraini dinar.*fixed peg/)
    expect(body).toMatch(/Nothing was moved in your accounts/)
    // FBIL's rates show nothing new: no figure of theirs, and no instruction, file or command for a person
    expect(body).not.toMatch(/93\.3558|123\.1363|102\.4994|0\.586|server\/|\.ts\b|npm |node /)
  })
  it('once: a second visit, a second call and a dismissal never bring it back', () => {
    const k = older()
    noticesView(k.db, k.userId, NOW); noticesView(k.db, k.userId, NOW + 60_000); announceRateChanges(k.db, k.userId, NOW + 120_000)
    expect(rows(k, SET_NOTICE)).toHaveLength(1)
    expect(dismissNotice(k.db, k.userId, rows(k, SET_NOTICE)[0]!.id, NOW + 180_000)).toBe(1)
    expect(noticesView(k.db, k.userId, NOW + 3 * 86_400_000).filter((x) => x.kind === SET_NOTICE)).toHaveLength(0)
    expect(rows(k, SET_NOTICE)).toHaveLength(1)
  })
  it('a household made after the change is told nothing, and nothing is told before the change', () => {
    const late = makeKit({ start: NOW })
    hold(late, 'USD', 100_000n)
    expect(noticesView(late.db, late.userId, NOW + 1).filter((x) => x.kind === SET_NOTICE || x.kind === HAIRCUT_NOTICE)).toEqual([])
    const early = makeKit({ start: BEFORE })
    expect(noticesView(early.db, early.userId, BEFORE + 1).filter((x) => x.kind === SET_NOTICE)).toEqual([])
  })
})

describe('an announcement never breaks reading, and is written whole or not at all', () => {
  /** The household's store, refusing to write a notice after the first `allow` of them (a full disk, half-way). */
  const failing = (k: Kit, allow: number): Kit['db'] => {
    let written = 0
    return new Proxy(k.db, { get(t, p) {
      if (p === 'run') return (sql: string, ...a: never[]) => { if (/INSERT INTO notices/.test(sql) && written++ >= allow) throw new Error('the store refused the write'); return t.run(sql, ...a) }
      const v = Reflect.get(t, p, t) as unknown
      return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(t) : v
    } }) as Kit['db']
  }
  it('a store that refuses the write still lists the household\'s notices, and the announcement is made on a later visit', () => {
    const k = older()
    expect(() => noticesView(failing(k, 0), k.userId, NOW)).not.toThrow()
    expect(rows(k, SET_NOTICE)).toEqual([])
    noticesView(k.db, k.userId, NOW + 60_000)
    expect(rows(k, SET_NOTICE)).toHaveLength(1)
  })
  it('the two notices are written together: a failure at the second leaves neither, so the second is not lost for good', () => {
    const k = makeKit({ start: BEFORE }); hold(k, 'USD', 100_000n); k.clock.set(NOW)
    expect(() => announceRateChanges(failing(k, 1), k.userId, NOW)).toThrow(/refused the write/)
    expect([rows(k, SET_NOTICE).length, rows(k, HAIRCUT_NOTICE).length]).toEqual([0, 0])
    expect(announceRateChanges(k.db, k.userId, NOW + 1)).toBe(2)
    expect([rows(k, SET_NOTICE).length, rows(k, HAIRCUT_NOTICE).length]).toEqual([1, 1])
  })
})

describe('the measured haircuts are announced to the households that hold those currencies, with what changes for them', () => {
  it('a rupee household with dollars and euros: each balance\'s count before (10%) and now (12%, 21%), exact, and the total it lowers the worst case by', () => {
    const k = makeKit({ start: BEFORE })
    hold(k, 'USD', 100_000n); hold(k, 'EUR', 50_000n)
    k.clock.set(NOW)
    announceRateChanges(k.db, k.userId, NOW)
    const [h] = rows(k, HAIRCUT_NOTICE)
    expect(rows(k, HAIRCUT_NOTICE)).toHaveLength(1)
    expect(h!.level).toBe('warning')
    // by hand, at the ECB's set: USD 1,000.00 x 100.6385 / 1.088 = 92,498.62 (down); EUR 500.00 x 100.6385 = 50,319.25
    const refs = referenceRates(null, NOW)
    const usd = (100_000n * refs.get('USD')!.mid.n) / refs.get('USD')!.mid.d, eur = (50_000n * refs.get('EUR')!.mid.n) / refs.get('EUR')!.mid.d
    expect(usd).toBe(9_249_862n); expect(eur).toBe(5_031_925n)
    // R17 G-WORDS: before is what was shown, FBIL's recorded set less 10%: USD 1,000.00 x 93.3558 = 93,355.80, less 10% = 84,020.22;
    // EUR 500.00 x 102.4994 = 51,249.70, less 10% = 46,124.73. Now 12% and 21%: 81,398.78 and 39,752.20. Lower by 2,621.44 + 6,372.53 = 8,993.97
    expect(h!.body).toMatch(/12% for US dollars/); expect(h!.body).toMatch(/21% for euros/)
    expect(h!.body).toContain('USD 1,000.00 counted ₹84,020.22 and counts ₹81,398.78 now')
    expect(h!.body).toContain('EUR 500.00 counted ₹46,124.73 and counts ₹39,752.20 now')
    expect(h!.body).toContain('₹8,993.97 lower')
    expect(h!.body).toMatch(/From 14 Dec 2026/)
    expect(h!.body).toMatch(/Nothing was sold or moved/)
    expect(h!.body).not.toMatch(/pound|yen|Hong Kong|dinar/) // only the currencies this household holds
    // once
    announceRateChanges(k.db, k.userId, NOW + 1); noticesView(k.db, k.userId, NOW + 2)
    expect(rows(k, HAIRCUT_NOTICE)).toHaveLength(1)
  })
  it('a household with no money in those currencies is told of the set only: none held, or only dirhams (which count nothing)', () => {
    const none = older()
    announceRateChanges(none.db, none.userId, NOW)
    expect(rows(none, HAIRCUT_NOTICE)).toEqual([]); expect(rows(none, SET_NOTICE)).toHaveLength(1)
    const aed = makeKit({ start: BEFORE }); hold(aed, 'AED', 100_000n); aed.clock.set(NOW)
    announceRateChanges(aed.db, aed.userId, NOW)
    expect(rows(aed, HAIRCUT_NOTICE)).toEqual([])
  })
  it('money bought after the change never earns a late notice of what it "counted before"', () => {
    const k = older()
    announceRateChanges(k.db, k.userId, NOW)
    hold(k, 'JPY', 1_000_000n)
    announceRateChanges(k.db, k.userId, NOW + 86_400_000)
    expect(rows(k, HAIRCUT_NOTICE)).toEqual([])
  })
})
