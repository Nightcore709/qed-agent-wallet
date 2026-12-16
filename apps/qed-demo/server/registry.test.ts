/** Limits calibrated by experiment X9, as the wallet loads them (server/limits.calibrated.json via scripts/import-limits.ts). */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseInstrumentId, standardRegistry } from '../shared/instrument.ts'
import { openDb } from './core.ts'
import { ASSETS, assetInstrumentId, CALIBRATED, FUND_UNITS, INSTRUMENTS, SECURITY_UNITS, seedRegistry, term } from './registry.ts'

const fresh = () => { const db = openDb(':memory:'); seedRegistry(db); return db }

describe('canonical instrument ids (ADR-0012; stage S2 of the global money model)', () => {
  it('every asset has a canonical id that shared/instrument.ts parses and validates, and no two assets share one', () => {
    const db = fresh()
    const seeded = db.all<{ id: string; scale: number }>('SELECT id, scale FROM assets ORDER BY rowid')
    // The registry's own lists are what a database holds: thirteen assets (eight currencies since R13), the units of nine funds (a money-market fund was added in R13) and seven securities.
    expect([...ASSETS, ...FUND_UNITS, ...SECURITY_UNITS].map((a) => a.id)).toEqual(seeded.map((a) => a.id))
    expect(seeded).toHaveLength(54) // 29 before R14; six US shares and ETFs (R14); CNY, CNH and HKD (R15); sixteen China and Hong Kong listings (R15 CNHK)
    const standard = standardRegistry()
    const owner = new Map<string, string>()
    for (const asset of seeded) {
      const id = assetInstrumentId(asset.id)
      // The one exception: PCT is the unit SOFR and EFFR are quoted in, not an instrument, and nothing is held in it.
      if (asset.id === 'PCT') { expect(id).toBeNull(); continue }
      expect(id, asset.id).not.toBeNull()
      const parsed = parseInstrumentId(id!)
      expect(parsed.id, `${asset.id}: ${id} is not canonical`).toBe(id)
      // A currency must be in ISO 4217 List One, with the asset's scale as its minor unit; anything else is a claim.
      if (parsed.kind === 'fiat') expect(standard.instrument(id!).exponent, asset.id).toBe(asset.scale)
      else expect(parsed.kind, asset.id).toBe('claim')
      expect(owner.get(id!), `${id} is given to two assets`).toBeUndefined()
      owner.set(id!, asset.id)
    }
    expect(owner.size).toBe(53) // sixteen China and Hong Kong listings in R15 CNHK (37 before); six US shares and ETFs were added in R14, CNY, CNH and HKD in R15 (28 before); 20 before the money-market fund and the seven securities
    // An id the registry does not know is no id at all, rather than a guess.
    expect(assetInstrumentId('XYZ')).toBeNull()
    expect(assetInstrumentId('MF:999999')).toBeNull()
  })

  it('gives the rupee its ISO 4217 id, and what the paper venues hold claim ids on those venues', () => {
    expect(Object.fromEntries([...ASSETS, ...FUND_UNITS, ...SECURITY_UNITS].map((a) => [a.id, a.instrumentId]))).toEqual({
      INR: 'iso4217:INR', USD: 'iso4217:USD', EUR: 'iso4217:EUR', PCT: null,
      GBP: 'iso4217:GBP', AED: 'iso4217:AED', SGD: 'iso4217:SGD', JPY: 'iso4217:JPY', BHD: 'iso4217:BHD',
      CNY: 'iso4217:CNY', CNH: 'convention:CNH', HKD: 'iso4217:HKD',
      BTC: 'claim:paper-crypto/BTC', ETH: 'claim:paper-crypto/ETH', USDT: 'claim:paper-crypto/USDT', PAXG: 'claim:binance/PAXG',
      'MF:120716': 'claim:paper-mf/120716', 'MF:120684': 'claim:paper-mf/120684', 'MF:122639': 'claim:paper-mf/122639', 'MF:148381': 'claim:paper-mf/148381',
      'MF:119788': 'claim:paper-mf/119788', 'MF:118701': 'claim:paper-mf/118701', 'MF:119110': 'claim:paper-mf/119110', 'MF:119771': 'claim:paper-mf/119771', 'MF:118719': 'claim:paper-mf/118719',
      'EQ:NIFTYBEES': 'claim:paper-exchange/NIFTYBEES', 'EQ:GOLDBEES': 'claim:paper-exchange/GOLDBEES', 'EQ:RELIANCE': 'claim:paper-exchange/RELIANCE', 'EQ:TCS': 'claim:paper-exchange/TCS', 'EQ:HDFCBANK': 'claim:paper-exchange/HDFCBANK',
      'US:AAPL': 'claim:paper-us-exchange/AAPL', 'US:MSFT': 'claim:paper-us-exchange/MSFT', 'US:NVDA': 'claim:paper-us-exchange/NVDA', 'US:SPY': 'claim:paper-us-exchange/SPY', 'US:QQQ': 'claim:paper-us-exchange/QQQ', 'US:VTI': 'claim:paper-us-exchange/VTI',
      'GS:TB91': 'claim:paper-gsec/TB91', 'GS:GS2036': 'claim:paper-gsec/GS2036',
      // R15 CNHK: one unit asset per China and Hong Kong listing (the two counters of 16 are two assets)
      ...Object.fromEntries(['600519', '601318', '510300', '688981', '510800', '000333', '159919', '300750', '000010', '200725'].map((c) => [`CN:${c}`, `claim:paper-cnhk/${c}`])),
      ...Object.fromEntries(['700', '5', '941', '2800', '16', '80016'].map((c) => [`HK:${c}`, `claim:paper-cnhk/${c}`])),
    })
  })

  it('what is bought on a venue is a claim on that venue, and it is paid for in rupees (US shares in US dollars)', () => {
    const tradable = INSTRUMENTS.filter((i) => i.tradable)
    expect(tradable).toHaveLength(25) // three crypto pairs, nine funds, five exchange-traded, two government securities, six US shares and ETFs
    for (const i of tradable) {
      expect(parseInstrumentId(assetInstrumentId(i.base)!), i.id).toMatchObject({ kind: 'claim', venue: i.venue })
      expect(assetInstrumentId(i.quote), i.id).toBe(i.venue === 'paper-us-exchange' ? 'iso4217:USD' : 'iso4217:INR')
    }
  })
})

