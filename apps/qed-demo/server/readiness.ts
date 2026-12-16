/**
 * Readiness (R7-088, R7-098): what this build is, what it derives from, and why it is not ready for real money.
 *
 *   Build       the git revision the running code was started from, and whether its files differ from that revision.
 *   Release     the approved release this build's vault contracts and engines are copied from (chain/VENDORED.json).
 *   Blockers    every open risk of severity Critical or High in the risk register (docs/shared/RISK_REGISTER.md; the
 *               last row for an id is its standing, since the register is append-only), every evidence run on record
 *               with a failing step, every requirement of the register (register/r7.json) that is not met, and the
 *               standing facts that make it a test build. Medium and low risks are listed and do not block.
 *
 * The view never says "ready" while any blocker remains, and this build always has the standing ones: it runs on a
 * local test chain with valueless tokens and paper venues, and no one outside this work has reviewed it. The files are
 * read when asked, so the view follows the records as they change; a build without them says so.
 *
 * Since R17 H-CLEAR (the owner's final push, 14 Dec) this whole view is the operator's (GET /api/ops/readiness); a person
 * reads personReadiness() below: the path to real money, with no count and no blocker. The words below on plain words
 * still bind the operator's view.
 *
 * The page is read by the person using QED, while the registers are the team's working records, so the view never
 * passes on a register's own words (finish review, 23 Nov: the page printed a credential incident and the team's
 * deadlines). Each open risk is said in plain words written for it here (PLAIN), grouped by area, with its register id
 * one step down. An entry about the team's own operations (its accounts, credentials and keys, incidents, deployment,
 * billing, tools, documents and deadlines: OPERATIONS) is never shown, only counted, and so are the requirements of the
 * team's own working method. A risk with no plain words yet is counted, never quoted, and still blocks when it is
 * critical or high; a test fails until it is placed.
 */
import { deploymentSummary } from './deployment.ts'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homeContextFaults } from './home-currency.ts'
import { driftWords, PROTECTIVE_TABLE_VERSION, recordedDrift } from './protective-table.ts' // R17 EXCHANGE (decision 9)

const APP = join(import.meta.dirname, '..')
const ROOT = join(APP, '..', '..')

export type Severity = 'Critical' | 'High' | 'Medium' | 'Low' | 'Unknown'
export interface Risk { id: string; title: string; severity: Severity; severityText: string; status: string; open: boolean; updated: boolean }
export interface Blocker { kind: 'standing' | 'risk' | 'evidence' | 'requirement'; id: string; title: string; detail: string; severity: Severity; area?: string }
const ORDER: Severity[] = ['Critical', 'High', 'Medium', 'Low', 'Unknown']
const blocks = (s: Severity): boolean => s === 'Critical' || s === 'High'

/** "High (time-bound)", "High for any real-money path", "Med" and "High within the model" all have a severity first. */
export function severityOf(text: string): Severity {
  const t = text.trim().toLowerCase()
  if (t.startsWith('critical')) return 'Critical'
  if (t.startsWith('high')) return 'High'
  if (t.startsWith('med')) return 'Medium'
  if (t.startsWith('low')) return 'Low'
  return 'Unknown'
}
/** A risk stays open unless its standing starts with closed, fixed, retired, resolved, superseded, withdrawn or mitigated (not "partly"). */
export function isOpen(status: string): boolean {
  const s = status.trim().toLowerCase()
  if (/^(closed|fixed|retired|resolved|superseded|withdrawn|mitigated)\b/.test(s) && !/\bpartly\b|\bin part\b/.test(s)) return false
  return true
}

/** A cell an update leaves as it was: empty, a dash, or "n/a". */
const UNCHANGED = /^(|—|–|-|n\/a)$/i
/**
 * The risk register's rows, one per id, each at its latest standing. A later row for an id updates it, however it is
 * marked ("| RISK-034 (update, 20 Nov) | … |", or "| RISK-053 | (Update, 22 Nov) … |"): its severity and status replace
 * the earlier ones, and the title stays the original's. An update whose severity is a dash keeps the severity, and one
 * whose status is a dash or a note on wording ("Superseding note") keeps the standing.
 */
