/**
 * The coverage report (R15): browser/coverage/controls.json (the inventory) against what the journeys exercised (the event lines
 * written by browser/coverage/record.ts) and the states they marked. Writes browser/coverage/REPORT.md and gaps.json.
 *
 *   node browser/coverage/report.ts [--controls <file>] [--events <dir>] [--out <REPORT.md>]
 *
 * Matching: a distinct control is "exercised" when some recorded event reached the same role and accessible name (digits and amounts
 * masked, as the inventory masks them) on the same route pattern; a shell control ("*": navigation, the Ask field, the account menu)
 * matches on any route. A journey runs on its own accounts, so accounts are not compared: the same control on another account counts.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { coverageDir, STATES } from './record.ts'
import { parseArgs, refuse } from '../../scripts/lib/target.ts'

type J = Record<string, any>
// D-268: it reads files only (no stack); an unknown argument is refused
let parsedArgs: ReturnType<typeof parseArgs>
try { parsedArgs = parseArgs(process.argv.slice(2), { value: ['controls', 'events', 'out'] }) } catch (e) { refuse(e) }
const flag = (n: string): string | undefined => parsedArgs.flags[n]
const controlsFile = flag('controls') ?? join(import.meta.dirname, 'controls.json')
const eventsDir = flag('events') ?? coverageDir()
const outFile = flag('out') ?? join(import.meta.dirname, 'REPORT.md')
const inv = JSON.parse(readFileSync(controlsFile, 'utf8')) as J
const lines = (f: string): J[] => (existsSync(join(eventsDir, f)) ? readFileSync(join(eventsDir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as J) : [])
const events = lines('events.jsonl'), marks = lines('states.jsonl')
const specs = new Set(events.map((e) => String(e.who)))

const key = (route: string, role: string, nameKey: string): string => `${route}|${role}|${nameKey}`
const hit = new Set(events.map((e) => key(e.route, e.role, e.nameKey)))
const hitAny = new Set(events.map((e) => `${e.role}|${e.nameKey}`))
const hitWho = new Map<string, Set<string>>()
for (const e of events) { const k = key(e.route, e.role, e.nameKey); if (!hitWho.has(k)) hitWho.set(k, new Set()); hitWho.get(k)!.add(String(e.who).split(':')[0]!) }

const distinct = inv.distinct as J[]
const isExercised = (d: J): boolean => (d.route === '*' ? hitAny.has(`${d.role}|${d.nameKey}`) : hit.has(key(d.route, d.role, d.nameKey)))
const exercised = distinct.filter(isExercised), not = distinct.filter((d) => !isExercised(d))
const unnamed = distinct.filter((d) => d.flags.unnamed)
// a control is dead only if it was dead wherever it was seen (the flag is ANDed across pages) and is not disabled
const dead = distinct.filter((d) => d.flags.dead && !d.flags.disabled)
const pages = inv.pages as J[]
const reached = pages.filter((p) => !p.notReachable)
const notReachable = pages.filter((p) => p.notReachable)
const routesInv = new Set(reached.map((p) => p.route as string))

// states per route: detected by text in the inventory, or marked by a journey
const stateOf = new Map<string, Map<string, string>>()
for (const r of routesInv) stateOf.set(r, new Map())
for (const p of reached) for (const [st, why] of Object.entries(p.states as J)) { const m = stateOf.get(p.route as string)!; if (!m.has(st)) m.set(st, `A ${p.person}`) ; void why }
for (const m of marks) { if (!stateOf.has(m.route)) stateOf.set(m.route, new Map()); stateOf.get(m.route)!.set(m.state, `M ${String(m.who).split(':')[0]}`) }
const cell = (route: string, st: string): string => { const v = stateOf.get(route)?.get(st); return v ? v.startsWith('M') ? 'M' : 'a' : '.' }
const reachedTotals = Object.fromEntries(STATES.map((st) => [st, [...stateOf.values()].filter((m) => m.has(st)).length]))
const markedTotals = Object.fromEntries(STATES.map((st) => [st, [...stateOf.values()].filter((m) => m.get(st)?.startsWith('M')).length]))

// layout and quality
const overflow = reached.filter((p) => (p.overflowX as number) > 0)
const withIssues = reached.filter((p) => (p.issues as string[]).length)
const small = distinct.filter((d) => d.widths.includes(390) && !d.flags.inline && !d.flags.disabled && d.role !== 'textbox' && (d.smallest.w < 24 || d.smallest.h < 24) && ['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'disclosure', 'combobox'].includes(d.role))
const below44 = distinct.filter((d) => d.widths.includes(390) && !d.flags.inline && !d.flags.disabled && ['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'disclosure', 'combobox'].includes(d.role) && (d.smallest.w < 44 || d.smallest.h < 44) && !(d.smallest.w < 24 || d.smallest.h < 24))

const perRoute = new Map<string, { total: number; ex: number }>()
for (const d of distinct) { const r = perRoute.get(d.route) ?? { total: 0, ex: 0 }; r.total++; if (isExercised(d)) r.ex++; perRoute.set(d.route, r) }
const gaps = [...perRoute.entries()].map(([route, v]) => ({ route, total: v.total, exercised: v.ex, gap: v.total - v.ex })).sort((a, b) => b.gap - a.gap)

// Why a control no recorded journey reached was not reached: a reason the report can defend, or "unreached" (a journey should be added).
const CONSEQUENCE = /approve|pay\b|pay |send|sign|stop|pause|remove|revoke|cancel|delete|confirm|discard|resume|accept|decline|dispute|release|refund|fund\b|deliver|submit|place|buy|sell|convert|create|add |save|set up|unlock|clear|reset|end |sign out|download|open the household|use a passkey|continue with|recover|hold to|keep it open/i
const reasonOf = (d: J): string => {
  if (CONSEQUENCE.test(d.name)) return 'consequential: changes money, authority or the account; operated only by the journeys that check what it did'
  if (/^\/(earn|workspace|settle)/.test(d.route) && /client|member|invite|counterparty|netting|quote|offer|claim|listing|bounty|role|signer/i.test(d.name)) return 'needs a second household'
  if (/wait|lapse|renew|expire|later|until/i.test(d.name)) return 'needs time to pass'
  if (['textbox', 'spinbutton', 'searchbox', 'combobox'].includes(d.role)) return 'a field: filled by the journey that submits its form'
  if (['radio', 'checkbox'].includes(d.role)) return 'a choice inside a form'
  return 'unreached'
}
const PILLARS = ['/', '/pay', '/save', '/holdings', '/earn', '/protect', '/activity']
const SIGNED_OUT_ROUTES = ['/ (sign-in)', '/ (sign-up)', '/', '/judge', '/recover', '/reset-password', '/verify-email', '/no-such-page']
const inScope = (d: J): boolean => (PILLARS.includes(d.route) || d.route === '*' || SIGNED_OUT_ROUTES.includes(d.route)) && (d.widths.includes(1440) || d.widths.includes(390))
const scope = distinct.filter(inScope)
const scopeNot = scope.filter((d) => !isExercised(d))
const byReason = new Map<string, J[]>()
for (const d of scopeNot) { const r = reasonOf(d); if (!byReason.has(r)) byReason.set(r, []); byReason.get(r)!.push(d) }
const reasonRows = [...byReason.entries()].sort((a, b) => b[1].length - a[1].length)
const unreached = (byReason.get('unreached') ?? []).sort((a, b) => b.persons.length - a.persons.length)
// ranked by what a first-time owner is likeliest to press: links and buttons on Home, Spend, Save, Grow, Earn, Protect and Activity, then the signed-out pages
const rank = (d: J): number => (['link', 'button', 'tab', 'disclosure'].includes(d.role) ? 0 : 1) * 10 + (d.route === '*' ? 0 : PILLARS.indexOf(d.route) >= 0 ? 1 + PILLARS.indexOf(d.route) : 9)

const esc = (s: string): string => s.replace(/\|/g, '/').replace(/\s+/g, ' ').slice(0, 70)
const list = (rows: J[], max = 60): string => rows.slice(0, max).map((d) => `- \`${d.route}\` ${d.role} "${esc(d.name)}"${d.via ? ` (${esc(d.via)})` : ''} [${d.section}; ${d.persons.slice(0, 3).join(', ')}]`).join('\n') + (rows.length > max ? `\n- ... and ${rows.length - max} more (all in controls.json)` : '')
const notByRoute = new Map<string, J[]>()
for (const d of not) { if (!notByRoute.has(d.route)) notByRoute.set(d.route, []); notByRoute.get(d.route)!.push(d) }

const md = `# Every-control coverage report

Generated ${new Date().toISOString()} by \`browser/coverage/report.ts\` from \`controls.json\` (inventory run ${inv.generatedAt} on ${inv.base}, ${inv.auth} sessions, widths ${inv.widths.join(' and ')} px) and ${events.length} recorded events from ${specs.size} journey${specs.size === 1 ? '' : 's'} (${eventsDir}).
**The "exercised" figures are only as wide as the journeys that were run with recording on** (QED_COVERAGE=1 for an existing spec; the r15-walk specs always record). This report does not claim a control is untested because no recorded journey reached it: it says no recorded journey did.

## Counts

| | |
|---|---|
| Accounts inventoried | ${(inv.persons as string[]).length} (${(inv.persons as string[]).join(', ')}) plus the signed-out pages |
| Routes inventoried (patterns) | ${routesInv.size} (${notReachable.length / Math.max(1, (inv.widths as number[]).length)} dynamic route visits had no record to open on some account) |
| Page visits | ${pages.length} |
| Distinct controls (identical repeated rows counted once; shell controls once under \`*\`) | **${distinct.length}** |
| Exercised by a recorded journey | **${exercised.length}** |
| Not exercised by any recorded journey | **${not.length}** |
| With no accessible name | **${unnamed.length}** |
| Dead (enabled, visible, no handler, link or native behaviour) | **${dead.length}** |
| Pages with sideways scroll | ${overflow.length} |
| Pages with a script error, console error or HTTP 5xx/4xx (other than 401, 404, 409) | ${withIssues.length} |
| Touch targets under 24 x 24 px at 390 px (WCAG 2.2 SC 2.5.8 minimum, links inside text excluded) | ${small.length} |
| Further targets under 44 x 44 px at 390 px (the design guidance, not a failure of 2.5.8) | ${below44.length} |

### Journeys that were recorded

${[...specs].sort().map((s) => `- ${s} (${events.filter((e) => e.who === s).length} events)`).join('\n') || '- none yet: run a journey with QED_COVERAGE=1'}

## States reached per route

\`M\` = a journey marked it (reachedState); \`a\` = the page's text matched the state's words in the inventory (a heuristic: read the match in controls.json before relying on it); \`.\` = not reached. "normal" means the page drew its heading.

| Route | ${STATES.join(' | ')} |
|---|${STATES.map(() => '---').join('|')}|
${[...stateOf.keys()].sort().map((r) => `| \`${r}\` | ${STATES.map((st) => cell(r, st)).join(' | ')} |`).join('\n')}

Routes reaching each state (of ${stateOf.size}): ${STATES.map((st) => `${st} ${reachedTotals[st]} (${markedTotals[st]} marked)`).join('; ')}.

States **not reached on any route**: ${STATES.filter((st) => !reachedTotals[st]).join(', ') || 'none'}.

${notReachable.length ? `### Routes with nothing to open\n\n${[...new Set(notReachable.map((p) => `${p.person}: ${p.route}`))].join('\n- ').replace(/^/, '- ')}\n` : ''}

## Where the gaps are (distinct controls not exercised, by route)

| Route | Distinct | Exercised | Not |
|---|---|---|---|
${gaps.slice(0, 40).map((g) => `| \`${g.route}\` | ${g.total} | ${g.exercised} | ${g.gap} |`).join('\n')}

## Scope the owner named: Home, Spend, Save, Grow, Earn, Protect, Activity, the shell and the signed-out pages (1440 and 390 px)

${scope.length} distinct controls in scope; ${scope.length - scopeNot.length} exercised; ${scopeNot.length} not, by reason:

| Reason | Controls |
|---|---|
${reasonRows.map(([r, l]) => `| ${r} | ${l.length} |`).join('\n')}

Reached by no journey and with no reason to leave them (the first 40, most likely to be pressed first):

${unreached.sort((a, b) => rank(a) - rank(b)).slice(0, 40).map((d) => `- \`${d.route}\` ${d.role} "${esc(d.name)}" [${d.section}]`).join('\n') || 'none'}

## Controls not exercised by any recorded journey

${[...notByRoute.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 25).map(([r, rows]) => `### \`${r}\` (${rows.length})\n\n${list(rows, 25)}`).join('\n\n')}

## Controls with no accessible name

${unnamed.length ? list(unnamed, 80) : 'none'}

## Dead controls

${dead.length ? list(dead, 80) : 'none found by the inventory (it reads each element\'s React handlers and its ancestors\', links and native behaviour; it does not click)'}

## Touch targets under 24 px at 390 px

${small.length ? small.slice(0, 80).map((d) => `- \`${d.route}\` ${d.role} "${esc(d.name)}": ${d.smallest.w} x ${d.smallest.h} px [${d.section}; ${d.persons.slice(0, 2).join(', ')}]`).join('\n') : 'none'}

## Pages that scroll sideways

${overflow.length ? overflow.map((p) => `- ${p.person} \`${p.route}\` at ${p.width} px: ${p.overflowX} px`).join('\n') : 'none'}

## Pages with script errors, console errors or HTTP errors

${withIssues.length ? withIssues.slice(0, 60).map((p) => `- ${p.person} \`${p.route}\` at ${p.width} px: ${(p.issues as string[]).join('; ')}`).join('\n') : 'none'}
`
writeFileSync(outFile, md)
writeFileSync(join(import.meta.dirname, 'gaps.json'), `${JSON.stringify({ generatedAt: new Date().toISOString(), counts: { routes: routesInv.size, pages: pages.length, distinct: distinct.length, exercised: exercised.length, notExercised: not.length, unnamed: unnamed.length, dead: dead.length, small24: small.length, below44: below44.length, overflowPages: overflow.length, issuePages: withIssues.length, scope: scope.length, scopeNotExercised: scopeNot.length, scopeByReason: Object.fromEntries(reasonRows.map(([r, l]) => [r, l.length])) }, states: { reached: reachedTotals, marked: markedTotals }, gaps }, null, 1)}\n`)
console.log(`[report] ${distinct.length} distinct, ${exercised.length} exercised, ${not.length} not, ${unnamed.length} unnamed, ${dead.length} dead -> ${outFile}`)
