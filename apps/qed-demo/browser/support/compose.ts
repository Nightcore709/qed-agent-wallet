/**
 * R17 G-FORMS: in the instruction composer (src/screens/Compose.tsx) a new instruction's limits, its end date and a goal's day
 * are the person's own. QED suggests each beside its field with a button to use it, and never fills them in. A journey that
 * signs an instruction on QED's suggested limits presses those buttons, as a person would, once "What it does" is filled in.
 */
import type { Locator } from '@playwright/test'
import { expect, type Page } from './test.ts'

/** Uses every suggestion QED offers on the composer (the most in one run and in one month, the end date, a goal's day). */
export async function useQedSuggestions(page: Page): Promise<void> {
  // QED's reading of the draft is on screen (when it first runs, and how each run acts): its suggestions stand beside their fields
  await expect(page.locator('.cw-when')).toBeVisible()
  const offered = page.getByTestId('suggest')
  // each use takes its own suggestion away; at most four are offered (none where the person, or a proposal, stated them)
  for (let i = 0; i < 4 && (await offered.count()) > 0; i++) await offered.first().getByRole('button').click()
  await expect(offered).toHaveCount(0)
}

/** Fills a schedule's fields: how often, then its day or weekday where it has one, then its time. */
export async function fillSchedule(page: Page, s: { type: 'monthly'; day: number; at: string } | { type: 'weekly'; weekday: string; at: string } | { type: 'daily'; at: string } | { type: 'every'; minutes: number }): Promise<void> {
  await page.getByLabel('How often').selectOption(s.type)
  if (s.type === 'monthly') await page.getByLabel('On day').fill(String(s.day))
  if (s.type === 'weekly') await page.getByLabel('On', { exact: true }).selectOption({ label: s.weekday })
  if (s.type === 'every') await page.getByLabel('Minutes between runs').fill(String(s.minutes))
  else await page.getByLabel(/^At \(/).fill(s.at)
}

/**
 * R17 H-FIX (G-FORMS2 item 4): Earn's work terms and Grow's order type and time start empty, with QED's usual choice beside each
 * ("QED suggests ... Use it"). A journey that goes on QED's usual terms presses those buttons, as a person would. Each use takes its
 * own suggestion away; Earn's terms offer at most eight (four review periods, four outcomes), a ticket at most three.
 */
export async function useSuggestionsIn(scope: Locator | Page): Promise<void> {
  const offered = scope.getByTestId('suggest')
  for (let i = 0; i < 12 && (await offered.count()) > 0; i++) await offered.first().getByRole('button').click()
  await expect(offered).toHaveCount(0)
}

/**
 * R17 H-FIX: Grow's ticket for a share, a bond or a coin starts with how to place the order empty, QED's usual ("Now") beside it. A
 * journey that places an order the usual way chooses it, as a person does; a limit order the spec has already chosen is kept, and a
 * fund's ticket, which has no such field, is left alone.
 */
export async function usualHow(page: Page): Promise<void> {
  const how = page.locator('form.ticket').getByLabel('How', { exact: true })
  if ((await how.count()) > 0 && (await how.inputValue()) === '') await how.selectOption('market')
  // a limit order the spec chose also has QED's usual time to stand ("Until I cancel it"), unless the spec chose one
  const stands = page.locator('form.ticket').getByLabel('How long it stands')
  if ((await stands.count()) > 0 && (await stands.inputValue()) === '') await stands.selectOption('gtc')
}
