// Does WebKit draw a <select> differently when the page's policy refuses the style attribute its own select sets? The same page
// with QED's style-src and with no policy; a picture of the select and its computed box are compared.
import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'
const require = createRequire(new URL('../../../../package.json', import.meta.url))
const { webkit } = require('@playwright/test')
const b = await webkit.launch()
const out = process.argv[2]
const body = '<!doctype html><html><head><title>t</title></head><body style="margin:20px"><label>Pick <select id="s"><option>Rupee account</option><option>Dollar account</option></select></label> <select id="m" multiple size="3"><option>a</option><option>b</option><option>c</option></select></body></html>'
const res = {}
for (const [label, csp] of [['strict', "default-src 'self'; style-src 'self' 'nonce-abc'"], ['none', null]]) {
  const ctx = await b.newContext({ viewport: { width: 400, height: 160 } }); const page = await ctx.newPage()
  let errors = 0
  page.on('console', (m) => { if (m.type() === 'error') errors++ })
  // the body's own style attribute is refused under the strict policy too, so the margin is set by CSSOM in both cases
  const html = body.replace(' style="margin:20px"', '')
  await page.route('http://look.test/**', (r) => r.fulfill({ status: 200, headers: { 'content-type': 'text/html', ...(csp ? { 'content-security-policy': csp } : {}) }, body: html }))
  await page.goto('http://look.test/')
  await page.evaluate(() => { document.body.style.margin = '20px' })
  await page.waitForTimeout(300)
  const png = await page.screenshot()
  writeFileSync(`${out}/select-${label}.png`, png)
  const box = await page.evaluate(() => ['s', 'm'].map((id) => { const e = document.getElementById(id); const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return `${id} ${Math.round(r.width)}x${Math.round(r.height)} ${cs.display} ${cs.appearance}` }).join('; '))
  res[label] = { errors, bytes: png.length, box, png }
  await ctx.close()
}
console.log(`strict: errors ${res.strict.errors}, ${res.strict.box}`)
console.log(`none:   errors ${res.none.errors}, ${res.none.box}`)
console.log(`pictures identical: ${Buffer.compare(res.strict.png, res.none.png) === 0}`)
await b.close()
