/**
 * `live` refuses to start, and names EVERYTHING missing at once (R17, ADR-1 decision 8 and A5). This extends the real-money gate of server/legal.ts
 * (the licence and partner agreements, and the launch permits that make a recorded item count); it is not a second gate.
 *
 * A requirement has an id, an area, plain words, a kind and a check. `checked`: the program decides. `recorded`: no program can check it (a licence,
 * an audit, a decision), so it counts only as an operator-signed launch permit (legal.ts `checkPermit`); in this build no operator can sign, so every
 * recorded requirement is missing, by design. A module adds its own with `registerRequirement`. Run at start (server/main.ts) and by `npm run live:check`.
 */
import { type Agreement, checkPermit, loadAgreements, loadLaunchPermits, NO_OPERATOR_WORDS } from './legal.ts'
import { type MoneyMode, modeRules, originProblem, refusedSettingsSet } from './mode.ts'

export type Verdict = { ok: true } | { ok: false; why: string }
export interface PreflightContext {
  env: Record<string, string | undefined>
  now: number
  /** The launch permits record (legal.ts); unchecked entries. */
  permits: unknown[]
  agreements: Agreement[]
  /** This installation's id; null until stamps exist (a later stage): no permit can then be for it. */
  installationId: string | null
}
export interface Requirement { id: string; area: string; words: string; kind: 'checked' | 'recorded'; check: (ctx: PreflightContext) => Verdict }

const registry = new Map<string, Requirement>()
/** A module declares a requirement of its own; the id is declared once. */
export function registerRequirement(r: Requirement): void {
  if (registry.has(r.id)) throw new Error(`The live requirement "${r.id}" is already registered.`)
  registry.set(r.id, r)
}
export const requirements = (): Requirement[] => [...registry.values()]

/** A recorded requirement: met only by a launch permit for this item that passes checkPermit. */
const permitted = (item: string, ctx: PreflightContext): Verdict => {
  const mine = ctx.permits.filter((p) => (p as { item?: unknown } | null)?.item === item)
  if (!mine.length) return { ok: false, why: `no launch permit is recorded for it, and ${NO_OPERATOR_WORDS}` }
  const results = mine.map((p) => checkPermit(p, { installationId: ctx.installationId, now: ctx.now, item }))
  const good = results.find((r) => r.accepted)
  return good ? { ok: true } : { ok: false, why: `its launch permit does not count: ${[...new Set(results.flatMap((r) => r.problems))].join('; ')}` }
}
const recorded = (id: string, area: string, words: string): void => registerRequirement({ id, area, words, kind: 'recorded', check: (ctx) => permitted(id, ctx) })

registerRequirement({ id: 'origin-tech', area: 'Address', words: 'The installation is served at a public origin whose host ends in .tech.', kind: 'checked', check: (ctx) => { const p = originProblem('live', ctx.env); return p ? { ok: false, why: p } : { ok: true } } })
registerRequirement({ id: 'no-test-settings', area: 'Configuration', words: 'No test, practice or demonstration setting is set: the test stack, the delay shorteners, the scripted model, the outbox and presentation mode.', kind: 'checked', check: (ctx) => { const s = refusedSettingsSet('live', ctx.env); return s.length ? { ok: false, why: `set: ${s.join(', ')}` } : { ok: true } } })
registerRequirement({
  id: 'licence-or-partner', area: 'Licences', kind: 'recorded',
  words: 'A recorded licence or partner agreement exists for at least one market named in QED_LIVE_MARKETS, and its launch permit is signed by two operators.',
  check: (ctx) => {
    const markets = (ctx.env.QED_LIVE_MARKETS ?? '').split(',').map((m) => m.trim().toUpperCase()).filter(Boolean)
    if (!markets.length) return { ok: false, why: 'QED_LIVE_MARKETS names no market, so no market is open' }
    const held = ctx.agreements.filter((a) => markets.includes(a.jurisdiction.toUpperCase()) && Date.parse(a.from) <= ctx.now && (!a.until || ctx.now < Date.parse(a.until)))
    if (!held.length) return { ok: false, why: `no licence or partner record is in force for ${markets.join(', ')}` }
    const p = permitted('licence-or-partner', ctx)
    return p.ok ? p : { ok: false, why: `a record exists, but ${p.why}` }
  },
})
// R17 ADAPTERS (round 3): the residual the README states, as missing items. These are `recorded`: only an operator's launch permit can say them (no program in this
// process can see the container's users or file modes), so each is missing until the PLATFORM lane's isolation check and an operator sign it.
recorded('outbox-worker-own-user', 'Isolation', 'The outbox worker runs as its own operating-system user, which alone can read the provider credentials (/run/qed-outbox).')
recorded('outbox-credentials-not-api-writable', 'Isolation', 'The credential record of the outbox worker is not writable by the API\'s user, and the database\'s writers are only the API, the engine and the worker.')
recorded('kyc-provider', 'Identity', 'A recorded identity-check (KYC) provider agreement.')
recorded('sanctions-screening', 'Compliance', 'A recorded sanctions-screening arrangement, with its lists and how often they are refreshed.')
recorded('reconciliation', 'Operations', 'A recorded reconciliation arrangement with each partner, and who answers a break.')
recorded('offsite-backups-restore-drill', 'Operations', 'Recorded off-site backups and the date of the last restore drill.')
recorded('alert-destination', 'Operations', 'A recorded destination that receives monitoring alerts, and who is on call.')
recorded('key-custody', 'Keys', 'Recorded custody of signing keys in a key management service or hardware module.')
recorded('contract-audit', 'Contracts', 'A recorded independent audit of the contracts the installation signs for.')
recorded('price-entitlements', 'Prices', 'A recorded entitlement for every price source that is displayed or stored.')
recorded('legal-documents', 'Legal', 'The approved version of each legal document the household accepts.')
recorded('data-residency', 'Legal', 'A recorded decision on where household data is kept.')
recorded('grievance-officer', 'Legal', 'A named grievance officer.')
recorded('retention-schedule', 'Legal', 'A recorded schedule of how long each kind of record is kept.')
recorded('travel-rule', 'Compliance', 'A recorded arrangement for the travel rule on transfers of digital assets.')
recorded('adviser-review', 'Compliance', 'A recorded decision on whether investment proposals need a registered adviser\'s review.')
recorded('two-operators', 'People', 'Two operators, each a verified person, enrolled to sign permits.')

