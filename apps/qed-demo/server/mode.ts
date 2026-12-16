/**
 * The money mode (R17, docs/handoff/r17/ADR-1-money-mode.md, decisions 1 to 3 and amendments): ONE setting, QED_MONEY_MODE, `paper`
 * (absent means paper), `sandbox` or `live`, and ONE table that says what each mode offers. No other file tests the mode by name:
 * it asks this module (server/mode.r17-mode.test.ts scans for a comparison and fails on one). loadConfig reads the setting once
 * (core.ts); the API and the engine declare it to the database like the deployment context and the second to start refuses a
 * mismatch (server/deployment.ts).
 *
 * This stage holds: the table, the one refusal function fed by one list of test-only settings (a new one is one line), and the
 * registry where each money flow and outside service declares what a mode offers. Later lanes register their rows; they do not
 * add a second place that reads the mode.
 */
import { deploymentMode } from '../shared/deployment-mode.ts'
/** What the store functions need of a database: server/core.ts Db has it, and so has a plain SQLite file (server/store-mode-file.ts). No import of core: the wallet service reads this module too. */
export interface StoreGet { get<T = unknown>(sql: string, ...params: unknown[]): T | undefined }
export interface StoreRead extends StoreGet { all<T = unknown>(sql: string, ...params: unknown[]): T[] }
export interface StoreWrite extends StoreRead { run(sql: string, ...params: unknown[]): unknown; tx<T>(fn: () => T): T }
import { PRODUCTION_WAIT_SEC } from './production-waits.ts'

export type MoneyMode = 'paper' | 'sandbox' | 'live'
export const MODES: readonly MoneyMode[] = ['paper', 'sandbox', 'live']
type Env = Record<string, string | undefined>

/** QED_MONEY_MODE, read once (loadConfig). Absent or empty: paper. Anything else stops the start with the reason. */
export function parseMoneyMode(env: Env): MoneyMode {
  const raw = env.QED_MONEY_MODE
  if (raw === undefined || raw === '') return 'paper'
  if ((MODES as readonly string[]).includes(raw)) return raw as MoneyMode
  throw new Error(`Configuration: QED_MONEY_MODE must be "paper" (practice money, the default), "sandbox" (test money) or "live" (real money); it was "${raw.slice(0, 20)}".`)
}

/** The mode a stored declaration names; a record written before the mode existed ran as paper. */
export const modeOfRecord = (v: unknown): MoneyMode => ((MODES as readonly unknown[]).includes(v) ? (v as MoneyMode) : 'paper')

// ------------------------------------------------------------------------------------------------ test-only settings
/**
 * Every setting that exists to test or demonstrate, for the SERVER (the wallet service's own switches are its lane's). A test-only setting is
 * allowed only on a local installation and in paper and sandbox, never under a public origin, never in live. A delay is a SHORTENER only
 * when it is shorter than the production wait (`productionSec`): a value that equals or lengthens it changes nothing a person relies on, and the
 * browser suite sets the production values under a public origin (browser/tests/wallet-first-run.spec.ts), so that case is not refused there.
 * In live every one is refused by name whatever its value. A new test-only setting is one line here.
 */
export interface TestOnlySetting {
  name: string
  why: string
  /** Whose setting it is: only `server` ones are enforced by loadConfig in this stage; the others are listed so that none can be added unclassified (stage 2 enforces them). */
  scope: 'server' | 'wallet' | 'supervisor'
  /** The setting is set in a way the code honours AND it weakens something (live refuses it by name when it is). */
  isSet: (env: Env) => boolean
  /** Under a public context, in paper and sandbox: does this value weaken what production does? A wait is weakened by a SHORTER value; the quote's life by ANY other value. */
  weakens: (env: Env) => boolean
}
const nonEmpty = (name: string) => (env: Env): boolean => (env[name] ?? '') !== ''
/** The number the code itself reads (Number(...)): only a finite positive one changes anything; a unit suffix, a sign, a blank is read as nothing. */
const positive = (env: Env, name: string): number | null => { const v = Number(env[name]); return Number.isFinite(v) && v > 0 ? v : null }
const flag = (name: string, why: string, value = '1', scope: TestOnlySetting['scope'] = 'server'): TestOnlySetting => ({ name, why, scope, isSet: (env) => env[name] === value, weakens: (env) => env[name] === value })
const named = (name: string, why: string, scope: TestOnlySetting['scope'] = 'server'): TestOnlySetting => ({ name, why, scope, isSet: nonEmpty(name), weakens: nonEmpty(name) })
/** A wait: a shorter value than production weakens it. */
const wait = (name: string, productionSec: number, why: string, scope: TestOnlySetting['scope'] = 'server'): TestOnlySetting => ({ name, why, scope, isSet: nonEmpty(name), weakens: (env) => { const v = positive(env, name); return v !== null && v < productionSec } })
export const DELAY_SHORTENERS: readonly TestOnlySetting[] = [
  wait('QED_PROTECTION_DELAY_SEC', PRODUCTION_WAIT_SEC.protection, 'it shortens the 72-hour wait before a change that lowers protection'),
  wait('QED_RECOVERY_DELAY_SEC', PRODUCTION_WAIT_SEC.recovery, 'it shortens the 72-hour wait before a recovery can add a passkey'),
  wait('QED_COOL_OFF_SEC', PRODUCTION_WAIT_SEC.coolOff, 'it shortens the 24-hour limit on a new passkey'),
  wait('QED_DELETION_DELAY_SEC', PRODUCTION_WAIT_SEC.deletion, 'it shortens the 7-day wait before a deletion'),
  // the quote's life is the other way round: a LONGER life lets a stale rate be taken, so any value but production weakens
  { name: 'QED_QUOTE_TTL_SEC', why: 'it changes how long a quote lasts (a longer life lets a stale rate be taken)', scope: 'server', isSet: nonEmpty('QED_QUOTE_TTL_SEC'), weakens: (env) => { const v = positive(env, 'QED_QUOTE_TTL_SEC'); return v !== null && v !== PRODUCTION_WAIT_SEC.quoteTtl } },
  wait('QED_NEW_PAYEE_HOLD_SEC', PRODUCTION_WAIT_SEC.newPayeeHold, 'it shortens the wait on a payment to a new payee'),
]
const raised = (name: string, defaultValue: number, why: string): TestOnlySetting => ({ name, why, scope: 'server', isSet: (env) => { const v = positive(env, name); return v !== null && v > defaultValue }, weakens: (env) => { const v = positive(env, name); return v !== null && v > defaultValue } })
export const TEST_ONLY_SETTINGS: readonly TestOnlySetting[] = [
  ...DELAY_SHORTENERS,
  flag('QED_TEST_STACK', 'it unlocks a clock offset, the scripted model, shortened waits, stand-ins and a higher request limit'),
  flag('QED_AI_PROVIDER', 'the scripted model answers Ask with a script, not a model', 'scripted'),
  flag('QED_DELIVERY', 'the outbox shows every message, reset links included, on a developer page', 'outbox'),
  named('QED_AI_SCRIPT', 'it names the scripted model\'s replies'),
  named('QED_TEST_CLOCK_FILE', 'it moves the clock from a file'),
  named('QED_TEST_SYNTHETIC_NAV_FILE', 'it feeds prices from a file'),
  named('QED_TEST_SYNTHETIC_PAUSE_FILE', 'it pauses or freezes the price feed from a file'),
  named('QED_TEST_SYNTHETIC_PRICES_FILE', 'it sets prices from a file'),
  named('QED_TEST_SYNTHETIC_FREEZE_FILE', 'it republishes each price unchanged from a file'),
  flag('QED_TEST_SEED_D234', 'it seeds test data'),
  flag('QED_TEST_CNHK_FREEZE', 'it freezes the China and Hong Kong prices'),
  flag('QED_TEST_CNHK_CALENDAR_OPEN', 'it treats days after the market calendar\'s end as open'),
  named('QED_TEST_FORCE_INTENT', 'it forces the scripted model to propose an action'),
  named('QED_TEST_POSTGRES', 'the test kit points the tests at a PostgreSQL test server on this computer (server/db-kit.ts)'),
  named('QED_TEST_POSTGRES_PASSWORD_FILE', 'the test kit reads the test server\'s password from this file (server/db-kit.ts)'),
  named('QED_TEST_POSTGRES_PASSWORD', 'the test kit takes the test server\'s password from here (server/db-kit.ts)'),
  named('QED_DB_ENGINE', 'the test kit and openDb give PostgreSQL instead of SQLite (server/db-engine.ts): an evidence run, not a setting of any installation'),
  named('QED_KIT_RUN', 'the test kit names the run a store path\'s database belongs to, for the processes a test starts (server/db-kit.ts openPathDb)'),
  named('QED_RATCHET_INIT', 'the database ratchets write a baseline that does not exist yet (server/db-ratchet-scan.ts); no installation sets it'),
  named('QED_POSTMARK_URL', 'it points email at a stand-in'),
  named('QED_GOOGLE_ISSUER', 'it points sign-in at a stand-in issuer'),
  raised('QED_REQUESTS_PER_MINUTE', 1500, 'it raises the request limit above 1,500 a minute'),
  raised('QED_COST_MS_PER_MINUTE', 20_000, 'it raises the cost budget above 20,000 ms a minute'),
  // the wallet service's and the supervisor's switches (enforced by processMode in those processes). Each is refused only where it moves away from the DOCUMENTED production value
  // (docs/DEPLOY.md, .env.example): the production values themselves must still start the wallet service under a public origin.
  wait('QED_RAIL_ACCOUNT_DELAY_S', 72 * 3600, 'the wallet service shortens the owner account\'s 72-hour delay', 'wallet'), wait('QED_RAIL_ACCOUNT_RECOVERY_DELAY_S', 72 * 3600, 'the wallet service shortens the owner account\'s 72-hour recovery delay', 'wallet'),
  flag('QED_RAIL_ALLOW_FAULTS', 'the wallet service injects faults', '1', 'wallet'), named('QED_RAIL_FAULT', 'the wallet service injects a named fault', 'wallet'),
  flag('QED_RAIL_BOUNTY_CONTROLS', 'the wallet service offers refutable bounties', '1', 'wallet'), flag('QED_RAIL_BOUNTY_AUTO', 'the wallet service stops settling bounties by itself (on by default)', '0', 'wallet'),
  wait('QED_RAIL_BOUNTY_REVEAL_DELAY_S', 60, 'the wallet service shortens a bounty\'s 60-second reveal delay', 'wallet'), wait('QED_RAIL_BOUNTY_CONTEST_S', 300, 'the wallet service shortens a bounty\'s 300-second contest window', 'wallet'),
  flag('QED_RAIL_OWNER_ACCOUNT_BUILD', 'the wallet service runs an unreviewed owner-account build', 'unreviewed', 'wallet'), flag('QED_RAIL_COSIGNER', 'the co-signer runs inside the wallet service\'s own process', 'in-process', 'wallet'),
  { name: 'QED_RAIL_CONFIRMATIONS', why: 'the wallet service waits for fewer than the 2 confirmations it documents', scope: 'wallet', isSet: nonEmpty('QED_RAIL_CONFIRMATIONS'), weakens: (env) => { const v = positive(env, 'QED_RAIL_CONFIRMATIONS'); return v !== null && v < 2 } },
  flag('QED_RAIL_CONFIRM_MINE', 'the wallet service stops mining its own confirmations (on by default)', '0', 'wallet'),
  { name: 'QED_RAIL_FAUCET_OWNER_PAISE', why: 'the wallet service grants an owner more than the documented opening grant', scope: 'wallet', isSet: nonEmpty('QED_RAIL_FAUCET_OWNER_PAISE'), weakens: (env) => { const v = positive(env, 'QED_RAIL_FAUCET_OWNER_PAISE'); return v !== null && v > 1_000_000 } },
  { name: 'QED_RAIL_FAUCET_VAULT_PAISE', why: 'the wallet service grants a vault more than the documented opening grant', scope: 'wallet', isSet: nonEmpty('QED_RAIL_FAUCET_VAULT_PAISE'), weakens: (env) => { const v = positive(env, 'QED_RAIL_FAUCET_VAULT_PAISE'); return v !== null && v > 10_000_000 } },
  flag('QED_RAIL_ZK', 'the wallet service enables its zero-knowledge experiment', '1', 'wallet'),
  flag('QED_ALLOW_SHARED_USER', 'the supervisor lets the API and the engine run as the wallet service\'s user', '1', 'supervisor'),
]

