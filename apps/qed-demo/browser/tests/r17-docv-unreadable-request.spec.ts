/**
 * R17 DOCV (review: one unreadable request blanked the whole Workspace screen): a household with ONE readable open request and ONE whose stored
 * document is of a version this build cannot read (version 3, written by this test's own harness, since the product refuses to make one).
 * The Workspace screen must draw without an error or a console error, list the readable request and let it be signed, show the unreadable one
 * with its reason and NO action, and the request itself (GET /api/approvals/:id) must come back as unreadable with no document.
 *
 *   QED_BROWSER_PORT=15300 npx playwright test -c browser/playwright.config.ts --project=chrome --workers=1 browser/tests/r17-docv-unreadable-request.spec.ts
 */
import { createHash } from 'node:crypto'
import { expect, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { force, query } from '../support/stack.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

const unique = (p: string) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
const sha = (s: string): string => createHash('sha256').update(s).digest('hex')

async function createAccount(page: Page, handle: string): Promise<void> {
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill(`Member ${handle}`)
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
}
async function openHousehold(page: Page): Promise<void> {
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  await expect(page.getByRole('navigation', { name: 'Sections' }).first()).toBeVisible()
}

test('one unreadable request among the open ones: the Workspace screen draws, the readable one is signable, the unreadable one shows its reason and has no action', async ({ browser }) => {
  const page = await (await browser.newContext()).newPage()
  await addAuthenticator(page)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })

  const handle = unique('docv')
  const business = `Docv Traders ${handle}`
  await createAccount(page, handle); await openHousehold(page)
  // the queue of requests waiting for signatures is a business workspace's: the owner makes one, as business.spec.ts does
  await page.goto('/workspace')
  await page.getByLabel('Business name').fill(business)
  await page.getByRole('button', { name: 'Create' }).click()
  await openHousehold(page)
  const [me] = query<{ id: string }>('SELECT id FROM users WHERE display_name = ?', business)
  const now = Date.now()

  // HARNESS WRITES (the product never makes the second one): two open requests that wait for two signatures
  const readable = JSON.stringify({ v: 2, kind: 'action', currency: 'INR', economicId: 'docv_ok', what: 'Pay Corner Shop 500 rupees (docv readable)', action: { kind: 'payment', venue: 'paper-rail', params: { payeeHandle: 'shop@upi', payeeName: 'Corner Shop', amount: '50000', purpose: 'spend' } }, sizePaise: 50_000 })
  const unreadable = JSON.stringify({ v: 3, kind: 'action', currency: 'INR', economicId: 'docv_v3', what: 'SECRET-WORDS-OF-A-DOCUMENT-THIS-BUILD-CANNOT-READ', sizePaise: 50_000 })
  const insert = (id: string, subject: string, doc: string) => force('INSERT INTO approvals (id, user_id, purpose, subject, document, doc_hash, nonce, requires_stepup, created_at, expires_at, required_signers) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 2)', id, me!.id, 'action', subject, doc, sha(doc), `n-${id}`, now, now + 3_600_000)
  insert('apr_docv_ok', 'action:docv_ok', readable)
  insert('apr_docv_v3', 'action:docv_v3', unreadable)

  await page.goto('/workspace')
  const queue = page.locator('ul.wk-rows:has(li.wk-need)')
  await expect(queue).toBeVisible()
  const rows = queue.locator('li.wk-need')
  await expect(rows).toHaveCount(2)
  const good = rows.filter({ hasText: 'docv readable' }), bad = rows.filter({ hasText: 'cannot be signed or run here' })
  await expect(good).toHaveCount(1)
  await expect(bad).toHaveCount(1)
  // the unreadable one: its reason, and no action of any kind; nothing of its document
  await expect(bad).toContainText('was made by a version of QED this one cannot read')
  await expect(bad).toContainText('nothing can be done with it in this version')
  await expect(bad.getByRole('button')).toHaveCount(0)
  await expect(bad.getByRole('link')).toHaveCount(0)
  await expect(page.getByText('SECRET-WORDS')).toHaveCount(0)
  // the readable one still shows its figures and is signable
  await expect(good).toContainText('0 of 2 signatures')
  await expect(good.getByRole('button', { name: 'Review and sign' })).toBeVisible()
  expect(errors, errors.join('\n')).toEqual([])

  // the request itself, as the sheet reads it: unreadable, with no document
  const served = await page.evaluate(async () => { const r = await fetch('/api/approvals/apr_docv_v3', { credentials: 'same-origin' }); return { status: r.status, json: await r.json() as Record<string, unknown> } })
  expect(served.status).toBe(200)
  expect(served.json).toMatchObject({ id: 'apr_docv_v3', unreadable: true, canSign: false, subject: 'A request this version of QED cannot read' })
  for (const f of ['document', 'docHash', 'purpose', 'prepared', 'renewable']) expect(f in served.json, f).toBe(false)
  expect(JSON.stringify(served.json)).not.toContain('SECRET-WORDS')

  // the readable one is signed (one of two), through the ordinary sheet
  await good.getByRole('button', { name: 'Review and sign' }).click()
  await page.getByRole('button', { name: 'Sign with your passkey' }).click()
  await expect.poll(() => query<{ n: number }>('SELECT COUNT(*) n FROM approval_signatures WHERE approval_id = ?', 'apr_docv_ok')[0]!.n, { timeout: 20_000 }).toBe(1)
  expect(query<{ n: number }>('SELECT COUNT(*) n FROM approval_signatures WHERE approval_id = ?', 'apr_docv_v3')[0]!.n).toBe(0)
  await expect(bad.getByRole('button')).toHaveCount(0)
  expect(errors, errors.join('\n')).toEqual([])
})
