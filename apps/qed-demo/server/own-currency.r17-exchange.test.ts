/**
 * R17 EXCHANGE, step 4 with the lead's finding 3: OWN-CURRENCY PARITY (ADR-5 A2). A household's own money is treated the same way for
 * every home: its proceeds on their way in its own currency count in full in its worst case (a dollar home's always did; an HKD or a CNH
 * home's did not), and its own holdings on the China and Hong Kong desk are in its net position (they were left out). Nothing foreign
 * is newly counted, so nothing loosens: a rupee home's money in another currency still counts only through the foreign rule, and the
 * desk's shares still count as nothing in the worst case, for every home (the ruling of 26 Nov).
 *
 *   npx vitest run server/own-currency.r17-exchange.test.ts --maxWorkers=1
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cnhkView } from './cn-hk-api.ts'
import { CnhkDesk } from './cn-hk-desk.ts'
import { setHoldingsFeed } from './cn-hk-holdings.ts'
import { CNHK_PROVIDER, type CnhkQuote, type PriceFeed } from './cn-hk-prices.ts'
import { foreignHeldWorst } from './foreign-worst.ts'
import { ensureCurrencyAccounts } from './fx.ts'
import { ensureAccount, post } from './ledger.ts'
import { makeKit } from './testkit.ts'
import { foreignInNet, worstCase } from './valuation.ts'
import { ZONE } from '../shared/cnhk/calendar.ts'
import { LISTINGS } from '../shared/cnhk/identity.ts'
import { parsePx } from '../shared/cnhk/market-rules.ts'
import type { Currency } from '../shared/currency.ts'
import { zonedInstant } from '../shared/zone.ts'

const START = zonedInstant('2026-11-30', '10:00', ZONE)
const etf = LISTINGS.find((l) => l.code === '2800')!
class Feed implements PriceFeed {
  held(): boolean { return false }
  quote(id: string, now: number): CnhkQuote | null { return id === etf.id ? { listingId: id, bid: parsePx('24.98')!, ask: parsePx('25.02')!, last: parsePx('25.02')!, prevClose: parsePx('25.00')!, bidSize: 1_000_000n, askSize: 1_000_000n, provider: CNHK_PROVIDER, sourceTs: now, recvTs: now } : null }
}
const kitIn = (home: Currency) => makeKit({ start: START, ...(home === 'INR' ? {} : { profile: { homeCurrency: home } }) })
/** Proceeds of a sale, on their way in currency `c` (as the US and the China and Hong Kong desks book them: recv:<c>). */
function onItsWay(k: ReturnType<typeof makeKit>, c: Currency, minor: bigint, against: string): void {
  ensureAccount(k.db, k.userId, `recv:${c}`, 'asset', c, `Proceeds on their way in ${c}`, true)
  post(k.db, { userId: k.userId, ts: START, kind: 'test-proceeds', ref: `t:${c}`, memo: 'proceeds on their way (test)', lines: [{ account: `recv:${c}`, amount: minor }, { account: against, amount: -minor }] })
}

describe('own-currency parity (ADR-5 A2; the lead\'s finding 3)', () => {
  it('every home counts its OWN currency\'s proceeds on their way in full in its worst case (a dollar home did; an HKD or CNH home did not)', () => {
    for (const home of ['USD', 'HKD', 'CNH', 'EUR'] as const) {
      const k = kitIn(home)
      const before = worstCase(k.db, k.market, k.userId, START)
      onItsWay(k, home, 100_000n, 'inc:other')
      const after = worstCase(k.db, k.market, k.userId, START)
      expect(after.inTransit - before.inTransit, home).toBe(100_000)
      expect(after.gHat - before.gHat, home).toBe(100_000)
    }
  })
  it('O-30 MIRROR: the same situation gives the same worst case for a dollar, a Hong Kong dollar and an offshore renminbi home, each in its own money', () => {
    const rows = (['USD', 'HKD', 'CNH'] as const).map((home) => {
      const k = kitIn(home)
      const before = worstCase(k.db, k.market, k.userId, START)
      onItsWay(k, home, 100_000n, 'inc:other')
      const after = worstCase(k.db, k.market, k.userId, START)
      return [home, after.inTransit - before.inTransit, after.gHat - before.gHat, after.foreign - before.foreign] as const
    })
    for (const [home, ...r] of rows) expect(r, home).toEqual([100_000, 100_000, 0]) // counted in full, nothing else attached, nothing foreign newly counted
  })
  it('a rupee home\'s proceeds in ANOTHER currency are not counted in full: only through the foreign rule, at its haircut (unchanged)', () => {
    const k = kitIn('INR')
    ensureAccount(k.db, k.userId, 'bank:HKD', 'asset', 'HKD', 'HKD balance', true)
    ensureAccount(k.db, k.userId, 'fx:HKD', 'trading', 'HKD', 'HKD bought and sold', false)
    const before = worstCase(k.db, k.market, k.userId, START)
    onItsWay(k, 'HKD', 100_000n, 'fx:HKD')
    const after = worstCase(k.db, k.market, k.userId, START)
    expect(after.inTransit).toBe(before.inTransit)
    expect(after.gHat - before.gHat).toBeLessThan(Number(100_000n * 12n)) // far less than its rupee value in full: the haircut rule decides
  })
  it('an HKD home\'s own holdings on the China and Hong Kong desk are in its net position, at face (they were left out); the worst case still counts them as nothing', () => {
    const k = kitIn('HKD')
    const feed = new Feed(); setHoldingsFeed(feed)
    const worstBefore = worstCase(k.db, k.market, k.userId, START).gHat
    new CnhkDesk(k.db, k.clock, k.market, feed).fixtureOpen(k.userId, etf, 500n, '2026-11-27')
    const net = foreignInNet(k.db, k.market, k.userId, START)
    expect(net.counted).toBe(1_249_000) // 500 units at the bid of HKD 24.98, home money: no rate
    expect(net.lines.find((l) => l.currency === 'HKD')).toMatchObject({ counted: 1_249_000, own: true, why: null })
    expect(worstCase(k.db, k.market, k.userId, START).gHat).toBe(worstBefore) // the floor cannot sell them (the ruling of 26 Nov)
  })
  it('a rupee home\'s holdings in HKD are counted at the reference, as before; nothing is marked as its own', () => {
    const k = kitIn('INR')
    const feed = new Feed(); setHoldingsFeed(feed)
    new CnhkDesk(k.db, k.clock, k.market, feed).fixtureOpen(k.userId, etf, 500n, '2026-11-27')
    const net = foreignInNet(k.db, k.market, k.userId, START)
    expect(net.lines.find((l) => l.currency === 'HKD')).toMatchObject({ why: null })
    expect(net.lines.some((l) => (l as { own?: boolean }).own)).toBe(false)
  })
})