// ------------------------------------------------------------------------------------------------------------ the table
export interface ModeRules {
  /** The words the interface shows beside money, or null where nothing says money is not real. */
  words: string | null
  /** Typed opening balances, and money added by hand (the two flows below are built from these). */
  openingBalancesTyped: boolean
  moneyInByHand: boolean
  /** Value that arrives from a paper counterparty or is made up (salary, interest, a paper escrow's client side, a paper refund): see LEDGER_SITES. */
  paperSources: boolean
  /** The command-line model client (it makes its own connections): paper, on a local installation only. */
  cliModel: boolean
  /** Which provider environment a money credential must belong to in this mode (server/environment-proof.ts): paper holds none, sandbox a test one, live a live one. */
  credentialEnvironment: 'test' | 'live' | null
  /** May this mode run on a local installation? live may not. */
  localInstallation: boolean
  /** live must be served at a public origin whose host ends in this. */
  publicHostSuffix: string | null
  /** The start checks live-preflight's requirements (server/live-preflight.ts). */
  preflight: boolean
  /** Settings that stop the start in this mode wherever it runs. */
  refusedSettings: readonly string[]
}
export const MODE_TABLE: Record<MoneyMode, ModeRules> = {
  paper: { words: 'Paper money', openingBalancesTyped: true, moneyInByHand: true, paperSources: true, cliModel: true, credentialEnvironment: null, localInstallation: true, publicHostSuffix: null, preflight: false, refusedSettings: [] },
  sandbox: { words: 'Test money', openingBalancesTyped: false, moneyInByHand: false, paperSources: false, cliModel: false, credentialEnvironment: 'test', localInstallation: true, publicHostSuffix: null, preflight: false, refusedSettings: ['QED_PRESENTATION'] },
  live: { words: null, openingBalancesTyped: false, moneyInByHand: false, paperSources: false, cliModel: false, credentialEnvironment: 'live', localInstallation: false, publicHostSuffix: '.tech', preflight: true, refusedSettings: ['QED_PRESENTATION', ...TEST_ONLY_SETTINGS.map((s) => s.name)] },
}
export const modeRules = (mode: MoneyMode): ModeRules => MODE_TABLE[mode]

/** The words for the mode, or null (what the interface is told, never guessed: GET /api/session). */
export const modeWords = (mode: MoneyMode): string | null => MODE_TABLE[mode].words

/** The names of the settings that are set and that this mode refuses wherever it runs (live: every test-only one and presentation mode). */
export function refusedSettingsSet(mode: MoneyMode, env: Env): string[] {
  const refused = MODE_TABLE[mode].refusedSettings
  return [...(refused.includes('QED_PRESENTATION') && env.QED_PRESENTATION === '1' ? ['QED_PRESENTATION'] : []), ...TEST_ONLY_SETTINGS.filter((s) => refused.includes(s.name) && s.isSet(env)).map((s) => s.name)]
}
/** Why the public origin does not fit this mode (live: it must be public, and its host must end in .tech), or null. */
export function originProblem(mode: MoneyMode, env: Env): string | null {
  const suffix = MODE_TABLE[mode].publicHostSuffix
  if (!suffix) return null
  const origin = (env.QED_PUBLIC_ORIGIN ?? '').trim()
  if (!origin) return `QED_MONEY_MODE=${mode} needs QED_PUBLIC_ORIGIN, the https:// origin the installation is served at, and its host must end in ${suffix}.`
  let host = ''
  try { host = new URL(origin).hostname.toLowerCase() } catch { /* an unreadable origin is refused by loadConfig in its own words */ }
  return host.endsWith(suffix) ? null : `QED_MONEY_MODE=${mode} needs a public origin whose host ends in ${suffix} (it was ${host || origin}).`
}

