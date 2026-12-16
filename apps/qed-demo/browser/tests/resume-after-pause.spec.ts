/**
 * Resuming QED after a pause (R17 G-RESUME; the owner's report of 14 Dec 2026: QED paused, and the passkey could not resume
 * it). Pausing is one tap. Resuming needs a fresh passkey check, and the household's own passkey resumes QED at once after
 * one. A cooling-off holds only a passkey added after the account's first one, or a session after a recovery: the sheet then
 * says why and until when, in the household's own zone, and offers the way that works now. Never a dead end.
 *
 * Two writes are forced, each named where it is made: the age of a confirmation (the owner resumed more than five minutes
 * after signing in; waiting five minutes here would only slow the suite), and a new passkey's cool-off set to the product's 24
 * hours (the test stack shortens it to 6 seconds, which would end before the sheet is read).
 */
import { type Browser, expect, type Locator, type Page, test } from '../support/test.ts'
import { addAuthenticator, type VirtualAuthenticator } from '../support/passkey.ts'
import { force, query } from '../support/stack.ts'
import { whenIn } from '../../shared/zone.ts'
import { fillHousehold } from '../support/household.ts'

test.afterEach(async ({ browser, context }) => { for (const c of browser.contexts()) if (c !== context) await c.close().catch(() => {}) })

const unique = (p: string) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
const WAIT = 6500 // the test stack's recovery and protection delays (6 s), and a little more

async function signUp(page: Page, handle: string): Promise<string[]> {
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill(`Test ${handle}`)
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await expect(page.getByRole('list', { name: 'Recovery codes' }).locator('li')).toHaveCount(10)
  const codes = await page.getByRole('list', { name: 'Recovery codes' }).locator('li').allInnerTexts()
  await page.getByRole('button', { name: 'Continue' }).click()
  return codes
}
async function openHousehold(page: Page): Promise<void> {
  await fillHousehold(page) // every set-up field is required since G-SETUP
  await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'QED active' })).toBeVisible()
}
const personOf = (handle: string): string => query<{ id: string }>('SELECT id FROM users WHERE handle = ?', handle)[0]!.id
const stopAt = (handle: string): number | null => query<{ stop_at: number | null }>('SELECT stop_at FROM users WHERE handle = ?', handle)[0]!.stop_at

/** Pausing is one tap in the sheet, with no passkey. */
async function pause(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'QED active' }).click()
  const sheet = page.getByRole('dialog', { name: 'Pause QED' })
  await sheet.getByRole('button', { name: 'Pause everything now' }).click()
  await expect(sheet).toBeHidden()
  await expect(page.getByRole('button', { name: 'QED paused' })).toBeVisible()
}
/** With QED_RESUME_SHOTS (a folder), photograph the sheet's state at four widths in both themes, its words in view, then put the page back. */
async function shots(page: Page, name: string, inView: Locator): Promise<void> {
  const dir = process.env.QED_RESUME_SHOTS
  if (!dir) return
  const was = page.viewportSize()
  for (const scheme of ['light', 'dark'] as const) for (const w of [1440, 768, 375, 320]) {
    await page.setViewportSize({ width: w, height: w < 500 ? 800 : 900 })
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    await page.waitForTimeout(250)
    await inView.scrollIntoViewIfNeeded()
    await page.screenshot({ path: `${dir}/${name}-${w}-${scheme}.png` })
  }
  if (was) await page.setViewportSize(was)
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' })
}
async function openResume(page: Page) {
  await page.getByRole('button', { name: 'QED paused' }).click()
  const sheet = page.getByRole('dialog', { name: 'Resume QED' })
  await expect(sheet).toBeVisible()
  return sheet
}

test('the household\'s own passkey resumes QED after a fresh passkey check, also when the sign-in\'s confirmation is more than five minutes old (the owner\'s case)', async ({ page }) => {
  await addAuthenticator(page)
  const handle = unique('rsa')
  await signUp(page, handle)
  await openHousehold(page)
  await pause(page)
  expect(stopAt(handle)).not.toBeNull()
  // FORCED: the confirmation the sign-in gave is ten minutes old (server/auth.ts STEPUP_MS is five), as when the owner came back
  const person = personOf(handle)
  expect(force('UPDATE sessions SET stepup_at = stepup_at - 600000 WHERE user_id = ? AND stepup_at IS NOT NULL', person)).toBe(1)
  const before = query<{ n: number }>(`SELECT COUNT(*) n FROM access_log WHERE person_id = ? AND kind = 'step-up'`, person)[0]!.n
  const sheet = await openResume(page)
  await sheet.getByRole('button', { name: /^Resume/ }).click()
  // the passkey was asked for (a fresh check), and QED resumed at once
  await expect(page.getByRole('button', { name: 'QED active' })).toBeVisible()
  expect(stopAt(handle)).toBeNull()
  expect(query<{ n: number }>(`SELECT COUNT(*) n FROM access_log WHERE person_id = ? AND kind = 'step-up'`, person)[0]!.n).toBe(before + 1)
})

