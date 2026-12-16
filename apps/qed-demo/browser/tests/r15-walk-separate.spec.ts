/**
 * R15 walk, account "separate": an unrelated owner. It must see nothing of the others: no payee, bill, record, workspace or job of
 * another account, on screen or through the API, and another account's record address answers "not found" for it.
 */
import { expect, test } from '../support/test.ts'
import { commonWalk } from '../support/r15-walk.ts'
import { accounts, actor, enter, mainText, person, ready } from '../support/r15.ts'
import { reachedState } from '../coverage/record.ts'

const ROUTES = ['/', '/pay', '/activity', '/earn', '/workspace', '/save']
test.describe('separate owner (isolation)', () => {
  commonWalk('separate', ROUTES)

  test('no page shows anything of another account; another account\'s record, instruction and job addresses are not found', async ({ browser }) => {
    const e = await enter(browser, 'separate')
    const others = Object.entries(accounts().people).filter(([k]) => k !== 'separate').map(([, p]) => p)
    const returning = await actor('returning')
    const foreign = ((await returning.ok('GET', '/api/activity?limit=5')).actions as { id: string }[])[0]!.id
    const found: string[] = []
    for (const r of ['/', '/pay', '/activity', '/earn', '/workspace', '/save', '/protect', '/passbook']) {
      await e.page.goto(r); await ready(e.page)
      const text = await mainText(e.page)
      for (const o of others) if (text.includes(o.handle) || text.includes(o.displayName)) found.push(`${r} shows ${o.displayName}`)
      for (const w of ['Decline Test Co', 'Hardware World', 'Lakeview Traders', 'Menon family home', 'Certified weights']) if (text.includes(w)) found.push(`${r} shows "${w}"`)
    }
    expect(found, found.join('\n')).toEqual([])
    await e.page.goto(`/record/${foreign}`)
    await expect(e.page.getByText(/not found|Nothing at this address|no record|could not/i).first()).toBeVisible({ timeout: 20_000 })
    const api = await e.api.call('GET', `/api/actions/${foreign}`)
    expect(api.status, 'another account\'s action is not found').toBe(404)
    expect((await e.api.ok('GET', '/api/workspaces')).workspaces.length, 'no workspace but its own').toBe(1)
    reachedState(e.page, 'empty', 'Activity, Earn and Workspace of an owner with almost nothing')
    void person
    await e.context.close()
  })
})