const RESERVED_LAST_LABELS = ['test', 'localhost', 'invalid', 'example']
const LOOPBACK_BINDS = ['127.0.0.1', '::1', 'localhost']
/** What the exception reads: the configuration as loadConfig built it, so the bind is the one the server really listens on (never a second parsing of QED_HOST). */
export interface ReservedInputs { host: string; publicOrigin: string | null; rpId: string | null; probeHosts: readonly string[]; redirectHosts: readonly string[]; linkOrigin: string }
const hostNameOf = (h: string): string => h.trim().toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '')
const loopbackOrReserved = (h: string): boolean => { const n = hostNameOf(h); return ['127.0.0.1', '::1', 'localhost'].includes(n) || RESERVED_LAST_LABELS.includes(n.split('.').pop()!) }
/**
 * THE one exception to "test-only settings are for a local installation only" (the lead's decision, R17 A8): a PUBLIC deployment context may carry them in
 * paper and sandbox ONLY when ALL of these hold. (i) The address the server really binds, cfg.host, is loopback: the image sets QED_HOST=0.0.0.0 and every
 * deployed installation listens beyond loopback, so none qualifies (an empty or padded QED_HOST stops the start in loadConfig, so this is never a guess).
 * (ii) A public origin IS set and its host's last label is test, localhost, invalid or example, the names RFC 2606 and RFC 6761 reserve: they can never resolve
 * on the internet, so no real person reaches such an origin. (iii) Every other host the installation answers for or names (the relying-party id, each extra
 * host, each redirect host, the link origin) is loopback or such a name too, so a real host cannot be smuggled in beside the reserved one. A proxy hop with no
 * public origin never qualifies. That lets a test exercise public-address behaviour with test switches; no real installation can use it. live never uses it.
 */
export function reservedTestContext(cfg: ReservedInputs): boolean {
  if (!LOOPBACK_BINDS.includes(cfg.host)) return false
  if (!cfg.publicOrigin) return false
  let originHost: string
  try { originHost = new URL(cfg.publicOrigin).hostname.toLowerCase() } catch { return false }
  if (!RESERVED_LAST_LABELS.includes(originHost.split('.').pop()!)) return false
  const others = [...(cfg.rpId ? [cfg.rpId] : []), ...cfg.probeHosts, ...cfg.redirectHosts]
  if (!others.every(loopbackOrReserved)) return false
  try { return loopbackOrReserved(new URL(cfg.linkOrigin).hostname) } catch { return false }
}
/** The command-line model client: only on a local installation, only in a mode whose row allows it (paper). Never under a public origin, with no exception. */
export const cliModelAllowed = (mode: MoneyMode, env: Env): boolean => MODE_TABLE[mode].cliModel && !deploymentMode(env).public

export interface Refusal { setting: string; why: string }
/**
 * THE refusal function (ADR-1 decision 3): every setting that this mode, on this installation, does not allow, each with its reason, all at once.
 * "Local" is the deployment rule (server/deployment.ts): no public origin, no proxy, a loopback bind. loadConfig throws the list at start.
 */
export function modeRefusals(mode: MoneyMode, env: Env, cfg?: ReservedInputs, scopes: readonly TestOnlySetting['scope'][] = ['server']): Refusal[] {
  const rules = MODE_TABLE[mode]
  const dep = deploymentMode(env), local = !dep.public
  const out: Refusal[] = []
  if (local && !rules.localInstallation) out.push({ setting: 'QED_MONEY_MODE', why: `QED_MONEY_MODE=${mode} is for a public installation only: set QED_PUBLIC_ORIGIN to its https:// origin. It cannot run on a local installation.` })
  const origin = local ? null : originProblem(mode, env)
  if (origin) out.push({ setting: 'QED_PUBLIC_ORIGIN', why: origin })
  for (const name of rules.refusedSettings.filter((n) => n === 'QED_PRESENTATION')) {
    if (env[name] === '1') out.push({ setting: name, why: `${name}=1 (presentation mode) generates every price and is allowed only in paper; in ${mode} it is refused.` })
  }
  const where = dep.public ? `${(env.QED_PUBLIC_ORIGIN ?? '').trim() ? 'a public origin' : 'a public installation'} (${dep.why})` : ''
  for (const s of TEST_ONLY_SETTINGS.filter((x) => scopes.includes(x.scope))) {
    if (!s.isSet(env)) continue
    // live: every one, by name. Elsewhere: not on a public installation; a delay only when it shortens the production wait.
    if (rules.refusedSettings.includes(s.name)) out.push({ setting: s.name, why: `${s.name} is refused in ${mode}: ${s.why}. Remove it.` })
    else if (!local && !(mode !== 'live' && cfg && reservedTestContext(cfg)) && s.weakens(env)) out.push({ setting: s.name, why: `${s.name} is for a local installation only (${s.why}); it is refused with ${where}. Remove it.` })
  }
  if (env.QED_AI_PROVIDER === 'claude-cli' && !rules.cliModel) out.push({ setting: 'QED_AI_PROVIDER', why: `QED_AI_PROVIDER=claude-cli starts the command-line model client, which makes its own connections; it is never used in ${mode}.` })
  return out
}
/** What loadConfig calls: throws one Configuration error that names every refused setting. */
export function assertModeAllowed(mode: MoneyMode, env: Env, cfg?: ReservedInputs): void {
  const r = modeRefusals(mode, env, cfg)
  if (r.length) throw new Error(`Configuration: ${r.map((x) => x.why).join(' Also: ')}`)
}

// -------------------------------------------------------------------------------------------------------- the registry
/** What one mode does with one flow or service: offered (and through what), or not, with the words a household sees once. */
export type FlowRule = { offered: true; via: 'typed' | 'simulator' | 'test-environment' | 'live-service' } | { offered: false; reason: string }
export interface MoneyFlow { id: string; kind: 'flow' | 'service'; words: string; modes: Record<MoneyMode, FlowRule> }
const registry = new Map<string, MoneyFlow>()
/** A later lane declares each money flow and outside service here, with a row for every mode; an id is declared once. */
export function registerFlow(f: MoneyFlow): void {
  if (registry.has(f.id)) throw new Error(`The money flow "${f.id}" is already registered.`)
  for (const m of MODES) if (!f.modes?.[m]) throw new Error(`The money flow "${f.id}" must say what it does in every mode (missing ${m}).`)
  registry.set(f.id, f)
}
export const flows = (): MoneyFlow[] => [...registry.values()]
export const flowRule = (id: string, mode: MoneyMode): FlowRule => {
  const f = registry.get(id)
  if (!f) throw new Error(`No money flow "${id}" is registered.`)
  return f.modes[mode]
}

/** The sentence a household sees when this mode does not offer the flow, or null when it does. */
export const flowRefusal = (id: string, mode: MoneyMode): string | null => { const r = flowRule(id, mode); return r.offered ? null : r.reason }

/** Said once, in plain words, where money is never typed (ADR-1 decision 2, A6). */
export const MONEY_ARRIVES_WORDS = 'In this mode money arrives only from a linked account or a pay-in.'
const byTable = (typed: (r: ModeRules) => boolean): Record<MoneyMode, FlowRule> =>
  Object.fromEntries(MODES.map((m) => [m, typed(MODE_TABLE[m]) ? { offered: true, via: 'typed' } : { offered: false, reason: MONEY_ARRIVES_WORDS }])) as Record<MoneyMode, FlowRule>
registerFlow({ id: 'opening-balances', kind: 'flow', words: 'Opening balances typed when a household is set up', modes: byTable((r) => r.openingBalancesTyped) })
registerFlow({ id: 'money-in-by-hand', kind: 'flow', words: 'Money added by hand, with no approval', modes: byTable((r) => r.moneyInByHand) })
// R17 CARDS (the lead, 10 Dec): the card programme through one issuer-processor (server/adapters, the card port). paper: its simulator; sandbox: its test
// environment, the key proved by the flavour's fixed host and then the provider's own read-only answer there (the adapter's CREDENTIAL_PROOF cites the page); live: closed.
// sandbox: the simulator, said as it is, until the framework's fixed-host proof is wired (a card processor's key proves nothing by its form, so it is refused today).
registerFlow({ id: 'card', kind: 'service', words: 'A card through a card issuer', modes: { paper: { offered: true, via: 'simulator' }, sandbox: { offered: true, via: 'simulator' }, live: { offered: false, reason: 'Cards are closed with real money: no card issuer has agreed to issue QED\'s cards yet.' } } })