test('a passkey added after the first is held in its first 24 hours: the sheet says why and until when in the household\'s zone, and the older passkey resumes QED at once', async ({ browser }) => {
  const page = await (await browser.newContext()).newPage()
  const laptop = await addAuthenticator(page)
  const handle = unique('rsb')
  await signUp(page, handle)
  await openHousehold(page)
  const person = personOf(handle)
  // FORCED: a household that lives in London, so that the time it is told is in its own zone, not India's
  const profile = JSON.parse(query<{ p: string }>('SELECT profile_json p FROM users WHERE id = ?', person)[0]!.p) as Record<string, unknown>
  expect(force('UPDATE users SET profile_json = ? WHERE id = ?', JSON.stringify({ ...profile, timeZone: 'Europe/London' }), person)).toBe(1)
  // a second passkey, on a phone: made on another authenticator while the first one's key stays with the laptop
  const older = await laptop.credentials()
  await laptop.remove()
  const phoneKey = await addAuthenticator(page)
  await page.goto('/security')
  await page.getByLabel('Name it, if you like').fill('Phone')
  await page.getByRole('button', { name: 'Add a passkey', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Remove' })).toHaveCount(2)
  // FORCED: the product's 24-hour cool-off (the test stack's is 6 seconds)
  const until = Date.now() + 24 * 3600_000
  expect(force('UPDATE webauthn_credentials SET cool_off_until = ? WHERE person_id = ? AND cool_off_until IS NOT NULL', until, person)).toBe(1)
  // on the phone, signed in with the new passkey alone
  const phone = await (await browser.newContext()).newPage()
  const onPhone: VirtualAuthenticator = await addAuthenticator(phone)
  await onPhone.load(await phoneKey.credentials())
  await phone.goto('/')
  await phone.getByRole('button', { name: 'Sign in with your fingerprint, face or device PIN' }).click()
  await expect(phone.getByRole('button', { name: 'QED active' })).toBeVisible({ timeout: 20_000 })
  await pause(phone)
  const sheet = await openResume(phone)
  await sheet.getByRole('button', { name: /^Resume/ }).click()
  // held: why, until when (in London's zone), and the way that works now; nothing changed
  const words = sheet.getByRole('alert')
  await expect(words).toContainText('QED is still paused.')
  await expect(words).toContainText('Phone was added to your account on')
  await expect(words).toContainText(`cannot resume QED until ${whenIn(until, 'Europe/London')}`)
  expect(whenIn(until, 'Europe/London')).toMatch(/ (GMT|BST)$/)
  await expect(words).toContainText('Resume now with your older passkey')
  expect(stopAt(handle)).not.toBeNull()
  // R17 DELTA-G D-07: the way that works is the sheet's prominent button, whole at 320 px (it sat half behind the sheet's foot),
  // and no button is left that only repeats the refusal ("Resume QED")
  await phone.setViewportSize({ width: 320, height: 640 })
  await expect(sheet.getByRole('button', { name: /^Resume (QED|with your passkey)$/ })).toHaveCount(0)
  const olderWay = sheet.getByRole('button', { name: 'Resume with your older passkey' })
  await expect(olderWay).toBeInViewport({ ratio: 1 })
  // nothing lies over it: its centre, its top and bottom edges and both ends of the pill are the button's own (a pill's box corners are not)
  expect(await olderWay.evaluate((b) => { const r = b.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2, h = r.height / 2; return [[cx, cy], [cx, r.top + 2], [cx, r.bottom - 2], [r.left + h, cy], [r.right - h, cy]].every(([x, y]) => b.contains(document.elementFromPoint(x!, y!))) })).toBe(true)
  await shots(phone, 'held-passkey', sheet.getByRole('button', { name: 'Resume with your older passkey' }))
  // the older passkey resumes QED at once: the phone's browser reaches the laptop's passkey (a passkey from another device; a
  // virtual authenticator holds one resident passkey per account, so the laptop's stands in for the phone's here)
  await onPhone.remove()
  await (await addAuthenticator(phone)).load(older)
  await sheet.getByRole('button', { name: 'Resume with your older passkey' }).click()
  await expect(phone.getByRole('button', { name: 'QED active' })).toBeVisible()
  expect(stopAt(handle)).toBeNull()
})

// ------------------------------------------------------------------------------------------------ after a recovery

async function fromOutbox(back: Page, to: string, subject: string): Promise<string> {
  const p = await back.context().newPage()
  await p.goto('/dev/outbox')
  await p.getByLabel('Filter by address').fill(to)
  const msg = p.getByRole('article').filter({ has: p.getByRole('heading', { name: subject }) }).first()
  await expect(msg).toBeVisible({ timeout: 20_000 })
  const href = await msg.getByRole('link').first().getAttribute('href')
  await p.close()
  await back.bringToFront()
  return href!
}
/** An account with a passkey, a confirmed email address and a household (recovery.spec.ts accountWithEmail, the passkey path). */
async function accountWithEmail(page: Page, handle: string, email: string): Promise<string[]> {
  const codes = await signUp(page, handle)
  await page.goto('/security#addresses')
  await page.getByLabel('Add an email address').fill(email)
  await page.getByRole('button', { name: 'Send a confirmation' }).click()
  await expect(page.getByRole('button', { name: `Withdraw ${email}` })).toBeVisible()
  await page.goto('/')
  await openHousehold(page)
  const link = await fromOutbox(page, email, 'Confirm your email address for QED')
  const v = await page.context().newPage()
  await v.goto(link)
  await v.getByRole('button', { name: 'Confirm the address' }).click()
  await expect(v.getByRole('heading', { name: 'Email address confirmed' })).toBeVisible()
  await v.close()
  await page.bringToFront()
  return codes
}
/** On a device with no passkey of the account: the recovery link by email, a saved code, the wait, the new passkey. */
async function recoverByEmail(browser: Browser, email: string, savedCode: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage()
  await addAuthenticator(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Recover your account' }).click()
  await page.getByLabel('Handle or email address').fill(email)
  await page.getByRole('button', { name: 'Email me a recovery link' }).click()
  await expect(page.getByText('Kept in the simulated outbox, not sent')).toBeVisible()
  await page.goto(await fromOutbox(page, email, 'Get back in to your QED account'))
  await page.getByRole('textbox', { name: 'Saved recovery code' }).fill(savedCode)
  await page.getByRole('button', { name: 'Start the recovery' }).click()
  await expect(page.getByRole('heading', { name: 'Your recovery is waiting' })).toBeVisible()
  await page.waitForTimeout(WAIT)
  await page.goto(await fromOutbox(page, email, 'Your QED recovery can be finished'))
  await page.getByRole('button', { name: 'Create a new passkey on this device' }).click()
  await expect(page.getByRole('heading', { name: 'You are back in' })).toBeVisible()
  await page.getByRole('button', { name: 'Later' }).click()
  return page
}

test('after a recovery the recovered passkey cannot resume QED yet: the sheet says why and until when, offers asking for approval authority, and once it is given the passkey resumes QED', async ({ browser }) => {
  test.setTimeout(300_000)
  const owner = await (await browser.newContext()).newPage()
  await addAuthenticator(owner)
  const handle = unique('rsc'), email = `${handle}@gmail.com`
  const codes = await accountWithEmail(owner, handle, email)
  // the device is lost: the owner paused QED first (one tap), then recovers the account on a new device
  await pause(owner)
  await owner.waitForTimeout(WAIT)
  await owner.context().close()
  const page = await recoverByEmail(browser, email, codes[2]!)
  const person = personOf(handle)
  expect(stopAt(handle)).not.toBeNull()
  const sheet = await openResume(page)
  await sheet.getByRole('button', { name: /^Resume/ }).click()
  const words = sheet.getByRole('alert')
  await expect(words).toContainText('QED is still paused.')
  await expect(words).toContainText('You signed in with a passkey that a recovery added on')
  await expect(words).toContainText('cannot resume QED until it can approve')
  await expect(words).toContainText('it is given 6 seconds after you ask')
  expect(stopAt(handle)).not.toBeNull()
  await shots(page, 'held-recovery', sheet.getByRole('link', { name: 'Ask for approval authority' }))
  // the way that works now: ask for approval authority, from the sheet's own link
  await sheet.getByRole('link', { name: 'Ask for approval authority' }).click()
  const part = page.getByRole('region', { name: 'Approving payments again' })
  await part.getByRole('button', { name: 'Ask for approval authority' }).click()
  await expect(part.getByText(/Asked: it can approve from/)).toBeVisible()
  // asked: the sheet now says from when
  const [asked] = query<{ effective_at: number }>(`SELECT effective_at FROM scheduled_changes WHERE person_id = ? AND kind = 'restore-authority' AND cancelled_at IS NULL`, person)
  const zone = (JSON.parse(query<{ p: string }>('SELECT profile_json p FROM users WHERE id = ?', person)[0]!.p) as { timeZone?: string }).timeZone ?? 'Asia/Kolkata'
  const again = await openResume(page)
  await again.getByRole('button', { name: /^Resume/ }).click()
  await expect(again.getByRole('alert')).toContainText(`It can approve from ${whenIn(asked!.effective_at, zone)}`)
  await again.getByRole('button', { name: 'Keep it paused' }).click()
  // when the wait ends the engine gives it authority; the same passkey then resumes QED
  await page.waitForTimeout(WAIT)
  await expect.poll(() => query<{ n: number }>(`SELECT COUNT(*) n FROM webauthn_credentials WHERE person_id = ? AND authority = 'signin'`, person)[0]!.n, { timeout: 20_000 }).toBe(0)
  await page.reload()
  const last = await openResume(page)
  await last.getByRole('button', { name: /^Resume/ }).click()
  await expect(page.getByRole('button', { name: 'QED active' })).toBeVisible()
  expect(stopAt(handle)).toBeNull()
})
