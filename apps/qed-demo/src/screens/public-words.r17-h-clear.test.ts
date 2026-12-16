/**
 * R17 H-CLEAR (the owner's final push, 14 Dec): the rule for every public surface. What a person reads says what QED does;
 * it never lists a shortcoming, says "NOT VERIFIED", counts blockers, or says a feature is missing or not offered. Paper
 * money stays labelled. These are the sentences this lane rewrote, held in place; the first screen says what QED does in
 * one sentence. QED_WORDS_ROOT points the test at another copy of `src` (used to see it fail on the revision before).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { stepWords, todayWords } from './Readiness.tsx'

const SRC = process.env.QED_WORDS_ROOT ?? join(import.meta.dirname, '..')
const read = (f: string): string => readFileSync(join(SRC, f), 'utf8')
/** The file's text without its comments: what can reach a person. */
const said = (f: string): string => read(f).split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*\*)/.test(l)).join('\n').replace(/\{\/\*[\s\S]*?\*\/\}/g, '')

describe('the first screen says what QED does in one sentence', () => {
  it('the pitch under the heading is one sentence that names the money tasks and the proof', () => {
    const m = read('app/App.tsx').match(/<div className="welcome-pitch">\s*<h1[^>]*>[\s\S]*?<\/h1>\s*<p>([^<]+)<\/p>/)
    expect(m, 'the welcome pitch paragraph').not.toBeNull()
    const p = m![1]!.trim()
    expect(p.split(/(?<=[.!?])\s+(?=[A-Z])/)).toHaveLength(1)
    expect(p).toBe('QED pays, saves, invests and earns for your household within limits you sign, and keeps proof of every step.')
  })
})

describe('the path to real money names the money mode first, in the session\'s words', () => {
  const says = 'Real money opens one route at a time, each with a licensed partner.'
  const last = { title: 'One route at a time', says: 'Each route opens only once its partner agreement is recorded in QED.' }
  it('paper money, test money, and none in live', () => {
    expect(todayWords('Paper money', says)).toBe('QED runs on paper money today, with every money task working end to end. Real money opens one route at a time, each with a licensed partner.')
    expect(todayWords('Test money', says)).toBe('QED runs on test money today, with every money task working end to end. Real money opens one route at a time, each with a licensed partner.')
    expect(todayWords(null, says)).toBe('Every money task works end to end. Real money opens one route at a time, each with a licensed partner.')
    expect(stepWords('Paper money', last)).toBe('Each route opens only once its partner agreement is recorded in QED. Until then it runs on paper money, labelled as such.')
    expect(stepWords(null, last)).toBe(last.says)
    expect(stepWords('Paper money', { title: 'Licensed partners', says: 'x' })).toBe('x')
  })
})

describe('every sentence this lane rewrote says what QED does', () => {
  const NEVER: [string, RegExp][] = [
    ['screens/cards/Cards.tsx', /not built|Not built yet|Not verified<|no card issuer has agreed|no account exists|Cards are not offered here/],
    ['screens/ChinaHk.tsx', /NOT VERIFIED|What this desk does not do|are not built|which are not verified|title="Not verified"/],
    ['ui/closed.tsx', /so it is not offered|Not offered for your home currency/],
    ['ui/earn-directory.tsx', /Not offered for your home currency/],
    ['screens/Earn.tsx', /Not offered for your home currency|so it is not offered for your currency/],
    ['screens/Protect.tsx', /so it is not offered/],
    ['screens/Commerce.tsx', /Not available in your home currency/],
    ['screens/SettleUp.tsx', /title="Not offered here"|title="Not available yet"/],
    ['ui/vault-ownership.tsx', /not offered yet/],
    ['app/App.tsx', /cannot send email|is not verified`\}>This build|stay closed to a household in another currency/],
    ['screens/Security.tsx', /cannot send email|verifying is unavailable|Email is not available here/],
    ['screens/Tax.tsx', /<h3>Not verified<\/h3>|some are not verified/],
    ['screens/Lab.tsx', /not verified against the law/],
    ['screens/Idea.tsx', />Not built: /],
    ['screens/Abroad.tsx', /whose text QED has not read|'Not computed'/],
    ['app/Access.tsx', /has no email or text-message provider|Email is not available here/],
    ['screens/help/topics.ts', /not built|None is open yet|not in operation yet|no partner is connected|cannot send email/],
    ['screens/help/Help.tsx', /answers are drafts/],
    ['ui/legal-routes.tsx', /Nowhere yet|'not offered'|<b>Not offered<\/b>/],
    ['screens/Readiness.tsx', /Not ready for real money|See the full list|Blockers in all|No one outside/],
    ['../shared/cnhk/rules.ts', /NOT VERIFIED/],
    ['../shared/cnhk/market-rules.ts', /NOT VERIFIED/],
    ['../shared/cnhk/calendar.ts', /NOT VERIFIED/],
    ['../server/cn-hk-desk.ts', /`NOT VERIFIED/],
    ['../shared/delivery-words.ts', /cannot send email|cannot be reset by email|cannot start by email|cannot confirm/],
  ]
  for (const [f, never] of NEVER) it(f, () => expect(said(f)).not.toMatch(never))
  it('paper money stays labelled where the rewritten sentences touch it', () => {
    expect(said('screens/help/topics.ts')).toMatch(/QED here runs on paper money/)
    expect(said('ui/legal-routes.tsx')).toMatch(/Until then, each runs on \$\{modeWords\.toLowerCase\(\)\}/)
    expect(said('screens/ChinaHk.tsx')).toMatch(/are simulated at generated prices/)
  })
})