export function parseRisks(md: string): Risk[] {
  const byId = new Map<string, Risk>()
  for (const line of md.split('\n')) {
    const m = /^\|\s*(RISK-\d{3})(\s*\([^)]*\))?\s*\|([^|]*)\|([^|]*)\|([^|]*)\|/.exec(line)
    if (!m) continue
    const [, id, , title, sev, status] = m as unknown as [string, string, string | undefined, string, string, string]
    const was = byId.get(id)
    const severityText = was && UNCHANGED.test(sev.trim()) ? was.severityText : sev.trim()
    const standing = was && (UNCHANGED.test(status.trim()) || /^superseding note\b/i.test(status.trim())) ? was.status : status.trim()
    byId.set(id, { id, title: was ? was.title : title.trim(), severity: severityOf(severityText), severityText, status: standing, open: isOpen(standing), updated: !!was })
  }
  return [...byId.values()]
}

// ------------------------------------------------------------------------------------------------ risks, in plain words

type Area = 'signing' | 'protection' | 'running' | 'wallet' | 'checking' | 'law' | 'privacy' | 'records' | 'build'
/** The areas, in the order the page shows them. */
const AREAS: [Area, string][] = [
  ['signing', 'Signing and who can act'], ['protection', 'What the protections promise'], ['running', 'When QED cannot act'],
  ['wallet', 'The blockchain wallet\'s earned limits'], ['checking', 'How it was checked'], ['law', 'Payments, law and licences'],
  ['privacy', 'Privacy and Ask'], ['records', 'Records and statements'], ['build', 'What QED is built from'],
]
/**
 * Each open risk that bears on the product, said for the person using it: what can go wrong, without the register's
 * references (decisions, evidence ids, documents, experiments, commits). Written from the register's latest row for the
 * id; when a risk's standing changes, its sentence is checked against the new row.
 */
/** The plain words for each open risk are the team's engineering record: kept in register/risk-words.json, which the published copy does not
 * carry (tooling/scripts/release.sh). Where the file is absent no risk is described, and every open risk is counted as undescribed. */
const WORDS = join(APP, 'register', 'risk-words.json')
const PLAIN: Record<string, [Area, string]> = existsSync(WORDS) ? JSON.parse(readFileSync(WORDS, 'utf8')) as Record<string, [Area, string]> : {}
/** Register entries about the team's own operations, never shown on the page: kept in register/risk-operations.json, the team's engineering
 * record, which the published copy does not carry (tooling/scripts/release.sh). Closed ones are listed too, in case one reopens. */
const OPS = join(APP, 'register', 'risk-operations.json')
const OPERATIONS = new Set<string>(existsSync(OPS) ? JSON.parse(readFileSync(OPS, 'utf8')) as string[] : [])

/** A risk's standing in words, without the register's references. */
function standingOf(status: string): string {
  const s = status.trim().toLowerCase()
  if (/^known limitation/.test(s)) return 'A known limit of this build'
  if (/\bpartly\b|\bin part\b|\bnarrowed\b/.test(s)) return 'Partly dealt with'
  if (/^accepted/.test(s)) return 'Accepted for now'
  return 'Open'
}

interface Reason { id: string; says: string; severity: Severity; standing: string }
interface AreaView { id: Area; title: string; reasons: Reason[] }
function byArea(items: (Reason & { area: Area })[]): AreaView[] {
  return AREAS.map(([id, title]) => ({ id, title, reasons: items.filter((x) => x.area === id).sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity) || a.id.localeCompare(b.id)).map(({ area: _area, ...r }) => r) })).filter((a) => a.reasons.length)
}
/** The open risks as the page shows them: the team's own operations left out and counted, the rest in plain words by area. */
function riskView(risks: Risk[]) {
  const open = risks.filter((r) => r.open && !OPERATIONS.has(r.id))
  const described = open.filter((r) => PLAIN[r.id]).map((r) => ({ id: r.id, area: PLAIN[r.id]![0], says: PLAIN[r.id]![1], severity: r.severity, standing: standingOf(r.status) }))
  const undescribed = open.filter((r) => !PLAIN[r.id])
  const count = (sev: Severity) => open.filter((r) => r.severity === sev).length
  return {
    total: risks.length,
    open: { Critical: count('Critical'), High: count('High'), Medium: count('Medium'), Low: count('Low'), Unknown: count('Unknown') },
    blocking: open.filter((r) => blocks(r.severity)).length,
    operations: risks.filter((r) => r.open && OPERATIONS.has(r.id)).length,
    undescribed: undescribed.length,
    undescribedBlocking: undescribed.filter((r) => blocks(r.severity)),
    areas: byArea(described.filter((r) => blocks(r.severity))),
    lower: byArea(described.filter((r) => !blocks(r.severity))),
  }
}