describe('calibrated limits', () => {
  it('a new database has the 13 limits X9 marked loadable; the rest keep their illustrative values', () => {
    const db = fresh()
    expect(CALIBRATED).toHaveLength(13)
    for (const t of CALIBRATED) { expect(t.status).toBe('calibrated'); expect(t.source).toMatch(/not a worst case/) }
    expect(term(db, 'limit.amfi:122639')).toMatchObject({ status: 'calibrated', value: { fall: '0.1156', horizon: expect.any(String), confidence: '0.9999' } })
    expect(term(db, 'limit.coindcx:BTCINR')).toMatchObject({ status: 'calibrated', value: { fall: '0.4536' } })
    // validation rejected (Nifty 50), tail not identifiable (liquid), not settled (USDT/INR): illustrative as before
    for (const id of ['limit.amfi:120716', 'limit.amfi:118701', 'limit.coindcx:USDTINR']) expect(term(db, id)?.status).toBe('modelled')
  })

  it('a stored placeholder is upgraded once, with the change in the audit log; a sourced term is left alone', () => {
    const db = fresh()
    db.run(`UPDATE terms SET value_json = ?, source = ?, status = 'modelled' WHERE id = ?`, JSON.stringify({ fall: '0.25', window: 'not calibrated' }), 'Illustrative placeholder (D-048)', 'limit.amfi:122639')
    db.run(`UPDATE terms SET value_json = ?, source = ?, status = 'verified' WHERE id = ?`, JSON.stringify({ fall: '0.2' }), 'A sourced figure', 'limit.amfi:148381')
    seedRegistry(db); seedRegistry(db)
    expect(term(db, 'limit.amfi:122639')).toMatchObject({ status: 'calibrated', value: { fall: '0.1156' } })
    expect(db.get(`SELECT COUNT(*) n FROM audit WHERE action = 'term.calibrated' AND subject = ?`, 'limit.amfi:122639')).toEqual({ n: 1 })
    expect(term(db, 'limit.amfi:148381')).toMatchObject({ status: 'verified', value: { fall: '0.2' } })
  })

  it('the imported file is the one the experiment produced, by hash', () => {
    const imported = JSON.parse(readFileSync(join(import.meta.dirname, 'limits.calibrated.json'), 'utf8')) as { source: string; sourceSha256: string }
    const src = readFileSync(join(import.meta.dirname, '..', '..', '..', imported.source))
    expect(createHash('sha256').update(src).digest('hex')).toBe(imported.sourceSha256)
  })
})

