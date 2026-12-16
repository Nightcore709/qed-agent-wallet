/**
 * R15 walk, the first-time account: made in the test (the seed does not make it; the owner makes it by hand in the browser). A first
 * visit: sign-up, the optional device step, the household, then every page in its empty state with the one action that fills it.
 * A passkey is NOT added, so the account can look and prepare and approve nothing, as SECURITY.md section 8 says.
 */
import { randomBytes } from 'node:crypto'
import { AxeBuilder } from '@axe-core/playwright'
import { expect, test } from '../support/test.ts'
import { allowWalkSignups, LAYOUTS, mainText, overflowX, ready, shot, WALK_BASE } from '../support/r15.ts'
import { attachRecorder, reachedState } from '../coverage/record.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

test.describe('first visit', () => {
  test('sign-up with a password, then every page empty at every layout', async ({ browser }) => {
    test.setTimeout(600_000)
    await allowWalkSignups()
    const context = await browser.newContext({ baseURL: WALK_BASE, viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
    await attachRecorder(context, 'r15-walk first-time')
    const page = await context.newPage()
    const handle = `ft${Date.now().toString(36)}`, password = `${randomBytes(9).toString('base64url')} phrase`
    await page.goto('/')
    await page.getByRole('button', { name: 'Create an account' }).click()
    await page.getByText('Choose your handle (optional)').click()
    await page.getByLabel('Handle').fill(handle)
    await page.getByLabel('Name to sign with').fill('First Visit')
    await page.getByLabel('Email', { exact: true }).fill(`${handle}@example.in`)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Create account', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Faster, more secure access' })).toBeVisible()
    await page.getByRole('button', { name: 'Not now' }).click()
    await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
    await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
    const found: string[] = []
    for (const w of LAYOUTS) {
      await page.setViewportSize({ width: w, height: w > 700 ? 900 : 844 })
      for (const r of ['/', '/pay', '/save', '/holdings', '/earn', '/protect', '/activity', '/passbook', '/ask', '/instructions', '/security']) {
        await page.goto(r); await ready(page)
        const over = await overflowX(page)
        if (over > 0) found.push(`first-time ${r} at ${w} px scrolls sideways by ${over} px (${await shot(page, `first-time-${r.replace(/\//g, '_') || 'home'}-${w}`)})`)
        await page.emulateMedia({ reducedMotion: 'reduce' })
        const ax = (await new AxeBuilder({ page: page as never }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()).violations
        for (const v of ax) found.push(`first-time ${r} at ${w} px: axe ${v.id}: ${v.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(', ')}`)
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/'); await ready(page)
    expect(await mainText(page)).toMatch(/Finish setting up|passkey|first instruction/i)
    reachedState(page, 'empty', 'a first visit: nothing yet on Home')
    for (const r of ['/activity', '/earn', '/passbook', '/ask']) { await page.goto(r); await ready(page); reachedState(page, 'empty', 'a first visit') }
    await context.close()
    expect(found, found.join('\n')).toEqual([])
  })

  for (const withHistory of [true, false]) {
    test(`a household opened through the screens ${withHistory ? 'with' : 'without'} "Start with about three months of example spending": Spend ${withHistory ? 'compares this month with last' : 'says there is nothing to compare'}`, async ({ browser }) => {
      test.setTimeout(240_000)
      await allowWalkSignups()
      const context = await browser.newContext({ baseURL: WALK_BASE, viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
      await attachRecorder(context, `r15-walk first-time example history ${withHistory}`)
      const page = await context.newPage()
      const handle = `fh${Date.now().toString(36)}`, password = `${randomBytes(9).toString('base64url')} phrase`
      await page.goto('/')
      await page.getByRole('button', { name: 'Create an account' }).click()
      await page.getByText('Choose your handle (optional)').click()
      await page.getByLabel('Handle').fill(handle)
      await page.getByLabel('Name to sign with').fill('Example History')
      await page.getByLabel('Email', { exact: true }).fill(`${handle}@example.in`)
      await page.getByLabel('Password', { exact: true }).fill(password)
      await page.getByRole('button', { name: 'Create account', exact: true }).click()
      await page.getByRole('button', { name: 'Not now' }).click()
      const option = page.getByLabel(/Start with about three months of example spending/)
      await expect(option, 'R17 G-SETUP: nothing is chosen by itself').not.toBeChecked()
      await fillHousehold(page, { exampleSpending: withHistory })
      await expect(option).toBeChecked({ checked: withHistory })
      await page.getByRole('button', { name: 'Open the household' }).click()
      await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
      await page.goto('/pay'); await ready(page)
      const text = await mainText(page)
      if (withHistory) { expect(text).not.toMatch(/nothing to compare/i); expect(text).toMatch(/last month|compared with|compare/i) } else expect(text).toMatch(/nothing to compare/i)
      reachedState(page, withHistory ? 'normal' : 'empty', `Spend after opening ${withHistory ? 'with' : 'without'} example history`)
      await context.close()
    })
  }

  test('seeded failure: the check for a balance of a million fails on a first visit', async ({ browser }) => {
    const context = await browser.newContext({ baseURL: WALK_BASE })
    const page = await context.newPage()
    await page.goto('/')
    await expect(expect(page.getByText('₹1,00,00,000.00')).toBeVisible({ timeout: 3000 })).rejects.toThrow()
    await context.close()
  })
})