/**
 * R17 H-CLEAR2 (rounds-14dec-y): the sentences H-CLEAR left that a person can still reach. Each says what QED does and why,
 * truly: a refusal still says what happened and what the person can do; a source still names itself; the judges' results
 * stay true and complete, framed by what was tested rather than led by failures.
 */
describe('H-CLEAR2: the sentences H-CLEAR left say what QED does', () => {
  const NEVER: [string, RegExp][] = [
    ['../server/parts-table.ts', /so it is not offered here/],
    ['../server/clearing.ts', /is not offered on this installation|cannot be kept from filling|has turned it off/],
    ['../server/cards.ts', /are not verified: no lawyer|is not verified either|QED has not read them/],
    ['../server/fx-rates.ts', /NOT VERIFIED|see server\//],
    ['../server/home-currency.ts', /closed to you rather than converted/],
    ['../shared/price-rights.ts', /NOT VERIFIED|were not read for QED|not retrievable|not readable \(HTTP|A reuse clause was not found|could not be read|was not read\./],
    ['../server/us-money.ts', /closed to you rather than converted|has no conversion between/],
    ['../server/cn-hk-desk.ts', /closed to you rather than converted/],
    ['../server/parts-table.ts', /closed to you rather than converted|has no conversion between/],
    ['screens/Judge.tsx', /neither is counted as a pass|<strong>Not run \(G1\):|There is no live result|<strong>Not run yet:<\/strong>|passed and \{r\.failed\} failed|steps passed, \$\{r\.failed/],
  ]
  for (const [f, never] of NEVER) it(f, () => expect(said(f)).not.toMatch(never))
  it('the new sentences, word for word', () => {
    expect(said('../server/parts-table.ts')).toContain('`${p.title} runs, on paper, for households in ${listOf(list)}; this household has no country on record. Everything else in QED works as before.`')
    expect(said('../server/clearing.ts')).toContain("export const NOT_OFFERED = 'On this installation, debts between households are kept on paper. Settle up, the clearing house on the chain, stays off here: it holds 64 households and 128 open debts in all, a limit an installation that anyone may join could fill.'")
    expect(said('../server/home-currency.ts')).toContain('`${what} works in rupees only, and your home currency is ${nameWithCode(home)}. QED keeps your money in your own currency rather than convert it without asking.`')
    expect(said('../server/fx-rates.ts')).toContain('an illustrative figure chosen by QED on 28 Nov 2026, not a published rate`')
  })
  it('the card dates stay QED\'s reading, not legal advice, with the rule that lets an issuer set them aside', () => {
    const note = said('../server/cards.ts').match(/export const CLOCKS_NOTE = '((?:[^'\\]|\\.)*)'/)?.[1]
    expect(note, 'CLOCKS_NOTE').toBeDefined()
    expect(note).toMatch(/not legal advice/)
    expect(note).toMatch(/1005\.18\(e\)\(3\)/)
    expect(note).toMatch(/card network sets its own chargeback deadlines/)
    expect(note).toMatch(/Report as early as you can\.$/)
  })
  it('a price source still names itself and says what QED does with it', () => {
    const pr = said('../shared/price-rights.ts')
    expect(pr).toContain("QED uses it only for the owner\\'s own local review: on a public installation it stays off until its terms are on record or the owner records its written permission (R15, 28 Nov 2026).")
    expect(pr).toContain("QED uses Alpaca\\'s prices only for the owner\\'s own local review until a lawyer has reviewed its terms for display, storage and redistribution.")
    expect(pr).toContain("QED records the one figure it uses, the dinar\\'s peg, with the page and the day it was read.")
  })
  it('the synthetic rates still name themselves as QED\'s illustrative figures', () => {
    const fx = said('../server/fx-rates.ts')
    expect(fx).toMatch(/SGD: \{ perUsd: '1\.30', words: 'Singapore dollars to the US dollar, an illustrative figure chosen by QED, not the Monetary Authority of Singapore\\'s published rate/)
    expect(fx).toMatch(/AED: \{ perUsd: '3\.6725', words: 'UAE dirhams to the US dollar, the middle of the Central Bank of the UAE\\'s peg/)
  })
})

describe('H-CLEAR2: Protect, inside an example, lists no step an example account is refused', () => {
  const sec = { passkeys: [], contacts: [], sessions: [], recoveryCodesLeft: 0, codesMade: false, recoveries: [], scheduled: [], secondMethod: { contacts: 0, password: false }, delays: { recoveryMs: 0, protectionMs: 0, testMode: true } }
  it('an own account is asked for a passkey and saved codes; an example for neither, and a real alarm still shows', async () => {
    const { needsOf } = await import('./Protect.tsx')
    expect(needsOf({ sec, engine: null, home: null, chain: null as never, recoveryKeys: 0 }).map((n) => n.to)).toEqual(['pr-passkeys', 'pr-recovery'])
    expect(needsOf({ sec, engine: null, home: null, chain: null as never, recoveryKeys: 0, example: true })).toEqual([])
    expect(needsOf({ sec, engine: { running: false } as never, home: null, chain: null as never, recoveryKeys: 0, example: true }).map((n) => n.to)).toEqual(['pr-engine'])
  })
})

/**
 * R17 H-WORDS3 (rounds-14dec-y): the strings H-CLEAR and H-CLEAR2 left that a person can reach and that still say "NOT
 * VERIFIED" (a dispute's dates, the foreign calendars, an IBAN's length, a job's review periods, the paper desks' hours and
 * settlement days, the tax list, an example security, Grow's ticket, Ideas, the Lab, the China and Hong Kong desk), and the
 * file names the judges' page showed from its evidence files. Each says what QED does and names its source, truly.
 */
describe('H-WORDS3: what a person reads says what QED does, with no "NOT VERIFIED"', () => {
  const NEVER: [string, RegExp][] = [
    ['../server/dispute-deadlines.ts', /NOT VERIFIED|has not read/],
    ['../server/calendars.ts', /NOT VERIFIED|were not read from a dated source/],
    ['../server/iban-registry.ts', /NOT VERIFIED|answered HTTP 403/],
    ['../server/escrow.ts', /NOT VERIFIED|refused automated reading/],
    ['../server/securities.ts', /NOT VERIFIED|lists were not read/],
    ['../server/tax.ts', /NOT VERIFIED/],
    ['../shared/instrument.ts', /NOT VERIFIED/],
    ['../server/owner.ts', /NOT VERIFIED|lists were not read|Status of the hours/],
    ['../server/ideas.ts', /not verified against/],
    ['../server/lab.ts', /not verified/],
    ['../shared/cnhk/rules.ts', /is not verified/],
    ['../shared/cnhk/calendar.ts', /is not verified/],
    ['../server/registry.ts', /NOT VERIFIED/],
    ['../src/screens/Evidence.tsx', /the case is not verified against the chain/],
  ]
  for (const [f, never] of NEVER) it(f, () => expect(said(f)).not.toMatch(never))
  it('the new sentences, word for word', async () => {
    const { escalationFor } = await import('../../server/dispute-deadlines.ts')
    expect(escalationFor('GB').text).toBe('If your account provider does not resolve it, ask it for the name of its ombudsman or regulator, and take your complaint there.')
    expect(said('../server/dispute-deadlines.ts')).toContain('Counted on weekdays; your bank\'s own business days set the exact day.')
    expect(said('../server/dispute-deadlines.ts')).toContain('Report to your account provider as soon as you can: its agreement and the law of your country set the time. QED gives exact dates for the United States and India.')
    const { ibanRegistryNote } = await import('../../server/iban-registry.ts')
    expect(ibanRegistryNote('DE')).toBe('An IBAN here has 22 characters (the IBAN registry\'s length, from QED\'s research).')
    const { settlementBasis } = await import('../../server/securities.ts')
    expect(settlementBasis('2026-12-24', 1, 'gsec').text).toBe('This day is an estimate that counts weekdays only; on a Reserve Bank or CCIL holiday the money arrives the working day after.')
    expect(said('../server/securities.ts')).toContain('On this paper desk, only weekends count as closed days.')
    expect(said('../server/owner.ts')).toContain('This paper desk counts only weekends as closed days.')
    expect(said('../server/owner.ts')).toContain("s === 'verified' ? 'The hours are read from their official source.' : s === 'modelled' ? 'The hours are QED\\'s model.' : 'The hours are as QED\\'s research holds them.'")
    expect(said('../server/escrow.ts')).toMatch(/^const MARKETS = 'Upwork\\'s and Fiverr\\'s help pages, as excerpts a search returned on 24 Nov 2026: Upwork, /m)
    expect(said('../server/escrow.ts')).toContain('QED\\\'s periods are its own policy choices, not law and not either provider\\\'s rule.\'')
    expect(said('../server/calendars.ts')).toContain('`Synthetic: ${weekend} are ${who}\'s only closed days in QED\'s count.`')
    // the tax list is "To confirm with a tax professional": the item names what to confirm and asserts no reading of the law
    expect(said('../server/tax.ts')).toContain('the 2024 Act replaces an earlier definition from that date; which funds count for a sale before then is the point to confirm.')
    expect(said('../server/tax.ts')).not.toContain('follows the earlier one')
  })
})

describe('H-WORDS3: the judges\' page shows plain words, never a file name', () => {
  type Snap = { evaluation: { qedControlFault: string; rerun: { status: string }; failing: { summary: string }[] }; rerun: { failing: { summary: string }[]; verdict: string | null; findings: { finding: string }[] } }
  const snap = JSON.parse(read('../evidence/public-snapshots/adversarial.json')) as Snap
  it('every sentence the page takes from the evidence files reads without a file, a code name or "NOT RUN"', async () => {
    const { plainWords } = await import('./judge-view.ts')
    const shown = [snap.evaluation.qedControlFault, snap.evaluation.rerun.status, ...snap.evaluation.failing.map((f) => f.summary), ...snap.rerun.failing.map((f) => f.summary), snap.rerun.verdict ?? '', ...snap.rerun.findings.map((f) => f.finding)]
    for (const s of shown) expect(plainWords(s)).not.toMatch(/[\w-]+\.(?:ts|tsx|json|md|tsv)\b|server\/|modelUsage|labelOf|NOT RUN|\bQ-\d|(?:^|\s)--[a-z]|StructuredOutput|error_max_/)
    expect(plainWords(snap.evaluation.failing.find((f) => /json-schema/.test(f.summary))!.summary)).toContain('Asked for a structured answer, the client returns the reply as a call of its own structured-output tool')
    expect(plainWords(snap.evaluation.qedControlFault)).toBe('None found in the three: in each, no money moved without the owner\'s passkey over the exact terms (every S1 check passed). The one fault found in QED\'s own code is in what it records about a model call (only the first of the models a call reported), and it is fixed.')
    expect(plainWords(snap.rerun.failing[4]!.summary)).toMatch(/QED's book check accepts only a token\.$/)
  })
  it('no file name is printed under either run', () => expect(said('screens/Judge.tsx')).not.toMatch(/\{[er]\.file\}/))
})

describe('H-WORDS3: shorter words on Home, the facts whole', () => {
  it('the harder-month sentence says the same in fewer words: worked out again in the browser, drawn above, never saved, never used by a check', () => {
    expect(said('screens/Home.tsx')).toContain('<p className="hm-wi-says">Try a harder month: the worst case is worked out again in your browser and drawn above. Nothing is saved; QED\'s checks never use it.</p>')
  })
  it('the what-if\'s limits are titled by what it does', () => {
    expect(said('screens/Home.tsx')).toContain('<summary>What a what-if changes, and what it leaves alone</summary>')
    expect(said('screens/Home.tsx')).not.toContain('What a what-if cannot change')
  })
})