// ------------------------------------------------------------------------------------------------ requirements

interface Entry { id: string; title: string; status: string; needs: string; level: string; section: string }
interface Requirements { entries: Entry[]; sections: { id: string; title: string }[] }
function requirements(): Requirements {
  const p = join(APP, 'register', 'r7.json')
  if (!existsSync(p)) return { entries: [], sections: [] }
  const j = JSON.parse(readFileSync(p, 'utf8')) as Partial<Requirements>
  return { entries: j.entries ?? [], sections: j.sections ?? [] }
}
/**
 * Requirements of the team's own working method (section S1: checkpoints, leaving the release and its deployment and
 * credentials untouched, tools, launch, migration, completion) and entries about its keys, research programme and
 * logistics: never shown, only counted.
 */
const OWN_SECTIONS = new Set(['S1'])
const OWN_REQUIREMENTS = new Set(['R7-063', 'R7-064', 'R7-083', 'R7-115', 'N-013', 'R13-023', 'R13-026', 'R13-028', 'R13-029', 'R13-030', 'R13-062', 'R13-077'])
/** The levels of the requirements register, as checks a person can picture. */
const LEVEL: Record<string, string> = { P: 'a journey through the app in a browser', I: 'a test through the API', C: 'a component test', E: 'an experiment', D: 'a written analysis', U: 'a claim not yet verified' }
const STATUS: Record<string, string> = { Partly: 'Met in part', 'Not met': 'Not met', Blocked: 'Blocked on something outside this work', 'Owner decision': 'Waiting for the owner’s decision' }
/** Where a requirement stands and what would make it met, in words (its level is how it is checked so far; needs, the least that counts). */
function requirementWords(e: Entry): string {
  const said = STATUS[e.status] ?? e.status
  const needs = `It counts as met only with ${LEVEL[e.needs] ?? 'a check'}.`
  if (!e.level || e.level === '-') return `${said}, and nothing checks it yet. ${needs}`
  if (e.level === e.needs) return `${said}, checked so far by ${LEVEL[e.level] ?? 'a check'}.`
  return `${said}, checked so far by ${LEVEL[e.level] ?? 'a check'}. ${needs}`
}

// ------------------------------------------------------------------------------------------------ evidence, build, release

/**
 * Evidence files on record that say how many steps passed and failed: each JSON file in evidence/, and the summary.json
 * of each folder directly inside it (a run that writes many files keeps its counts there, e.g. the judge journey).
 * Deeper folders are not read: a run moved aside (superseded-dirty/ and the like) is not evidence of this build.
 */
function evidence(): { file: string; passed: number; failed: number; producedAt: string | null }[] {
  const dir = join(APP, 'evidence')
  if (!existsSync(dir)) return []
  const out = []
  const files = [
    ...readdirSync(dir).filter((x) => x.endsWith('.json')),
    ...readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(dir, d.name, 'summary.json'))).map((d) => `${d.name}/summary.json`),
  ].sort()
  for (const f of files) {
    try {
      const j = JSON.parse(readFileSync(join(dir, f), 'utf8')) as { passed?: unknown; failed?: unknown; producedAt?: unknown }
      if (typeof j.passed === 'number' && typeof j.failed === 'number') out.push({ file: `evidence/${f}`, passed: j.passed, failed: j.failed, producedAt: typeof j.producedAt === 'string' ? j.producedAt : null })
    } catch { /* not a run summary */ }
  }
  return out
}

