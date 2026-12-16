/**
 * A design fixture: an isolated stack with one fresh passkey household that has realistic activity on both sides.
 * Paper household: bills, payments, purchases at live prices, standing instructions, earning work. On-chain vault (a
 * local chain on this QED installation, valueless test tokens): accepted, a mandate, a payment, a promise, money set aside, a
 * conversion and a standing policy. Everything is done through the public API with passkey approvals over exact
 * terms (a software authenticator answering as Touch ID would); nothing is written to the database directly, except, with
 * QED_FIXTURE_EARN_STATES=1, one paper job as the wallet recorded jobs before terms were recorded (see the paper escrow's states).
 *
 * The stack keeps running so the interface can be read and photographed (scripts/design-shots.ts). It never touches
 * the review database or the services on 5174 to 5176.
 *
 *   node scripts/design-fixture.ts [port]       default 5701; the vault service takes port + 1, its chains +3300/+3301
 *
 * QED_FIXTURE_ASK=scripted answers Ask with the browser suite's scripted test double (labelled as one on screen, never
 * a model) and asks it two questions, so Ask can be read with a conversation and its proposals.
 *
 * QED_FIXTURE_FUND_STATES=1 (on a presentation stack with the test stack's NAV control; see "fund states" below) adds a
 * liquid fund bought, allotted and partly redeemed, so Grow's bought-at and "Why it changed" and each fund order's states
 * can be read.
 *
 * QED_FIXTURE_EARN_STATES=1 adds work paid through the escrow on the chain with a second household (Rohan Mehta, his
 * own passkey and wallet), so Earn's states the plain fixture never reaches can be read (see "Earn's states" below):
 * an offer that lapses, a step waiting for the owner's signature, one waiting for the other side's, work in escrow
 * waiting on the owner, and work the owner pays for; and the paper escrow's deadlines and disputes (a refund to answer,
 * a dispute for the mediator to decide, a split, a delivery date). Sending the fixture SIGUSR2 stops the blockchain wallet's service
 * (Earn then says what it last read and that the service is not answering); SIGUSR2 again starts it on the same data.
 *
 * The landlord is added on the day and paid ₹25,000 at once, so the rent waits (a large first-day payment to a new payee,
 * server/new-payee.ts): Activity, Spend and its record show a payment on hold. QED_FIXTURE_PAYEE_STATES=1 also pays the
 * slow test payee (slow@paper) ₹800, which the rail leaves pending for 90 seconds and then settles: for those 90 seconds
 * its record shows the rail's bound, and afterwards how a dispute would be decided.
 *
 * Writes data/design-fixture.json (or QED_FIXTURE_FILE; git-ignored, mode 600): the address, the scratch folder and the fixture account's
 * session cookie, which the screenshot script reads. It is a session of a throwaway local account, not a credential
 * for any service. Stop the stack with Ctrl-C (or kill the process): the scratch folder is left for inspection.
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startExtraStack } from '../browser/support/stack.ts'
import { actorFor, makeSession, sleep, type J } from './lib/demo-kit.ts'
import { earnStatesOnChain, paperActivity, paperEscrowStates, vaultActivity } from './lib/demo-steps.ts'
import { authenticatorFor, signUp } from './lib/passkey-client.ts'
import { exampleHousehold } from './lib/example-household.ts' // R17 G-SETUP: set-up takes every field

const port = Number(process.argv[2] ?? 5701)
const app = join(import.meta.dirname, '..')

const scripted = process.env.QED_FIXTURE_ASK === 'scripted'
// QED_FIXTURE_WEB_PORT: a development server (Vite) on another port that proxies to this stack; the API then accepts
// that port's host and origin too (server/core.ts allowedHosts), as the review build accepts 5174.
const web: Record<string, string> = process.env.QED_FIXTURE_WEB_PORT ? { QED_WEB_PORT: process.env.QED_FIXTURE_WEB_PORT } : {}
const askEnv: Record<string, string> = scripted ? { QED_AI_PROVIDER: 'scripted', QED_AI_SCRIPT: join(app, 'browser', 'support', 'ask-script.json'), QED_TEST_STACK: '1' } : {}
// Earn's states use periods of seconds for one job (money a timeout leaves locked), which only an isolated test stack allows
const earnEnv: Record<string, string> = process.env.QED_FIXTURE_EARN_STATES === '1' ? { QED_TEST_STACK: '1' } : {}
// A fixture lives for hours while photographs are taken with its one session, so its sessions keep the local build's
// earlier lifetimes (12 hours idle, 7 days in all); the product's are NIST's AAL2 values, 1 hour and 24 hours (server/auth.ts).
const sessionEnv: Record<string, string> = { QED_SESSION_IDLE_MINUTES: '720', QED_SESSION_MAX_MINUTES: '10080' }
const s = await startExtraStack(port, { ...askEnv, ...web, ...earnEnv, ...sessionEnv }, { rail: true })
const base = s.base
const auth = authenticatorFor(port)
const main = makeSession(base)
const { ok } = main
const asha = actorFor(base, auth, main)
const log = (m: string) => console.log(`[fixture] ${m}`)
async function tryStep(name: string, fn: () => Promise<unknown>): Promise<void> {
  try { await fn(); log(`ok    ${name}`) } catch (e) { log(`FAIL  ${name}: ${e instanceof Error ? e.message : String(e)}`) }
}

const ashaAccount = await signUp(ok, auth, 'asha.rao', 'Asha Rao')
// A salary of 1,80,000 and 9,00,000 in the bank, as the review household: the instructions below fit inside it.
await ok('POST', '/api/household', await exampleHousehold((p) => ok('GET', p), 'INR', { opening: { bank: 90_000_000 }, profile: { income: 18_000_000 } }))
log(`account created on ${base}`)

const now = Date.now()
const { landlord: _landlord } = await paperActivity(asha, tryStep, now)
void _landlord

// The on-chain vault: set up (a fresh passkey confirmation), accepted, then exact terms signed digest by digest.
await vaultActivity(asha, tryStep, base)

// ------------------------------------------------------------------------------------------------ Earn's states (opt-in)
/*
 * QED_FIXTURE_EARN_STATES=1. One job from Asha to Rohan Mehta (another household on this stack, with its own passkey
 * and wallet), each milestone left in a state the plain fixture never reaches, all through the public API:
 *  - "Certified weights": offered for the shortest time the product allows (deliver within 1 hour, so the offer stands
 *    45 minutes; the API and the vault service both refuse anything shorter). It lapses 45 minutes after it is signed;
 *    nothing here makes it lapse sooner, so the fixture logs when it will.
 *  - "Second opinion": Asha asked to offer it and has not signed (waiting for the owner's signature).
 *  - "Rebalancing note": offered and signed; Rohan asked to fund it and has not signed (waiting for the other side).
 *  - "Quarterly check": funded by Rohan from his wallet; Asha's move is to deliver the work.
 * And one job from Rohan to Asha ("Tax-lot review"), offered and signed: Asha's move as the client is to fund it.
 * A request waiting for a signature lapses after ten minutes (the vault service's proposals do); the fixture asks
 * again within a minute of it lapsing, while it runs, so both stay open. SIGUSR2 stops and starts the blockchain wallet's service.
 */
