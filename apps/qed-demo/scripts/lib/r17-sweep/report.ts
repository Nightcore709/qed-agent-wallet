/**
 * R17 sweep: the tables of docs/handoff/r17/sweep-baseline.md, generated from a run's JSON so the figures are the run's own.
 *   node scripts/lib/r17-sweep/report.ts <run dir> [parity-run dir]   prints markdown tables to stdout
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.argv[2]!, parityDir = process.argv[3]
const rd = <T>(d: string, f: string): T | null => (existsSync(join(d, f)) ? JSON.parse(readFileSync(join(d, f), 'utf8')) as T : null)
type F = { rule: string; severity: string; pageId: string; currency: string; household: string; selector: string; crop?: string; box: { w: number; h: number }; where: { width: number; theme: string }[]; note?: string; html: string }
const findings = rd<F[]>(dir, 'findings.json') ?? []
const summary = rd<Record<string, unknown>>(dir, 'summary.json')
const table = (head: string[], rows: (string | number)[][]): string => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n')
const count = (fn: (f: F) => string): [string, number][] => Object.entries(findings.reduce<Record<string, number>>((m, f) => { const k = fn(f); m[k] = (m[k] ?? 0) + 1; return m }, {})).sort((a, b) => b[1] - a[1])
const sev: Record<string, number> = { high: 3, medium: 2, low: 1 }
console.log(`Run summary: ${JSON.stringify(summary)}\n`)
console.log('### Findings by rule\n' + table(['rule', 'findings'], count((f) => f.rule)))
console.log('\n### Findings by currency\n' + table(['currency', 'findings'], count((f) => f.currency)))
console.log('\n### Findings by household\n' + table(['household', 'findings'], count((f) => f.household)))
console.log('\n### Findings by page (top 40)\n' + table(['page', 'findings'], count((f) => f.pageId).slice(0, 40)))
const worst = [...findings].sort((a, b) => (sev[b.severity]! - sev[a.severity]!) || (b.where.length - a.where.length) || (b.box.w * b.box.h - a.box.w * a.box.h)).slice(0, 30)
console.log('\n### The 30 worst findings (severity, then how many widths and themes it occurs in, then size)\n' + table(['#', 'rule', 'page', 'currency/household', 'selector', 'where', 'crop'], worst.map((f, i) => [i + 1, f.rule, f.pageId, `${f.currency}/${f.household}`, '`' + f.selector.slice(-70) + '`', f.where.length, f.crop ?? ''])))
// the same element in several currencies is one group: the selector with its position numbers removed
const groupKey = (f: F): string => `${f.rule} | ${f.pageId} | ${f.selector.replace(/:nth-of-type\(\d+\)/g, '').slice(-90)}`
const groups = new Map<string, { n: number; cur: Set<string>; hh: Set<string>; worst: F }>()
for (const f of findings) { const k = groupKey(f); const g = groups.get(k) ?? { n: 0, cur: new Set(), hh: new Set(), worst: f }; g.n++; g.cur.add(f.currency); g.hh.add(f.household); groups.set(k, g) }
console.log(`\n### Distinct findings across currencies: ${groups.size} groups from ${findings.length} findings (the same element with its position numbers removed)\n` + table(['group (rule | page | selector)', 'findings', 'currencies', 'households', 'crop'], [...groups].sort((a, b) => b[1].n - a[1].n).map(([k, g]) => ['`' + k.replace(/\|/g, '/') + '`', g.n, g.cur.size, [...g.hh].join('+'), g.worst.crop ?? ''])))
const sd = rd<Record<string, { opened: boolean; refusal: { message: string } | null; steps: { name: string; ok: boolean; status?: number; message: string }[] }>>(dir, 'seed-notes.json') ?? {}
console.log('\n### What could be seeded per currency (seeded household; refusals are parity evidence)\n' + table(['currency', 'seeded', 'refused (status: reason)'], Object.entries(sd).filter(([k]) => k.endsWith('/seeded')).map(([k, v]) => [k.split('/')[0]!, v.opened ? `${v.steps.filter((x) => x.ok).length}/${v.steps.length}` : 'household refused: ' + (v.refusal?.message ?? '').slice(0, 80), v.steps.filter((x) => !x.ok).map((x) => `${x.name} (${x.status ?? '?'}: ${x.message.replace(/^.*?(rupees_only|invalid)[^a-z]*/i, '$1 ').slice(0, 70)})`).join('; ').replace(/\|/g, '/')])))
const clip = rd<{ pageId: string; currency: string; clipped: { selector: string; kind: string; text: string; scroll: { w: number; h: number }; client: { w: number; h: number } }[] }[]>(dir, 'clipped.json') ?? []
const cl = new Map<string, { n: number; text: string; over: number }>()
for (const c of clip) for (const x of c.clipped) { if (x.kind !== 'clip' || /header\.topbar|autonomy/.test(x.selector)) continue; const over = Math.max(x.scroll.w - x.client.w, x.scroll.h - x.client.h); if (over < 6) continue; const k = `${c.pageId} | ${x.selector.replace(/:nth-of-type\(\d+\)/g, '').slice(-80)}`; const e = cl.get(k) ?? { n: 0, text: x.text, over: 0 }; e.n++; e.over = Math.max(e.over, over); cl.set(k, e) }
console.log(`\n### Text clipped by its own box (kind "clip", overshoot of 6 px or more; ellipsis truncation and the top bar's collapsing labels are in clipped.json but not listed): ${cl.size} distinct\n` + table(['page | selector', 'times', 'max overshoot px', 'text'], [...cl].sort((a, b) => b[1].over - a[1].over).slice(0, 40).map(([k, v]) => ['`' + k.replace(/\|/g, '/') + '`', v.n, v.over, v.text.slice(0, 40).replace(/\|/g, '/')])))
const edges = rd<{ pageId: string; currency: string; household: string; width: number; theme: string; culprits: { selector: string; past: number }[] }[]>(dir, 'overflow-edges.json') ?? []
if (edges.length) console.log('\n### Overflow past the right edge by element (browser/support/overflow.ts, 320/375/768)\n' + table(['page', 'currency/household', 'width', 'theme', 'worst element', 'past px'], edges.slice(0, 40).map((e) => [e.pageId, `${e.currency}/${e.household}`, e.width, e.theme, '`' + (e.culprits[0]?.selector ?? '').slice(-60) + '`', e.culprits[0]?.past ?? 0])))
const cons = rd<{ pageId: string; currency: string; household: string; width: number; theme: string; consoleErrors: string[]; failedRequests: string[] }[]>(dir, 'console.json') ?? []
const msgs = new Map<string, number>()
for (const c of cons) for (const m of [...c.consoleErrors, ...c.failedRequests]) { const k = `${c.pageId} | ${m.slice(0, 140)}`; msgs.set(k, (msgs.get(k) ?? 0) + 1) }
console.log('\n### Console errors and failed requests (page | message | times)\n' + table(['page | message', 'times'], [...msgs].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([k, v]) => [k.replace(/\|/g, '/'), v])))
const ov = rd<{ pageId: string; currency: string; household: string; width: number; theme: string; overflowPx: number }[]>(dir, 'overflow.json') ?? []
console.log('\n### Horizontal overflow of the document\n' + (ov.length ? table(['page', 'currency/household', 'width', 'theme', 'px'], ov.slice(0, 60).map((o) => [o.pageId, `${o.currency}/${o.household}`, o.width, o.theme, o.overflowPx])) + (ov.length > 60 ? `\n(${ov.length - 60} more in overflow.json)` : '') : 'none measured'))
const words = rd<Record<string, { words: number; panel?: { selector: string; words: number } }>>(dir, 'words.json') ?? {}
console.log('\n### Visible words in main, seeded INR household, 1440 px, dark (largest first; method of scripts/uiux-shots.ts)\n' + table(['page', 'words in main', 'named panel'], Object.entries(words).sort((a, b) => b[1].words - a[1].words).map(([k, v]) => [k, v.words, v.panel ? `${v.panel.selector}: ${v.panel.words}` : ''])))
const mw = rd<{ countsByWord: Record<string, number>; pages: Record<string, unknown[]> }>(dir, 'mode-words.json')
if (mw) console.log('\n### Not-real-money wording (distinct text per page; counts per word)\n' + table(['word', 'distinct (text, place) pairs'], Object.entries(mw.countsByWord).sort((a, b) => b[1] - a[1])) + `\n\nPages with such wording: ${Object.keys(mw.pages).length}`)
if (parityDir) {
  const p = rd<Record<string, Record<string, { state: string }>>>(parityDir, 'parity-live.json') ?? {}
  const routes = [...new Set(Object.values(p).flatMap((x) => Object.keys(x)))].filter((r) => r !== '*').sort()
  const cur = Object.keys(p)
  const sym: Record<string, string> = { open: 'O', 'read-only': 'R', closed: 'C', unreachable: 'X', 'cannot-open': 'X' }
  console.log('\n### Live parity (O open, R read-only, C closed, X cannot be reached: no household opens in that currency)\n' + table(['page', ...cur], routes.map((r) => [r, ...cur.map((c) => sym[p[c]?.[r]?.state ?? ''] ?? '-')])))
}
