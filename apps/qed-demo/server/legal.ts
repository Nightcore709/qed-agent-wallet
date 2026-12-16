/**
 * Where QED could move real money, and under whose licence (register N-022; R12 section 7: "Distinguish functioning
 * integrations, local research implementations, simulations and genuine legal or commercial dependencies. Do not imply
 * regulated permissions or institutional status QED does not possess").
 *
 * The capability-by-jurisdiction matrix is the compliance research of 23 Nov 2026
 * (docs/research/qed-fin-infra-compliance/20261123-jurisdiction-matrix.json; research, not legal advice). For each pair
 * it gives the licence a provider of the capability needs there, the partner model QED's design would use, and a
 * verdict: P a licensed-partner route exists, L QED would need its own licence, X not offered by QED's design,
 * C classification unresolved (counsel needed), O owner-only display; the global column is architecture, never a legal
 * service. A real-money route is open only where a recorded agreement covers the pair: a licence QED holds or a signed
 * agreement with a licensed partner, read from data/legal-agreements.json, which the operator fills and which does not
 * exist today. Everything else is refused, and the refusal names what is missing in the matrix's own words.
 *
 * Nothing in this build moves real money: every venue is a paper venue and every token is a valueless test token. This
 * module is the gate any real-money adapter must pass (`assertRealMoney`), and what the readiness page shows.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AppError } from './core.ts'
import { sha256hex } from './receipts.ts'

const APP = join(import.meta.dirname, '..')
const ROOT = join(APP, '..', '..')
export const MATRIX_FILE = join(ROOT, 'docs', 'research', 'qed-fin-infra-compliance', '20261123-jurisdiction-matrix.json')
export const AGREEMENTS_FILE = join(APP, 'data', 'legal-agreements.json')

export type Verdict = 'P' | 'L' | 'X' | 'C' | 'O' | 'build'
interface Cell { licence: string; partner_model: string; verdict: string; labels: string[]; sources?: string[] }
interface Capability { id: string; name: string; cells: Record<string, Cell> }
export interface Matrix { meta: { researched: string; status: string; columns: Record<string, string>; verdict_codes: Record<string, string> }; capabilities: Capability[] }
/** A licence QED holds, or a signed agreement with a licensed partner, for one capability in one jurisdiction. */
export interface Agreement { capability: string; jurisdiction: string; kind: 'licence' | 'partner'; holder: string; reference: string; from: string; until?: string }
export interface Route { capability: string; capabilityName: string; jurisdiction: string; jurisdictionName: string; open: boolean; verdicts: Verdict[]; missing: string; labels: string[]; agreement: Agreement | null }

/** The research's own jurisdictions; GL is the global architecture column. */
export const LEGAL_JURISDICTIONS = ['IN', 'US', 'UK', 'EU', 'SG', 'AE'] as const

export function loadMatrix(file = MATRIX_FILE): Matrix {
  if (!existsSync(file)) throw new AppError(500, 'legal_matrix_missing', 'The jurisdiction research is not in this build, so no real-money route can be judged; every one stays closed.')
  return JSON.parse(readFileSync(file, 'utf8')) as Matrix
}
export function loadAgreements(file = AGREEMENTS_FILE): Agreement[] {
  if (!existsSync(file)) return []
  const list = JSON.parse(readFileSync(file, 'utf8')) as Agreement[]
  if (!Array.isArray(list)) throw new AppError(500, 'legal_agreements_invalid', `${file} must be a list of agreements.`)
  return list
}

const verdictsOf = (cell: Cell | undefined): Verdict[] => {
  if (!cell) return []
  if (cell.verdict.trim() === 'build') return ['build']
  return cell.verdict.split(',').map((v) => v.trim()).filter((v): v is Verdict => ['P', 'L', 'X', 'C', 'O'].includes(v))
}

/** What is missing before this pair could move real money, in the matrix's own words. */
function missingOf(cell: Cell | undefined, verdicts: Verdict[]): string {
  if (!cell) return 'Not researched: no route is known.'
  if (verdicts.includes('build')) return 'Architecture only: the code is built once, but this is not a legal service anywhere.'
  if (verdicts.includes('X')) return 'Not offered by QED\'s design.'
  const parts: string[] = []
  if (verdicts.includes('L')) parts.push(`QED's own licence or registration: ${cell.licence}`)
  if (verdicts.includes('P')) parts.push(`An agreement with a licensed partner: ${cell.partner_model}`)
  if (verdicts.includes('C')) parts.push(`A classification by counsel, unresolved: ${cell.licence}`)
  if (verdicts.includes('O')) parts.push(`Display to the owner only, under the provider's terms: ${cell.licence}`)
  return parts.join(' Or: ') || `Unclassified: ${cell.licence}`
}

/** One capability in one jurisdiction: open only with an agreement in force on `at` that covers it. */
export function routeOf(m: Matrix, agreements: Agreement[], capability: string, jurisdiction: string, at = Date.now()): Route {
  const cap = m.capabilities.find((c) => c.id === capability)
  if (!cap) throw new AppError(400, 'legal_capability_unknown', `No capability ${capability} in the jurisdiction research.`)
  const cell = cap.cells[jurisdiction]
  const verdicts = verdictsOf(cell)
  const inForce = (a: Agreement): boolean => a.capability === capability && a.jurisdiction === jurisdiction && Date.parse(a.from) <= at && (!a.until || at < Date.parse(a.until))
  // an agreement opens a route only where the research says a route of that kind exists
  const fits = (a: Agreement): boolean => (a.kind === 'partner' && verdicts.includes('P')) || (a.kind === 'licence' && (verdicts.includes('L') || verdicts.includes('P')))
  const agreement = agreements.find((a) => inForce(a) && fits(a)) ?? null
  return { capability, capabilityName: cap.name, jurisdiction, jurisdictionName: m.meta.columns[jurisdiction] ?? jurisdiction, open: agreement !== null, verdicts, missing: agreement ? '' : missingOf(cell, verdicts), labels: cell?.labels ?? [], agreement }
}