// ----------------------------------------------------------------------------------------------- every site that posts to the ledger
/**
 * ADR-1 decision 2 and amendment A6, structurally, and ADR-1 decision 6 (the store knows its mode). EVERY site that calls the ledger's `post` is classified
 * here, by file and by the entry kind it posts, BY COUNTERPARTY and not by direction:
 *   own           every leg is on the closed list of own accounts (`ownAccount`): the bank account and its set-aside and goal accounts. Nothing else
 *   outside-paper any leg is outside the household, whichever way the value flows: a venue, a desk, an issuer, a payee, a faucet, the house (income,
 *                 expense, equity, clearing, trading and receivable accounts), another household. A purchase or a payment has such a leg as much as a salary
 *   partner       backed by a partner movement: none exists yet, so nothing is classed so and no posting can carry a partner reference
 * In a sandbox or live STORE the ledger itself (server/ledger.ts `post`) accepts only `own` kinds whose legs really are the household's own: nothing moves
 * until an adapter backs it. `refused` marks a site that ALSO refuses early in its own code with a worded sentence (a route's 409, a tick's skip); the ledger
 * refuses the rest as the backstop. A scan test (server/ledger-sites.r17-mode.test.ts) fails when a posting site or a kind is missing, so none can be added
 * unclassified. A few classes are judgements, marked "judgement".
 */
export type SiteClass = 'own' | 'outside-paper' | 'partner'
export interface SiteKind { cls: SiteClass; refused: boolean; why: string }
const own = (why: string): SiteKind => ({ cls: 'own', refused: false, why })
const out = (why: string, refused = false): SiteKind => ({ cls: 'outside-paper', refused, why })
export const LEDGER_SITES: Record<string, { count: number; kinds: Record<string, SiteKind> }> = {
  'server/bank.ts': { count: 4, kinds: {
    'income-salary': out('salary from the house (inc:salary)', true), 'loan-instalment': out('instalment to the lender (exp:interest)', true),
    'card-interest': out('interest to the card issuer (exp:interest)', true), 'savings-interest': out('interest from the bank (inc:interest)', true) } },
  'server/escrow.ts': { count: 1, kinds: { 'income-earn': out('the paper escrow pays the earner (inc:earn)', true) } },
  'server/owner.ts': { count: 2, kinds: { 'income-earn': out('earnings entered by hand (inc:earn)', true), 'paper-topup': out('money entered by hand (inc:other)', true), 'dispute-refund': out('a payee refunds (exp:spend)', true) } },
  'server/household.ts': { count: 1, kinds: { opening: out('typed opening balances (eq:opening)', true) } },
  'server/securities-books.ts': { count: 1, kinds: { coupon: out('an issuer pays a coupon (inc:interest)') } },
  'server/netting.ts': { count: 1, kinds: { netting: out('settling claims with other households (judgement: its legs are clearing accounts against other households)') } },
  'server/fx.ts': { count: 1, kinds: { 'fx-conversion': out('a desk converts at its rate and fee (trading and expense legs)') } },
  'server/exchange.ts': { count: 1, kinds: { 'fx-conversion': out('the exchange for every home converts at its rate and fee (trading and expense legs), as the desk in server/fx.ts does') } },
  'server/abroad.ts': { count: 2, kinds: { 'xb-payment': out('a payment abroad: the payee side and a fee (xb, exp:fees)'), 'xb-credited': out('credited to the payee abroad (xb to exp:abroad)') } },
  'server/goals.ts': { count: 1, kinds: { 'goal-release': own('the bank and the household\'s own set-aside account: both its own') } },
  'server/recon.ts': { count: 1, kinds: { 'payment-reversed': out('the rail returns a payment (clear:pay leg; judgement: it undoes the household\'s own earlier entry, but the counterparty is the rail)') } },
  'server/execute.ts': { count: 14, kinds: {
    'fund-purchase-paid': out('cash to the fund house (clear:mf)'), 'payment-sent': out('cash to a payee (clear:pay)'), 'payment-settled': out('a payment completes at the payee (clearing leg)'), 'payment-returned': out('a payment comes back from the rail (clear:pay)'),
    'fund-purchase-returned': out('a purchase comes back from the fund house (clear:mf)'), 'fund-units-allotted': out('units from the fund house (trade legs)'), buy: out('a purchase: the venue is the counterparty (trade legs)'),
    sell: out('a sale: the venue is the counterparty (trade and receivable legs)'), 'fund-units-redeemed': out('a redemption by the fund house (trade, recv:mf)'), 'fund-redemption-paid': out('the fund house pays (recv:mf)'), 'sale-settled': out('a venue settles a sale (recv)') } },
  'server/cn-hk-desk.ts': { count: 4, kinds: { buy: out('a purchase at a desk (trade legs)'), sell: out('a sale at a desk (trade, recv)'), 'sale-settled': out('a desk settles a sale (recv)'), 'fixture-holding': out('a holding from the desk\'s test path (trade leg)') } },
  'server/chain-books.ts': { count: 3, kinds: {
    'chain-grant': out('the faucet (grant equity account)'), 'chain-receipt': out('tokens received from outside the wallet (clearing)'), 'chain-escrow-earning': out('an escrow pays for work (clearing)'),
    'chain-conversion-in': out('a venue\'s conversion pays tokens in (trading)'), 'chain-conversion-out': out('tokens paid into a conversion (trading, expense)'), 'chain-payment': out('tokens paid out (expense)'),
    'chain-own-transfer': out('a move between the wallet\'s own places on the chain: the chain is the rail and the counterparty, and its accounts are not on the own list'),
    'chain-escrow-fund': out('tokens put into an escrow (judgement: the escrow contract is a counterparty, though its account is an asset)'), 'chain-escrow-settled': out('an escrow the household commissioned pays out (expense)'),
    'chain-escrow-refund': out('an escrow refunds (judgement: from the contract, a counterparty)'), 'chain-reversal': out('reverses an earlier chain entry; its legs mirror the original\'s, which are outside'), 'chain-closing': out('closes what the books held on a chain that is gone (equity leg)') } },
  'server/house-books.ts': { count: 1, kinds: { 'house-books': out('QED\'s own books, projected from the register of outside movements (judgement: they move only as those movements do, so they are refused with them)') } }, // R17 LEDGER lane (ADR-2 decision 2)
  // R17 ADAPTERS: the outbox posts the household entry of a money-moving call (writeMovement: the CALLER's own kind, written beside the row) and reverses it when the call never moves money (reverseCallEntry: the kind it reverses). It names no kind of its own; every kind it posts passes the ledger guard like any other site (ledgerRefusal at post time), so it opens no way round the own list.
  'server/outbox.ts': { count: 2, kinds: {} },
  // R17 K-EXAMPLE: the example household's months before today, written as it opens; the example is offered only on paper (startExample refuses it in
  // every other mode with its sentence), so each kind is refused early too
  'server/example-months.ts': { count: 10, kinds: {
    'income-salary': out('the example\'s past salary from the house (inc:salary)', true), 'loan-instalment': out('the example\'s past instalment to the lender (exp:interest)', true),
    'card-interest': out('the example\'s past card interest to the card issuer (exp:interest)', true), 'savings-interest': out('the example\'s past savings interest from the bank (inc:interest)', true),
    'card-purchase': out('the example\'s past card spending at a shop, on the card issuer\'s books (exp:spend, card)', true),
    'payment-sent': out('a past payment\'s cash to a payee (clear:pay)', true), 'payment-settled': out('a past payment completes at the payee (clearing leg)', true),
    'fund-purchase-paid': out('a past purchase\'s cash to the fund house (clear:mf)', true), 'fund-units-allotted': out('past units from the fund house (trade legs)', true),
    buy: out('a past purchase of shares: the exchange is the counterparty (trade legs)', true) } },
  'server/backup-fixture.ts': { count: 2, kinds: { income: out('test fixture: made-up salary'), spend: out('test fixture: spending (exp)') } },
  'server/spending-fixture.ts': { count: 6, kinds: { 'payment-settled': out('test fixture'), 'dispute-refund': out('test fixture'), spend: out('test fixture'), 'payment-sent': out('test fixture'), 'loan-instalment': out('test fixture') } },
  'server/stress-fixtures.ts': { count: 1, kinds: { buy: out('test fixture') } },
  'server/tax-fixture.ts': { count: 5, kinds: { buy: out('test fixture'), sell: out('test fixture'), transfer: out('test fixture: to the fund house'), 'fund-units-allotted': out('test fixture'), 'fund-units-redeemed': out('test fixture') } },
}
/** The class of an entry kind: outside-paper when any site that posts it is (one kind means one thing everywhere); null for an unknown kind. */
export function classOfKind(kind: string): SiteClass | null {
  const classes = new Set(Object.values(LEDGER_SITES).flatMap((x) => (x.kinds[kind] ? [x.kinds[kind]!.cls] : [])))
  return classes.has('outside-paper') ? 'outside-paper' : classes.has('own') ? 'own' : classes.has('partner') ? 'partner' : null
}
/**
 * The question a site asks BEFORE it posts (the early, worded refusal): the sentence it must refuse with in this mode, or null. An unclassified kind throws:
 * a site that is not in the table does not get to post by default. The ledger asks again, of the store's own mode, as the backstop (`ledgerRefusal`).
 */
