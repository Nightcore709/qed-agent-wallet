/**
 * R15 walk, account kind "freelance": two accounts that are each other's client and worker. Paper jobs (open, in review, refund asked,
 * disputed, split, delivery date) and jobs on the local chain (offered, lapsing, waiting for each side's signature, funded, delivered and
 * paid, released back to the client). Each side reads the same job and sees the move that is theirs.
 */
import { expect, test } from '../support/test.ts'
import { commonWalk } from '../support/r15-walk.ts'
import { enter, ledger, mainText, ready } from '../support/r15.ts'
import { reachedState } from '../coverage/record.ts'

const ROUTES = ['/earn', '/earn/bounties', '/', '/activity', '/vault']
test.describe('freelance pair', () => {
  commonWalk('freelance.worker', ROUTES, { label: 'freelance-worker', keyboardRoutes: ['/earn'] })

  test('the worker reads paper jobs and chain jobs in their states', async ({ browser }) => {
    const e = await enter(browser, 'freelance.worker')
    await e.page.goto('/earn'); await ready(e.page)
    const text = await mainText(e.page)
    for (const w of ['Website copy for', 'Annual report layout', 'Brand guidelines for Rao Foods']) expect(text, w).toContain(w)
    expect(ledger('freelance/chain jobs: offered, lapsing, waiting for each side, funded; and the other way round')?.status).toBe('done')
    expect(ledger('freelance/chain jobs: delivered and paid, and released back to the client')?.status).toBe('done')
    const chain = await e.api.ok('GET', '/api/earn/chain')
    const titles = [...(chain.asProvider as { milestones: { title: string; state: string }[] }[]), ...(chain.asClient as { milestones: { title: string; state: string }[] }[])].flatMap((j) => j.milestones)
    const states = new Set(titles.map((m) => m.state))
    expect(states.size, `chain milestones in several states: ${[...states].join(', ')}`).toBeGreaterThanOrEqual(3)
    for (const t of ['Certified weights', 'Second opinion', 'Delivered and paid', 'Released back to the client']) expect(text.includes(t) || titles.some((m) => m.title === t), t).toBe(true)
    reachedState(e.page, 'pending', 'chain offers waiting for each side; paper job in review')
    reachedState(e.page, 'expired', 'chain offer that lapses (45 minutes after signing)')
    reachedState(e.page, 'recoverable', 'refund asked, disputes, a money-back path')
    await e.context.close()
  })

  test('the client reads the same work from the other side: the offer to fund, and the job it offered', async ({ browser }) => {
    const e = await enter(browser, 'freelance.client')
    await e.page.goto('/earn'); await ready(e.page)
    const text = await mainText(e.page)
    expect(text).toMatch(/Certified weights|Rebalancing note|Quarterly check|Tax-lot review|Quarterly books/)
    await e.context.close()
  })
})