describe('terms read from a primary source since an older database was seeded (R13)', () => {
  it('replaces an old unverified seed once, writes the change to the audit log, and leaves a row someone sourced alone', () => {
    const db = fresh()
    // an older database: the 0.00297% seed, unverified
    db.run(`UPDATE terms SET value_json = ?, source = ?, status = 'unverified', as_of = '2026-11-24' WHERE id = 'fee.exchange.charges'`, JSON.stringify({ txnRate: '0.0000297', sebiRate: '0.000001', gstOnFee: '0.18' }), 'NSE and SEBI published charges as QED remembers them; NOT VERIFIED, no circular read')
    db.run(`UPDATE terms SET status = 'unverified', source = 'The Indian Stamp Act schedule, as QED remembers it; NOT VERIFIED' WHERE id = 'tax.stamp.exchange'`)
    seedRegistry(db)
    expect(term(db, 'fee.exchange.charges')).toMatchObject({ status: 'verified', value: { txnRate: '0.0000307' } })
    expect(term(db, 'tax.stamp.exchange')).toMatchObject({ status: 'verified', value: { buyRate: '0.00015' } })
    expect(db.get(`SELECT COUNT(*) n FROM audit WHERE action = 'term.sourced' AND subject = ?`, 'fee.exchange.charges')).toEqual({ n: 1 })
    seedRegistry(db) // once: a second seeding changes nothing and writes nothing
    expect(db.get(`SELECT COUNT(*) n FROM audit WHERE action = 'term.sourced' AND subject = ?`, 'fee.exchange.charges')).toEqual({ n: 1 })
    // a row already verified by someone with a different source is not overwritten
    db.run(`UPDATE terms SET status = 'verified', source = 'A counsel-checked figure', value_json = ? WHERE id = 'tax.stt'`, JSON.stringify({ 'equity-delivery': '0.002' }))
    seedRegistry(db)
    expect(term(db, 'tax.stt')).toMatchObject({ status: 'verified', source: 'A counsel-checked figure', value: { 'equity-delivery': '0.002' } })
  })
})

describe('R17 H-WORDS3: three seeds\' notes say what QED does, with no "NOT VERIFIED", in a new store and an older one', () => {
  const OLD: Record<string, string> = {
    'fee.exchange.gst': 'Brokerage: CBIC Notification 11/2017-Central Tax (Rate), Sl. No. 15(v), "Financial and related services other than (i), (ii), (iii), and (iv) above": 9% central tax, with 9% state or union territory tax (18% in all), as the notification was first issued; its later amendments were not walked. GST on the exchange\'s charge and on the SEBI fee: the same 18% is applied, NOT VERIFIED, because no page read states it for those two',
    'rule.gsec.hours': 'RBI Retail Direct FAQs (page dated 12 Nov 2021, read 24 Nov 2026): minimum ₹10,000 face value for treasury bills, dated securities and State Development Loans; securities credited on the settlement date, "typically one working day after the trade date"; no fee for the account or for bids. VERIFIED from it: the lot and T+1. NOT VERIFIED: the 9:00 to 5:00 hours (the FAQ gives no secondary-market hours; no other RBI page naming them was found) and the 5 basis-point spread (QED\'s model). A bill\'s primary auction is not modelled: only secondary trading',
    'tax.debt.interest': 'Income-tax Act as QED understands it; NOT VERIFIED (the charging sections for interest and for a bill\'s discount were not read for this review), and this app does not compute it',
  }
  it('a new store seeds the new words, values and statuses unchanged', () => {
    const db = fresh()
    for (const id of Object.keys(OLD)) { expect(term(db, id)!.source, id).not.toMatch(/NOT VERIFIED/); expect(term(db, id)!.status, id).toBe('unverified') }
    expect(term(db, 'rule.gsec.hours')!.source).toContain('QED\'s own model: the 9:00 to 5:00 hours')
    expect(term(db, 'tax.debt.interest')!.source).toBe('Income-tax Act as QED understands it: QED states the rule and computes no tax on interest or on a bill\'s discount')
  })
  it('an older store\'s unverified row takes the new words once, through the sourced-since-seed path and its audit; a verified row is left alone', () => {
    const db = fresh()
    for (const [id, s] of Object.entries(OLD)) db.run('UPDATE terms SET source = ? WHERE id = ?', s, id)
    db.run('UPDATE terms SET source = ?, status = \'verified\' WHERE id = ?', 'A counsel-checked note', 'tax.debt.interest')
    const before = db.get<{ n: number }>('SELECT COUNT(*) n FROM terms')
    seedRegistry(db)
    expect(term(db, 'fee.exchange.gst')!.source).not.toMatch(/NOT VERIFIED/)
    expect(term(db, 'rule.gsec.hours')!.source).not.toMatch(/NOT VERIFIED/)
    expect(term(db, 'tax.debt.interest')!.source).toBe('A counsel-checked note')
    expect(term(db, 'fee.exchange.gst')!.value).toEqual({ gstOnFee: '0.18' })
    expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM terms')).toEqual(before)
    expect(db.get(`SELECT COUNT(*) n FROM audit WHERE action = 'term.sourced' AND subject IN ('fee.exchange.gst', 'rule.gsec.hours')`)).toEqual({ n: 2 })
    seedRegistry(db)
    expect(db.get(`SELECT COUNT(*) n FROM audit WHERE action = 'term.sourced' AND subject IN ('fee.exchange.gst', 'rule.gsec.hours')`)).toEqual({ n: 2 })
  })
})
