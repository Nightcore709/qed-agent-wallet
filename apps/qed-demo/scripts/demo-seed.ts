/**
 * The demo seed (R15, lane QA): disposable accounts with realistic data, made through the PUBLIC API of a RUNNING stack, so a
 * person can sign in and look at every state of every page, and the walk (browser/tests/r15-walk-*.spec.ts) can read them.
 *
 *   node scripts/demo-seed.ts [--api <port|url>] [--origin-port <port>] [--only returning,dollar,...] [--clock-file <path>]
 *                             [--nav-file <path>] [--time-travel] [--out <file>]
 *
 *   --api            REQUIRED: the API's address, a port (http://localhost:<port>) or a URL. There is no default: on 28 Nov 2026
 *                    the lead ran the seed with a bare port, which was ignored, and its requests went to the review build (all
 *                    six were refused there, nothing was made). The review build's own port, 5175, is taken only together with
 *                    --review-build. An argument the seed does not know is refused, never skipped.
 *   --origin-port    the port of the page the relying party expects ("http://localhost:<port>"): the passkey's origin. Default 5174
 *                    when --api is 5175 (the review build's interface), otherwise the same as --api (an isolated stack serves both).
 *   --new-database   required on a first run (no ledger file yet): states that the stack's database is empty of households. A later run reads the ledger and needs nothing.
 *   --only           accounts to make or complete: returning, dollar, shared, business, freelance, separate. Default all.
 *   --clock-file     the stack's test clock (QED_TEST_CLOCK_FILE; only an isolated test stack has one). With it the seed lets a
 *                    resting order and an approval run out their time. --time-travel then also moves the clock forward (never back)
 *                    to make a subscription's three monthly payments; the stack's clock stays ahead for good, so it is opt-in.
 *   --nav-file       the stack's published-NAV control (QED_TEST_SYNTHETIC_NAV_FILE), for a fund bought, allotted and part-redeemed.
 *   --out            where the credentials and the ledger of steps are kept. Default data/demo-accounts.json (git-ignored, mode 600).
 *
 * IDEMPOTENT. Every step is recorded in the ledger inside the output file when it is done; a second run signs in to the accounts
 * it made, skips the steps that are done and adds nothing. A step that is waiting for time (a member's authority waits out the
 * protection delay, 72 hours on the review build; a payment on hold waits 24 hours; a resting order stands until its time) is
 * recorded "waiting", and a later run completes it. A step the base cannot do (it needs the test clock, presentation prices or a
 * second household) is recorded "skipped" with the reason, never faked. Nothing is written to a database directly.
 *
 * ACCOUNTS (handles demo.*; every one has a random password and a software passkey; none of the secrets is printed):
 *   returning   a rupee household: bills, payments (done, refused, returned, unanswered, pending, on hold), standing instructions
 *               in several states, share and fund orders (blocked, working, resting, part-filled and expired, cancelled), a goal, a
 *               subscription found and stopped (--time-travel), a US-dollar balance from a conversion, an abroad payment, a goal
 *               in dollars, an on-chain wallet accepted with a mandate, a payment, money set aside and a standing policy, and a
 *               second passkey still in its cool-off.
 *   dollar      a US-dollar household (currency checks; the Ask regression).
 *   shared      a workspace with an owner, an admin and a member; one request waits for a second approval.
 *   business    a business workspace with approval bands and a queue with one item in each state.
 *   freelance   two accounts, each the other's client and worker: paper jobs and jobs on the local chain.
 *   separate    an unrelated owner: it must see nothing of the others (checked at the end).
 *   first-time  NOT made here. Open the sign-up page in a browser and create it by hand; data/DEMO-ACCESS.md says what its first
 *               visit should show.
 *
 * WHAT A PERSON SIGNING IN WITH THE PASSWORD CAN AND CANNOT DO (SECURITY.md section 8, 8k; none of it is weakened here):
 *   - A password session can look at everything, set up the household and prepare work. It approves NOTHING: every approval is a
 *     passkey's signature over the exact terms, so "Approve" asks for a passkey that is not in the person's hands.
 *   - It cannot weaken a protection, pause or revoke a protective instruction, acknowledge a notice of a change to who can act,
 *     or add a passkey beside another one.
 *   - The seed signed every approval with the account's software passkey (a key held in data/demo-accounts.json). That passkey is not
 *     a device a person owns. To approve in the browser a person adds their own device: sign in with the password, open Security,
 *     "Add a device". A passkey added beside another one cools off for 24 hours, and a passkey in its cool-off can approve only up
 *     to a small amount (₹10,000) and cannot loosen a protection, give a member authority, add a signer or make new saved codes.
 *     A further device can be added only after a confirmation by a passkey that can approve, so adding a second device needs the
 *     first device, or the seed's software passkey (which only a script holds). Nothing is bypassed to make the demo convenient.
 *
 * MARKED HOOK: the "rent on Friday" household of another lane's scenario module is added at HOOK:RENT-ON-FRIDAY below.
 */
import { randomBytes } from 'node:crypto'
import { namedStack, refuse } from './lib/target.ts'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { actorFor, type Actor, DAY, type J, makeSession, sleep } from './lib/demo-kit.ts'
import { paperActivity, vaultActivity } from './lib/demo-steps.ts'
import { PersistentAuthenticator, type SavedAuthenticator } from './lib/persistent-authenticator.ts'
import { approve, signIn } from './lib/passkey-client.ts'
import { exampleHousehold } from './lib/example-household.ts' // R17 G-SETUP: set-up takes every field

// ------------------------------------------------------------------------------------------------ arguments
const argv = process.argv.slice(2)
const flag = (name: string): string | undefined => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined }
const has = (name: string): boolean => argv.includes(`--${name}`)
// Every argument is one the seed knows (a bare word or a misspelt flag is refused, never skipped), and the stack is always named.
const VALUE_FLAGS = ['api', 'origin-port', 'only', 'clock-file', 'nav-file', 'out'], BARE_FLAGS = ['new-database', 'time-travel', 'review-build']
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]!
  if (a.startsWith('--') && VALUE_FLAGS.includes(a.slice(2))) { i++; continue }
  if (a.startsWith('--') && BARE_FLAGS.includes(a.slice(2))) continue
  refuse(new Error(`The demo seed does not know the argument "${a}". Its arguments: ${[...VALUE_FLAGS.map((f) => `--${f} <value>`), ...BARE_FLAGS.map((f) => `--${f}`)].join(', ')}. Nothing was done.`))
}
let base: string
try { base = namedStack(flag('api'), '--api (the stack to seed; an isolated stack from scripts/demo-stack.ts is usually 6760, the review build is 5175 and also needs --review-build)', has('review-build')) } catch (e) { refuse(e) }
const apiPort = Number(new URL(base).port || 80)
const originPort = Number(flag('origin-port') ?? (apiPort === 5175 ? 5174 : apiPort))
const origin = `http://localhost:${originPort}`
const appDir = join(import.meta.dirname, '..')
const out = flag('out') ?? join(appDir, 'data', 'demo-accounts.json')
const clockFile = flag('clock-file') ?? process.env.QED_TEST_CLOCK_FILE
const navFile = flag('nav-file') ?? process.env.QED_TEST_SYNTHETIC_NAV_FILE
const timeTravel = has('time-travel')
// A run that finds no ledger file is a first run: it must be told the database is new (it cannot count other households through the API).
const newDatabase = has('new-database')
const KINDS = ['returning', 'dollar', 'shared', 'business', 'freelance', 'separate'] as const
type Kind = (typeof KINDS)[number]
const only = (flag('only')?.split(',') ?? [...KINDS]) as Kind[]
for (const k of only) if (!KINDS.includes(k)) throw new Error(`--only: "${k}" is not one of ${KINDS.join(', ')}`)

