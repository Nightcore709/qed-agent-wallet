/**
 * R17 sweep self-test: the detector run on a page of known blanks (one per rule) and known-good elements. It must catch every
 * planted blank and report none of the good ones (a correct empty state, a drawn chart, a filled card, a form). Exit status 1 if not.
 *   node scripts/lib/r17-sweep/selftest.ts [out.json]
 */
import { writeFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
import { detectInPage } from './detector.ts'

const PAGE = `<!doctype html><html><head><style>
body{margin:0;background:#111;color:#eee;font:14px sans-serif;padding:16px;width:900px}
.card{border:1px solid #765;background:#1a1a1a;border-radius:12px;padding:12px;margin:12px 0;width:360px}
.sec{margin:20px 0}
table{border-collapse:collapse;width:360px}th,td{border:1px solid #444;padding:8px}
.skel{height:40px;width:200px;background:#333}
.empty-state{border:1px dashed #765;padding:16px;width:360px}
</style></head><body>
<div class="sec" id="p-empty-box"><div class="card" style="height:90px"></div></div>
<div class="sec" id="p-empty-chart"><svg width="300" height="120" viewBox="0 0 300 120"><line class="grid" x1="0" x2="300" y1="30" y2="30" stroke="#555"/><line class="grid" x1="0" x2="300" y1="90" y2="90" stroke="#555"/><line class="axis" x1="0" x2="300" y1="119" y2="119" stroke="#888"/></svg></div>
<div class="sec" id="p-stuck-loading"><div class="skel" aria-hidden="true"></div></div>
<div class="sec" id="p-placeholder-only"><div class="card"><span style="display:inline-block;width:80px;height:34px">undefined</span></div></div>
<div class="sec" id="p-empty-collection"><table><thead><tr><th>Date</th><th>Amount</th></tr></thead><tbody></tbody></table></div>
<div class="sec" id="p-hollow"><div class="card" style="height:240px"><span style="display:block;width:60px;height:14px">Hi</span></div></div>
<div class="sec" id="p-no-next-step"><div class="empty-state"><h3>No payments yet</h3><p>Payments you make will be listed here.</p></div></div>
<!-- good ones: none of these may be reported -->
<div class="sec" id="g-empty-state-with-action"><div class="empty-state"><h3>No payees yet</h3><p>Add someone to pay.</p><a href="/pay">Add a payee</a></div></div>
<div class="sec" id="g-chart"><svg width="300" height="120" viewBox="0 0 300 120"><line class="grid" x1="0" x2="300" y1="30" y2="30" stroke="#555"/><path class="series" d="M0 100 L100 60 L200 70 L300 20" stroke="#c9a" fill="none" stroke-width="2"/></svg></div>
<div class="sec" id="g-card"><div class="card"><h3>Savings</h3><p>Your savings are 12,000 and grow every month.</p></div></div>
<div class="sec" id="g-form"><div class="card"><label>Amount <input value=""></label></div></div>
<div class="sec" id="g-table"><table><thead><tr><th>Date</th><th>Amount</th></tr></thead><tbody><tr><td>1 Dec</td><td>500</td></tr></tbody></table></div>
<div class="sec" id="g-table-with-sentence"><p>No transactions in this period.</p><table><thead><tr><th>Date</th><th>Amount</th></tr></thead><tbody></tbody></table></div>
</body></html>`

async function run(html: string) {
  const b = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await (await b.newContext({ viewport: { width: 960, height: 900 } })).newPage()
  await page.setContent(html)
  const res = await page.evaluate(detectInPage, {})
  const secs = await page.evaluate(() => Array.from(document.querySelectorAll('.sec')).map((s) => { const r = s.getBoundingClientRect(); return { id: s.id, y0: r.top + scrollY, y1: r.bottom + scrollY } }))
  await b.close()
  const where = (y: number): string => secs.find((s) => y >= s.y0 - 1 && y <= s.y1 + 1)?.id ?? '?'
  return res.findings.map((f) => ({ rule: f.rule, section: where(f.box.y + f.box.h / 2), selector: f.selector, note: f.note }))
}
const got = await run(PAGE)
const expected: Record<string, string> = { 'p-empty-box': 'empty-box', 'p-empty-chart': 'empty-chart', 'p-stuck-loading': 'stuck-loading', 'p-placeholder-only': 'placeholder-only', 'p-empty-collection': 'empty-collection', 'p-hollow': 'hollow', 'p-no-next-step': 'no-next-step' }
const checks: { name: string; pass: boolean; detail: string }[] = []
for (const [sec, rule] of Object.entries(expected)) checks.push({ name: `planted ${rule} caught`, pass: got.some((g) => g.section === sec && g.rule === rule), detail: JSON.stringify(got.filter((g) => g.section === sec).map((g) => g.rule)) })
for (const sec of ['g-empty-state-with-action', 'g-chart', 'g-card', 'g-form', 'g-table', 'g-table-with-sentence']) checks.push({ name: `good ${sec} not reported`, pass: !got.some((g) => g.section === sec), detail: JSON.stringify(got.filter((g) => g.section === sec)) })
// the seeded failure: the same check, on a page where the planted empty box is filled in, must FAIL (the suite can fail)
const filled = await run(PAGE.replace('<div class="card" style="height:90px"></div>', '<div class="card" style="height:90px">Filled in</div>'))
checks.push({ name: 'seeded failure: with the planted box filled in, "empty-box caught" fails as it must', pass: !filled.some((g) => g.section === 'p-empty-box' && g.rule === 'empty-box'), detail: JSON.stringify(filled.filter((g) => g.section === 'p-empty-box')) })
const failed = checks.filter((c) => !c.pass)
for (const c of checks) console.log(`${c.pass ? 'PASS' : 'FAIL'} ${c.name} ${c.pass ? '' : c.detail}`)
console.log(`selftest: ${checks.length - failed.length}/${checks.length} passed; all findings: ${JSON.stringify(got.map((g) => `${g.section}:${g.rule}`))}`)
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify({ checks, got }, null, 1))
process.exitCode = failed.length ? 1 : 0