const earn: J = {}
let reaskWaiting: (() => Promise<void>) | null = null
const earnStates = process.env.QED_FIXTURE_EARN_STATES === '1'
if (earnStates) await tryStep('earn states on the chain, with a second household', async () => {
  const rohanSession = makeSession(base), rAuth = authenticatorFor(port)
  await signUp(rohanSession.ok, rAuth, 'rohan.mehta', 'Rohan Mehta')
  const rohan = actorFor(base, rAuth, rohanSession)
  await rohan.stepUp()
  await rohan.ok('POST', '/api/vault/setup', { origin: base })
  await rohan.signed('/api/vault/proposals', { kind: 'provision', params: {} })
  await asha.stepUp()
  const r = await earnStatesOnChain(asha, rohan, { ashaHandle: 'asha.rao', rohanHandle: 'rohan.mehta', slug: 'fixture-earn-states' })
  Object.assign(earn, { ...r.ids, lapsesAt: r.lapsesAt, rohan })
  log(`the offer on "Certified weights" lapses at ${r.lapsesAt ?? '(unknown)'} (45 minutes after it was signed)`)
  // keep both requests for a signature open while the fixture runs: they lapse after ten minutes, so ask again
  reaskWaiting = r.reask
})

/*
 * R15 (UX-B): finished work, so Earn's folds can be read and measured. Paper: one job whose two milestones were accepted, one
 * whose only milestone was accepted, and one part-finished (two of three accepted, one still in escrow on the earner's move).
 * On the chain (Rohan's household): a job whose three milestones were each offered, funded and then released back by Asha,
 * and one part-finished (one released, one funded and waiting for Asha to deliver). Added after every state other specs
 * read; none of those is changed.
 */
