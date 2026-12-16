// Isolated check: under style-src 'self' 'nonce-…' (QED's page policy, no 'unsafe-inline'), does WebKit report a style-src-attr
// violation when a <select> is made by script, or parsed from the page? Each case gets a fresh page on a fake origin.
import { createRequire } from 'node:module'
const require = createRequire(new URL('../../../../package.json', import.meta.url))
const { webkit, firefox, chromium } = require('@playwright/test')
const engines = { webkit, firefox, chromium }
const name = process.argv[2] ?? 'webkit'
const b = name === 'chrome' ? await chromium.launch({ channel: 'chrome' }) : await engines[name].launch()
const POLICY = "default-src 'self'; script-src 'nonce-abc'; style-src 'self' 'nonce-abc'; report-uri /csp"
const CASES = {
  'select made by script, not attached': "document.createElement('select')",
  'select made by script, attached': "document.body.append(document.createElement('select'))",
  'select with an option, attached': "{ const s = document.createElement('select'); const o = document.createElement('option'); o.textContent = 'a'; s.append(o); document.body.append(s) }",
  'select made in another document (createHTMLDocument)': "document.implementation.createHTMLDocument('x').createElement('select')",
  'input made by script, attached': "document.body.append(document.createElement('input'))",
  'textarea made by script, attached': "document.body.append(document.createElement('textarea'))",
  'details made by script, attached': "document.body.append(document.createElement('details'))",
  'input type=date, attached': "{ const i = document.createElement('input'); i.type = 'date'; document.body.append(i) }",
  'nothing (control)': "0",
}
const out = []
for (const [label, code] of Object.entries(CASES)) {
  const ctx = await b.newContext(); const page = await ctx.newPage()
  const reports = []; const errors = []
  await page.route('http://csp.test/**', async (r) => {
    const u = new URL(r.request().url())
    if (u.pathname === '/csp') { reports.push((r.request().postData() ?? '').replace(/"original-policy":"[^"]*",?/, '').slice(0, 300)); return r.fulfill({ status: 204 }) }
    return r.fulfill({ status: 200, headers: { 'content-type': 'text/html', 'content-security-policy': POLICY }, body: `<!doctype html><html><head><title>t</title></head><body><p>x</p><script nonce="abc">window.__run = () => { ${code} }</script></body></html>` })
  })
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)) })
  await page.goto('http://csp.test/')
  await page.evaluate(() => (window).__run())
  await page.waitForTimeout(600)
  out.push(`${name} | ${label} | console errors ${errors.length} | reports ${reports.length}${reports[0] ? ` | ${reports[0]}` : ''}`)
  await ctx.close()
}
{ // a select parsed from the page itself
  const ctx = await b.newContext(); const page = await ctx.newPage(); const reports = []
  await page.route('http://csp.test/**', async (r) => {
    const u = new URL(r.request().url())
    if (u.pathname === '/csp') { reports.push((r.request().postData() ?? '').slice(0, 120)); return r.fulfill({ status: 204 }) }
    return r.fulfill({ status: 200, headers: { 'content-type': 'text/html', 'content-security-policy': POLICY }, body: '<!doctype html><html><head><title>t</title></head><body><select><option>a</option></select></body></html>' })
  })
  await page.goto('http://csp.test/'); await page.waitForTimeout(600)
  out.push(`${name} | select parsed from the page | reports ${reports.length}`)
  await ctx.close()
}
console.log(out.join('\n'))
console.log(`${name} version ${b.version()}`)
await b.close()