export interface Result { id: string; area: string; words: string; kind: Requirement['kind']; ok: boolean; why: string }
export function runPreflight(ctx: PreflightContext): { ok: boolean; results: Result[]; missing: Result[] } {
  const results = requirements().map((r): Result => {
    let v: Verdict
    try { v = r.check(ctx) } catch (e) { v = { ok: false, why: `the check itself failed: ${e instanceof Error ? e.message : String(e)}` } }
    return { id: r.id, area: r.area, words: r.words, kind: r.kind, ok: v.ok, why: v.ok ? '' : v.why }
  })
  const missing = results.filter((r) => !r.ok)
  return { ok: missing.length === 0, results, missing }
}
/** The context of this process: its environment, the clock, the agreements and permits on disk. */
export interface Records { permits: () => unknown[]; agreements: () => Agreement[] }
const DISK: Records = { permits: () => loadLaunchPermits(), agreements: () => loadAgreements() }
export const contextOf = (env: Record<string, string | undefined> = process.env, records: Records = DISK): PreflightContext => ({ env, now: Date.now(), permits: records.permits(), agreements: records.agreements(), installationId: null })

const line = (r: Result): string => `  ${r.id} [${r.area}, ${r.kind}]: ${r.words} (${r.why})`
export const reportText = (p: ReturnType<typeof runPreflight>): string => [
  ...p.results.map((r) => (r.ok ? `  met      ${r.id} [${r.area}]: ${r.words}` : `  MISSING  ${r.id} [${r.area}, ${r.kind}]: ${r.words} (${r.why})`)),
  `${p.results.length - p.missing.length} of ${p.results.length} requirements are met.`,
].join('\n')

/** The message that stops a `live` start (main.ts, and startApi and the Engine themselves), naming every missing requirement; null when the mode needs no preflight or nothing is missing. */
export function livePreflightRefusal(mode: MoneyMode, env: Record<string, string | undefined> = process.env, ctx?: PreflightContext, records: Records = DISK): string | null {
  // the mode is asked FIRST: a paper or sandbox start reads no record at all, so a malformed file cannot stop it
  if (!modeRules(mode).preflight) return null
  const p = runPreflight(ctx ?? contextOf(env, records))
  if (p.ok) return null
  return `Configuration: QED_MONEY_MODE=${mode} is refused: ${p.missing.length} requirements are not met, so no money can move. Missing:\n${p.missing.map(line).join('\n')}\nRun "npm run live:check" for the full list.`
}
/** Throws the refusal, if there is one. Called by startApi and the Engine so that no caller can start a live service without it. */
export function assertLivePreflight(mode: MoneyMode, env: Record<string, string | undefined> = process.env): void {
  const refused = livePreflightRefusal(mode, env)
  if (refused) throw new Error(refused)
}