// ------------------------------------------------------------------------------------------------ the file (credentials and the ledger)
interface PersonRec { kind: Kind; role: string; handle: string; email: string; displayName: string; password: string; passkey: SavedAuthenticator | null; second: SavedAuthenticator | null; recoveryCodes: string[]; userId: string | null; workspaceId?: string }
interface Step { status: 'done' | 'waiting' | 'skipped' | 'failed'; note: string; at: string; ids?: Record<string, string> }
interface File { version: 1; base: string; origin: string; createdAt: string; updatedAt: string; people: Record<string, PersonRec>; ledger: Record<string, Step>; workspaces: Record<string, string>; counts: Record<string, Record<string, number>> }
const file: File = existsSync(out)
  ? JSON.parse(readFileSync(out, 'utf8')) as File
  : { version: 1, base, origin, createdAt: new Date().toISOString(), updatedAt: '', people: {}, ledger: {}, workspaces: {}, counts: {} }
if (!existsSync(out) && !newDatabase) throw new Error(`No ledger at ${out}: this would be a FIRST run, which makes 14 accounts. Add --new-database to say the database behind ${base} has no households of its own (the seed cannot count them), or point --out at the ledger of an earlier run to continue it.`)
if (file.base !== base || file.origin !== origin) throw new Error(`${out} was made for ${file.base} (origin ${file.origin}), not ${base} (origin ${origin}). Use --out for another stack, or move the file aside.`)
function save(): void {
  mkdirSync(dirname(out), { recursive: true })
  file.updatedAt = new Date().toISOString()
  for (const p of Object.values(file.people)) { const a = auths.get(p.handle); if (a) p.passkey = a.snapshot(); const b = seconds.get(p.handle); if (b) p.second = b.snapshot() }
  const tmp = `${out}.tmp`
  writeFileSync(tmp, `${JSON.stringify(file, null, 1)}\n`, { mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, out)
}
const auths = new Map<string, PersistentAuthenticator>()
const seconds = new Map<string, PersistentAuthenticator>()

const log = (m: string): void => console.log(`[seed] ${m}`)
/** Count of what each step did, for the closing summary. */
const tally = { done: 0, skipped: 0, waiting: 0, failed: 0, already: 0 }

// ------------------------------------------------------------------------------------------------ the stack's time
const offset = (): number => (clockFile && existsSync(clockFile) ? Number(readFileSync(clockFile, 'utf8')) || 0 : 0)
const stackNow = (): number => Date.now() + offset()
const moveClockTo = (at: number): void => { if (!clockFile) throw new Error('no clock file'); writeFileSync(clockFile, String(Math.max(offset(), Math.round(at - Date.now())))) }

// ------------------------------------------------------------------------------------------------ persons
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
const randomSecret = (n: number): string => Array.from(randomBytes(n), (b) => alphabet[b % alphabet.length]).join('')

class Person {
  sess = makeSession(base)
  actor!: Actor
  readonly key: string
  readonly rec: PersonRec
  constructor(key: string, rec: PersonRec) { this.key = key; this.rec = rec }
  get auth(): PersistentAuthenticator { return auths.get(this.rec.handle)! }
  /** A fresh session signed in with the passkey (what a person does with one press). */
  async open(): Promise<this> {
    this.sess = makeSession(base)
    await signIn(this.sess.ok, this.auth)
    this.actor = actorFor(base, this.auth, this.sess)
    return this
  }
}
const people = new Map<string, Person>()

interface Spec { key: string; kind: Kind; role: string; handle: string; displayName: string; household?: J | null | ((a: Actor) => Promise<J>) }
const householdOf = async (spec: Spec, a: Actor): Promise<J> => complete(a, await (typeof spec.household === 'function' ? spec.household(a) : spec.household ?? { opening: { bank: 90_000_000 }, profile: { income: 18_000_000 } }))
/** R17 G-SETUP: set-up takes no default, so every field is stated: what the spec gives, and the example's figure for each one it leaves out. */
const complete = async (a: Actor, body: J): Promise<J> => ({ ...body, ...(await exampleHousehold((p) => a.ok('GET', p), String((body.profile as J | undefined)?.homeCurrency ?? 'INR'), { opening: body.opening as Record<string, number> | undefined, profile: body.profile as J | undefined })) })
/**
 * Make the account (random password; sign up with an address and password; add its first passkey, which brings the saved
 * codes) or sign in to the one an earlier run made. The credentials are written to the file before the first request that
 * could use them.
 */
async function ensure(spec: Spec): Promise<Person> {
  const known = people.get(spec.key)
  if (known) return known
  let rec = file.people[spec.key]
  if (rec?.passkey) {
    auths.set(rec.handle, new PersistentAuthenticator(origin, rec.passkey))
    if (rec.second) seconds.set(rec.handle, new PersistentAuthenticator(origin, rec.second))
    const p = await new Person(spec.key, rec).open()
    people.set(spec.key, p); tally.already++
    // an earlier run that stopped between making the account and opening its household: open it now
    if (spec.household !== null && !(await p.actor.ok('GET', '/api/session')).setup) { await p.actor.ok('POST', '/api/household', await householdOf(spec, p.actor)); log(`opened the household of ${spec.key}`) }
    return p
  }
  if (!rec) {
    rec = { kind: spec.kind, role: spec.role, handle: spec.handle, email: `${spec.handle.replace(/\./g, '-')}@example.in`, displayName: spec.displayName, password: `${randomSecret(5)}-${randomSecret(5)}-${randomSecret(5)}-${randomSecret(5)}`, passkey: null, second: null, recoveryCodes: [], userId: null }
    file.people[spec.key] = rec
    const a = new PersistentAuthenticator(origin)
    auths.set(rec.handle, a)
    save() // the credentials are on disk before the first request that could use them
  }
  const a = auths.get(rec.handle) ?? new PersistentAuthenticator(origin)
  auths.set(rec.handle, a)
  const s0 = makeSession(base)
  if (rec.userId === null) {
    const r = await s0.ok('POST', '/api/auth/signup', { email: rec.email, password: rec.password, displayName: rec.displayName, handle: rec.handle })
    rec.userId = String(r.userId); save()
  } else await s0.ok('POST', '/api/auth/login', { handle: rec.handle, password: rec.password })
  const b = await s0.ok('POST', '/api/security/passkeys/begin')
  const f = await s0.ok('POST', '/api/security/passkeys/finish', { challengeId: b.challengeId, response: a.create(b.options), passkeyName: 'Demo software passkey' })
  rec.recoveryCodes = (f.recoveryCodes ?? []) as string[]
  rec.passkey = a.snapshot(); save()
  const p = await new Person(spec.key, rec).open()
  people.set(spec.key, p)
  if (spec.household !== null) await p.actor.ok('POST', '/api/household', await householdOf(spec, p.actor))
  log(`made ${spec.key} (${spec.role})`)
  return p
}

// ------------------------------------------------------------------------------------------------ steps
class Waiting extends Error { readonly ids?: Record<string, string>; constructor(msg: string, ids?: Record<string, string>) { super(msg); this.ids = ids } }
class Skipped extends Error {}
/** Run a step once: its record is kept in the file; a step that is done is never run again. */
async function step(who: string, name: string, fn: () => Promise<string | void | { note?: string; ids?: Record<string, string> }>): Promise<void> {
  const key = `${who}/${name}`
  const prior = file.ledger[key]
  if (prior?.status === 'done') { tally.already++; return }
  try {
    const r = await fn()
    const note = typeof r === 'string' ? r : r?.note ?? ''
    file.ledger[key] = { status: 'done', note, at: new Date().toISOString(), ...(typeof r === 'object' && r?.ids ? { ids: r.ids } : {}) }
    tally.done++; log(`done    ${key}${note ? `: ${note}` : ''}`)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (e instanceof Waiting) { const ids = e.ids ?? prior?.ids; file.ledger[key] = { status: 'waiting', note: msg, at: new Date().toISOString(), ...(ids ? { ids } : {}) }; tally.waiting++; log(`waiting ${key}: ${msg}`) }
    else if (e instanceof Skipped) { file.ledger[key] = { status: 'skipped', note: msg, at: new Date().toISOString() }; tally.skipped++; log(`skipped ${key}: ${msg}`) }
    else { file.ledger[key] = { status: 'failed', note: msg.slice(0, 400), at: new Date().toISOString() }; tally.failed++; log(`FAILED  ${key}: ${msg.slice(0, 300)}`) }
  }
  save()
}
const prior = (who: string, name: string): Step | undefined => file.ledger[`${who}/${name}`]

/**
 * Times (stack clock) at which something waiting ends. With a test clock the seed moves it forward ONCE, to the latest of them, after
 * every account has been made: the wallet service has its own clock and refuses an approval dated ahead of it ("approval_from_future"),
 * so no on-chain step may follow a move.
 */
const deadlines: number[] = []
/** What the stack says about itself: its delays and whether prices are synthetic. */
interface Caps { presentation: boolean; protectionMs: number; coolOffNote: string; testStack: boolean }
let caps: Caps

async function readCaps(): Promise<Caps> {
  const s = makeSession(base)
  const r = await s.ok('GET', '/api/session')
  const protectionMs = Number(r.delays?.protectionMs ?? 72 * 3600_000)
  return { presentation: r.presentation === true, protectionMs, testStack: protectionMs < 60_000, coolOffNote: protectionMs < 60_000 ? 'shortened to seconds (test stack)' : '24 hours' }
}

// ------------------------------------------------------------------------------------------------ small helpers over the API
/** An ISO date n days ahead, India time. */
const isoIn = (days: number): string => new Date(stackNow() + days * DAY + 19_800_000).toISOString().slice(0, 10)
const istParts = (at: number): { date: string; time: string } => { const d = new Date(at + 19_800_000); return { date: d.toISOString().slice(0, 10), time: d.toISOString().slice(11, 16) } }
async function activity(a: Actor, n = 200): Promise<J[]> { return (await a.ok('GET', `/api/activity?limit=${n}`)).actions as J[] }
async function settled(a: Actor, id: string, states: string[], ms = 30_000): Promise<string> {
  const end = Date.now() + ms
  let last = ''
  while (Date.now() < end) { last = String((await activity(a, 100)).find((x) => x.id === id)?.state ?? ''); if (states.includes(last)) return last; await sleep(1000) }
  return last
}
/** Prepare an approval in a workspace and return its ids (nobody has signed). */
async function prepare(a: Actor, what: J): Promise<{ approvalId: string; docHash: string; preview: J }> {
  const p = await a.ok('POST', '/api/actions/preview', what)
  if (!p.approvalId) throw new Error(`no approval: ${JSON.stringify(p).slice(0, 200)}`)
  return { approvalId: String(p.approvalId), docHash: String(p.docHash), preview: p }
}
/** One member's passkey signature over an approval; says how many have signed of how many. */
async function sign(a: Actor, approvalId: string, docHash: string): Promise<{ complete: boolean; signed: number; required: number }> {
  const r = await approve(a.ok, a.auth, approvalId, docHash)
  return { complete: r.complete === true, signed: Number(r.signed ?? 0), required: Number(r.required ?? 1) }
}
async function openWorkspace(p: Person, workspaceId: string): Promise<Actor> {
  await p.actor.ok('POST', `/api/workspaces/${workspaceId}/switch`)
  return p.actor
}
/** Wait (briefly) for the engine to apply what the protection delay held; on the review build it takes 72 hours and the step waits. */
async function waitForRoles(owner: Actor, want: Record<string, string>): Promise<boolean> {
  const deadline = Date.now() + (caps.testStack ? 40_000 : 3_000)
  for (;;) {
    const w = await owner.ok('GET', '/api/workspace')
    const have = Object.fromEntries((w.members as J[]).map((m) => [m.handle, m.role]))
    if (Object.entries(want).every(([h, r]) => have[h] === r)) return true
    if (Date.now() > deadline) return false
    await sleep(1500)
  }
}

// ================================================================================================ RETURNING
async function seedReturning(): Promise<void> {
  const who = 'returning'
  const p = await ensure({ key: who, kind: 'returning', role: 'a rupee household with activity on both sides', handle: 'demo.returning', displayName: 'Meera Iyer', household: { exampleHistory: true } })
  let a = p.actor
  const { presentation } = caps

  // --- a subscription found and stopped. Detection needs three payments a month apart: only a test clock can supply them.
  await step(who, 'subscription found and stopped', async () => {
    if (!clockFile || !timeTravel) throw new Skipped('needs --clock-file and --time-travel: three monthly payments are three months of the clock, and the clock only moves forward')
    const handle = 'streamly@upi'
    const pid = await a.payee('Streamly', handle, 'subscription')
    for (let i = 0; i < 3; i++) {
      if (i > 0) { moveClockTo(stackNow() + 30 * DAY); a = (await p.open()).actor }
      const id = await a.byHand({ kind: 'payment', purpose: 'spend', payeeId: pid, amount: 64_900, memo: `Streamly, month ${i + 1}` })
      if ((await settled(a, id, ['done'], 40_000)) !== 'done') throw new Error('a subscription payment did not settle')
    }
    const found = ((await a.ok('GET', '/api/subscriptions')).subscriptions as J[]).find((s) => s.payeeHandle === handle)
    if (!found) throw new Error('the subscription was not found by QED after three monthly payments')
    await a.ok('POST', '/api/subscriptions/stop', { payeeHandle: handle })
    return 'found after 3 monthly payments, then stopped'
  })
  a = p.actor

  // --- the shared paper household (bills, payments, orders, instructions, goals): the design fixture's steps
  await step(who, 'paper household: payees, bills, orders, rent, instructions, goals', async () => {
    const failures: string[] = []
    await paperActivity(a, async (name, fn) => { try { await fn() } catch (e) { failures.push(`${name}: ${e instanceof Error ? e.message : String(e)}`) } }, stackNow())
    if (failures.length) throw new Error(failures.join(' | '))
  })

  // --- payments in every outcome
  const payTo = async (name: string, handle: string, amount: number, memo: string): Promise<string> => { const pid = await a.payee(name, handle, 'other'); return a.byHand({ kind: 'payment', purpose: 'spend', payeeId: pid, amount, memo }) }
  await step(who, 'payment refused by the payee bank', async () => { const id = await payTo('Decline Test Co', 'decline@paper', 150_000, 'Refused by the bank'); return `${id}: ${await settled(a, id, ['failed'])}` })
  await step(who, 'payment returned by the payee bank', async () => { const id = await payTo('Reverse Test Co', 'reverse@paper', 175_000, 'Returned later'); return `${id}: ${await settled(a, id, ['done', 'reversed', 'returned'])}` })
  await step(who, 'payment the bank never answered', async () => { const id = await payTo('Timeout Test Co', 'timeout@paper', 125_000, 'No answer'); return `${id}: ${await settled(a, id, ['working', 'unknown', 'disputed'], 4000)}` })
  await step(who, 'payment pending on the rail', async () => { const id = await payTo('Slow Test Co', 'slow@paper', 80_000, 'Pending for 90 seconds'); return `${id}: ${await settled(a, id, ['working'], 4000)}` })
  await step(who, 'payment held for a new payee', async () => { const id = await payTo('Hardware World', 'hardware@upi', 2_600_000, 'New payee, large first payment'); return `${id}: ${await settled(a, id, ['held'], 8000)}` })

  // --- instructions in other states: paused, revoked, draft (the household's others are active, or ask each time)
  await step(who, 'instructions paused, revoked and left as a draft', async () => {
    const now = stackNow()
    const paused = await a.instruction('invest', { instrumentId: 'coindcx:ETHINR', amount: 30_000, schedule: { type: 'every', minutes: 720 } }, { expiresAt: now + 20 * DAY, runMode: 'auto', maxPerRun: 30_000, maxPerMonth: 2_000_000 })
    await a.ok('POST', `/api/programs/${paused}/pause`)
    const revoked = await a.instruction('invest', { instrumentId: 'amfi:119788', amount: 50_000, schedule: { type: 'daily', at: '11:00' } }, { expiresAt: now + 20 * DAY, runMode: 'approve', maxPerRun: 50_000, maxPerMonth: 1_600_000 })
    await a.ok('POST', `/api/programs/${revoked}/revoke`)
    await a.ok('POST', '/api/programs', { kind: 'invest', params: { instrumentId: 'amfi:122639', amount: 100_000, schedule: { type: 'daily', at: '10:30' } }, authority: { expiresAt: now + 30 * DAY, runMode: 'approve', maxPerRun: 100_000, maxPerMonth: 3_100_000 } })
    return 'one paused, one revoked, one draft never signed'
  })

  // --- orders: a share (the exchange may be closed: that is the refusal), a fund, a resting one cancelled, one expiring, one part-filled
  await step(who, 'share order', async () => { const id = await a.byHand({ kind: 'order', instrumentId: 'xchg:RELIANCE', side: 'buy', amount: 500_000 }); return `${id}: ${await settled(a, id, ['blocked', 'filled', 'working', 'done'], 8000)}` })
  await step(who, 'fund order', async () => { const id = await a.byHand({ kind: 'order', instrumentId: 'amfi:122639', side: 'buy', amount: 500_000 }); return `${id}: ${await settled(a, id, ['working', 'done'], 5000)}` })
  await step(who, 'resting order cancelled', async () => {
    const id = await a.byHand({ kind: 'order', instrumentId: 'coindcx:BTCINR', side: 'buy', amount: 100_000, type: 'limit', limitPrice: '1000', validity: 'gtc' })
    await a.ok('POST', `/api/actions/${id}/cancel`)
    return `${id}: cancelled`
  })
  const standing = async (instrument: string, amount: number, price: string, minutes: number): Promise<{ id: string; at: number }> => {
    const at = Math.ceil((stackNow() + minutes * 60_000) / 60_000) * 60_000
    const { date, time } = istParts(at)
    const id = await a.byHand({ kind: 'order', instrumentId: instrument, side: 'buy', amount, type: 'limit', limitPrice: price, validity: 'until', untilDate: date, untilTime: time })
    // the test clock moves only after the venue has the order: moved sooner, the order is judged on prices that look minutes old
    if (!['working', 'done'].includes(await settled(a, id, ['working', 'done'], 40_000))) throw new Error(`${id} did not reach the venue`)
    return { id, at }
  }
  await step(who, 'resting order that expires with nothing filled', async () => {
    const earlier = prior(who, 'resting order that expires with nothing filled')?.ids?.id
    if (earlier) { const st = await settled(a, earlier, ['expired'], clockFile ? 45_000 : 3000); if (st === 'expired') return `${earlier}: expired by itself`; throw new Waiting(`${earlier} is ${st || 'resting'}; it ends at its time. Run the seed again later.`, { id: earlier }) }
    const o = await standing('coindcx:BTCINR', 100_000, '1000', 3)
    deadlines.push(o.at + 3000)
    throw new Waiting(`${o.id} stands until ${new Date(o.at).toISOString()}; it ends by itself then${clockFile ? ' (the test clock is moved there once, at the end of the run)' : ''}. Run the seed again to record it.`, { id: o.id })
  })
  await step(who, 'resting order part-filled and expired', async () => {
    if (!presentation) throw new Skipped('needs presentation prices: a part fill depends on the order book, and the live book changes (the synthetic book offers a fixed size a level)')
    const earlier = prior(who, 'resting order part-filled and expired')?.ids?.id
    if (earlier) { const st = await settled(a, earlier, ['partial', 'done'], clockFile ? 45_000 : 3000); if (st === 'partial') return `${earlier}: part filled, then expired`; if (st === 'done') return `${earlier}: NOT PART-FILLED: it filled completely (the synthetic price drifted below the limit before the venue's next pass); the part-fill state was not reached on this run`; throw new Waiting(`${earlier} is ${st || 'resting'}; it ends at its time. Run the seed again later.`, { id: earlier }) }
    // the synthetic book offers 500 USDT a level, each level 0.05% above the last, and the price drifts a little each second: a limit a hair
    // above the best ask reaches one level only, but not always. Try again (a few times) until an order has part-filled and is still resting.
    let last = ''
    for (let attempt = 0; attempt < 5; attempt++) {
      const m = await a.ok('GET', '/api/market')
      const ask = Number((m.instruments as J[]).find((i) => i.id === 'coindcx:USDTINR')?.quotes?.ask?.price)
      if (!Number.isFinite(ask)) throw new Error('no USDT ask price')
      const o = await standing('coindcx:USDTINR', 6_000_000, (ask * (1.0002 + attempt * 0.0001)).toFixed(2), 3)
      await sleep(10_000)
      const x = (await activity(a, 100)).find((y) => y.id === o.id)
      const filled = Number(x?.result?.filledAmount ?? x?.result?.movedPaise ?? 0)
      last = `${o.id} (${String(x?.state)}, filled ${filled} paise)`
      if (x?.state === 'working' && filled > 0) {
        deadlines.push(o.at + 3000)
        throw new Waiting(`${o.id} stands until ${new Date(o.at).toISOString()}; one level has filled and the rest expires then${clockFile ? ' (the test clock is moved there once, at the end of the run)' : ''}. Run the seed again to record it.`, { id: o.id })
      }
      if (x?.state === 'working') await a.ok('POST', `/api/actions/${o.id}/cancel`).catch(() => undefined)
    }
    throw new Error(`no attempt left an order part-filled and resting: ${last}`)
  })
  await step(who, 'fund bought, allotted and part-redeemed', async () => {
    if (!navFile || !clockFile || !timeTravel) throw new Skipped('needs --nav-file, --clock-file and --time-travel (the test stack publishes a day\'s NAV through a file, and a purchase at a weekend is entitled to the next weekday\'s NAV: the clock is moved there, for good); on the review build the registrar allots at its own time')
    await a.byHand({ kind: 'order', instrumentId: 'amfi:118701', side: 'buy', amount: 2_000_000 })
    let day = ''
    for (let i = 0; i < 120 && !day; i++) { const f = (await activity(a, 50)).find((x) => x.params?.instrumentId === 'amfi:118701' && x.params?.side === 'buy' && x.result?.navEntitledFrom); if (f) day = String(f.result.navEntitledFrom); else await sleep(500) }
    if (!day) throw new Error('the registrar never gave the liquid fund order its NAV day')
    const today = new Date(stackNow() + 19_800_000).toISOString().slice(0, 10)
    if (day > today) moveClockTo(Date.parse(`${day}T21:00:00+05:30`))
    writeFileSync(navFile, day)
    for (let i = 0; i < 120 && (await a.held('amfi:118701')) <= 0n; i++) await sleep(500)
    if ((await a.held('amfi:118701')) <= 0n) throw new Error(`no units allotted at the NAV for ${day}`)
    await a.byHand({ kind: 'order', instrumentId: 'amfi:118701', side: 'sell', qty: '50' })
    return `allotted at the NAV for ${day}; 50 units being redeemed`
  })

  // --- money abroad: a conversion into dollars, a goal in dollars, an abroad payment
  await step(who, 'conversion into US dollars, a goal in dollars and a payment abroad', async () => {
    const q = await a.ok('POST', '/api/fx/quote', { sell: 'INR', buy: 'USD', amount: '500', fixed: 'buy' })
    await approve(a.ok, a.auth, String(q.approvalId), String(q.docHash))
    await a.ok('POST', '/api/fx/convert', { approvalId: q.approvalId })
    await a.ok('POST', '/api/fx/goals', { name: 'Trip to Boston', currency: 'USD', target: '2000', by: isoIn(120) })
    const payee = await a.ok('POST', '/api/abroad/payees', { name: 'Anita Rao', country: 'US', currency: 'USD', routing: '021000021', account: '123456789' })
    const pv = await a.ok('POST', '/api/abroad/prepare', { payeeId: payee.id, amount: '25.00', purpose: 'family', from: 'INR' })
    await approve(a.ok, a.auth, String(pv.approvalId), String(pv.docHash))
    await a.ok('POST', '/api/abroad/pay', { approvalId: pv.approvalId })
  })

  // --- the on-chain wallet (the design fixture's steps)
  await step(who, 'on-chain wallet: accepted, a mandate, a payment, a promise and money set aside, a conversion, a standing policy', async () => {
    const failures: string[] = []
    await vaultActivity(a, async (name, fn) => { try { await fn() } catch (e) { failures.push(`${name}: ${e instanceof Error ? e.message : String(e)}`) } }, origin)
    if (failures.length) throw new Error(failures.join(' | '))
  })

  // --- a second passkey, in its cool-off: a device added beside the first needs a confirmation by the first
  await step(who, 'second passkey, in its cool-off', async () => {
    await a.stepUp()
    const second = new PersistentAuthenticator(origin)
    const b = await a.ok('POST', '/api/security/passkeys/begin')
    await a.ok('POST', '/api/security/passkeys/finish', { challengeId: b.challengeId, response: second.create(b.options), passkeyName: 'Demo second device (cooling off)' })
    seconds.set(p.rec.handle, second)
    return `added beside the first: it cools off (${caps.coolOffNote}); until then it approves up to ₹10,000 and loosens nothing`
  })

  // HOOK:RENT-ON-FRIDAY ----------------------------------------------------------------------------------------------
  // The lead adds the "rent on Friday" demo household here, from the scenario module of another lane: an `await step('rent-friday', ...)`
  // block after `const f = await ensure({ key: 'rent-friday', kind: 'returning', role: 'rent on Friday', handle: 'demo.rentfriday', displayName: '...' })`.
  // `ensure`, `step`, `prepare`, `sign` and `openWorkspace` are the building blocks; add 'rent-friday' to KINDS' consumers below.
  // ------------------------------------------------------------------------------------------------------------------
}

// ================================================================================================ DOLLAR
async function seedDollar(): Promise<void> {
  const who = 'dollar'
  // the example figures for dollars are the ones the opening screen offers for that currency; only those may have example history
  const p = await ensure({ key: who, kind: 'dollar', role: 'a US-dollar household', handle: 'demo.dollar', displayName: 'Dylan Brooks', household: async (a) => { const d = await a.ok('GET', '/api/household/defaults?currency=USD'); return { opening: d.opening, profile: { ...d.profile, homeCurrency: 'USD' }, exampleHistory: true } } })
  const a = p.actor
  await step(who, 'household is in US dollars', async () => { const c = (await a.ok('GET', '/api/session')).homeCurrency; if (c !== 'USD') throw new Error(`the dollar household opened in ${String(c)}`) })
  await step(who, 'payee, bills, a payment, a goal', async () => {
    const power = await a.payee('Metro Electric', 'metro.electric@upi', 'utility')
    const rent = await a.payee('Harbor Properties', 'harbor.properties@upi', 'rent')
    const now = stackNow()
    await a.ok('POST', '/api/bills', { payeeId: power, amount: 8_450, dueAt: now + 3 * DAY, memo: 'Electricity, November' })
    await a.ok('POST', '/api/bills', { payeeId: rent, amount: 120_000, dueAt: now + 6 * DAY, memo: 'Rent, December' })
    const id = await a.byHand({ kind: 'payment', purpose: 'spend', payeeId: rent, amount: 90_000, memo: 'Deposit' })
    return `payment ${id}: ${await settled(a, id, ['done', 'held', 'working'], 20_000)}`
  })
  await step(who, 'goal in dollars', async () => { await a.instruction('goal', { name: 'Emergency fund', target: 1_000_000, date: isoIn(200) }, {}) })
  await step(who, 'ask a question in dollars', async () => {
    // Ask is asked only where a scripted stand-in answers (an isolated test stack). On any other stack, the owner's review build among
    // them, POST /api/ask calls a real model on the owner's allowance and sends it this household's figures: the seed never does that.
    // It fails closed: a stack that does not say which provider answers is treated as a real one, and the step is recorded as skipped.
    const ai = (await a.ok('GET', '/api/session')).ai as { provider?: string; model?: string } | undefined
    if (ai?.provider !== 'scripted') throw new Skipped(`Ask on this stack is answered by ${ai?.provider && ai.provider !== 'none' ? `a real model (${ai.provider}${ai.model ? `, ${ai.model}` : ''})` : 'no scripted stand-in'}: the seed asks it nothing. Ask a question yourself if you want one on this household's record.`)
    const r = await a.ok('POST', '/api/ask', { question: 'How much do I have free to use?' })
    return `conversation ${String(r.conversationId)}: ${r.answer ? 'answered' : String(r.refusal ?? 'no answer').slice(0, 90)}`
  })
}

// ================================================================================================ SHARED
/**
 * A workspace and its members, in the order the rules need: the workspace, the members asked for (any role with authority waits out
 * the protection delay), then, once their authority applies, the signing policy (it needs members who may sign to exist first).
 */
async function workspaceWith(who: string, wsKey: string, owner: Person, name: string, opening: J, members: [Person, string][], policy: J): Promise<string | null> {
  await step(who, 'workspace created', async () => {
    await owner.actor.stepUp()
    const w = await owner.actor.ok('POST', '/api/workspaces', { name })
    file.workspaces[wsKey] = String(w.id); owner.rec.workspaceId = String(w.id)
    await owner.actor.ok('POST', '/api/household', await complete(owner.actor, opening))
    return `workspace ${String(w.id)}`
  })
  const ws = file.workspaces[wsKey]
  if (!ws) return null
  await step(who, 'members asked for', async () => {
    await openWorkspace(owner, ws)
    await owner.actor.stepUp()
    for (const [m, role] of members) await owner.actor.ok('POST', '/api/workspace/members', { handle: m.rec.handle, role })
    return members.map(([m, r]) => `${m.rec.handle} as ${r}`).join(', ')
  })
  await step(who, 'authority applied', async () => {
    await openWorkspace(owner, ws)
    if (!(await waitForRoles(owner.actor, Object.fromEntries(members.map(([m, r]) => [m.rec.handle, r]))))) throw new Waiting(`members' authority waits out the protection delay (${Math.round(caps.protectionMs / 3600_000)} hours here); run the seed again after it`)
  })
  if (prior(who, 'authority applied')?.status !== 'done') return null
  await step(who, 'signing policy', async () => { await openWorkspace(owner, ws); await owner.actor.stepUp(); await owner.actor.ok('POST', '/api/workspace/policy', policy); return JSON.stringify(policy) })
  return prior(who, 'signing policy')?.status === 'done' ? ws : null
}

async function seedShared(): Promise<void> {
  const who = 'shared'
  const owner = await ensure({ key: 'shared.owner', kind: 'shared', role: 'owner of a shared workspace', handle: 'demo.shared', displayName: 'Kavya Menon' })
  const admin = await ensure({ key: 'shared.admin', kind: 'shared', role: 'admin of the shared workspace', handle: 'demo.shared.admin', displayName: 'Rohit Menon' })
  const member = await ensure({ key: 'shared.member', kind: 'shared', role: 'member (operator) of the shared workspace', handle: 'demo.shared.member', displayName: 'Tara Menon' })
  const ws = await workspaceWith(who, 'shared', owner, 'Menon family home', { opening: { bank: 40_000_000 }, profile: { income: 12_000_000 } }, [[admin, 'admin'], [member, 'operator']], { signers: 2, makerChecker: false })
  if (!ws) return
  await step(who, 'a payment done, and one waiting for a second approval', async () => {
    const o = await openWorkspace(owner, ws); const m = await openWorkspace(member, ws); await openWorkspace(admin, ws)
    const school = await o.payee('Greenfield School', 'greenfield.school@upi', 'other')
    const done = await prepare(m, { kind: 'payment', purpose: 'spend', payeeId: school, amount: 300_000, memo: 'Bus fee (prepared by Tara, signed by two)' })
    await sign(owner.actor, done.approvalId, done.docHash)
    const second = await sign(admin.actor, done.approvalId, done.docHash)
    const waiting = await prepare(m, { kind: 'payment', purpose: 'spend', payeeId: school, amount: 600_000, memo: 'Term fee (waits for a second approval)' })
    const first = await sign(owner.actor, waiting.approvalId, waiting.docHash)
    return { note: `first payment ${second.complete ? 'complete' : 'NOT complete'} (${second.signed} of ${second.required}); second payment has ${first.signed} of ${first.required} signatures`, ids: { waitingApproval: waiting.approvalId } }
  })
}

// ================================================================================================ BUSINESS
async function seedBusiness(): Promise<void> {
  const who = 'business'
  const owner = await ensure({ key: 'business.owner', kind: 'business', role: 'owner of the business workspace', handle: 'demo.business', displayName: 'Sanjay Kulkarni' })
  const a1 = await ensure({ key: 'business.approver1', kind: 'business', role: 'approver', handle: 'demo.business.priya', displayName: 'Priya Desai' })
  const a2 = await ensure({ key: 'business.approver2', kind: 'business', role: 'approver', handle: 'demo.business.imran', displayName: 'Imran Sheikh' })
  const adm = await ensure({ key: 'business.admin', kind: 'business', role: 'admin', handle: 'demo.business.farah', displayName: 'Farah Qureshi' })
  const op = await ensure({ key: 'business.operator', kind: 'business', role: 'operator (prepares, cannot sign)', handle: 'demo.business.neha', displayName: 'Neha Patil' })
  const viewer = await ensure({ key: 'business.viewer', kind: 'business', role: 'viewer (looks only)', handle: 'demo.business.kabir', displayName: 'Kabir Nair' })
  // one signer to ₹25,000; two from there; three from ₹1,00,000; whoever prepares a request cannot sign it (so four members who may sign are needed for three signatures)
  const ws = await workspaceWith(who, 'business', owner, 'Lakeview Traders', { opening: { bank: 250_000_000 }, profile: { income: 90_000_000 } },
    [[adm, 'admin'], [a1, 'approver'], [a2, 'approver'], [op, 'operator'], [viewer, 'viewer']], { signers: 1, makerChecker: true, bands: [{ fromPaise: 2_500_000, signers: 2 }, { fromPaise: 10_000_000, signers: 3 }] })
  if (!ws) return
  const o = await openWorkspace(op, ws); const ow = await openWorkspace(owner, ws); await openWorkspace(adm, ws); await openWorkspace(a1, ws); await openWorkspace(a2, ws); await openWorkspace(viewer, ws)
  // an operator prepares; a payee is added by the owner (an operator may not)
  const payee = (name: string, handle: string): Promise<string> => ow.payee(name, handle, 'other')
  await step(who, 'queue: executed (one signer)', async () => { const x = await payee('Print Works', 'printworks@upi'); const r = await prepare(o, { kind: 'payment', purpose: 'spend', payeeId: x, amount: 800_000, memo: 'Printing, executed on one signature' }); const s = await sign(owner.actor, r.approvalId, r.docHash); return `${s.signed} of ${s.required}, complete ${s.complete}` })
  await step(who, 'queue: waiting for a first approval', async () => { const x = await payee('Cotton Mills', 'cottonmills@upi'); const r = await prepare(o, { kind: 'payment', purpose: 'spend', payeeId: x, amount: 6_000_000, memo: 'Fabric, nobody has signed' }); return { ids: { approval: r.approvalId } } })
  await step(who, 'queue: waiting for a second approval', async () => { const x = await payee('Dye House', 'dyehouse@upi'); const r = await prepare(o, { kind: 'payment', purpose: 'spend', payeeId: x, amount: 4_000_000, memo: 'Dyes, one of two signatures' }); const s = await sign(owner.actor, r.approvalId, r.docHash); return { note: `${s.signed} of ${s.required}`, ids: { approval: r.approvalId } } })
  await step(who, 'queue: signed by three, held for a new payee', async () => { const x = await payee('Steel Traders', 'steeltraders@upi'); const r = await prepare(o, { kind: 'payment', purpose: 'spend', payeeId: x, amount: 15_000_000, memo: 'Racks, three signatures, first payment to a new payee' }); await sign(owner.actor, r.approvalId, r.docHash); await sign(a1.actor, r.approvalId, r.docHash); const s = await sign(a2.actor, r.approvalId, r.docHash); return `${s.signed} of ${s.required}, complete ${s.complete}` })
  await step(who, 'queue: refused by the payee bank', async () => { const x = await payee('Declined Supplier', 'decline@paper'); const r = await prepare(o, { kind: 'payment', purpose: 'spend', payeeId: x, amount: 500_000, memo: 'Refused by the payee bank' }); const s = await sign(owner.actor, r.approvalId, r.docHash); return `${s.signed} of ${s.required}` })
  await step(who, 'queue: cancelled before anyone signed', async () => { const x = await payee('Packaging Co', 'packaging@upi'); const r = await prepare(o, { kind: 'payment', purpose: 'spend', payeeId: x, amount: 2_000_000, memo: 'Cancelled by its maker' }); await o.ok('POST', `/api/approvals/${r.approvalId}/cancel`); return { ids: { approval: r.approvalId } } })
  await step(who, 'queue: expired', async () => {
    const earlier = prior(who, 'queue: expired')?.ids?.approval
    if (earlier) { const open = ((await ow.ok('GET', '/api/approvals/open')).approvals as J[]).some((x) => x.id === earlier); if (!open) return { note: 'no longer open: it lapsed after ten minutes', ids: { approval: earlier } }; throw new Waiting(`approval ${earlier} still open; it lapses after ten minutes. Run the seed again later.`, { approval: earlier }) }
    const x = await payee('Courier Co', 'courier@upi'); const r = await prepare(o, { kind: 'payment', purpose: 'spend', payeeId: x, amount: 1_200_000, memo: 'Left unsigned until it expired' })
    deadlines.push(stackNow() + 10 * 60_000 + 30_000)
    throw new Waiting(`approval ${r.approvalId} lapses after ten minutes unsigned${clockFile ? ' (the test clock is moved there once, at the end of the run)' : ''}; run the seed again to record it`, { approval: r.approvalId })
  })
}

// ================================================================================================ FREELANCE
async function provisionWallet(a: Actor): Promise<void> {
  await a.stepUp()
  await a.ok('POST', '/api/vault/setup', { origin })
  const j = await a.act('provision')
  if (j.result?.outcome !== 'executed') throw new Error(`provision ${String(j.status)} ${String(j.error ?? '')}`)
}
async function seedFreelance(): Promise<void> {
  const who = 'freelance'
  const worker = await ensure({ key: 'freelance.worker', kind: 'freelance', role: 'worker (client of the other account too)', handle: 'demo.freelance', displayName: 'Anika Shah' })
  const client = await ensure({ key: 'freelance.client', kind: 'freelance', role: 'client (worker for the other account too)', handle: 'demo.freelance.client', displayName: 'Vikram Rao' })
  // paper: the worker's jobs in their states (the design fixture's steps), and the same for the client as a worker of the other
  await step(who, 'paper jobs: worker', async () => {
    const { paperEscrowStates } = await import('./lib/demo-steps.ts')
    await paperEscrowStates(worker.actor, stackNow(), { clientName: 'Vikram Rao', testStack: caps.testStack })
    const job = await worker.actor.openPaperJob({ title: 'Brand guidelines for Rao Foods', client: 'Rao Foods', milestones: [{ title: 'Logo', amount: 800_000 }, { title: 'Guidelines document', amount: 1_200_000 }] })
    const first = (((await worker.actor.ok('GET', '/api/earn')).jobs as J[]).find((j) => j.id === job.id)?.milestones as J[])?.[0]
    if (first) { await worker.actor.ok('POST', `/api/earn/milestones/${String(first.id)}/submit`, { evidence: 'Logo files and usage sheet shared on 26 November.' }); await worker.actor.ok('POST', `/api/earn/milestones/${String(first.id)}/client`, { decision: 'accept' }) }
    return 'jobs: in review, refund asked, disputed, split by the mediator, delivery date, one accepted and paid'
  })
  await step(who, 'paper jobs: client as worker', async () => {
    await client.actor.openPaperJob({ title: 'Quarterly books for Anika Shah Design', client: 'Anika Shah Design', milestones: [{ title: 'Books closed', amount: 900_000 }] })
  })
  // the chain: both wallets, then the states
  await step(who, 'wallets on the chain', async () => {
    await provisionWallet(worker.actor); await provisionWallet(client.actor)
  })
  if (prior(who, 'wallets on the chain')?.status !== 'done') return
  await step(who, 'chain jobs: offered, lapsing, waiting for each side, funded; and the other way round', async () => {
    const { earnStatesOnChain } = await import('./lib/demo-steps.ts')
    await worker.actor.stepUp()
    const r = await earnStatesOnChain(worker.actor, client.actor, { ashaHandle: worker.rec.handle, rohanHandle: client.rec.handle, slug: 'demo-freelance' })
    return { note: `the offer "Certified weights" lapses at ${r.lapsesAt ?? '(unknown)'}`, ids: r.ids }
  })
  await step(who, 'chain jobs: delivered and paid, and released back to the client', async () => {
    const created = await worker.actor.ok('POST', '/api/earn/chain/jobs', { key: 'demo-freelance-paid-and-returned', title: 'Allocation for the trust', clientHandle: client.rec.handle, problem: { kind: 'helix' }, milestones: [{ title: 'Delivered and paid', amount: 10_000, deliverWithinHours: 48, validForHours: 24 }, { title: 'Released back to the client', amount: 6_000, deliverWithinHours: 48, validForHours: 24 }] })
    const [paid, back] = (created.milestones as { id: string }[]).map((m) => m.id) as [string, string]
    const at = (id: string, what: string) => `/api/earn/chain/milestones/${id}/${what}`
    await worker.actor.signed(at(paid, 'quote')); await worker.actor.signed(at(back, 'quote'))
    await client.actor.ok('GET', '/api/earn/chain'); await client.actor.stepUp()
    await client.actor.signed(at(paid, 'fund')); await client.actor.signed(at(back, 'fund'))
    await worker.actor.ok('GET', '/api/earn/chain')
    await worker.actor.signed(at(paid, 'deliver'))
    await worker.actor.signed(at(back, 'release'))
    return { ids: { paid, back } }
  })
}

// ================================================================================================ SEPARATE
async function seedSeparate(): Promise<void> {
  const who = 'separate'
  const p = await ensure({ key: who, kind: 'separate', role: 'an unrelated owner (isolation)', handle: 'demo.separate', displayName: 'Zoya Khan' })
  await step(who, 'a household of its own', async () => {
    const pid = await p.actor.payee('Isolation Test Payee', 'isolation.only@upi', 'other')
    await p.actor.ok('POST', '/api/bills', { payeeId: pid, amount: 123_400, dueAt: stackNow() + 4 * DAY, memo: 'Only Zoya sees this bill' })
  })
}

/** Isolation: the unrelated owner sees none of the others' payees, bills, workspaces or activity. */
async function checkIsolation(): Promise<void> {
  const sep = people.get('separate')
  if (!sep) return
  await step('separate', 'isolation: sees nothing of the others', async () => {
    const a = sep.actor
    const text = JSON.stringify([(await a.ok('GET', '/api/payees')), (await a.ok('GET', '/api/bills')), (await a.ok('GET', '/api/workspaces')), (await a.ok('GET', '/api/activity?limit=200')), (await a.ok('GET', '/api/earn')), (await a.ok('GET', '/api/programs'))])
    const leaks = Object.values(file.people).filter((r) => r.handle !== sep.rec.handle && (text.includes(r.handle) || (r.userId && text.includes(r.userId)))).map((r) => r.handle)
    for (const [k, w] of Object.entries(file.workspaces)) if (text.includes(w)) leaks.push(`workspace ${k}`)
    if (leaks.length) throw new Error(`the unrelated owner sees: ${leaks.join(', ')}`)
    return 'checked payees, bills, workspaces, activity, earn and instructions for every other handle, user id and workspace id: none appears'
  })
}

/** What each seeded account now holds, counted through the API: a second run must not change these. */
async function countRecords(): Promise<void> {
  for (const [key, p] of people) {
    const a = p.actor
    const n = async (path: string, pick: (j: J) => unknown): Promise<number> => { try { const v = pick(await a.ok('GET', path)); return Array.isArray(v) ? v.length : 0 } catch { return -1 } }
    file.counts[key] = {
      actions: await n('/api/activity?limit=500', (j) => j.actions), payees: await n('/api/payees', (j) => j.payees ?? j), bills: await n('/api/bills', (j) => j.bills ?? j),
      programs: await n('/api/programs', (j) => j.programs), earnJobs: await n('/api/earn', (j) => j.jobs), subscriptions: await n('/api/subscriptions', (j) => j.subscriptions),
    }
  }
  save()
}

function writeAccess(): void {
  const rows = Object.entries(file.people).map(([k, r]) => `| ${k} | ${r.kind} | ${r.handle} | ${r.displayName} | ${r.role} |`).join('\n')
  const ledger = Object.entries(file.ledger).map(([k, s]) => `| ${k} | ${s.status} | ${s.note.replace(/\|/g, '/').slice(0, 140)} |`).join('\n')
  const text = `# Demo accounts: how to sign in and what each can do

Made by \`scripts/demo-seed.ts\` on ${file.createdAt.slice(0, 10)} against ${file.base} (relying-party origin ${file.origin}). Practice money only.
**No secret is in this file.** Every password, software-passkey key and saved recovery code is in \`${out}\` (git-ignored, mode 600). Open it yourself; do not paste it anywhere.

## Sign in

Open ${file.origin} (the name \`localhost\`, not 127.0.0.1: a passkey belongs to the name of the site), choose **Sign in**, and enter the handle below and the account's password from the file.

| Key | Kind | Handle | Name | Role |
|---|---|---|---|---|
${rows}

**first-time** is not made by the script: create it yourself on the first screen (Create an account) to see a first visit: sign-up (name, email, password), the optional device step ("Faster, more secure access", "Not now" is allowed), then "Open the household" with the example figures. Home then lists what is left to finish (the passkey, the on-chain wallet, a first instruction); every page shows its empty state with the one action that fills it; Activity, Statement, Earn and Protect have nothing to list; Ask has no conversations.

## What signing in with the password can and cannot do (SECURITY.md section 8, 8k)

- It can **look at everything**, set up the household, and prepare work (a payee, a bill, a payment, an instruction) for a passkey to approve.
- It **approves nothing.** Every approval is a passkey's signature over the exact terms. Pressing Approve in a password session asks for a passkey.
- It cannot weaken a protection (a lower floor, a shorter wait on new payees), pause or revoke a protective instruction, acknowledge a notice of a change to who can act, add or remove a passkey beside another, or make new saved codes.
- The seed approved everything with each account's **software passkey**, a key kept in the file. It is not a device in anyone's hand.

## How to add your own device, and what it may do

1. Sign in with the password. Open **Security**, choose **Add a device**, and follow the browser's prompt (a fingerprint, Face ID, a device PIN, a phone or a security key).
2. An account with no passkey of its own in hand: the first device needs only the password again within five minutes. The seeded accounts already have the software passkey, so **a further device needs a confirmation by a passkey that can approve**. A person cannot give it; the script can (it holds the key). So to try a device of your own on a seeded account, make a new account by hand instead (the "first-time" one): its first device needs only the password.
3. A passkey added beside another **cools off for 24 hours** (seconds on a test stack). In its cool-off it can approve only up to ₹10,000 (or the same figure in the household's currency), and it cannot loosen a protection, give a member authority, add a signer or make new saved codes. After the cool-off it can do what the first can.

\`returning\` has a second software passkey in its cool-off, so the banner and the refusals can be read.

## What was made, and what is waiting

| Step | Status | Note |
|---|---|---|
${ledger}

"waiting" means time must pass (a member's authority waits out the protection delay, a payment on hold waits for its day, a resting order stands until its time): run the seed again later and it completes the step. "skipped" means the base cannot make that state (the reason is in the note); it is never faked.
`
  writeFileSync(join(dirname(out), 'DEMO-ACCESS.md'), text)
}

// ================================================================================================ main
caps = await readCaps()
log(`stack ${base}, origin ${origin}; presentation ${caps.presentation}; protection delay ${Math.round(caps.protectionMs / 1000)} s; clock file ${clockFile ? 'yes' : 'no'}; time travel ${timeTravel ? 'yes' : 'no'}`)
const run: Record<Kind, () => Promise<void>> = { returning: seedReturning, dollar: seedDollar, shared: seedShared, business: seedBusiness, freelance: seedFreelance, separate: seedSeparate }
for (const k of KINDS) if (only.includes(k)) { try { await run[k]() } catch (e) { tally.failed++; log(`FAILED  ${k}: ${e instanceof Error ? e.message : String(e)}`); save() } }
if (clockFile && deadlines.length) {
  log(`moving the test clock once, to ${new Date(Math.max(...deadlines)).toISOString()}, so what was waiting can end (the wallet service keeps real time: its steps are done)`)
  await sleep(12_000) // a part-filled order fills its first level on the venue's next passes before its time comes
  moveClockTo(Math.max(...deadlines))
  await sleep(6_000)
  for (const k of KINDS) if (only.includes(k) && ['returning', 'business'].includes(k)) { try { await run[k]() } catch (e) { tally.failed++; log(`FAILED  ${k} (second pass): ${e instanceof Error ? e.message : String(e)}`); save() } }
}
await checkIsolation()
await countRecords()
writeAccess()
log(`finished: ${tally.done} done, ${tally.already} already done, ${tally.waiting} waiting, ${tally.skipped} skipped, ${tally.failed} failed. Credentials and the ledger are in ${out} (mode 600); the access guide is ${join(dirname(out), 'DEMO-ACCESS.md')}.`)
process.exit(tally.failed ? 1 : 0)
