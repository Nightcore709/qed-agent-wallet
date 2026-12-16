/**
 * R17 sweep: contact sheets so the lead can inspect quickly. Per currency and household: an index.html (every page, every width and
 * theme, thumbnail linking to the full page) and tiled sheet images (thumbnails about 360 px wide, labelled route, width, theme, at
 * most 24 a sheet); and one set of sheets of every finding crop grouped by rule. Sheets are rendered by loading the generated HTML in
 * the browser and taking a screenshot.
 *   node scripts/lib/r17-sweep/sheets.ts <run dir>
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { chromium } from '@playwright/test'

if (!process.argv[2]) { console.error('usage: sheets.ts <run dir>'); process.exit(2) }
const dir: string = resolve(process.argv[2])
interface Cap { pageId: string; combo: { currency: string; household: string; width: number; theme: string }; shot: string | null; findings: { rule: string }[] }
const caps: Cap[] = readFileSync(join(dir, 'results.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Cap)
const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const CSS = 'body{margin:0;background:#101010;color:#ddd;font:12px/1.3 system-ui,sans-serif;padding:12px}h1{font-size:16px;margin:0 0 10px}.g{display:grid;grid-template-columns:repeat(6,360px);gap:10px}.t{width:360px}.t .im{width:360px;height:420px;overflow:hidden;background:#222;border:1px solid #444}.t img{max-width:360px;width:auto;display:block}.t b{display:block;margin-top:3px;word-break:break-all}.t i{color:#e8b4a0;font-style:normal}'
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const sheetsDir = join(dir, 'sheets'); mkdirSync(sheetsDir, { recursive: true })
const index: string[] = []

async function render(file: string, title: string, tiles: { src: string; label: string; note?: string }[]): Promise<void> {
  const html = `<!doctype html><meta charset=utf-8><style>${CSS}</style><h1>${esc(title)}</h1><div class=g>${tiles.map((t) => `<div class=t><div class=im><img src="${esc(relative(sheetsDir, join(dir, t.src)))}"></div><b>${esc(t.label)}</b>${t.note ? `<i>${esc(t.note)}</i>` : ''}</div>`).join('')}</div>`
  const html1 = join(sheetsDir, file.replace(/\.jpg$/, '.html'))
  writeFileSync(html1, html)
  const page = await browser.newPage({ viewport: { width: 2260, height: 900 } })
  await page.goto(`file://${html1}`)
  await page.waitForLoadState('load'); await page.waitForTimeout(300)
  await page.screenshot({ path: join(sheetsDir, file), type: 'jpeg', quality: 80, fullPage: true })
  await page.close()
}
const groups = new Map<string, Cap[]>()
for (const c of caps.filter((x) => x.shot)) { const k = `${c.combo.currency}-${c.combo.household}`; (groups.get(k) ?? groups.set(k, []).get(k)!).push(c) }
for (const [k, list] of groups) {
  list.sort((a, b) => a.pageId.localeCompare(b.pageId) || b.combo.width - a.combo.width || a.combo.theme.localeCompare(b.combo.theme))
  const tiles = list.map((c) => ({ src: c.shot!, label: `${c.pageId} ${c.combo.width} ${c.combo.theme}`, note: c.findings.length ? `${c.findings.length} finding(s): ${[...new Set(c.findings.map((f) => f.rule))].join(', ')}` : '' }))
  for (let i = 0; i < tiles.length; i += 24) await render(`${k}-${String(i / 24 + 1).padStart(2, '0')}.jpg`, `${k} (${i + 1} to ${Math.min(i + 24, tiles.length)} of ${tiles.length})`, tiles.slice(i, i + 24))
  const rows = list.map((c) => `<a href="../${esc(c.shot!)}"><img loading=lazy src="../${esc(c.shot!)}" width=180 title="${esc(c.pageId)} ${c.combo.width} ${c.combo.theme}"></a>`).join('')
  writeFileSync(join(sheetsDir, `${k}.html`), `<!doctype html><meta charset=utf-8><style>${CSS}img{margin:3px;border:1px solid #444}</style><h1>${esc(k)}: ${list.length} screenshots</h1>${rows}`)
  index.push(`<li><a href="${esc(k)}.html">${esc(k)}</a> (${list.length} screenshots)</li>`)
}
// finding crops grouped by rule
if (existsSync(join(dir, 'findings.json'))) {
  const fs = JSON.parse(readFileSync(join(dir, 'findings.json'), 'utf8')) as { rule: string; crop?: string; pageId: string; currency: string; household: string; where: { width: number; theme: string }[] }[]
  const rules = [...new Set(fs.map((f) => f.rule))]
  for (const rule of rules) {
    const list = fs.filter((f) => f.rule === rule && f.crop)
    const tiles = list.map((f) => ({ src: f.crop!, label: `${f.pageId} ${f.currency}/${f.household}`, note: f.where.map((w) => `${w.width}${w.theme[0]}`).join(' ') }))
    for (let i = 0; i < tiles.length; i += 24) await render(`findings-${rule}-${String(i / 24 + 1).padStart(2, '0')}.jpg`, `findings: ${rule} (${i + 1} to ${Math.min(i + 24, tiles.length)} of ${tiles.length})`, tiles.slice(i, i + 24))
    index.push(`<li>findings ${esc(rule)}: ${list.length} crops</li>`)
  }
}
writeFileSync(join(dir, 'index.html'), `<!doctype html><meta charset=utf-8><style>${CSS}a{color:#e8c98a}</style><h1>R17 sweep ${esc(dir.split('/').pop() ?? '')}</h1><ul>${index.join('')}</ul>`)
await browser.close()
console.log(`sheets: ${index.length} index entries in ${sheetsDir}`)