if (earnStates) await tryStep('finished paper jobs and a part-finished one', async () => {
  const accept = async (id: string) => { await ok('POST', `/api/earn/milestones/${id}/submit`, { evidence: 'Delivered as a shared folder.' }); await ok('POST', `/api/earn/milestones/${id}/client`, { decision: 'accept' }) }
  const idsOf = async (jobId: string) => (((await ok('GET', '/api/earn')).jobs as J[]).find((j) => j.id === jobId)!.milestones as J[]).map((m) => String(m.id))
  const a = await asha.openPaperJob({ title: 'Brand guidelines for Kapoor and Co', client: 'Kapoor and Co', milestones: [{ title: 'Logo rules', amount: 800_000 }, { title: 'Colour and type', amount: 500_000 }] })
  for (const id of await idsOf(String(a.id))) await accept(id)
  const b = await asha.openPaperJob({ title: 'Social posts for Studio Nine', client: 'Studio Nine', milestones: [{ title: 'Twelve posts', amount: 350_000 }] })
  for (const id of await idsOf(String(b.id))) await accept(id)
  const c = await asha.openPaperJob({ title: 'Product catalogue for Sagar Traders', client: 'Sagar Traders', milestones: [{ title: 'Cover and contents', amount: 400_000 }, { title: 'Pages 1 to 20', amount: 700_000 }, { title: 'Pages 21 to 40', amount: 700_000 }] })
  const cids = await idsOf(String(c.id))
  await accept(cids[0]!); await accept(cids[1]!)
})
if (earnStates) await tryStep('finished chain jobs and a part-finished one', async () => {
  const { rohan } = earn as unknown as { rohan: typeof asha }
  const path = (id: string, what: string) => `/api/earn/chain/milestones/${id}/${what}`
  const problem = { kind: 'custom', assets: [{ name: 'Index fund', volatilityBps: 1500 }, { name: 'Gold', volatilityBps: 1600 }] }
  const make = async (key: string, title: string, titles: string[]) => (await asha.ok('POST', '/api/earn/chain/jobs', { key, title, clientHandle: 'rohan.mehta', problem, milestones: titles.map((t) => ({ title: t, amount: 5_000, deliverWithinHours: 48, validForHours: 24 })) })).milestones as { id: string }[]
  const fund = async (id: string) => {
    await asha.stepUp(); await asha.signed(path(id, 'quote')); await rohan.ok('GET', '/api/earn/chain')
    await rohan.stepUp(); await rohan.signed(path(id, 'fund')); await rohan.ok('GET', '/api/earn/chain')
  }
  const finish = async (id: string) => { await fund(id); await asha.stepUp(); await asha.signed(path(id, 'release')); await asha.ok('GET', '/api/earn/chain') }
  const done = await make('fixture-r15-finished-chain', 'Early review notes', ['Notes on the first mix', 'Notes on the second mix', 'Notes on the third mix'])
  for (const m of done) await finish(m.id)
  const part = await make('fixture-r15-part-chain', 'Second-year review', ['Review of the first year', 'Review of the second year'])
  await finish(part[0]!.id)
  await fund(part[1]!.id)
})

// ------------------------------------------------------------------------------------------------ fund states (opt-in)
/*
 * QED_FIXTURE_FUND_STATES=1, on a presentation stack (QED_PRESENTATION=1) with the test stack's control that publishes a
 * day's synthetic NAVs now (QED_TEST_STACK=1 and QED_TEST_SYNTHETIC_NAV_FILE, server/synthetic.ts): a liquid fund is
 * bought by hand, its NAV day is published through the control so its units are allotted, and part of it is then
 * redeemed. Grow shows a fund holding with what it was bought at and why it changed; Home and the records show fund
 * orders in their states (the redemption and, after 15:00, the index fund bought above wait for a later day's NAV).
 * Writing a later day into the control's file publishes that one too, once that day has come (a NAV is the close of its
 * own day; the stack's clock is brought forward through QED_TEST_CLOCK_FILE): the redemption is then redeemed and its
 * money is on its way, and Why it changed has money taken out and an exit load.
 */