export function paperSourceRefusal(mode: MoneyMode, kind: string): string | null {
  const c = classOfKind(kind)
  if (c === null) throw new Error(`The ledger entry kind "${kind}" is not classified in server/mode.ts LEDGER_SITES.`)
  return c === 'outside-paper' && !MODE_TABLE[mode].paperSources ? MONEY_ARRIVES_WORDS : null
}
/**
 * R4-2: "own" is a list of what IS allowed. The only accounts the household owns outright are QED's own partitions of one balance at one outside party: the bank
 * account and its earmarks (a set-aside or goal account). A fixed deposit, a card, a loan, a position and any chain account are money owed by, or held at, an
 * outside party, so they are NOT own. Everything not on this list is outside.
 */
export const ownAccount = (code: string): boolean => code === 'bank' || /^goal:/.test(code)
/**
 * THE ledger's guard (server/ledger.ts `post`): in a store whose mode refuses outside value, a posting is accepted only if its kind is classified `own` AND every one
 * of its legs really is on the closed list of own accounts (`ownAccount`: the bank account and its earmarks; the accounts are read, not the label). No partner movement reference exists yet, so nothing else is
 * accepted. Returns the refusal sentence, or null.
 */
export function ledgerRefusal(mode: MoneyMode, kind: string, legs: readonly { code: string; kind: string }[]): string | null {
  if (MODE_TABLE[mode].paperSources) return null
  return classOfKind(kind) === 'own' && legs.every((l) => ownAccount(l.code)) ? null : MONEY_ARRIVES_WORDS
}
/** The mode a caller that was not given one runs as: paper, as every test and every older caller did. */
export const DEFAULT_MONEY_MODE: MoneyMode = 'paper'
/** The profile figures that only a paper counterparty can back (a salary, loan instalments): zero where paper sources are refused. */
export const BANKED_FIGURES = ['income', 'personalLoanEmi', 'homeLoanEmi'] as const
registerFlow({ id: 'paper-counterparties', kind: 'flow', words: 'Salary, interest, a paper escrow\'s client, a paper refund and a paper venue\'s payout', modes: byTable((r) => r.paperSources) })

// ------------------------------------------------------------------------------------------------------ the store knows its mode, for life
/**
 * ADR-1 decision 6, the unsigned half of amendment A4 (the signature is stage 2: THIS ROW IS NOT SIGNED, so someone who can write the database can still change it).
 * One row in the database's key-value table, written ONCE and never updated or deleted: a fresh database (no household, no ledger entry) takes the mode of the
 * configuration that first starts it; a database that is not empty and has no row is a paper database; a database with the row must be started by the configuration
 * that equals it. Every process that writes the database (the API, the engine, the migration and the operator commands) goes through bindStoreMode.
 */
const storeModes = new WeakMap<object, MoneyMode>()
const refuseMode = (was: MoneyMode, now: MoneyMode, why: string): Error => new Error(`Configuration: ${why} This database is a ${was} database and this start is ${now} (QED_MONEY_MODE=${now}); the database holds its money mode for life. Start a new database for ${now}, or start this one as ${was}.`)
function readRow(db: StoreGet): MoneyMode | null {
  const v = db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', 'money_mode')?.value
  if (v === undefined) return null
  if (!(MODES as readonly string[]).includes(v)) throw new Error(`Configuration: the database's recorded money mode ("${v.slice(0, 20)}") is not one of paper, sandbox or live; it is not started.`)
  return v as MoneyMode
}
/** The mode of this store: its row, or paper for a store with none. Cached per open database once the row exists; never read from the environment. */
export function storeMode(db: StoreGet): MoneyMode {
  const c = storeModes.get(db)
  if (c) return c
  const m = readRow(db)
  if (m) { storeModes.set(db, m); return m }
  return DEFAULT_MONEY_MODE
}
/**
 * ADR-1 decision 6, R4-1: "fresh" is CHECKED, not trusted. A database is fresh when EVERY table is empty except this closed list, the tables the schema itself
 * fills with no person's data. A table added later is "must be empty" by default; a person, a session, a passkey, a vault or chain-books row from paper's local
 * chain makes a database not fresh, so it can never become sandbox or live.
 */
export const FRESH_TABLES: Readonly<Record<string, string>> = {
  meta: 'the key-value table: the schema version row and each process\'s own start records live here, and the money-mode row itself',
  assets: 'the asset table, filled from code by the instrument registry (server/registry.ts seedRegistry) at every start, before the mode is bound',
  instruments: 'the instrument registry, static reference data seeded from code (server/registry.ts seedRegistry) at every start, before the mode is bound',
  terms: 'institution terms, static reference data seeded from code (server/registry.ts seedRegistry) at every start, before the mode is bound',
}
/**
 * R5-3: `meta` is on the list, but it carries per-person state too (a vault's workspace record, rail devices and signers, a price guard, a chain key). In a fresh store it
 * may hold ONLY these keys, by name or prefix (the value is why): any other key makes the store not fresh.
 */
export const FRESH_META_KEYS: Readonly<Record<string, string>> = {
  schema_version: 'the schema version row, written by the schema itself',
  money_mode: 'the store\'s own money mode row',
  stamp: 'the store\'s stamp (server/stamp.ts), written beside the mode row',
  'deployment.': 'each process\'s start record (deployment.api, deployment.engine): the context and mode it computed, no person\'s data',
}
const freshMetaWhere = `key NOT IN ('schema_version', 'money_mode', 'stamp') AND key NOT LIKE 'deployment.%'`
function firstNonEmptyTable(db: StoreRead, fresh: readonly string[] = Object.keys(FRESH_TABLES)): string | null {
  for (const t of db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND LOWER(name) NOT LIKE LOWER('sqlite_%') ORDER BY name")) {
    if (t.name === 'meta') { const k = db.get<{ key: string }>(`SELECT key FROM meta WHERE ${freshMetaWhere} LIMIT 1`); if (k) return `meta" (the key "${k.key.slice(0, 40)}`; continue }
    if (fresh.includes(t.name)) continue
    if (db.get(`SELECT 1 FROM "${t.name}" LIMIT 1`)) return t.name
  }
  return null
}