let build: { revision: string | null; dirty: boolean | null; at: number } | null = null
/**
 * Read once per process: the code that is running is the code that was there when it started. From git in a checkout;
 * in a container image, which has no git, from QED_REVISION, which the image build records (apps/qed-demo/Dockerfile);
 * whether that tree had uncommitted changes is then unknown (null).
 */
export function buildIdentity(env: NodeJS.ProcessEnv = process.env): { revision: string | null; dirty: boolean | null } {
  if (!build) {
    const git = (args: string[]): string | null => { try { return execFileSync('git', args, { cwd: APP, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { return null } }
    const revision = git(['rev-parse', 'HEAD'])
    const recorded = env.QED_REVISION && /^[0-9a-f]{7,40}$/.test(env.QED_REVISION) ? env.QED_REVISION : null
    if (revision === null && recorded) build = { revision: recorded, dirty: null, at: Date.now() }
    else { const status = git(['status', '--porcelain', '--', '.']); build = { revision, dirty: status === null ? null : status.length > 0, at: Date.now() } }
  }
  return { revision: build.revision, dirty: build.dirty }
}
function release(): { id: string | null; manifestDigest: string | null; files: number | null } {
  try {
    const v = JSON.parse(readFileSync(join(APP, 'chain', 'VENDORED.json'), 'utf8')) as { release?: { id?: string; savedManifestDigest?: string; savedManifestFileCount?: number } }
    return { id: v.release?.id ?? null, manifestDigest: v.release?.savedManifestDigest ?? null, files: v.release?.savedManifestFileCount ?? null }
  } catch { return { id: null, manifestDigest: null, files: null } }
}

/** These hold whatever the records say: they are what this build is. */
const STANDING: Blocker[] = [
  { kind: 'standing', id: 'test-build', title: 'A test build: valueless tokens on a local chain, paper venues and a paper bank', detail: 'Nothing here moves money. Connecting real accounts, a public chain or a hosted service each needs the owner\'s separate decision.', severity: 'Critical' },
  { kind: 'standing', id: 'no-independent-review', title: 'No one outside this work has reviewed it', detail: 'Every review so far was by an agent of the same model family as the author. An independent security assessment and an audit of the contracts are required before any real money.', severity: 'Critical' },
]

/** R17 H-PUBFIX2 (B1): in a build without the team's risk register (the release leaves it in the workspace), its place. */
const REGISTER_IN_WORKSPACE: Blocker = { kind: 'risk', id: 'risk-register-in-workspace', title: 'The risk register is kept in the team\'s workspace, not in this build', detail: 'Its open risks are read in the workspace. This view counts them as one critical blocker and never as none.', severity: 'Critical' }

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/**
 * The view. `sources` stands in for the registers when given (tests): the risk register's text (null: no register in
 * this build) and the requirements register's entries and sections.
 */
export function readiness(sources: { risks?: string | null; requirements?: Requirements } = {}): Record<string, unknown> {
  const homeContext = homeContextFaults()
  const marketData = deploymentSummary()
  const riskFile = join(ROOT, 'docs', 'shared', 'RISK_REGISTER.md')
  const md = sources.risks !== undefined ? sources.risks : existsSync(riskFile) ? readFileSync(riskFile, 'utf8') : null
  const risks = md === null ? null : riskView(parseRisks(md))
  const reg = sources.requirements ?? requirements()
  const reqs = reg.entries.filter((e) => !OWN_SECTIONS.has(e.section) && !OWN_REQUIREMENTS.has(e.id))
  const areaOf = (section: string): string => (reg.sections.find((s) => s.id === section)?.title ?? 'Other requirements').replace(/\s*\((?:mandate )?sections? [^)]*\)\s*$/i, '')
  const runs = evidence()
  const blockers: Blocker[] = [...STANDING]
  for (const a of risks?.areas ?? []) for (const r of a.reasons) blockers.push({ kind: 'risk', id: r.id, title: r.says, detail: r.standing, severity: r.severity, area: a.title })
  const unplaced = risks?.undescribedBlocking ?? []
  if (unplaced.length) blockers.push({ kind: 'risk', id: 'not-yet-described', title: `${plural(unplaced.length, 'open critical or high risk')} in the register ${unplaced.length === 1 ? 'is' : 'are'} not yet described on this page`, detail: `${unplaced.length === 1 ? 'It counts' : 'They count'} as a reason this build is not ready until ${unplaced.length === 1 ? 'it is' : 'they are'}.`, severity: unplaced.some((r) => r.severity === 'Critical') ? 'Critical' : 'High' })
  const failing = runs.filter((e) => e.failed > 0)
  for (const e of failing) blockers.push({ kind: 'evidence', id: e.file, title: `${plural(e.failed, 'failing step')} in ${e.file}`, detail: `${e.passed} passed, ${e.failed} failed${e.producedAt ? `, ${e.producedAt}` : ''}.`, severity: 'High' })
  const unmet = reqs.filter((e) => e.status !== 'Met' && e.status !== 'Not applicable')
  for (const e of unmet) blockers.push({ kind: 'requirement', id: e.id, title: e.title, detail: requirementWords(e), severity: e.status === 'Blocked' || e.status === 'Not met' ? 'High' : 'Medium', area: areaOf(e.section) })
  // R17 H-PUBFIX2 (B1): the release leaves the team's working register in the workspace. Without it the view holds as
  // if its risks were open: one critical blocker in their place, said plainly, never a count of none.
  if (risks === null) blockers.push(REGISTER_IN_WORKSPACE)
  const riskCount = risks === null ? 1 : risks.blocking
  const riskWords = risks === null ? 'the risk register is kept in the team\'s workspace, not in this build' : plural(riskCount, 'open critical or high risk')
  const total = STANDING.length + riskCount + failing.length + unmet.length
  return {
    marketData,
    ready: false,
    verdict: 'Not ready for real money',
    because: `${plural(total, 'blocker')}: ${STANDING.length} standing, ${riskWords}, ${plural(failing.length, 'failing evidence run')}, and ${plural(unmet.length, 'requirement')} not yet met (${unmet.filter((e) => e.status === 'Partly').length} of them in part).`,
    build: buildIdentity(),
    release: release(),
    risks: risks === null ? null : { total: risks.total, open: risks.open, blocking: risks.blocking, operations: risks.operations, undescribed: risks.undescribed, undescribedBlocking: unplaced.length, areas: risks.areas, lower: risks.lower },
    requirements: { total: reqs.length, met: reqs.filter((e) => e.status === 'Met').length, partly: reqs.filter((e) => e.status === 'Partly').length, notMet: reqs.filter((e) => e.status === 'Not met').length, blocked: reqs.filter((e) => e.status === 'Blocked').length, operations: reg.entries.length - reqs.length },
    evidence: runs,
    // G-WALK W-13: what a person reads first, from the same counts as `because`: paper money, not ready, the main reasons
    // in a few lines and how many requirements are open. personReadiness() below is the answer a person gets.
    plain: {
      says: 'QED runs on paper money. It is not ready for real money.',
      reasons: [
        'It is a test build: nothing here moves real money.',
        'No one outside this work has reviewed it yet.',
        ...(risks === null ? ['The risk register is kept in the team\'s workspace, not in this build.'] : riskCount ? [`${plural(riskCount, 'open risk')} ${riskCount === 1 ? 'is' : 'are'} rated critical or high.`] : []),
        ...(failing.length ? [`${failing.length} of QED's own test runs ${failing.length === 1 ? 'is' : 'are'} failing.`] : []),
        `${unmet.length} of ${reqs.length} requirements are not yet met.`,
      ],
      openRequirements: unmet.length,
      blockers: total,
    },
    // money written with no household's home currency in scope, by call site (home-currency.ts, D-250): any is a fault to fix
    homeContext: { total: homeContext.reduce((n, f) => n + f.count, 0), sites: homeContext.map((f) => ({ site: f.site, count: f.count, where: f.where })) },
    // R17 EXCHANGE (ADR-5 decision 9; review m7): the protective amounts' band test, with its one line for the page
    protective: (() => { const drift = recordedDrift(Date.now()); return { table: PROTECTIVE_TABLE_VERSION, drifted: drift.map((x) => ({ row: x.row, currency: x.currency, figure: x.figure.toString(), rule: x.rule.toString(), why: x.why })), words: driftWords(drift) } })(),
    blockers,
  }
}

/** What QED does today, as a person reads it on /readiness (R17 H-CLEAR): each one true of this build, on paper money. */
const BUILT: { title: string; says: string }[] = [
  // R17 H-PUBFIX: true for every home (the parts that work in rupees only are closed to another home, server/parts-table.ts)
  { title: 'Every money task, end to end', says: 'Paying, saving, investing, earning and protecting a rupee household all work end to end today; a household in another currency uses every part that works in its own currency.' },
  // R17 H-PUBFIX2 (M2): the labelled example approves its own paper payments (server/approval-proof.ts exampleApprovalProof)
  { title: 'You approve with your passkey', says: 'Outside the labelled example household, money moves only after you sign on your own device; the example\'s own approval is refused for every other account. QED never receives your fingerprint, face or PIN.' },
  { title: 'Limits kept by code', says: 'The limits you sign are enforced by code the assistant cannot change.' },
  { title: 'Proof of every step', says: 'Every action keeps who did it, why, and the checks it passed.' },
  { title: 'Your money stays in your account', says: 'By design, QED never holds your money or takes deposits.' },
  { title: 'Built to connect', says: 'Adapters for banks through India\'s Account Aggregator network, brokers, payments, identity and cards, each built to the provider\'s published API and tested against a conforming simulator.' },
]

/** The steps that open real money, from QED's compliance research (server/legal.ts, the matrix of 23 Nov 2026). */
const STEPS: { title: string; says: string }[] = [
  { title: 'Licensed partners', says: 'An agreement with a licensed partner for each route: a bank or payment aggregator for payments and UPI AutoPay mandates, a regulated FIU on the Account Aggregator network for account data, an authorised dealer bank for money abroad, a registered broker for investing and a registered investment adviser for advice.' },
  { title: 'Registrations of QED\'s own', says: 'Only where QED\'s own design needs one, such as registering with FIU-IND before QED exchanges or holds digital assets for anyone.' },
  { title: 'An independent review', says: 'An independent security assessment and an audit of the contracts, before the first real payment.' },
  { title: 'One route at a time', says: 'Each route opens only once its partner agreement is recorded in QED.' },
]


/**
 * Readiness as a person reads it (R17 H-CLEAR, the owner's final push of 14 Dec): the path to real money, stated
 * positively and truly. It names the money mode QED runs on today, what is built, and the steps that open real money
 * (licensed partners, QED's own registrations where its design needs one, an independent review, one route at a time),
 * with the build and the release it derives from; the page names the money mode first, in the session's words. It carries
 * no verdict, no count and no list of blockers: those are
 * the team's working records, and the operator's whole answer (readiness() above: every blocker, risk, requirement and
 * evidence run, the installation's market-data mode and its reason, the call sites) stays at GET /api/ops/readiness
 * (server/ops/http.ts). `ready` stays false, as readiness() computes it: nothing here moves real money.
 */
export function personReadiness(full: Record<string, unknown> = readiness()): Record<string, unknown> {
  const { ready, build, release: rel, marketData } = full as { ready: boolean; build: unknown; release: unknown; marketData?: { mode: string } }
  // the money mode itself is named by the page, in the session's own words (src/screens/Readiness.tsx todayWords): only
  // server/mode.ts and server/core.ts read the setting (server/mode.r17-mode.test.ts)
  return {
    ready: ready === true,
    says: 'Real money opens one route at a time, each with a licensed partner.',
    built: BUILT,
    steps: STEPS,
    build,
    release: rel,
    ...(marketData ? { marketData: { mode: marketData.mode } } : {}),
  }
}