/** The gate every real-money adapter calls before it acts. Refuses with what is missing; never opens a route itself. */
export function assertRealMoney(capability: string, jurisdiction: string, m: Matrix = loadMatrix(), agreements: Agreement[] = loadAgreements(), at = Date.now()): Route {
  const r = routeOf(m, agreements, capability, jurisdiction, at)
  if (!r.open) throw new AppError(403, 'no_legal_route', `${r.capabilityName} with real money in ${r.jurisdictionName} needs: ${r.missing} No such agreement is recorded, so QED does this only with practice money.`)
  return r
}

/** What the readiness page shows: every capability in every jurisdiction, closed or open, and why. */
export function legalView(m: Matrix = loadMatrix(), agreements: Agreement[] = loadAgreements(), at = Date.now()): Record<string, unknown> {
  const jurisdictions = LEGAL_JURISDICTIONS.map((j) => ({ id: j, name: m.meta.columns[j] ?? j }))
  const rows = m.capabilities.map((c) => ({ id: c.id, name: c.name, cells: LEGAL_JURISDICTIONS.map((j) => { const r = routeOf(m, agreements, c.id, j, at); return { jurisdiction: j, open: r.open, verdicts: r.verdicts, missing: r.missing, labels: r.labels } }) }))
  const open = rows.reduce((n, r) => n + r.cells.filter((c) => c.open).length, 0)
  return { researched: m.meta.researched, status: m.meta.status, verdictCodes: m.meta.verdict_codes, jurisdictions, capabilities: rows, agreements: agreements.length, open, pairs: rows.length * jurisdictions.length }
}

// ------------------------------------------------------------------------------------------------ launch permits (R17, ADR-1 decision 8, A5)
/**
 * What counts as a RECORDED requirement of the `live` start (server/live-preflight.ts): an entry in the launch permits record that carries its
 * reference, the id of the installation it is for, an expiry, and the passkey signatures of TWO different operators over its hash. An entry copied from
 * another installation, expired, or signed by one operator does not count. Operators do not exist in this build (an operator is enrolled after an
 * identity check, and no operator key is enrolled), so the reader accepts NOTHING, counts no signature, and says why: a weaker acceptance is not built.
 * Amendment A5's preflight-only mode (operators enrol, sign in and sign permits) is NOT built in stage 1: a live start exits 2. The licence and partner agreements
 * above remain the research gate's own record; a `live` start needs both.
 */
export const PERMITS_FILE = join(APP, 'data', 'launch-permits.json')
export const NO_OPERATOR_WORDS = 'no operator key is enrolled in this build'
export interface LaunchPermit { item: string; reference: string; installationId: string; expiresAt: string; hash: string; signatures: { operator: string; signature: string }[] }
/** The hash the operators sign: the permit's own four facts, in a fixed order. */
export const permitHash = (p: Pick<LaunchPermit, 'item' | 'reference' | 'installationId' | 'expiresAt'>): string => sha256hex(JSON.stringify(['qed-launch-permit-v1', p.item, p.reference, p.installationId, p.expiresAt]))
export function loadLaunchPermits(file = PERMITS_FILE): unknown[] {
  if (!existsSync(file)) return []
  const list = JSON.parse(readFileSync(file, 'utf8')) as unknown
  if (!Array.isArray(list)) throw new AppError(500, 'launch_permits_invalid', `${file} must be a list of launch permits.`)
  return list
}
/** Every reason a permit does not count, at once. In this build it is never accepted. */
export function checkPermit(raw: unknown, ctx: { installationId: string | null; now: number; item?: string }): { accepted: boolean; problems: string[] } {
  const problems: string[] = []
  const p = raw as Partial<LaunchPermit> | null
  const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0
  if (!p || typeof p !== 'object' || Array.isArray(p) || !text(p.item) || !text(p.reference) || !text(p.installationId) || !text(p.expiresAt) || !text(p.hash) || !Array.isArray(p.signatures)) problems.push('it is not a launch permit: it needs an item, a reference, an installation id, an expiry, a hash and signatures')
  else {
    if (ctx.item && p.item !== ctx.item) problems.push(`it is for ${p.item}, not ${ctx.item}`)
    if (ctx.installationId === null) problems.push('this installation has no installation id yet, so no permit can be for it')
    else if (p.installationId !== ctx.installationId) problems.push(`it was made for another installation (${p.installationId}); this one is ${ctx.installationId}`)
    const until = Date.parse(p.expiresAt)
    if (!Number.isFinite(until)) problems.push('its expiry is not a date')
    else if (until <= ctx.now) problems.push(`it expired on ${p.expiresAt}`)
    if (p.hash !== permitHash(p as LaunchPermit)) problems.push('its hash does not match its contents: it was edited after it was signed')
  }
  // A signature is a string until an operator's key can check it, and none can: the strings in `signatures` are never counted, however many and whatever
  // they say. Every permit is refused here; the reasons above are listed so that the record is explained, not so that fixing them would make it count.
  problems.push(NO_OPERATOR_WORDS)
  return { accepted: false, problems }
}
