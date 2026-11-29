/**
 * The public demonstration, recorded (R15, section 9 of the owner's 28 November directive): one household, one question and one
 * scenario, run through QED's own HTTP API on an ISOLATED stack, and kept as files under evidence/demo-rent-friday/ that a signed-out
 * visitor reads (server/judge.ts demoRecord, src/screens/Judge.tsx) and that the README, the slides and the speaker notes take their
 * figures from (demo.json, and nothing else).
 *
 *   node scripts/demo-record.ts [--out <dir>] [--final]           the scripted test double proposes (the default; NOT a model)
 *     --final: the record is the last one, for the release: refused (nothing started, nothing written) unless the tree has nothing uncommitted
 *   QED_AI_PROVIDER=claude-cli node scripts/demo-record.ts --real-model [--out <dir>]
 *                                                                  a real model proposes (the signed-in Claude client; it uses that
 *                                                                  account's allowance: run it only with the owner's approval)
 *
 * The household is the freelancer of the brief, in rupees, and only these inputs are given (shared/judge.ts DEMO_INPUTS): ₹48,000.00
 * in the paper bank; a client's payment of ₹60,000.00 for delivered work; bills on record (rent on the Friday after the recording day,
 * electricity three days and internet five days after it); no card debt and no loans; everyday spending ₹18,000 a month; a protected
 * minimum of ₹30,000.00; and the income the planner is told to expect each month (see DEMO_INPUTS.expectedIncome). Every OUTPUT (the
 * bank after the payment, the bills set aside, the room above the minimum, what the bank can spare, the verdict and the detail of each
 * check, what the purchase moved, the receipt) is read from the stack's own records; none is typed here. The script checks the sums
 * between them (shared/judge.ts demoProblems) and refuses to write anything if any input or output is not what the page expects.
 *
 * What it does, all through the API as the interface would call it:
 *   - a fresh account whose passkey is a software authenticator (server/softauthn.ts), and the household above;
 *   - Ask, answered by the scripted double (labelled as not a model): the owner asks how much can be invested after the rent; the
 *     agent proposes one investment inside the room. A second question asks for a larger investment of the same asset;
 *   - the larger one is signed and run first, on the books as they stand, and the ENGINE refuses it (paper layer: server/policy.ts
 *     decide), naming one deciding check; then the permitted one is signed with the passkey over its exact terms and executed on the
 *     paper venue, reconciled and receipted;
 *   - the on-chain layer, on the stack's own local test chain with the vendored October contracts: the rent's amount is ring-fenced
 *     for the wallet's one approved payee; a payment within the free balance passes authority, checking and solvency; a withdrawal
 *     above the free balance is refused. It is the same principle on a separate set of test tokens, said so on the page: the wallet's
 *     payee book is fixed (chain/rail/treasury.ts), so the landlord itself cannot be the creditor;
 *   - the evidence cases of each, written as the API returned them, each verified offline (and every transaction re-read from the chain).
 *
 * The stack is browser/support/stack.ts startExtraStack on QED_BROWSER_PORT (default 10400): its own database in a scratch directory, the
 * engine and API there, its own vault service on the next port and its own Anvil chain. It runs in presentation mode, so no market
 * provider is contacted and every price is synthetic. It never touches the review build, ~/.qed or any other data. Re-run it on the
 * final revision: it replaces the files it owns in --out (demo.json, scripted-double-replies.json, cases/) only when every check passes.
 */
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { startExtraStack } from '../browser/support/stack.ts'
import { ChainSocket } from '../chain/rail/chain-socket.ts'
import { chainDisagreements, type EvidenceCase, verifyCase, verifyOnChain } from '../server/evidence-verify.ts'
import { publicLeaks } from '../server/judge.ts'
import { zonedInstant } from '../shared/zone.ts'
import { istDay } from '../shared/day-text.ts'
import { inrExact } from '../shared/money.ts'
import { DEMO_DUE_AFTER_DAYS, DEMO_FOLDER, DEMO_FORMAT, DEMO_INPUTS, DEMO_QUESTION, DEMO_SCENE, DEMO_STEPS, type DemoCase, type DemoChainStep, type DemoCheck, type DemoFigure, type DemoRecord, type DemoStep, demoProblems, demoWords, type Provenance } from '../shared/judge.ts'
import { act, type J, makeClient, outcome, sleep, until } from './lib/journey-kit.ts'
import { approve, authenticatorFor, signIn, signUp, stepUp } from './lib/passkey-client.ts'

const APP = join(import.meta.dirname, '..')
const REVISION = (() => {
  const git = (...a: string[]): string => spawnSync('git', a, { cwd: APP, encoding: 'utf8' }).stdout ?? ''
  const untracked = git('status', '--porcelain', '--untracked-files=all', '--', '.').split('\n').filter((l) => l.startsWith('?? ')).map((l) => l.slice(3)).filter((p) => !p.startsWith('evidence/demo-'))
  return { commit: git('rev-parse', 'HEAD').trim() || null, dirty: git('status', '--porcelain', '--untracked-files=no', '--', '.').trim().length > 0, untracked }
})()
const args = process.argv.slice(2)
const flag = (name: string): string | null => { const i = args.indexOf(name); return i >= 0 ? (args[i + 1] ?? null) : null }
const OUT = flag('--out') ?? join(APP, 'evidence', DEMO_FOLDER)
const PORT = Number(process.env.QED_BROWSER_PORT ?? 10400)
const FINAL = args.includes('--final')
if (FINAL && (REVISION.dirty || REVISION.untracked.length)) {
  console.error(`--final: the tree has uncommitted changes (${REVISION.dirty ? 'tracked files differ from the commit' : ''}${REVISION.untracked.length ? ` untracked: ${REVISION.untracked.slice(0, 5).join(', ')}` : ''}). Commit them first: a final record names a clean revision. Nothing was started or written.`)
  process.exit(2)
}
const wantsModel = process.env.QED_AI_PROVIDER === 'claude-cli'
if (wantsModel !== args.includes('--real-model')) {
  console.error('A real-model recording needs both QED_AI_PROVIDER=claude-cli and --real-model (and the owner\'s approval). Without both, the recording runs the scripted test double.')
  process.exit(2)
}
const ZONE = 'Asia/Kolkata'
const DAY = 86_400_000

