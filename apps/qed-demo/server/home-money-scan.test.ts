/**
 * R13 S8: the money-format scan. No file of the interface, the server or shared/ writes a household's money with the rupee
 * formatters (`inr`, `inrExact`, `inrCompact`, `fmt.inr`) unless it is a rupee-only feature named here with its reason; every
 * other file writes it through the home-currency formatter (shared/home-money.ts). The list is the codemod's own
 * (scripts/codemod-home-money.py KEEP_RUPEES), so the two cannot drift apart.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { rupeeWordHits } from '../shared/words-scan.ts'

const ROOT = join(import.meta.dirname, '..')
const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? (n === 'node_modules' ? [] : files(p)) : /\.(ts|tsx)$/.test(n) && !/\.test\./.test(n) ? [p] : [] })
const SOURCES = ['src', 'server', 'shared'].flatMap((d) => files(join(ROOT, d)))

/** Rupee-only features and why they keep the explicit rupee formatters. */
const RUPEE_ONLY: Record<string, string> = {
  'shared/money.ts': 'the rupee formatters themselves',
  'shared/home-money.ts': 'writes the rupee through them, byte for byte', 'src/lib/core.ts': 'fmt.inr stays as the named rupee for the rupee-only screens below',
  
  'shared/judge.ts': 'the judges\' demonstration: a rupee household, in rupees', 'src/screens/JudgeDemo.tsx': 'the judges\' demonstration: a rupee household, in rupees',
  'server/earn-chain.ts': "the chain rail's test rupees (tINR)", 'server/directory.ts': "the chain rail's test rupees (tINR)", 'server/escrow.ts': 'paper escrow, settled in rupees',
  'server/rfq.ts': 'rupee-quoted order books', 'server/netting.ts': 'the rupee desk', 'server/institutional.ts': 'the rupee desk', 'server/securities-books.ts': 'rupee-quoted securities',
  'server/tax.ts': 'Indian tax, in rupees', 'server/ideas.ts': 'ideas tested on rupee-quoted instruments', 'server/evidence.ts': 'rupee evidence cases',
  'src/ui/earn-chain.tsx': 'test rupees', 'src/ui/earn-directory.tsx': 'test rupees', 'src/ui/earn-terms.tsx': 'test rupees', 'src/ui/vault-ownership.tsx': 'test rupees', 'src/screens/WalletInline.tsx': 'test rupees',
  'src/screens/SettleUp.tsx': 'test rupees (tINR) of the clearing house on the test chain',
  'src/screens/Earn.tsx': 'test rupees and paper escrow', 'src/screens/Idea.tsx': 'rupee-quoted instruments', 'src/screens/Lab.tsx': 'rupee-quoted instruments', 'src/screens/Desk.tsx': 'the rupee desk',
  'src/screens/Holdings.tsx': 'rupee-quoted holdings', 'src/screens/Watching.tsx': 'the watchlist writes a rupee-quoted instrument\'s price in rupees (a price, not a household balance)', 'src/screens/GrowCompare.tsx': 'rupee-quoted funds', 'src/screens/Tax.tsx': 'Indian tax, in rupees',
}
const RUPEE_CALL = /(?<![\w.$])(?:inr|inrExact|inrCompact)\s*\(|\bfmt\.inr\b/

describe('the money-format scan', () => {
  it('no file writes a household\'s money in rupees unless it is a rupee-only feature, named with its reason', () => {
    const offenders = SOURCES.filter((f) => !(relative(ROOT, f) in RUPEE_ONLY) && RUPEE_CALL.test(readFileSync(f, 'utf8'))).map((f) => relative(ROOT, f))
    expect(offenders).toEqual([])
  })
  it('every named rupee-only file exists and still uses the rupee formatters (a stale entry hides nothing)', () => {
    const stale = Object.keys(RUPEE_ONLY).filter((f) => !/^shared\/(money|home-money)\.ts$|^src\/lib\/core\.ts$/.test(f) && !SOURCES.some((p) => relative(ROOT, p) === f && RUPEE_CALL.test(readFileSync(p, 'utf8'))))
    expect(stale).toEqual([])
  })
  it('the codemod\'s list of rupee-only files is this one', () => {
    const py = readFileSync(join(ROOT, 'scripts', 'codemod-home-money.py'), 'utf8')
    const listed = py.slice(py.indexOf("KEEP_RUPEES = set('''") + 21, py.indexOf("'''.split())")).split(/\s+/).filter(Boolean).sort()
    const mine = Object.keys(RUPEE_ONLY).filter((f) => !/^shared\/(money|home-money)\.ts$/.test(f)).sort()
    expect(listed).toEqual(mine)
  })
  it('a template that puts a rupee sign before a computed figure is a rupee price, named here with its reason', () => {
    // a household's own figure goes through the formatter; these write the price or minimum of a rupee-quoted instrument or the rupee desk
    const found = new Set<string>()
    for (const f of SOURCES) { const rel = relative(ROOT, f); if (rel in RUPEE_ONLY) continue; if (readFileSync(f, 'utf8').split('\n').some((l) => /₹\$\{/.test(l))) found.add(rel) }
    expect([...found].sort()).toEqual(Object.keys(RUPEE_PRICES).sort())
  })
})

/** Files that write a rupee price or minimum of a rupee-quoted instrument, or a rupee leg of the rupee desk. */
const RUPEE_PRICES: Record<string, string> = {
  'src/ui/prices.ts': 'prices of rupee-quoted instruments', 'src/screens/UsReturns.tsx': 'the dollar-to-rupee reference rate written as a rate (₹93.3558 to the dollar), not a household balance', 'src/screens/Record.tsx': 'fills and NAVs of rupee-quoted instruments', 'src/screens/Evidence.tsx': 'the evidence cases are in rupees',
  'src/lib/fund-stages.ts': 'fund NAVs', 'server/fx.ts': 'the desk\'s rupee leg', 'server/programs.ts': 'minimum orders and the debt plan, kinds closed to other currencies',
  'server/owner.ts': 'minimum orders of rupee-quoted instruments (orders are closed to other currencies)', 'server/policy.ts': 'cross-checked prices of rupee-quoted instruments',
  'server/execute.ts': 'fund NAVs', 'server/venues.ts': 'venue minimums of rupee-quoted instruments', 'server/us-order.ts': 'the US dollar\'s reference rate in rupees (a rate), beside a US order\'s dollar figures', 'src/lib/order-money.ts': 'prices of orders in rupees, beside the same for dollars', 'shared/ideaParse.ts': 'ideas, tested on rupee-quoted instruments',
}

/**
 * R15 (D-197): the WORDS. A household never reads the name of a currency that is not its own unless the thing really is in that
 * currency. So the words "rupee", "rupees" and "paise" in a string or JSX text (shared/words-scan.ts) are flagged in every file
 * except these, each named with its reason; a line elsewhere may carry `// rupee-ok: <reason>`. What a household in another
 * currency reads instead is built from its own currency (shared/home-money.ts homeUnits, homeUnit, homeMinor).
 */
const RUPEE_WORDS_OK: Record<string, string> = {
  'shared/currency.ts': 'the table of currency names and the signs a person may type', 'shared/home-money.ts': 'the table of unit words per currency', 'shared/money.ts': 'the rupee formatters: "zero rupees"',
  'shared/chain-assets.ts': 'the test rupee (tINR) token\'s own words and the signed statement that names the test tokens', 'shared/instrument.ts': 'the registry entry of the test rupee token',
  'shared/price-rights.ts': 'what each price source covers: rupee markets, the rupee reference rates',
  'server/home-currency.ts': 'the sentences that say a part works in rupees only, and that the starting figures are the rupee example\'s',
  'server/fx.ts': 'the rupee desk and the remittance scheme (closed to other currencies)', 'server/fx-goals.ts': 'the desk\'s goals (closed to other currencies)', 'server/fx-rates.ts': 'rupees are the numeraire of the reference rates',
  'server/abroad.ts': 'payments abroad from rupees (closed to other currencies)', 'src/screens/Abroad.tsx': 'the rupee desk and payments abroad', 'server/us-order.ts': 'a US order translated into rupees for a rupee household', 'server/us-returns.ts': 'the rupee view of US holdings', 'src/screens/UsReturns.tsx': 'the rupee view of US holdings',
  'server/registry.ts': 'names of rupee-quoted instruments and the rupee asset', 'server/benchmark.ts': 'the benchmark replays rupee flows into rupee-quoted funds', 'server/lab.ts': 'the lab prices rupee instruments', 'server/ideas.ts': 'ideas tested on rupee instruments', 'server/tax.ts': 'Indian tax, in rupees', 'server/netting.ts': 'the rupee desk',
  'server/clearing.ts': 'test rupees of the clearing house on the test chain', 'server/commerce.ts': 'agent purchases, paid in rupees (closed to other currencies)', 'src/screens/Commerce.tsx': 'says plainly that the part works in rupees only', 'server/readiness.ts': 'the risk register describes the build, which has rupee parts',
  'server/auth.ts': 'words a password may not contain, never shown',
  'server/ai.ts': 'the Ask lane\'s texts for the model: field shapes in the smallest unit, not read by a person',
  'src/app/App.tsx': 'set-up: says the rupee-only parts stay closed, and the rate the starting figures were converted at', 'src/lib/sources.ts': 'what the sources are, including the test tokens that are not rupees', 'src/lib/words.ts': 'the CoinDCX source: rupee prices',
  'src/ui/closed.tsx': 'the one sentence that says a part works in rupees only, with the household\'s currency named', 'src/screens/Protect.tsx': 'the plain sentence that the blockchain wallet works in rupees only',
  'src/screens/Compose.tsx': 'the forms of the rupee-only kinds (invest, park, pay down), not offered to a household in another currency',
  'src/screens/ChinaHk.tsx': 'the rupee figures of a rupee household\'s Chinese and Hong Kong holdings and returns, each drawn only where the home currency is the rupee',
  // the household stress test is closed to a household in another currency (server/stress.ts answers rupees_only with the reason,
  // and the screen then shows that sentence and none of its own): its scenarios are about the rupee's value
  'server/stress.ts': 'the household stress test (rupee households only; another currency is told why)', 'server/stress-model.ts': 'the stress test\'s scenarios and the reason given for each kind of holding, all in rupee terms', 'src/screens/Stress.tsx': 'the stress view, drawn only for a rupee household',
  'src/screens/Earn.tsx': 'test rupees and paper escrow', 'src/screens/Holdings.tsx': 'rupee-quoted holdings and the dollar-to-rupee translation', 'src/screens/GrowCompare.tsx': 'rupee-quoted funds', 'src/screens/Watching.tsx': 'rupee prices', 'src/screens/Lab.tsx': 'rupee-quoted instruments',
  'src/screens/SettleUp.tsx': 'test rupees of the clearing house', 'src/screens/Vault.tsx': 'the wallet\'s test tokens, test rupees among them', 'src/screens/WalletInline.tsx': 'test rupees', 'src/ui/earn-chain.tsx': 'test rupees', 'src/ui/earn-terms.tsx': 'paper escrow in whole paise', 'src/ui/vault-ownership.tsx': 'test rupees',
  'shared/judge.ts': 'the judges\' demonstration: a rupee household', 'server/judge-fixture.ts': 'the judges\' demonstration', 'src/screens/Judge.tsx': 'the judges\' demonstration', 'src/screens/JudgeDemo.tsx': 'the judges\' demonstration', 'src/screens/judge-view.ts': 'the judges\' demonstration', 'src/screens/judge-original.tsx': 'the judges\' demonstration',
}
describe('the words scan (D-197)', () => {
  const hitsOf = (f: string): number => rupeeWordHits(readFileSync(f, 'utf8'), f.endsWith('.tsx')).length
  it('no file names the rupee or the paisa in text a person reads unless it is a rupee-only part, named here with its reason, or the line says why', () => {
    const offenders = SOURCES.filter((f) => !(relative(ROOT, f) in RUPEE_WORDS_OK) && hitsOf(f) > 0).map((f) => `${relative(ROOT, f)}: ${rupeeWordHits(readFileSync(f, 'utf8'), f.endsWith('.tsx')).map((h) => h.line).join(',')}`)
    expect(offenders).toEqual([])
  })
  it('every named file still names the rupee in its text (a stale entry hides nothing)', () => {
    const stale = Object.keys(RUPEE_WORDS_OK).filter((f) => !SOURCES.some((p) => relative(ROOT, p) === f && hitsOf(p) > 0))
    expect(stale).toEqual([])
  })
  it('the codemod\'s list of files that may name the rupee is this one', () => {
    const py = readFileSync(join(ROOT, 'scripts', 'codemod-home-money.py'), 'utf8')
    const listed = (/KEEP_RUPEE_WORDS = set\('''([\s\S]*?)'''\.split\(\)\)/.exec(py)?.[1] ?? '').split(/\s+/).filter(Boolean).sort()
    expect(listed).toEqual(Object.keys(RUPEE_WORDS_OK).sort())
  })
  it('a line that says rupee-ok gives a reason, and the scanner reads text, not identifiers or comments', () => {
    expect(rupeeWordHits("const a = 'Enter the amount in rupees.' // rupee-ok: a rupee-quoted instrument", false)).toEqual([])
    expect(rupeeWordHits("const a = 'Enter the amount in rupees.'", false)).toHaveLength(1)
    expect(rupeeWordHits("const rupees = (paise: number): number => paise / 100 // the rupees\n/* rupees */\n// 100 rupees", false)).toEqual([])
    expect(rupeeWordHits('<p className="paise">Whole rupees.</p>', true)).toHaveLength(1)
    expect(rupeeWordHits('<span className="with-paise">{s}</span>', true)).toEqual([])
    expect(rupeeWordHits('const t = `Pay ${rupees(x)} in rupees now`', false)).toHaveLength(1)
    expect(rupeeWordHits('const t = `Pay ${rupees(x)} now`', false)).toEqual([])
  })
})