/** The decision, without writing: the mode this start would run the store as, or the refusal. */
function decide(db: StoreRead, mode: MoneyMode, fresh?: readonly string[]): { write: boolean } {
  const have = readRow(db)
  if (have) { if (have !== mode) throw refuseMode(have, mode, 'This database already has its money mode.'); return { write: false } }
  const held = firstNonEmptyTable(db, fresh)
  if (held !== null && mode !== DEFAULT_MONEY_MODE) throw refuseMode(DEFAULT_MONEY_MODE, mode, `This database already holds data (the table "${held}" has rows) and no money mode was recorded for it, so it is a paper database.`)
  return { write: true }
}
/** For a start that must not write (status, verify): refuses a mismatch, records nothing. */
export function checkStoreMode(db: StoreRead, mode: MoneyMode): void { decide(db, mode) }
/** For a start that writes: records the mode once, or refuses a mismatch. Returns the store's mode. */
/**
 * `freshTables` are the tables that may hold rows in a fresh store: by default the API's own schema's reference data (`FRESH_TABLES`). Another store (the wallet service's registry) passes only
 * `['meta']`: the exemption of assets, instruments and terms is the API schema's, not every store's.
 */
export function bindStoreMode(db: StoreWrite, mode: MoneyMode, freshTables?: readonly string[]): MoneyMode {
  return db.tx(() => {
    if (decide(db, mode, freshTables).write) db.run("INSERT INTO meta (key, value) VALUES ('money_mode', ?) ON CONFLICT(key) DO NOTHING", mode)
    storeModes.set(db, mode)
    return mode
  })
}

// ------------------------------------------------------------------------------------------------------------------------ the doors
/**
 * R4-3: ONE table of the DOORS to every outside posting site of LEDGER_SITES. In a sandbox or live store each door refuses at once, before any side effect
 * (server/door.ts; api.ts asks `doorFor` for every changing request before its handler runs; the action engine asks at submission and again in its policy step;
 * a venue asks before it takes an order; an engine step asks and skips, one kept line). A test (server/doors.r17-mode.test.ts) fails when an outside kind has no
 * door, and each door's routes are requested against a sandbox store and must leave nothing written. `kinds` are the outside kinds the door leads to; the first
 * is the one the refusal is asked about. `routes` are `[method, path]` with `:x` for a path segment.
 */
export interface Door { id: string; words: string; kinds: readonly string[]; routes: readonly (readonly [string, string])[]; steps: readonly string[]; /** every changing route under these prefixes is closed (R5-1: closed by default) */ prefixes?: readonly string[] }
export const DOORS: readonly Door[] = [
  { id: 'orders-and-payments', words: 'an order, a payment, a fund purchase or an agent\'s purchase', routes: [['POST', '/api/actions/preview'], ['POST', '/api/actions'], ['POST', '/api/commerce/purchases'], ['POST', '/api/runs/:x/approval'],
      // when unsure how a route is classified, it is behind a door (R5-2): these can reach an order, a payment, a quote from a venue, an instruction or an approval sheet
      ['POST', '/api/actions/:x/confirm-repeat'], ['POST', '/api/actions/:x/dispute'], ['POST', '/api/commerce/quotes'], ['POST', '/api/proposals/:x/open'], ['POST', '/api/proposals/:x/confirm-payee'],
      ['POST', '/api/ideas'], ['POST', '/api/ideas/:x/decide'], ['POST', '/api/lab/hedge'], ['POST', '/api/lab/proposals/rebalance'], ['POST', '/api/institutions/:x/setup'], ['POST', '/api/desk/rfq'],
      ['POST', '/api/programs'], ['POST', '/api/programs/:x/approval'], ['POST', '/api/programs/:x/activate'], ['POST', '/api/programs/:x/resume'], ['POST', '/api/programs/:x/revoke']],
    prefixes: ['/api/desk/models', '/api/desk/offers'],
    kinds: ['buy', 'sell', 'payment-sent', 'payment-settled', 'payment-returned', 'fund-purchase-paid', 'fund-purchase-returned', 'fund-units-allotted', 'fund-units-redeemed', 'fund-redemption-paid', 'sale-settled'],
    steps: ['the action engine: createAction at submission and the policy step of stepAction', 'a venue before it takes an order (venues.ts submit)', 'the runner\'s instructions (runner.ts createAction)', 'stepAllActions: one action refused, the rest go on'] },
  { id: 'conversion', words: 'a currency conversion at the paper desk', routes: [['POST', '/api/fx/quote'], ['POST', '/api/fx/convert']], kinds: ['fx-conversion'], steps: [] },
  { id: 'abroad', words: 'a payment abroad', routes: [['POST', '/api/abroad/prepare'], ['POST', '/api/abroad/pay']], kinds: ['xb-payment', 'xb-credited'], steps: ['the engine\'s abroad step (abroadTick)'] },
  { id: 'china-hong-kong-desk', words: 'an order at the China and Hong Kong desk', routes: [['POST', '/api/cnhk/sheet'], ['POST', '/api/cnhk/order'], ['POST', '/api/cnhk/orders/:x/cancel']], kinds: ['buy', 'sell', 'sale-settled', 'fixture-holding'], steps: ['the desk\'s settlement step'] },
  { id: 'netting-and-settle-up', words: 'netting and settling up with other households', routes: [['POST', '/api/desk/netting/cycles/:x/pay'], ['POST', '/api/desk/netting/cycles/:x/settle'], ['POST', '/api/clearing/obligations/:x/pay'], ['POST', '/api/clearing/net']], kinds: ['netting'], steps: [] },
  { id: 'wallet-and-vault', words: 'the wallet and vault: what makes the rail act, and escrow on the chain', routes: [['POST', '/api/vault/proposals'], ['POST', '/api/vault/proposals/:x/execute'], ['POST', '/api/vault/run/policy-tick'], ['POST', '/api/vault/run/policy-run'], ['POST', '/api/vault/run/economy'],
    ['POST', '/api/vault/liabilities/:x/settle'], ['POST', '/api/wallet-proposals/:x/draft'], ['POST', '/api/earn/chain/jobs'], ['POST', '/api/earn/chain/milestones/:x/fund'], ['POST', '/api/earn/chain/milestones/:x/release'], ['POST', '/api/earn/chain/milestones/:x/refund']],
    kinds: ['chain-payment', 'chain-grant', 'chain-receipt', 'chain-own-transfer', 'chain-escrow-fund', 'chain-escrow-settled', 'chain-escrow-refund', 'chain-escrow-earning', 'chain-conversion-in', 'chain-conversion-out', 'chain-reversal', 'chain-closing'],
    // R5-1: EVERY changing route under these prefixes is closed by default (setup mints an opening grant of test tokens; sign, apply, claims, ownership, language, bounties,
    // clearing, revocations and the closing all make the rail act). None is on an exception list: there is no wallet route that moves no money and makes no rail act
    prefixes: ['/api/vault', '/api/earn/chain', '/api/bounties', '/api/clearing', '/api/revocations', '/api/chain-books'],
    steps: ['the chain-books sync (chain-books.ts): a refused movement is recorded once and the cursor moves'] },
  { id: 'escrow-on-paper', words: 'a paper escrow job, its milestones and terms, and the directory that opens jobs', routes: [['POST', '/api/earn/jobs']], prefixes: ['/api/earn/jobs', '/api/earn/milestones', '/api/earn/terms', '/api/earn/directory'], kinds: ['income-earn'], steps: ['the escrow step (escrowTick)'] },
  { id: 'money-in-by-hand', words: 'money added by hand', routes: [['POST', '/api/money-in']], kinds: ['paper-topup'], steps: [] },
  { id: 'household-opening', words: 'typed opening balances', routes: [], kinds: ['opening'], steps: ['POST /api/household refuses a body with a figure, in its handler'] },
  { id: 'bank-tick', words: 'salary, instalments and interest from the paper bank', routes: [], kinds: ['income-salary', 'loan-instalment', 'card-interest', 'savings-interest'], steps: ['the engine\'s bank step (bankTick)'] },
  // R17 K-EXAMPLE: the example's card spending in its months before today; its other kinds are the bank step's and the orders' and payments' own
  { id: 'example-months', words: 'the example household\'s card spending in its months before today', routes: [], kinds: ['card-purchase'], steps: ['the example\'s opening (example-months.ts seedExampleMonths), refused outside paper money before anything is written (example-account.ts startExample)'] },
  { id: 'dispute-refund', words: 'a refund after a dispute', routes: [], kinds: ['dispute-refund'], steps: ['the engine\'s dispute step (disputeTick)'] },
  { id: 'coupons', words: 'a bond\'s coupon', routes: [], kinds: ['coupon'], steps: ['the securities step (securitiesTick)'] },
  { id: 'reconciliation', words: 'a payment the rail returned', routes: [], kinds: ['payment-reversed'], steps: ['the engine\'s reconciliation step'] },
  { id: 'house-books', words: 'QED\'s own books, projected from the register', routes: [], kinds: ['house-books'], steps: ['the engine\'s house-books step (server/house-books.ts projectHouseBooks): it projects only registered outside movements, none of which passes a door here; a refusal stalls it and the supervisor\'s lag check says so'] }, // R17 LEDGER lane
  { id: 'fixtures', words: 'test fixtures', routes: [], kinds: ['income', 'spend', 'transfer'], steps: ['test code only: no route and no step reaches them'] },
]
const pathRe = (p: string): RegExp => new RegExp(`^${p.replace(/:[a-z]+/gi, '[^/]+')}$`)
const underPrefix = (path: string, prefix: string): boolean => path === prefix || path.startsWith(`${prefix}/`)
const COMPILED = DOORS.flatMap((d) => d.routes.map(([m, p]) => ({ door: d, method: m, re: pathRe(p) })))
/** The door a changing request leads to, or null: an exact route of a door, or any changing route under one of its prefixes (closed by default). */
export function doorFor(method: string, path: string): Door | null {
  if (method === 'GET') return null
  return COMPILED.find((c) => c.method === method && c.re.test(path))?.door ?? DOORS.find((d) => d.prefixes?.some((p) => underPrefix(path, p))) ?? null
}
/** Every prefix under which a changing route is closed by default (the doors' own). */
export const CLOSED_PREFIXES: readonly string[] = DOORS.flatMap((d) => d.prefixes ?? [])