describe('own-currency parity, said as it is counted (A2; the lead\'s finding 3)', () => {
  it('the worst case lists no own-currency sale money as "not counted", and never says it counts later: it counts now', () => {
    const k = kitIn('HKD')
    ensureCurrencyAccounts(k.db, k.userId, 'HKD') // as the China and Hong Kong desk does: an empty bank:HKD beside the household's own `bank`
    onItsWay(k, 'HKD', 100_000n, 'inc:other')
    const fw = foreignHeldWorst(k.db, k.market, k.userId, START)
    expect([fw.total, fw.lines]).toEqual([0n, []])
    expect(fw.words).not.toMatch(/counts when it reaches your bank account/)
    expect(worstCase(k.db, k.market, k.userId, START).inTransit).toBe(100_000)
  })
  it('the desk\'s page gives an own-currency holding its own worth, the figure the net position counts, and does not say it is left out', () => {
    const k = kitIn('HKD')
    const feed = new Feed(); setHoldingsFeed(feed)
    new CnhkDesk(k.db, k.clock, k.market, feed).fixtureOpen(k.userId, etf, 500n, '2026-11-27')
    const h = (cnhkView(k.ctx, k.userId) as unknown as { holdings: { currency: string; homeValue: string | null; why: string | null }[] }).holdings[0]!
    expect(h).toMatchObject({ currency: 'HKD', homeValue: '1249000', why: null })
    expect(foreignInNet(k.db, k.market, k.userId, START).counted).toBe(Number(h.homeValue))
  })
})

/** Every source file of the app (no test), by its path from the app's folder. */
const APP = join(import.meta.dirname, '..')
const sources = (dir: string): string[] => (readdirSync(join(APP, dir), { recursive: true }) as string[])
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.split('/').some((x) => x === 'tests' || x === 'node_modules'))
  .map((f) => `${dir}/${f}`)

describe('every reader of the net position, judged (ADR-5 A2: if a refusal, limit or cap read it, that rule would keep the figure it reads today)', () => {
  const READERS: Record<string, string> = {
    'server/valuation.ts': 'made here: overview() and foreignInNet()',
    'server/ai.ts': 'R17 I-ASK: Ask\'s figures for the common questions (net worth, what is free, the cushion) and the model\'s context: shown in its answers; no refusal, limit or cap reads it (a draft from Ask is validated as one typed by hand)',
    'server/ask-answers.ts': 'R17 I-ASK: the records answers state the net worth they are given (from ai.ts): shown; no refusal, limit or cap reads it',
    'server/exchange.ts': 'R17 G-RATES (walk fault W-17): the desk\'s entry lists what a household of another home holds in each currency, as the net position counts it: shown on My accounts; no refusal, limit or cap reads it (the exchange\'s guards read the worst case, which still counts such money for nothing)',
    'server/ideas.ts': 'the figures an idea is shown with (its context): shown, compared with nothing',
    'server/lab.ts': 'the lab\'s snapshot of the overview: shown',
    'server/institutional.ts': 'the report\'s totals, from the lab\'s snapshot: shown',
    'server/stress.ts': 'the stress page: its starting figure, and the line that shows the foreign total\'s rounding',
    'shared/ideaTypes.ts': 'a type', 'shared/labTypes.ts': 'a type', 'src/lib/types.ts': 'a type',
    'shared/kernel/checkerB.ts': 'a figure of its own with the same name (the model checker\'s simulation), not the overview\'s',
    'src/lib/sheet.ts': 'the screen\'s sum of what the household has: shown',
    'src/screens/Accounts.tsx': 'shown', 'src/screens/Desk.tsx': 'shown', 'src/screens/Home.tsx': 'shown',
    'src/screens/Safeguards.tsx': 'shown, in the sentence that says the stress test is not the net worth',
  }
  const READS = /\bnetWorth\b|foreignInNet\(|\.foreign\??\.(?:counted|lines)\b/
  it('the list is complete: a new reader fails here until it is judged', () => {
    const found = ['server', 'shared', 'src'].flatMap(sources).filter((f) => READS.test(readFileSync(join(APP, f), 'utf8'))).sort()
    expect(found).toEqual(Object.keys(READERS).sort())
  })
  it('no reader on the server compares it with anything: none is a refusal, a limit or a cap', () => {
    const COMPARED = /\bnetWorth\s*(?:<=?|>=?|===?|!==?)|(?:<=?|(?<!=)>=?|===?|!==?)\s*[\w.?]*\bnetWorth\b/
    for (const f of Object.keys(READERS).filter((x) => !x.startsWith('src/') && x !== 'shared/kernel/checkerB.ts')) expect(COMPARED.test(readFileSync(join(APP, f), 'utf8')), f).toBe(false)
  })
})
