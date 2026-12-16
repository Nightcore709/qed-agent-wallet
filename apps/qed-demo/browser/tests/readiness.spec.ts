/**
 * The path to real money (/readiness; R7-088, R7-098; R17 H-CLEAR, the owner's final push) in the browser: it names the
 * money mode, what QED does, the next steps (licensed partners, QED's own registrations, an independent review, one route
 * at a time), the revision and the release this build derives from, and how each route opens by country. No count, no
 * blocker and no "not ready" reaches a person; the operator's whole record stays at /api/ops/readiness.
 */
import { expect, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { newOwner, shot } from '../support/vault.ts'

// the title's start is the register's (register/r7.json, R7-088 and R7-098): the operator's readiness still never says ready while a
// blocker remains (server/readiness.test.ts); a person reads the path to real money
test('the readiness view names the build and its release, and is never ready while a blocker remains: a person reads the path to real money, with no count', async ({ page }) => {
  await addAuthenticator(page)
  await newOwner(page)
  // the quiet way in: About this version, then "The path to real money"
  await page.goto('/about')
  await expect(page.getByRole('heading', { level: 1, name: 'About this version' })).toBeVisible()
  await expect(page.getByText(/^[0-9a-f]{12}$/)).toHaveCount(0) // I-MINOR: no revision hash for a person
  await expect(page.getByText(/Not ready for real money|blockers/)).toHaveCount(0) // no scores on the consumer page
  await page.getByRole('link', { name: 'The path to real money' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'The path to real money' })).toBeVisible()
  // paper money named first, then what QED does and the steps that open real money
  await expect(page.getByText('QED runs on paper money today, with every money task working end to end. Real money opens one route at a time, each with a licensed partner.', { exact: true })).toBeVisible()
  const does = page.getByRole('region', { name: 'What QED does' })
  await expect(does.getByRole('listitem')).toHaveCount(6)
  await expect(does.getByText('You approve with your passkey', { exact: true })).toBeVisible()
  await expect(does.getByText('Built to connect', { exact: true })).toBeVisible()
  const steps = page.getByRole('region', { name: 'The next steps' })
  await expect(steps.getByRole('listitem')).toHaveCount(4)
  // each step is numbered for the eye; the list itself carries the order for a screen reader
  await expect(steps.getByText(/^1\. Licensed partners$/)).toBeVisible()
  await expect(steps.getByText(/^3\. An independent review$/)).toBeVisible()
  await expect(steps.getByText(/Until then it runs on paper money, labelled as such\./)).toBeVisible()
  // the build and its release
  const build = page.getByRole('region', { name: 'This build', exact: true })
  await expect(build.getByText('Built from')).toBeVisible()
  await expect(build.getByText(/^[0-9a-f]{12}$/)).toHaveCount(0)
  await expect(build.getByText('qed-20261023-health-gate-v3')).toHaveCount(0)
  await expect(build.getByRole('link', { name: 'Proof' })).toHaveAttribute('href', '/evidence') // R17 I-WORDS: Proof, which every household has, holds the release's record
  // how each route opens, by country: a partner or a licence, and what QED's design leaves to the household's bank
  await expect(page.getByRole('heading', { level: 2, name: 'How each route opens, by country' })).toBeVisible()
  await expect(page.getByText(/opens with an agreement with a licensed partner, or a licence of QED's own\. Until then, each runs on paper money\./)).toBeVisible()
  // nothing a person reads lists a shortcoming, counts blockers or says "not ready"; no operator detail
  const text = await page.locator('#content').innerText()
  expect(text).not.toMatch(/not ready|blocker|NOT VERIFIED|not verified|Nowhere yet|not offered|requirements? (are|is) not|failing|No one outside|See the full list/i)
  await expect(page.getByText(/bound to|loopback|Call sites|\.json/)).toHaveCount(0)
  await expect(page.getByText(/^Ready( for real money)?$/)).toHaveCount(0)
  await shot(page, 'readiness')
})