/**
 * R5-2: the second list, (b). A changing route that is not behind a door must be here with the reason it moves no money and makes no rail, venue or partner act, or be
 * a sign-in, session, passkey, profile or settings route (`ACCOUNT_PREFIXES`). A route on neither list is a door by default and is refused in sandbox and live.
 */
export const NO_MONEY_ROUTES: readonly { method: string; path: string; why: string }[] = [
  { method: 'POST', path: '/api/household', why: 'sets a household up; its handler refuses any figure the mode cannot back, so a sandbox household opens with zero balances and no income' },
  { method: 'POST', path: '/api/spending/example-history/remove', why: 'removes example history that is stored apart from the ledger' },
  { method: 'POST', path: '/api/programs/preview', why: 'computes a draft of an instruction; writes no ledger entry and acts on no venue' },
  { method: 'POST', path: '/api/programs/:x/draft', why: 'saves an instruction\'s draft; nothing is run until it is approved and activated, which are behind a door' },
  { method: 'POST', path: '/api/programs/:x/discard-draft', why: 'deletes a draft instruction; nothing was ever run' },
  { method: 'POST', path: '/api/programs/:x/pause', why: 'pauses an instruction: a protective stop that moves nothing' },
  { method: 'POST', path: '/api/runs/:x/cancel', why: 'cancels a run that has not acted; protective, moves nothing' },
  { method: 'POST', path: '/api/goals/:x/release/prepare', why: 'prepares an approval sheet for releasing a set-aside back to the bank, between the household\'s own accounts' },
  { method: 'POST', path: '/api/goals/:x/release', why: 'releases a set-aside to the bank: an own posting (bank and goal accounts only), which the ledger guard accepts and nothing else' },
  { method: 'POST', path: '/api/approvals/:x/passkey', why: 'a signature on an approval; every approval that leads to a posting is created behind a door and createAction refuses again' },
  { method: 'POST', path: '/api/approvals/:x/confirm', why: 'confirms an approval; any action it would create is refused by createAction in a sandbox or live store' },
  { method: 'POST', path: '/api/approvals/:x/example', why: 'the example household\'s own approval (R17 H-DEMO3): refused for every account but a live example and outside paper money; it moves nothing itself' },
  { method: 'POST', path: '/api/approvals/:x/cancel', why: 'cancels an approval: releases, never moves' },
  { method: 'POST', path: '/api/approvals/:x/renew', why: 'renews an approval sheet\'s time; acts on nothing' },
  { method: 'POST', path: '/api/actions/:x/cancel', why: 'cancels an action in flight and frees its hold; moves nothing and none can exist in sandbox or live' },
  { method: 'POST', path: '/api/dispute-pauses/:x/release', why: 'releases a pause on automatic payments; moves nothing' },
  { method: 'POST', path: '/api/subscriptions/stop', why: 'records that a subscription was stopped; moves nothing' },
  { method: 'POST', path: '/api/subscriptions/cancel-myself', why: 'records that the person cancelled a subscription themselves; moves nothing' },
  { method: 'POST', path: '/api/commerce/mandate', why: 'prepares a spending authority sheet; no purchase is made without the door of the purchase' },
  { method: 'POST', path: '/api/commerce/mandate/activate', why: 'activates a spending authority; purchases themselves are behind a door' },
  { method: 'POST', path: '/api/commerce/mandate/revoke', why: 'revokes a spending authority: protective, moves nothing' },
  { method: 'POST', path: '/api/payees', why: 'adds a payee to the list; no payment is made' },
  { method: 'POST', path: '/api/payees/check', why: 'checks a payee name; reads only' },
  { method: 'POST', path: '/api/fx/goals', why: 'records a currency goal; watch-only' },
  { method: 'POST', path: '/api/fx/goals/:x/remove', why: 'removes a currency goal record' },
  { method: 'POST', path: '/api/abroad/payees', why: 'adds a payee abroad to the list; no payment is made' },
  { method: 'POST', path: '/api/bills', why: 'adds a bill to the list; no payment is made' },
  { method: 'POST', path: '/api/bills/:x/cancel', why: 'removes a bill from the list' },
  { method: 'POST', path: '/api/stop', why: 'the protective stop of everything QED does on its own; moves nothing' },
  { method: 'POST', path: '/api/stop/clear', why: 'ends the protective stop; acts on nothing by itself' },
  { method: 'POST', path: '/api/stop/not-me', why: 'the person says a payment was not theirs: it pauses what QED does on its own and cancels a payment not yet sent; it only reduces what can move' },
  { method: 'POST', path: '/api/desk/netting/claims', why: 'proposes a claim between households; a claim is a record, the settlement is behind a door' },
  { method: 'POST', path: '/api/desk/netting/claims/:x/agree', why: 'agrees a claim; a record only' },
  { method: 'POST', path: '/api/desk/netting/claims/:x/decline', why: 'declines a claim; a record only' },
  { method: 'POST', path: '/api/desk/netting/claims/:x/withdraw', why: 'withdraws a claim; a record only' },
  { method: 'POST', path: '/api/desk/netting/cycles', why: 'proposes a netting cycle; a record, paying and settling are behind a door' },
  { method: 'POST', path: '/api/desk/netting/cycles/:x/agree', why: 'agrees a netting cycle; a record only' },
  { method: 'POST', path: '/api/desk/netting/cycles/:x/cancel', why: 'cancels a netting cycle; a record only' },
  { method: 'POST', path: '/api/ask/draft', why: 'drafts a question for the model; an answer is words, and any action it proposes passes the action door' },
  { method: 'POST', path: '/api/ask', why: 'asks the model; an answer is words, and any action it proposes passes the action door' },
  { method: 'POST', path: '/api/proposals/drafts', why: 'saves a draft of a proposal; opening it for approval is behind a door' },
  { method: 'POST', path: '/api/proposals/suggest', why: 'asks for a suggestion; words only' },
  { method: 'POST', path: '/api/proposals/:x/dismiss', why: 'dismisses a proposal; a record only' },
  { method: 'POST', path: '/api/lab/certificates/check', why: 'checks a certificate\'s hash; reads only' },
  { method: 'POST', path: '/api/ideas/read', why: 'reads an idea\'s text back with questions; creates nothing' },
  { method: 'POST', path: '/api/adviser/reviews/:x', why: 'records an adviser\'s review decision (an adviser credential, no session); a record only' },
  // R17 OPS: the operator console (server/ops/). Every route is refused to anyone but an enrolled, identity-checked operator with a role
  { method: 'POST', path: '/api/ops/proposals/begin', why: 'drafts an operator\'s four-eyes proposal for their passkey to sign; stores nothing and acts on nothing' },
  { method: 'POST', path: '/api/ops/proposals', why: 'stores an operator\'s signed four-eyes proposal; nothing acts until a second operator approves' },
  { method: 'POST', path: '/api/ops/proposals/:x/approve/begin', why: 'asks the approving operator\'s passkey to sign; acts on nothing' },
  { method: 'POST', path: '/api/ops/proposals/:x/approve', why: 'a second operator\'s approval; no kind moves money a household has not signed for (O-22), and a kind that posts does so behind its own module\'s door' },
  { method: 'POST', path: '/api/ops/proposals/:x/withdraw', why: 'withdraws an operator\'s open proposal; acts on nothing' },
  { method: 'POST', path: '/api/ops/households/lookup', why: 'an operator looks a household up, with a reason kept in the operators\' audit log; reads only' },
  { method: 'POST', path: '/api/ops/households/:x/pause', why: 'an operator pauses what QED does on its own for a household; protective selling continues; it only reduces what can move (O-22)' },
  { method: 'POST', path: '/api/ops/claims/:x/view', why: 'an operator opens a claim, with a reason kept in the operators\' audit log; reads only' },
  { method: 'POST', path: '/api/ops/outbox/:x/propose/begin', why: 'asks a finance operator\'s passkey to sign the terms of resolving a call that waits for an operator; acts on nothing' },
  { method: 'POST', path: '/api/ops/outbox/:x/propose', why: 'stores a signed proposal to resolve such a call; nothing acts until a second operator approves' },
  { method: 'POST', path: '/api/ops/resolutions/:x/approve/begin', why: 'asks the second operator\'s passkey to sign the approval; acts on nothing' },
  { method: 'POST', path: '/api/ops/resolutions/:x/approve', why: 'the second operator\'s approval, checked inside server/outbox-resolution.ts: it moves the row, and a call resolved as not made reverses its own ledger entry there, behind that module\'s own rules; it sends nothing to a provider' },
  { method: 'POST', path: '/api/ops/claims/:x/steps', why: 'records a step of a claim the partner handles; moves no money' },
]
/** (c) sign-in, session, passkey, profile and settings routes: they change who a person is and how QED is set for them, and move no money. */
export const ACCOUNT_PREFIXES: readonly string[] = ['/api/operators', '/api/auth', '/api/security', '/api/profile', '/api/workspaces', '/api/workspace', '/api/notices', '/api/notify', '/api/watchlist', '/api/data', '/api/records']
const NO_MONEY_COMPILED = NO_MONEY_ROUTES.map((r) => ({ ...r, re: pathRe(r.path) }))

