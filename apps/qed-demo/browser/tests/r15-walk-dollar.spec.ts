/**
 * R15 walk, account "dollar": a US-dollar household. Currency checks: every figure the household's own money is shown in dollars, and
 * no page writes it in rupees (the instruments are priced in rupees on a paper exchange: those lines are listed, not failed, and the
 * list is the evidence). Ask is asked a question about the household's money and its answer is read for a rupee sign (the Ask currency
 * defect is owned by another lane; this journey is its regression check).
 */
import { expect, test } from '../support/test.ts'
import { commonWalk } from '../support/r15-walk.ts'
import { enter, mainText, ready, shot, usd } from '../support/r15.ts'
import { reachedState } from '../coverage/record.ts'

const KEY = 'dollar'
const ROUTES = ['/', '/pay', '/save', '/holdings', '/activity', '/passbook', '/protect', '/ask', '/settle', '/readiness']
test.describe('US-dollar household', () => {
  commonWalk(KEY, ROUTES)

  test('Home, Spend, Save and Statement write the household\'s own money in dollars, never rupees', async ({ browser }) => {
    const e = await enter(browser, KEY)
    const home = await e.api.ok('GET', '/api/home')
    const found: string[] = []
    for (const r of ['/', '/pay', '/save', '/passbook', '/activity']) {
      await e.page.goto(r); await ready(e.page)
      const text = await mainText(e.page)
      const rupees = text.match(/.{0,40}₹.{0,30}/g) ?? []
      if (rupees.length) found.push(`${r}: ${rupees.length} rupee figure(s) in a dollar household, e.g. "${rupees[0]}" (${await shot(e.page, `dollar-${r.replace(/\//g, '_') || 'home'}-rupee`)})`)
    }
    await e.page.goto('/'); await ready(e.page)
    const free = Number(home.overview?.freeToUse)
    expect(await mainText(e.page), `free to use ${usd(free)}`).toContain(usd(free))
    expect(found, found.join('\n')).toEqual([])
    await e.context.close()
  })

  test('Ask: a question about the household\'s money is answered, or refused, in dollars', async ({ browser }) => {
    const e = await enter(browser, KEY)
    await e.page.goto('/ask'); await ready(e.page)
    await e.page.getByLabel('Your question').fill('How much do I have free to use?')
    await e.page.getByRole('button', { name: 'Ask', exact: true }).click()
    await e.page.waitForURL(/\/ask\?c=cnv_/, { timeout: 60_000 })
    const text = await mainText(e.page)
    expect(text, 'no rupee sign in a dollar household\'s Ask thread').not.toContain('₹')
    reachedState(e.page, 'refused', 'Ask answers with the scripted test double: no reply is scripted for this question')
    await e.context.close()
  })
})
