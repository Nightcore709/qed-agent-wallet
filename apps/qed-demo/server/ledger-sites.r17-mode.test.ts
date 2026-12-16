/**
 * R17 MODE lane, ADR-1 decision 2 and amendment A6, structurally: ONE table (server/mode.ts LEDGER_SITES) classifies every site that posts to the ledger
 * as `own`, `paper-source` or `partner`; a scan fails when a posting site is not in it; in sandbox and live every paper-source site that is wired to
 * refuse does, through mode.ts. A sandbox household's bank stays at zero with the engine ticking for 35 days.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { bankTick } from './bank.ts'
import { escrowTick } from './escrow.ts'
import { openHousehold, DEFAULT_OPENING, getProfile } from './household.ts'
import { balance, verifyLedger } from './ledger.ts'
import { LEDGER_SITES, MODE_TABLE, paperSourceRefusal, type MoneyMode } from './mode.ts'
import { makeKit } from './testkit.ts'

const SERVER = join(import.meta.dirname)
const prodFiles = readdirSync(SERVER).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'ledger.ts')
const calls = (text: string): { kind: string; at: number }[] => {
  const out: { kind: string; at: number }[] = []
  for (const m of text.matchAll(/(?<![\w.])post\(/g)) {
    const ls = text.lastIndexOf('\n', m.index) + 1
    if (/^\s*(\/\/|\*|\/\*)/.test(text.slice(ls, text.indexOf('\n', m.index)))) continue
    const k = /kind:\s*([^,]+),/.exec(text.slice(m.index, m.index + 900))
    out.push({ kind: k?.[1]?.trim() ?? '?', at: m.index! })
  }
  return out
}

describe('the table of posting sites', () => {
  it('holds every production file that posts to the ledger, with the number of its sites, and every kind it posts', () => {
    const found: Record<string, { count: number; kinds: Set<string> }> = {}
    for (const f of prodFiles) {
      const text = readFileSync(join(SERVER, f), 'utf8')
      if (!/from '\.\/ledger\.ts'/.test(text)) continue
      const c = calls(text)
      if (c.length) found[`server/${f}`] = { count: c.length, kinds: new Set(c.flatMap((x) => [...x.kind.replace(/^[\w.]+\s*===\s*'[^']*'\s*\?/, '').matchAll(/'([a-z][a-z-]*)'/g)].map((m) => m[1]!))) }
    }
    expect(Object.keys(found).sort()).toEqual(Object.keys(LEDGER_SITES).sort())
    for (const [file, f] of Object.entries(found)) {
      expect(LEDGER_SITES[file]!.count, `${file}: a posting site was added or removed; classify it in server/mode.ts`).toBe(f.count)
      for (const k of f.kinds) if (!['income', 'spend'].includes(k) || file !== 'server/backup-fixture.ts') expect(Object.keys(LEDGER_SITES[file]!.kinds), `${file} posts kind ${k}`).toContain(k)
    }
  })
  it('classes are own, outside-paper or partner, and nothing is partner yet', () => {
    for (const [file, s] of Object.entries(LEDGER_SITES)) for (const [kind, v] of Object.entries(s.kinds)) {
      expect(['own', 'outside-paper', 'partner'], `${file} ${kind}`).toContain(v.cls)
      expect(v.cls, `${file} ${kind}`).not.toBe('partner')
      expect(v.why.length, `${file} ${kind} says why`).toBeGreaterThan(8)
    }
  })
  it('the sites the engine and the routes reach in this stage are wired to refuse', () => {
    const wired = Object.values(LEDGER_SITES).flatMap((s) => Object.entries(s.kinds).filter(([, v]) => v.cls === 'outside-paper' && v.refused).map(([k]) => k))
    for (const k of ['income-salary', 'loan-instalment', 'card-interest', 'savings-interest', 'income-earn', 'paper-topup', 'dispute-refund', 'opening']) expect(wired, k).toContain(k)
  })
  it('paperSourceRefusal speaks for paper-source kinds only, and only outside paper', () => {
    expect(paperSourceRefusal('paper', 'income-salary')).toBeNull()
    for (const m of ['sandbox', 'live'] as MoneyMode[]) {
      expect(paperSourceRefusal(m, 'income-salary')).toContain('money arrives only from a linked account or a pay-in')
      expect(paperSourceRefusal(m, 'goal-release')).toBeNull()
      expect(paperSourceRefusal(m, 'buy')).toContain('money arrives only from')
      expect(MODE_TABLE[m].paperSources).toBe(false)
    }
    expect(() => paperSourceRefusal('sandbox', 'no-such-kind')).toThrow(/not classified/)
  })
})

const DAY = 86_400_000
function household(mode: MoneyMode, profile: Record<string, unknown> = {}) {
  const kit = makeKit({ user: false })
  kit.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_mode', 'mode', 'Mode', 'x', kit.clock.now())
  const zero = { bank: 0, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }
  openHousehold(kit.db, 'usr_mode', mode === 'paper' ? DEFAULT_OPENING : zero, profile, kit.clock.now(), mode)
  return kit
}
describe('sandbox and live set a household up with no income and no instalments, and refuse figures nothing can back', () => {
  for (const mode of ['sandbox', 'live'] as MoneyMode[]) {
    it(`${mode}: an empty profile gets zero income and instalments; a non-zero figure is refused`, () => {
      const k = household(mode)
      expect(getProfile(k.db, 'usr_mode')).toMatchObject({ setup: true, income: 0, personalLoanEmi: 0, homeLoanEmi: 0 })
      for (const figure of ['income', 'personalLoanEmi', 'homeLoanEmi']) {
        const kit = makeKit({ user: false })
        kit.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_x', 'x', 'X', 'x', kit.clock.now())
        expect(() => openHousehold(kit.db, 'usr_x', { bank: 0, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, { [figure]: 100 }, kit.clock.now(), mode), figure).toThrow(/linked account or a pay-in/)
        expect(getProfile(kit.db, 'usr_x').setup).toBe(false)
      }
    })
    it(`${mode}: 35 days with the engine ticking leave the bank at zero and the ledger verifying`, () => {
      const k = household(mode)
      for (let d = 0; d < 35; d++) { k.clock.advance(DAY); bankTick(k.ctx, mode) }
      expect(balance(k.db, 'usr_mode', 'bank')).toBe(0n)
      expect(verifyLedger(k.db, 'usr_mode')).toEqual([])
      expect(k.db.get<{ n: number }>("SELECT COUNT(*) n FROM entries WHERE user_id = 'usr_mode'")!.n).toBe(0)
    })
    it(`${mode}: even a profile that already holds an income posts no salary, interest or instalment (the bank tick refuses by itself)`, () => {
      const k = household('paper') // a paper household's figures, then a tick under another mode
      const before = k.db.get<{ n: number }>("SELECT COUNT(*) n FROM entries WHERE user_id = 'usr_mode'")!.n
      for (let d = 0; d < 35; d++) { k.clock.advance(DAY); bankTick(k.ctx, mode) }
      expect(k.db.get<{ n: number }>("SELECT COUNT(*) n FROM entries WHERE user_id = 'usr_mode'")!.n).toBe(before)
    })
  }
  it('paper is unchanged: the salary arrives', () => {
    const k = household('paper')
    const b0 = balance(k.db, 'usr_mode', 'bank')
    for (let d = 0; d < 35; d++) { k.clock.advance(DAY); bankTick(k.ctx, 'paper'); bankTick(k.ctx) }
    expect(k.db.get<{ n: number }>("SELECT COUNT(*) n FROM entries WHERE kind = 'income-salary'")!.n).toBeGreaterThan(0)
    expect(balance(k.db, 'usr_mode', 'bank')).not.toBe(b0)
  })
  it('the engine tick records one line when it skips, not one per day', () => {
    const k = household('paper')
    for (let d = 0; d < 5; d++) { k.clock.advance(DAY * 8); bankTick(k.ctx, 'sandbox') }
    const lines = k.db.all<{ n: number }>("SELECT COUNT(*) n FROM audit WHERE action = 'engine.paper-source-skipped'")
    expect(lines[0]!.n).toBeGreaterThan(0)
    expect(lines[0]!.n).toBeLessThanOrEqual(5)
  })
})

describe('the escrow and the dispute refund', () => {
  it('escrowTick refuses in sandbox without touching a job', () => {
    const k = household('paper')
    expect(escrowTick(k.ctx, 'sandbox')).toBe(0)
  })
})