export type RouteClass = { kind: 'door'; door: Door } | { kind: 'no-money'; why: string } | { kind: 'account' }
/** The class of a changing route, or null when it is classified nowhere (then it is a door by default). `all` lists every class that matches, for the walking test. */
export function classifyRoute(method: string, path: string): RouteClass | null
export function classifyRoute(method: string, path: string, all: true): RouteClass[]
export function classifyRoute(method: string, path: string, all?: boolean): RouteClass | null | RouteClass[] {
  const found: RouteClass[] = []
  const door = doorFor(method, path)
  if (door) found.push({ kind: 'door', door })
  const nm = NO_MONEY_COMPILED.find((r) => r.method === method && r.re.test(path))
  if (nm) found.push({ kind: 'no-money', why: nm.why })
  if (ACCOUNT_PREFIXES.some((p) => underPrefix(path, p))) found.push({ kind: 'account' })
  return all ? found : (found[0] ?? null)
}

/**
 * R17 stage 2 item 3 (ADR-1 decision 7): the sentence a receipt carries about what executed, produced from the store's mode by ONE template. Paper keeps the words it has always had.
 * Live has no wording of "no real money" or "test" or "paper": no template can produce it there.
 */
export function executionWords(mode: MoneyMode): string {
  return mode === 'paper' ? 'paper: no real money moved' : mode === 'sandbox' ? 'sandbox: test money only' : 'live: as the partner movements recorded here state'
}

// ---------------------------------------------------------------------------------------------- every process agrees (stage 2 item 4)
/**
 * The wallet service and the supervisor are separate processes with their own test switches (`scope: 'wallet'` and `'supervisor'` in TEST_ONLY_SETTINGS). They read the
 * money mode through THIS one function and refuse their own switches by the same rules loadConfig applies to the API's: refused in live by name, refused under a public
 * context unless the reserved-name exception holds. There is no loadConfig here, so the inputs of that exception are derived from the environment the way loadConfig derives them.
 */
export function reservedInputsFromEnv(env: Env): ReservedInputs | undefined {
  const raw = (env.QED_PUBLIC_ORIGIN ?? '').trim()
  const host = env.QED_HOST ?? '127.0.0.1'
  let publicOrigin: string | null = null, publicHost = ''
  try { if (raw) { const u = new URL(raw); publicOrigin = u.origin; publicHost = u.host } } catch { return undefined }
  const list = (v: string | undefined): string[] => (v ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)
  return {
    host, publicOrigin, rpId: publicOrigin ? ((env.QED_RP_ID || new URL(publicOrigin).hostname).toLowerCase()) : null,
    probeHosts: publicOrigin ? list(env.QED_EXTRA_HOSTS).filter((h) => h !== publicHost) : [], redirectHosts: publicOrigin ? list(env.QED_REDIRECT_HOSTS) : [],
    linkOrigin: env.QED_LINK_ORIGIN || publicOrigin || `http://localhost:${env.QED_WEB_PORT ?? 5174}`,
  }
}
/** The mode this process runs in, after refusing its own test switches; throws the same kind of Configuration error loadConfig does. */
export function processMode(scope: 'wallet' | 'supervisor', env: Env): MoneyMode {
  const mode = parseMoneyMode(env)
  const host = env.QED_HOST ?? '127.0.0.1'
  if (host === '' || host !== host.trim()) throw new Error('Configuration: QED_HOST is empty or has spaces around it; give the address alone, or unset it.')
  const refusals = modeRefusals(mode, env, reservedInputsFromEnv(env), [scope])
  if (refusals.length) throw new Error(`Configuration: ${refusals.map((x) => x.why).join(' Also: ')}`)
  return mode
}

// ------------------------------------------------------------------------------------------------------------- preflight-only (A5)
/**
 * What a `live` installation with missing requirements serves: NO money route. Reads: the probes, the session, the operators' status and the static interface. Changing routes: the
 * sign-in routes an operator needs (/api/auth, which holds sign-up, passkey sign-in and the fresh-passkey step-up) and the operators' own (/api/operators: enrolment and permit signing).
 */
const PREFLIGHT_READS = new Set(['/api/live', '/api/ready', '/api/health', '/api/readiness', '/api/session', '/api/operators', '/api/csp-report'])
export function preflightOnlyAllows(method: string, path: string): boolean {
  // DENY BY DEFAULT, outside /api too: the interface's static files are read with GET or HEAD and nothing else is accepted (a future /hooks/ route would be closed)
  if (!path.startsWith('/api/')) return method === 'GET' || method === 'HEAD'
  if (method === 'GET' || method === 'HEAD') return PREFLIGHT_READS.has(path)
  // an operator needs a passkey of their own: adding one is the one security route that stays open
  if (path === '/api/security/passkeys/begin' || path === '/api/security/passkeys/finish') return true
  return path === '/api/csp-report' || path === '/api/auth' || path.startsWith('/api/auth/') || path === '/api/operators' || path.startsWith('/api/operators/')
}