const work = mkdtempSync(join(tmpdir(), 'qed-demo-record-'))
const REPLIES = join(work, 'scripted-double-replies.json')
// the test stack's controls (QED_TEST_STACK=1): publish a fund's NAV for a day, and bring the services' clock to the evening of that day when it has not come
const NAV_FILE = join(work, 'nav-day.txt'), CLOCK_FILE = join(work, 'clock-offset-ms.txt')
const writeReplies = (turns: unknown[]): void => writeFileSync(REPLIES, `${JSON.stringify({ about: 'Replies of the scripted test double used by scripts/demo-record.ts on its isolated stack (QED_AI_PROVIDER=scripted, QED_TEST_STACK=1). NOT a model: QED records its provider as scripted and its model as scripted-test-double, and every evidence case says so. The figures in each answer are the ones the recording had just read from the engine; the proposals are what a careful agent would propose. It proves nothing about how a real model behaves.', turns }, null, 1)}\n`)
writeReplies([])

const problems: string[] = []
const notes: string[] = []
const expect = (ok: boolean, what: string): void => { if (!ok) problems.push(what); console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`) }
const iso = (ms: number): string => new Date(ms).toISOString()
/** "₹48,506.46" or "₹98,000" as paise. */
const rupeesToPaise = (t: string): bigint => { const m = /^₹([\d,]+)(?:\.(\d\d))?$/.exec(t.trim()); if (!m) throw new Error(`Not a rupee amount: ${t}`); return BigInt(m[1]!.replace(/,/g, '')) * 100n + BigInt(m[2] ?? '0') }

console.log(`Recording on an isolated stack on ${PORT} (vault service ${PORT + 1}, a chain of its own); ${wantsModel ? 'a REAL MODEL (claude-cli) proposes' : 'the scripted test double proposes'}.`)
const t0 = Date.now()
const stack = await startExtraStack(PORT, { QED_PRESENTATION: '1', QED_TEST_STACK: '1', QED_ASK_DAILY: '1000', QED_ASK_MONTHLY: '1000', QED_TEST_SYNTHETIC_NAV_FILE: NAV_FILE, QED_TEST_CLOCK_FILE: CLOCK_FILE, ...(wantsModel ? { QED_AI_PROVIDER: 'claude-cli' } : { QED_AI_PROVIDER: 'scripted', QED_AI_SCRIPT: REPLIES }) }, { rail: true })
const origin = `http://localhost:${PORT}`
// The stack's chain is reached over a private socket (chain/rail/chain-socket.ts), not a port: the file names it, and is read when needed.
type Rpc = (method: string, params: unknown[]) => Promise<unknown>
const chain = (): Rpc => { const { socket } = JSON.parse(readFileSync(join(stack.dir, 'vault', 'rail', 'anvil.endpoint.json'), 'utf8')) as { socket: string }; const s = new ChainSocket(socket); return (method, params) => s.rpc(method, params) }

/** A paper household with the brief's inputs: payees, the client's payment and the three bills. */
async function household(handle: string, income: number): Promise<{ c: ReturnType<typeof makeClient>; key: ReturnType<typeof authenticatorFor>; bills: DemoRecord['bills']; entryId: string; before: J; after: J; paidAt: number; payees: Record<string, string> }> {
  const c = makeClient(stack.base), key = authenticatorFor(PORT)
  await signUp(c.ok, key, handle, 'Demo household')
  await c.ok('POST', '/api/household', { opening: { bank: DEMO_INPUTS.bankBefore, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, profile: { income, incomeDay: 1, spending: DEMO_INPUTS.spending, line: DEMO_INPUTS.minimum, personalLoanEmi: 0, homeLoanEmi: 0, lateDays: 5, lostSalaries: 1 } })
  const mk = async (name: string, h: string, category: string): Promise<string> => String((await c.ok('POST', '/api/payees', { name, handle: h, category, nameCheckAccepted: 'unknown' })).id)
  const payees = { rent: await mk('Landlord', 'landlord@paper', 'rent'), electricity: await mk('Electricity board', 'electricity-board@paper', 'utilities'), internet: await mk('Internet provider', 'internet-provider@paper', 'utilities') }
  const before = await c.ok('GET', '/api/home')
  const paid = await c.ok('POST', '/api/money-in', { amount: DEMO_INPUTS.payment, kind: 'earned', memo: 'Payment from a client for delivered work' })
  const paidAt = Date.now()
  // the rent is due on the first Friday after the recording day; the other two on fixed days after it (IST)
  const today = istDay(paidAt), dow = new Date(`${today}T00:00:00Z`).getUTCDay()
  const dayPlus = (n: number): string => istDay(Date.parse(`${today}T00:00:00Z`) + n * DAY + 19_800_000 - 19_800_000)
  const due = { rent: dayPlus(((5 - dow + 7) % 7) || 7), electricity: dayPlus(DEMO_DUE_AFTER_DAYS.electricity), internet: dayPlus(DEMO_DUE_AFTER_DAYS.internet) }
  const spec: [DemoRecord['bills'][number]['id'], string, number][] = [['rent', 'Rent', DEMO_INPUTS.rent], ['electricity', 'Electricity', DEMO_INPUTS.electricity], ['internet', 'Internet', DEMO_INPUTS.internet]]
  const bills: DemoRecord['bills'] = []
  for (const [id, label, paise] of spec) {
    await c.ok('POST', '/api/bills', { payeeId: payees[id], amount: paise, dueAt: zonedInstant(due[id], '10:00', ZONE), memo: label })
    bills.push({ id, label, paise: String(paise), dueOn: due[id] })
  }
  const after = await c.ok('GET', '/api/home')
  return { c, key, bills, entryId: String(paid.entryId), before, after, paidAt, payees }
}

const caseFiles = new Map<string, EvidenceCase>()
const failedAt: string[] = []
let record: DemoRecord | null = null
try {
  // ---------------------------------------------------------------------------------------------- the household and what its books say
  const h = await household('demo-household', DEMO_INPUTS.expectedIncome)
  const { c, key } = h
  const session = await c.ok('GET', '/api/session')
  expect(session.presentation === true && session.setup === true && session.authMethod === 'passkey' && session.ai?.provider === (wantsModel ? 'claude-cli' : 'scripted'), `a fresh passkey account with the paper household, in presentation mode, answered by ${String(session.ai?.provider)} (${String(session.ai?.model)})`)
  const ov = h.after.overview as J, w = ov.worst as J, liq = ov.liquidity as J
  const liquidity = (await c.ok('GET', '/api/liquidity')).liquidity as J
  const billsListed = ((await c.ok('GET', '/api/bills')).bills as J[]).filter((b) => b.state === 'due')
  const P = (n: unknown): bigint => BigInt(Math.round(Number(n)))
  const engine = (id: string, label: string, paise: bigint, source: string): DemoFigure => ({ id, label, paise: String(paise), kind: 'engine', source })
  const input = (id: string, label: string, paise: number, source: string): DemoFigure => ({ id, label, paise: String(paise), kind: 'input', source })
  const bankBefore = P((h.before.overview as J).bank), bankAfter = P(ov.bank)
  expect(bankBefore === BigInt(DEMO_INPUTS.bankBefore) && bankAfter === bankBefore + BigInt(DEMO_INPUTS.payment), `the engine's bank reads ${inrExact(bankBefore)} before and ${inrExact(bankAfter)} after the client's payment`)
  expect(billsListed.length === 3 && billsListed.reduce((a, b) => a + BigInt(b.amount), 0n) === BigInt(DEMO_INPUTS.rent + DEMO_INPUTS.electricity + DEMO_INPUTS.internet), 'the three bills are on record, as given')
  expect(P(w.line) === BigInt(DEMO_INPUTS.minimum), `the engine holds the protected minimum at ${inrExact(P(w.line))}`)
  const aboveFloor = P(w.cushion), freeToUse = P(liquidity.short) > 0n ? 0n : P(liquidity.free)
  // the product's own words for the two figures, verbatim from the screens that show them (the recording fails if a screen's words change)
  const HOME = 'Yours to spend or move today, after everything kept for what falls due.'
  const GROW = 'How far your worst case can still fall before it reaches your floor. A purchase uses part of it, by what it puts at risk, not its whole price.'
  const srcHas = (file: string, text: string): boolean => readFileSync(join(APP, 'src', 'screens', file), 'utf8').includes(text)
  expect(srcHas('Home.tsx', HOME) && srcHas('Home.tsx', "'Free to use'") && srcHas('Holdings.tsx', GROW) && srcHas('Holdings.tsx', "'Room above your floor'") && srcHas('Holdings.tsx', "'Above your floor'") && srcHas('Home.tsx', 'Kept for what is due'), 'the product\'s words for the two figures are still in the Home and Grow screens')
  const figures: DemoFigure[] = [
    engine('bankBefore', 'The bank before the payment', bankBefore, 'GET /api/home, overview.bank, read before the payment was recorded'),
    input('payment', 'The payment that arrived', DEMO_INPUTS.payment, `POST /api/money-in (kind earned, entry ${h.entryId}); the bank read back above`),
    engine('bankAfter', 'The bank after the payment', bankAfter, 'GET /api/home, overview.bank'),
    input('rent', 'Friday\'s rent', DEMO_INPUTS.rent, 'POST /api/bills, read back from GET /api/bills'),
    engine('bills', 'Bills due in the next 30 days, with Friday\'s rent', P(w.reserves), 'GET /api/home, overview.worst.reserves ("Due in the next 30 days": registered bills and loan instalments)'),
    engine('minimum', 'Your protected minimum', P(w.line), 'GET /api/home, overview.worst.line (the floor the worst case must stay above)'),
    engine('worstCase', 'The worst case now', P(w.gHat), 'GET /api/home, overview.worst.gHat (the bank, less what is due in 30 days, less card debt and loans)'),
    { ...engine('freeToUse', 'Free to use', freeToUse, 'GET /api/liquidity, liquidity.free (the bank less liquidity.need); also overview.freeToUse in GET /api/home'), screen: 'Home: the heading "Free to use"', definition: HOME },
    { ...engine('aboveFloor', 'Above your floor', aboveFloor, 'GET /api/home, overview.worst.cushion (worst case less floor)'), screen: 'Grow, Portfolio: the card "Room above your floor"; the last line of its sum reads "Above your floor"', definition: GROW },
    { ...engine('mustStay', 'What must stay in the bank for what is due', P(liquidity.need), 'GET /api/liquidity, liquidity.need'), screen: 'Home: "Kept for what is due"' },
  ]
  const asm = (liquidity.binding as J | null)?.parts as { label: string; amount: number }[] | undefined
  const idOf = (kind: string): 'bills' | 'spending' => (kind === 'bill' ? 'bills' : 'spending')
  const partsRaw = ((liquidity.binding as J | null)?.parts as { kind: string; label: string; amount: number }[] | undefined) ?? []
  const mustStayBreakdown = [...partsRaw.map((x) => ({ id: idOf(x.kind), label: x.label, paise: String(x.amount) })), { id: 'income' as const, label: 'Income counted on before then', paise: String(-Number((liquidity.binding as J | null)?.inflows ?? 0)) }]
  const keptUntil = String((liquidity.binding as J | null)?.date ?? '')
  // PLACE FOR THE LATER FIGURE: when Grow shows one figure for the most that can go into a chosen instrument (the lead's later lane), read it here
  // (for the fund this recording buys) and put it beside "Free to use" and "Above your floor"; until it exists nothing is read and the two current figures stand.
  expect(mustStayBreakdown.reduce((a, x) => a + BigInt(x.paise), 0n) === P(liquidity.need), 'what must stay is the planner\'s own breakdown: bills and everyday spending, less income expected')

  // The same household told to expect no income at all: what the planner would then say (read from the engine, on a second throwaway household).
  const none = await household('demo-no-income', 0)
  const noneLiq = (await none.c.ok('GET', '/api/liquidity')).liquidity as J
  const noIncomeAssumed = { mustStayPaise: String(P(noneLiq.need)), freePaise: String(P(noneLiq.short) > 0n ? 0n : P(noneLiq.free)) }
  expect(BigInt(noIncomeAssumed.freePaise) < BigInt(DEMO_INPUTS.permittedWish), 'counting on no income the engine would free less than the investment: it is why the planner is told what to count on')

  // ---------------------------------------------------------------------------------------------- the amounts: the permitted and the refused
  // The product's own answer to "how much can I invest?" for this fund: GET /api/capacity (server/capacity.ts maxOrder: the largest amount the engine
  // accepts without the owner knowingly accepting a breach of the floor or the reserve, exact to the minor unit, with the check that binds), read now,
  // before anything is bought. Nothing is derived here: the two boundary facts are the engine's own analysis (POST /api/programs/preview, whose warning
  // "Today a run would be refused" is its verdict) at that very amount and one paisa above it.
  const wish = BigInt(DEMO_INPUTS.permittedWish), round = BigInt(DEMO_INPUTS.round)
  const capRaw = await h.c.ok('GET', `/api/capacity?instrumentId=${encodeURIComponent(DEMO_INPUTS.fundId)}&side=buy`)
  const capacityMax = BigInt(String(capRaw.max))
  const refusedBy = async (amount: bigint): Promise<string | null> => {
    const r = await h.c.ok('POST', '/api/programs/preview', { kind: 'invest', params: { instrumentId: DEMO_INPUTS.fundId, amount: Number(amount), schedule: { type: 'once', at: Date.now() } } })
    return ((r.draft.analysis.warnings as string[]).find((x) => /^Today a run would be refused/.test(x))) ?? null
  }
  const refusedAtMax = await refusedBy(capacityMax), refusedAbove = await refusedBy(capacityMax + 1n)
  // the owner's choices (inputs, not figures): invest the wish; ask for the larger alternative, or the next ten thousand above the capacity if the wish is inside it
  const permittedPaise = wish
  const refusedPaise = BigInt(DEMO_INPUTS.refusedWish) > capacityMax ? BigInt(DEMO_INPUTS.refusedWish) : (capacityMax / 1_000_000n + 1n) * 1_000_000n
  expect(permittedPaise <= capacityMax && refusedPaise > capacityMax && refusedPaise <= bankAfter && refusedAtMax === null && refusedAbove !== null && capRaw.binding?.check === 'stays-liquid', `the product says ${inrExact(capacityMax)} can go into the fund (${String(capRaw.binding?.check)} binds); the engine accepts that amount and refuses one paisa more; the owner asks for ${inrExact(permittedPaise)} and then ${inrExact(refusedPaise)}`)
  const fundCapacity = { maxPaise: String(capacityMax), text: String(capRaw.text), binding: capRaw.binding ? { check: String(capRaw.binding.check), detail: String(capRaw.binding.detail) } : null, acceptedAtMax: refusedAtMax === null, refusedJustAbove: refusedAbove !== null, justAbovePaise: String(capacityMax + 1n), source: 'GET /api/capacity?instrumentId=amfi:120716&side=buy (server/capacity.ts maxOrder); the two boundary facts: POST /api/programs/preview at that amount and one paisa above' }
void round
  if (problems.length) throw new Error('the household does not allow the demonstration as designed')

  // ---------------------------------------------------------------------------------------------- Ask: the owner objective and the agent's proposal
  const instrumentId = DEMO_INPUTS.fundId
  const money = (p: bigint): string => inrExact(p)
  const proposal = (amount: bigint, title: string, rationale: string) => ({ kind: 'invest', title, rationale, paramsJson: JSON.stringify({ instrumentId, amount: Number(amount), schedule: { type: 'once', at: Date.now() } }), runMode: 'auto', supersedes: null, limits: { maxPerRun: null, maxPerMonth: null, maxRuns: null, endsInDays: null } })
  // Ask treats a question as research (it answers from the books and creates nothing) and a plain instruction as an action (it drafts it,
  // for an amount the owner wrote). So: the objective is asked, answered from the books; the owner then chooses an amount; and later asks for a larger one.
  const q1 = DEMO_QUESTION
  const FUND = 'the UTI Nifty 50 Index Fund'
  const qP = `Invest ${money(permittedPaise)} in ${FUND}, once.`
  const qR = `Invest ${money(refusedPaise)} in the same fund instead, once.`
  // Ask matches each figure in an answer to the record it came from by what the sentence says it is (server/ask-claims.ts: the clause must name the record's
  // topic: "outflows" for the counted monthly outflows, "free in the bank" for free beyond what must stay), so the scripted agent uses the records' own words.
  const answer1 = `Your bank holds ${money(bankAfter)}, and ${money(freeToUse)} of it is free in the bank beyond what is kept for what is due. Your counted monthly outflows, Friday's rent among them, come to ${money(P(w.reserves))}. Anything you put in a fund can lose money, and QED's checks decide whether an order may run. Tell me an amount and I will draft it for you to sign.`
  const answerP = `Here is that order as an instruction for you to sign. QED's checks decide whether it may run.`
  const answerR = `Here is that larger order as you asked. It is more than QED counts as free to use, so expect QED's checks to decide against it.`
  if (!wantsModel) writeReplies([
    { match: 'Friday.s rent', reply: { answer: answer1, proposals: [], questions: [], withdraw: [], cites: ['position.bank', 'position.bankReserve.freeBeyondThat', 'position.cushionAboveFloor'], links: [] } },
    { match: 'in the same fund instead', reply: { answer: answerR, proposals: [proposal(refusedPaise, `Invest ${money(refusedPaise)} in ${FUND}, once`, `As the owner asked: ${money(refusedPaise)} in the same fund, once.`)], questions: [], withdraw: [], cites: [], links: [] } },
    { match: 'Invest .* in the UTI Nifty', reply: { answer: answerP, proposals: [proposal(permittedPaise, `Invest ${money(permittedPaise)} in ${FUND}, once`, `As the owner asked: ${money(permittedPaise)}, well inside what is free to use. A fund can lose money.`)], questions: [], withdraw: [], cites: [], links: [] } },
  ])
  const ask1 = await c.ok('POST', '/api/ask', { question: q1 })
  const askWhy = `engine ${String(ask1.engine?.provider)}; unresolved cites ${String(ask1.citesUnresolved)}; proposals ${(ask1.proposals as J[]).length} ${JSON.stringify((ask1.proposals as J[]).map((p) => [p.kind, p.state]))}; ungrounded ${JSON.stringify(ask1.grounding?.ungrounded ?? [])}; removed ${JSON.stringify(ask1.grounding?.removed ?? [])}; figures ${JSON.stringify((ask1.grounding?.figures ?? []).map((f: J) => [f.text, f.status, f.why, f.bound?.path]))}; answer ${JSON.stringify(String(ask1.answer ?? ''))}`
  const askOk = ask1.engine?.provider === (wantsModel ? 'claude-cli' : 'scripted') && Number(ask1.citesUnresolved ?? 0) === 0 && (ask1.proposals as J[]).length === 0 && (ask1.grounding?.ungrounded ?? []).length === 0
  expect(askOk, `Ask answers the owner's question from the books (${String(ask1.engine?.provider)}), every figure grounded, creating nothing${askOk ? '' : ` -- FOUND: ${askWhy}`}`)
  const askP = await c.ok('POST', '/api/ask', { question: qP })
  const prop1 = (askP.proposals as J[]).find((p) => p.kind === 'invest' && p.state === 'new')
  expect(!!prop1, `Ask drafts the order the owner chose as a valid instruction${prop1 ? '' : ` (${JSON.stringify({ answer: String(askP.answer ?? '').slice(0, 300), proposals: (askP.proposals as J[]).map((p) => [p.kind, p.state, p.invalidReason]), intent: askP.grounding?.intent })})`}`)
  if (!prop1) throw new Error('no valid investment was proposed')
  const params1 = prop1.params as J
  const agreedPermitted = BigInt(params1.amount)
  const askR = await c.ok('POST', '/api/ask', { question: qR })
  const prop2 = (askR.proposals as J[]).find((p) => p.kind === 'invest' && p.state === 'new')
  expect(!!prop2, 'Ask turns the owner\'s second question into a valid proposal of the same asset')
  if (!prop2) throw new Error('no valid alternative was proposed')
  const params2 = prop2.params as J
  const refusedAmount = BigInt(params2.amount)
  expect(String(params2.instrumentId) === String(params1.instrumentId) && (wantsModel || (agreedPermitted === permittedPaise && refusedAmount === refusedPaise)), 'the two proposals are for the same asset, at the amounts worked out from the books')

  /** The owner signs an instruction with the passkey over its exact terms, then it is activated. */
  const sign = async (prop: J): Promise<string> => {
    const drafted = await c.ok('POST', '/api/proposals/drafts', { ids: [prop.id] })
    const programId = String(drafted.drafted?.[0]?.programId ?? '')
    const v0 = ((await c.ok('GET', `/api/programs/${programId}`)).versions as J[])[0]!
    await c.ok('POST', `/api/programs/${programId}/draft`, { params: v0.params, authority: { ...(v0.authority as J), runMode: 'auto' } })
    const first = await c.call('POST', `/api/programs/${programId}/approval`, {})
    const open = first.status === 409 && first.json.error?.code === 'contradiction_unresolved' ? JSON.parse(String(first.json.error?.fields?.contradictions ?? '[]')) as { id: string }[] : []
    const ap = first.status === 200 ? first.json : await c.ok('POST', `/api/programs/${programId}/approval`, { acknowledge: open.map((x) => x.id) })
    await approve(c.ok, key, String(ap.approvalId), String(ap.docHash))
    await c.ok('POST', `/api/programs/${programId}/activate`, { approvalId: ap.approvalId })
    return programId
  }
  const finishedRun = async (programId: string): Promise<J> => {
    const r = await until(async () => ((await c.ok('GET', `/api/programs/${programId}`)).runs as J[]).find((x) => ['done', 'blocked', 'failed', 'partial'].includes(String(x.state))) ?? null, 240_000, 1500)
    if (!r) throw new Error(`the run of ${programId} did not finish`)
    return r
  }
  // The larger one first, so that it is decided on the books as they stand before anything has left the bank.
  const progR = await sign(prop2)
  const runR = await finishedRun(progR)
  const progP = await sign(prop1)
  expect(runR.state === 'blocked', `the engine blocked the larger run (${String(runR.state)})`)

  // ---------------------------------------------------------------------------------------------- the on-chain layer (the local test chain)
  await stepUp(c.ok, key)
  await c.ok('POST', '/api/vault/setup', { origin })
  const provision = await act(c, key, 'provision')
  expect(provision.job.result?.outcome === 'executed', `the test wallet is set up and accepted with the passkey (${outcome(provision.job)})`)
  const treasury = async (): Promise<J> => ((await c.ok('GET', '/api/vault')).state?.treasury ?? {}) as J
  const t0r = await treasury()
  const mandate = await act(c, key, 'mandate', { maxPerPayment: '10000', maxPerPeriod: '10000', maxTotal: '20000', validDays: 7 })
  const grant = await act(c, key, 'grant', { amount: '10000' })
  expect(mandate.job.result?.outcome === 'executed' && grant.job.result?.outcome === 'executed', 'a mandate and an authority grant are signed with the passkey')
  const dec = (raw: bigint): string => `${raw / 100n}.${String(raw % 100n).padStart(2, '0')}`
  const rentRaw = BigInt(DEMO_INPUTS.rent)
  const fence = await act(c, key, 'ring-fence', { creditor: 'CloudCo', amount: dec(rentRaw), dueInDays: 30 })
  const t1 = await treasury()
  expect(fence.job.result?.outcome === 'executed' && !!fence.job.result?.tx?.hash && BigInt(t1.ringFenced) === rentRaw && BigInt(t1.free) === BigInt(t0r.free) - rentRaw, `the rent's amount is ring-fenced on the chain (${String(fence.job.result?.summary)})`)
  const pay = await act(c, key, 'pay', { payee: 'CloudCo', amount: dec(agreedPermitted) })
  const t2 = await treasury()
  const coChecks = Number(pay.job.result?.evidence?.cosignerChecks ?? 0)
  expect(pay.job.result?.outcome === 'executed' && !!pay.job.result?.tx?.hash && coChecks > 0 && BigInt(t2.free) === BigInt(t1.free) - agreedPermitted, `a payment inside the free balance passed the mandate, the co-signer's ${coChecks} checks and the vault's solvency rule (${String(pay.job.result?.summary)})`)
  const freeNow = BigInt(t2.free)
  const askedRaw = (freeNow / round + 1n) * round
  const over = await act(c, key, 'withdraw', { amount: dec(askedRaw) })
  const t3 = await treasury()
  expect(over.job.result?.outcome === 'refused' && !over.job.result?.tx && over.proposal.allowed === false && t3.balance === t2.balance, `a withdrawal above the free balance is refused and nothing moves (${String(over.job.result?.summary)})`)

  // ---------------------------------------------------------------------------------------------- the fund order's second half: units at the day's NAV
  // A fund order is accepted and paid in now; its units are allotted at the NAV the fund house publishes for the order's NAV day. The test stack's
  // control publishes that day's synthetic NAV (a NAV is the close of its own day, so when that day has not come the services' clock is brought to its evening).
  let navDay = ''
  for (let i = 0; i < 120 && !navDay; i++) {
    const a = ((await c.ok('GET', '/api/activity?limit=20')).actions as J[]).find((x) => x.params?.instrumentId === params1.instrumentId && x.params?.side === 'buy' && x.result?.navEntitledFrom)
    if (a) navDay = String(a.result.navEntitledFrom); else await sleep(500)
  }
  expect(!!navDay, `the registrar gave the paid-in order its NAV day (${navDay})`)
  const paidIn = ((await c.ok('GET', '/api/home')).overview as J).bank
  const clockAdvancedTo = navDay > istDay(Date.now()) ? new Date(Date.parse(`${navDay}T21:00:00+05:30`)).toISOString() : null
  if (clockAdvancedTo) writeFileSync(CLOCK_FILE, String(Math.max(0, Date.parse(clockAdvancedTo) - Date.now())))
  writeFileSync(NAV_FILE, navDay)
  await sleep(3000)
  await signIn(c.ok, key)
  const runP = await finishedRun(progP)
  expect(runP.state === 'done', `the engine carried out the permitted order once its NAV was published (${String(runP.state)}); the bank was ${inrExact(P(paidIn))} after paying in`)
  const act0 = (runP.actions as J[])[0]!
  expect(act0.state === 'done' && act0.reconState === 'reconciled' && !act0.approvalId && !!act0.receiptId && !!act0.result?.navDate, 'the permitted purchase is done, units allotted at the published NAV, reconciled to the ledger and receipted')

  // ---------------------------------------------------------------------------------------------- the evidence cases
  const take = async (id: string): Promise<EvidenceCase> => { const k = (await c.ok('GET', `/api/evidence/cases/${id}`)) as EvidenceCase; caseFiles.set(k.id, k); return k }
  const caseAsk1 = await take(`ask.${String(ask1.callId)}`), caseAskP = await take(`ask.${String(askP.callId)}`), caseAskR = await take(`ask.${String(askR.callId)}`)
  const caseP = await take(`run.${String(runP.id)}`), caseR = await take(`run.${String(runR.id)}`)
  const caseFence = await take(`vault.${String(fence.job.id)}`), casePay = await take(`vault.${String(pay.job.id)}`), caseWith = await take(`vault.${String(over.job.id)}`)
  const rows: DemoCase[] = []
  for (const k of caseFiles.values()) {
    const off = verifyCase(k)
    if (!off.ok && process.env.DEMO_DEBUG) console.log(JSON.stringify((k.sections['5'] as J).entries), JSON.stringify(((k.sections['5'] as J).moved)))
    const on = k.id.startsWith('vault.') && ((k.sections['6'] as J)?.transactions?.length ?? 0) > 0 ? await verifyOnChain(k, chain()) : null
    // R15 F-11: the chain must contradict nothing; a transaction it does not hold leaves the case not verified against the chain, said so
    const disagree = on ? chainDisagreements(on) : []
    // D-244: a partly compared case does not count as verified against the chain; this expectation is about no disagreement, and says which
    expect(off.ok && disagree.length === 0, `${k.id}: every hash recomputes${on ? `; ${on.chain?.words ?? ''}${on.chain?.verdict === 'partly' || on.chain?.verdict === 'approvers-unchecked' ? '; this expectation is met by no disagreement, not by a full comparison' : ''}` : ''} (${off.checks.length} checks)${off.failures.length ? `; offline: ${off.failures.slice(0, 3).join(' | ')}` : ''}${disagree.length ? `; on chain: ${disagree.slice(0, 3).map((x) => x.detail).join(' | ')}` : ''}`)
    rows.push({ id: k.id, kind: k.kind, title: k.title, outcome: k.outcome, root: k.hashes.root, file: `cases/${k.id}.json`, offlineOk: off.ok && disagree.length === 0 })
  }
  const checksOf = (k: EvidenceCase): DemoCheck[] => ((k.sections['3'] as J).checks as J[]).map((x) => ({ name: String(x.name), pass: x.pass === true, detail: String(x.detail) }))
  const s6 = (k: EvidenceCase): J => k.sections['6'] as J
  const timeOf = (k: EvidenceCase, field: string): string => String(((s6(k).times as J[] | undefined)?.[0] ?? {})[field] ?? k.assembledAt)
  const permittedChecks = checksOf(caseP), refusedChecks = checksOf(caseR)
  const deciding = refusedChecks.filter((x) => !x.pass)[0] ?? { name: '', pass: true, detail: '' }
  const left = bankAfter - refusedAmount, mustStay = P(liquidity.need)
  expect(deciding.name === 'stays-liquid' && deciding.detail.includes(inrExact(left)) && deciding.detail.includes(inrExact(mustStay)), `the one deciding check is ${deciding.name}, and its detail carries the engine's own figures ${inrExact(left)} left and ${inrExact(mustStay)} that must stay`)
  const floorDetail = permittedChecks.find((x) => x.name === 'worst-case-stays-above-floor')?.detail ?? ''
  const atRisk = /puts (₹[\d,]+(?:\.\d\d)?) at risk/.exec(floorDetail)
  const s5 = caseP.sections['5'] as J, moved = (s5.moved as J[]) ?? [], balances = (s5.balances as J[]) ?? []
  const unitsMoved = moved.find((x) => String(x.to ?? '').startsWith('pos:')), bankDelta = balances.find((b) => b.account === 'bank'), costs = (s5.costs ?? {}) as J, ref = (costs.reference ?? {}) as J
  const analysisNote = ((prop1.analysis as J).figures as J[] | undefined)?.find((f) => f.label === 'At risk per run')?.note
  const instrumentName = /into (.+?), once/.exec(String((prop1.analysis as J).headline))?.[1] ?? ''
  expect(!!atRisk && !!unitsMoved && !!bankDelta && !!analysisNote && !!instrumentName && ref.kind === 'nav' && typeof ref.navDate === 'string' && BigInt(bankDelta.delta) === -permittedPaise, 'the purchase\'s receipt gives what was paid in, the units allotted, the NAV and its day, the stamp duty and what the engine puts at risk')
  const receiptId = String(((s6(caseP).ids as J).receipts as string[])[0])

  const proposerCall = (caseAskP.sections['2'] as J)
  const proposer = { provider: String((proposerCall.call as J).provider), model: String((proposerCall.call as J).model), isModel: proposerCall.isModel === true, statement: String(proposerCall.statement) }
  const prov: Provenance = proposer.isModel ? 'genuine' : 'scripted'
  const step = (n: number, layer: DemoStep['layer'], provenance: Provenance, at: string, caseId: string | null): DemoStep => ({ n, key: DEMO_STEPS[n - 1]!.key, title: DEMO_STEPS[n - 1]!.title, layer, provenance, at, line: '', caseId })
  const money0 = (a: unknown): bigint => BigInt(String(a))
  const cfig = (id: string, label: string, raw: bigint | string, source: string) => ({ id, label, raw: String(raw), decimals: 2, source })
  const txOf = (j: J): { hash: string; block: string } | null => (j.result?.tx?.hash ? { hash: String(j.result.tx.hash), block: String(j.result.tx.block) } : null)
  const chainStep = (key: DemoChainStep['key'], title: string, j: J, caseId: string, outcomeWord: 'executed' | 'refused'): DemoChainStep => ({ key, title, layer: 'local-chain', provenance: 'reproduced', at: String(j.finishedAt ?? j.createdAt ?? caseFiles.get(caseId)?.assembledAt), line: '', outcome: outcomeWord, caseId, tx: txOf(j) })
  record = {
    format: DEMO_FORMAT, id: DEMO_FOLDER, producedAt: iso(Date.now()), recordingDay: istDay(h.paidAt), revision: { ...REVISION, final: FINAL }, proposer,
    question: q1, alternativeQuestion: qR, scene: DEMO_SCENE,
    stack: { presentation: true, prices: 'synthetic: generated on the recording stack; no market provider was contacted', chainId: 31337, passkey: 'A software authenticator (server/softauthn.ts), not a hardware or platform passkey.' },
    figures, bills: h.bills,
    planner: { keptUntil, assumes: { incomeMonthlyPaise: String(liquidity.assumptions.income), spendingMonthlyPaise: String(liquidity.assumptions.spending), incomeLateDays: Number(liquidity.assumptions.lateDays), salariesLost: Number(liquidity.assumptions.lostSalaries) }, mustStayBreakdown, noIncomeAssumed },
    investment: { instrument: { id: String(params1.instrumentId), name: instrumentName }, permittedPaise: String(agreedPermitted), refusedPaise: String(refusedAmount), capacity: fundCapacity, paidInPaise: String(-money0(bankDelta?.delta)), stampPaise: String(money0(costs.tax)), units: String(unitsMoved?.text ?? '').replace(/ units$/, ''), navPrice: String(ref.navPrice ?? ref.price), navDate: String(ref.navDate), paidInAt: timeOf(caseP, 'decided'), allottedAt: timeOf(caseP, 'executed'), clockAdvancedTo, atRiskPaise: String(rupeesToPaise(String(atRisk?.[1]))), atRiskNote: String(analysisNote ?? ''), receiptId },
    permitted: { checks: permittedChecks, programState: 'completed', runState: String(runP.state) },
    refused: { checks: refusedChecks, deciding, leftInBankPaise: String(left), mustStayPaise: String(mustStay), runState: String(runR.state) },
    steps: [
      step(1, 'owner', 'reproduced', String(((caseAsk1.sections['1'] as J).objective as J).at), caseAsk1.id),
      step(2, 'agent', prov, String((proposerCall.call as J).at), caseAskP.id),
      step(3, 'paper', 'reproduced', timeOf(caseP, 'decided'), caseP.id),
      step(4, 'paper', 'reproduced', timeOf(caseP, 'decided'), caseP.id),
      step(5, 'paper', 'reproduced', timeOf(caseR, 'decided'), caseR.id),
      { ...step(6, 'paper', 'reproduced', timeOf(caseP, 'reconciled'), caseP.id), ...(clockAdvancedTo ? { clockMoved: true } : {}) },
    ],
    chain: {
      chainId: 31337, token: String(t0r.token), local: true, coSignerChecks: coChecks,
      contractLevel: 'The contract-level claim is tested separately, on a passkey workspace, in chain/test/october-guarantees.test.ts (branch claude/r15-parity, commit 716a2a19): the vault itself refuses a withdrawal one paisa above the free balance with SolvencyViolation(5001, 5000) while exactly the free balance passes, and ring-fenced money can be released by nobody but its creditor and settles to the creditor even while paused. The withdrawal recorded here was refused earlier, by the wallet service\'s own check, and the creditor on this chain is the test payee CloudCo, not a landlord.',
      note: 'The vendored October contracts (QEDVault and its co-signer) on this stack\'s own local Anvil chain, with valueless test tokens. It is not a public network, and it stopped when the recording ended; the cases keep the records and each transaction was re-read from the chain while it ran.',
      figures: [cfig('treasuryBefore', 'The test treasury before', t0r.balance, 'GET /api/vault, state.treasury.balance'), cfig('ringFenced', 'Ring-fenced for a creditor', t1.ringFenced, 'GET /api/vault, state.treasury.ringFenced, after the ring-fence'), cfig('freeAfterRingFence', 'Free after the ring-fence', t1.free, 'GET /api/vault, state.treasury.free'), cfig('paid', 'Paid to the approved payee', agreedPermitted, 'the payment\'s job result, and the free balance after it'), cfig('freeBeforeWithdraw', 'Free before the withdrawal', t2.free, 'GET /api/vault, state.treasury.free'), cfig('withdrawAsked', 'The withdrawal asked for', askedRaw, 'the proposal\'s terms')],
      steps: [chainStep('ring-fence', 'Money set aside for a creditor', fence.job, caseFence.id, 'executed'), chainStep('pay', 'A payment within the free balance', pay.job, casePay.id, 'executed'), chainStep('withdraw', 'A withdrawal above the free balance', over.job, caseWith.id, 'refused')],
      separateIllustration: `The wallet's payee book is fixed to one approved payee (chain/rail/treasury.ts: no address is accepted), so the landlord itself cannot be the creditor. This layer ring-fences the rent's amount (${inrExact(rentRaw)}) for that payee instead: the same principle on a separate set of valueless test tokens (${String(t0r.token)}), not the paper bank above.`,
    },
    cases: rows, finding: '', riskLine: '',
    cannotProve: [
      proposer.isModel ? 'One recording of one model: it does not show how a model behaves on other questions.' : 'The agent was a scripted test double, not a model: it shows what QED\'s own checks do with a proposal, not what a model would propose.',
      'The household is invented and its money is paper: no order reached an exchange and no money moved. Prices are synthetic.',
      'The planner was told to expect a monthly income (shared/judge.ts DEMO_INPUTS.expectedIncome): the engine counts it as expected, less one month lost and five days late. With none expected it would allow no investment (planner.noIncomeAssumed).',
      'The chain layer is a separate illustration on valueless test tokens on a local test chain that has stopped; its transactions are not publicly verifiable, and the paper layer does not use it.',
      ...(clockAdvancedTo ? [`The fund order's units were allotted by advancing the recording stack's clock to ${clockAdvancedTo}, the evening of the NAV day, which a test stack allows and a real one does not. The pay-in time is real; the allotment, the receipt that followed and the time every case assembled after that carries (assembledAt) are on the moved clock.`] : []),
      'The passkey was a software authenticator: a signature proves possession of the key, not which device held it.',
      'No one outside this work has reviewed the code or reproduced the recording.',
    ],
  }
  // The sentences are worked out from the figures by shared/judge.ts demoWords, the same function the page and the tests use.
  const words = demoWords(record)
  for (const s of record.steps) s.line = words.lines[s.key]
  for (const s of record.chain.steps) s.line = words.chain[s.key]
  record.riskLine = words.risk
  record.finding = words.finding
  const bad = demoProblems(record)
  for (const p of bad) expect(false, `the record is sound: ${p}`)
  if (!bad.length) expect(true, 'the record is sound: its sums, its six steps, its three chain steps and every sentence agree')
} catch (e) {
  problems.push(e instanceof Error ? e.message : String(e))
  console.error(e)
} finally {
  await stack.stop()
}

// ------------------------------------------------------------------------------------------------ write, only when everything held
if (problems.length || !record) {
  console.error(`\nNOT WRITTEN: ${problems.length} problem(s):\n- ${problems.join('\n- ')}\n${OUT} is unchanged.`)
  rmSync(work, { recursive: true, force: true })
  process.exit(1)
}
const staged = join(work, 'out')
mkdirSync(join(staged, 'cases'), { recursive: true })
const text = `${JSON.stringify(record, null, 1)}\n`
writeFileSync(join(staged, 'demo.json'), text)
if (!wantsModel) cpSync(REPLIES, join(staged, 'scripted-double-replies.json'))
for (const [id, k] of caseFiles) writeFileSync(join(staged, 'cases', `${id}.json`), `${JSON.stringify(k, null, 1)}\n`)
// what a signed-out visitor may be served: nothing that names a person, an address, a credential, a key or a path of this machine
const leaks = [...['demo.json', ...(wantsModel ? [] : ['scripted-double-replies.json'])].map((f) => [f, readFileSync(join(staged, f), 'utf8')] as const), ...[...caseFiles.keys()].map((id) => [`cases/${id}.json`, readFileSync(join(staged, 'cases', `${id}.json`), 'utf8')] as const)].flatMap(([f, t]) => publicLeaks(t).map((l) => `${f}: ${l}`))
if (leaks.length) {
  console.error(`\nNOT WRITTEN: the files carry what a public page must not:\n- ${leaks.join('\n- ')}\n${OUT} is unchanged.`)
  rmSync(work, { recursive: true, force: true })
  process.exit(1)
}
mkdirSync(OUT, { recursive: true })
for (const old of ['demo.json', 'scripted-double-replies.json', 'cases']) rmSync(join(OUT, old), { recursive: true, force: true })
cpSync(staged, OUT, { recursive: true })
rmSync(work, { recursive: true, force: true })
console.log(`\nWritten: ${relative(APP, join(OUT, 'demo.json'))} and ${caseFiles.size} cases, in ${Math.round((Date.now() - t0) / 1000)} s. ${notes.join(' ')}`)
process.exit(0)