const fundStates = process.env.QED_FIXTURE_FUND_STATES === '1'
if (fundStates) await tryStep('fund states: a liquid fund bought, allotted at its published NAV, and part of it redeemed', async () => {
  const navFile = process.env.QED_TEST_SYNTHETIC_NAV_FILE
  if (!navFile || process.env.QED_TEST_STACK !== '1') throw new Error('needs QED_TEST_STACK=1 and QED_TEST_SYNTHETIC_NAV_FILE (and QED_PRESENTATION=1)')
  await asha.byHand({ kind: 'order', instrumentId: 'amfi:118701', side: 'buy', amount: 2_000_000 })
  let day = ''
  for (let i = 0; i < 120 && !day; i++) {
    const a = ((await ok('GET', '/api/activity?limit=20')).actions as J[]).find((x) => x.params?.instrumentId === 'amfi:118701' && x.params?.side === 'buy' && x.result?.navEntitledFrom)
    if (a) day = String(a.result.navEntitledFrom); else await sleep(500)
  }
  if (!day) throw new Error('the registrar never gave the liquid fund order its NAV day')
  // A NAV is the close of its own day: the control publishes none for a day that has not come (R13; until then this step
  // published it at once, and the units were allotted the day before their NAV). Friday after 13:30 and Saturday are
  // entitled to Sunday's: the stack's clock is brought to that evening when QED_TEST_CLOCK_FILE was given to this run.
  const today = new Date(Date.now() + 19_800_000).toISOString().slice(0, 10)
  if (day > today) {
    const clockFile = process.env.QED_TEST_CLOCK_FILE
    if (!clockFile) throw new Error(`the order is entitled to the NAV for ${day}, a day that has not come: run on a weekday before 13:30 IST, or give the run QED_TEST_CLOCK_FILE so the stack's clock can be brought to that evening`)
    writeFileSync(clockFile, String(Math.max(0, Date.parse(`${day}T21:00:00+05:30`) - Date.now())))
  }
  writeFileSync(navFile, day)
  for (let i = 0; i < 120 && (await asha.held('amfi:118701')) <= 0n; i++) await sleep(500)
  if ((await asha.held('amfi:118701')) <= 0n) throw new Error(`no units allotted at the NAV for ${day}`)
  await asha.byHand({ kind: 'order', instrumentId: 'amfi:118701', side: 'sell', qty: '50' })
  log(`fund states: liquid fund allotted at the NAV for ${day}; 50 units being redeemed; write a later day into ${navFile} to publish its NAV once that day has come (bring the clock there through QED_TEST_CLOCK_FILE)`)
})

/*
 * The paper escrow's states (R13 section 2), also with QED_FIXTURE_EARN_STATES=1, on jobs of Asha's own, each opened on
 * terms read and accepted by their fingerprint: work in review; the client asking for the money back (Asha's time to
 * agree or dispute); a dispute both sides have answered (the simulated mediator's move, played by Asha); one settled by
 * the mediator's split; a job with a delivery date; money a timeout left locked (a review of 5 seconds whose terms keep
 * the money locked, which only this isolated stack allows), with a settlement one side has offered. And one job as the
 * wallet recorded it before terms were recorded, written directly into this fixture's own database (its one direct
 * write), so the page can be read with a milestone that has no agreed deadline.
 */
if (earnStates) await tryStep('paper escrow states: a refund to answer, a dispute to decide, a split, a delivery date, money locked, a record from before terms', () => paperEscrowStates(asha, now, { testStack: true, db: { path: s.db, userId: ashaAccount.userId } }))

await sleep(4000)
const home = await ok('GET', '/api/home')
if (scripted) {
  await tryStep('ask: invest and park', async () => { const r = await ok('POST', '/api/ask', { question: 'Invest ₹2,000 every month in the Nifty 50 index fund, and park my idle cash.' }); await ok('POST', '/api/ask', { question: 'Keep 10 test dollars in my dollar reserve', conversationId: r.conversationId }) })
}
log(`home: bank ${String(home.overview?.bank)} paise; free ${String(home.overview?.freeToUse)}; programs ${(home.programs as J[]).length}; needs you ${(home.needsYou as J[]).length}`)
writeFileSync(process.env.QED_FIXTURE_FILE ?? join(app, 'data', 'design-fixture.json'), `${JSON.stringify({ base, port, dir: s.dir, cookie: main.cookie(), csrf: main.csrf(), at: new Date().toISOString(), ...(earnStates ? { earn } : {}), note: 'Session of a throwaway local fixture account on an isolated stack. Not a credential for any service.' }, null, 1)}\n`, { mode: 0o600 })
log(`ready: ${base} (scratch ${s.dir}). Ctrl-C to stop.`)
const stop = async () => { await s.stop(); process.exit(0) }
process.on('SIGINT', () => { void stop() }); process.on('SIGTERM', () => { void stop() })
if (earnStates) {
  let serviceDown = false, toggling = false
  setInterval(() => { if (!serviceDown && reaskWaiting) reaskWaiting().catch((e: unknown) => log(`asking again for the waiting signatures failed: ${e instanceof Error ? e.message : String(e)}`)) }, 60_000)
  process.on('SIGUSR2', () => {
    if (toggling) return
    toggling = true
    void (serviceDown ? s.railUp() : s.railDown()).then(() => { serviceDown = !serviceDown; log(serviceDown ? 'the blockchain wallet\'s service is stopped (SIGUSR2 starts it again)' : 'the blockchain wallet\'s service is running again') }, (e: unknown) => log(`SIGUSR2 failed: ${e instanceof Error ? e.message : String(e)}`)).finally(() => { toggling = false })
  })
}
setInterval(() => {}, 1 << 30)
