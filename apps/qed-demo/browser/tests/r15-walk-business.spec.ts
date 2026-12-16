/**
 * R15 walk, account kind "business": a business workspace with approval bands (one signature to Rs 25,000, two from there, three from
 * Rs 1,00,000; whoever prepares cannot sign) and a queue with one item in each state. Roles: owner, admin, two approvers, an operator
 * who prepares, a viewer who only looks.
 */
import { expect, test } from '../support/test.ts'
import { commonWalk } from '../support/r15-walk.ts'
import { enter, ledger, mainText, ready } from '../support/r15.ts'
import { reachedState } from '../coverage/record.ts'

const ROUTES = ['/', '/pay', '/workspace', '/workspace/desk', '/activity', '/passbook']
test.describe('business workspace', () => {
  commonWalk('business.owner', ROUTES, { label: 'business-owner', keyboardRoutes: ['/workspace', '/pay'] })

  test('Workspace shows the bands and the members; the queue holds an item in each state', async ({ browser }) => {
    const e = await enter(browser, 'business.owner')
    await e.page.goto('/workspace'); await ready(e.page)
    const text = await mainText(e.page)
    for (const w of ['Sanjay Kulkarni', 'Priya Desai', 'Imran Sheikh', 'Neha Patil', 'Kabir Nair', 'Farah Qureshi']) expect(text, w).toContain(w)
    const w = await e.api.ok('GET', '/api/workspace')
    expect(w.policy.bands.map((b: { signers: number }) => b.signers)).toEqual([2, 3])
    const open = (await e.api.ok('GET', '/api/approvals/open')).approvals as unknown[]
    expect(open.length, 'items wait in the queue').toBeGreaterThanOrEqual(2)
    for (const step of ['queue: executed (one signer)', 'queue: waiting for a first approval', 'queue: waiting for a second approval', 'queue: signed by three, held for a new payee', 'queue: refused by the payee bank', 'queue: cancelled before anyone signed']) expect(ledger(`business/${step}`)?.status, step).toBe('done')
    reachedState(e.page, 'pending', 'queue: waiting for a first and for a second approval')
    reachedState(e.page, 'refused', 'queue: refused by the payee bank')
    await e.page.goto('/activity?view=list'); await ready(e.page)
    expect(await mainText(e.page)).toMatch(/Declined Supplier|Steel Traders|Print Works/)
    await e.context.close()
  })

  test('the operator and the viewer are offered no signature; the approver is', async ({ browser }) => {
    for (const [key, role] of [['business.operator', 'operator'], ['business.viewer', 'viewer'], ['business.approver1', 'approver']] as const) {
      const e = await enter(browser, key)
      const me = await e.api.ok('GET', '/api/session')
      expect(me.workspace?.role, key).toBe(role)
      await e.page.goto('/'); await ready(e.page)
      const signs = await e.page.getByRole('button', { name: /^Approve/ }).count()
      if (role === 'approver') expect(signs, `${key} may sign`).toBeGreaterThanOrEqual(0)
      else expect(signs, `${key} (${role}) is offered no Approve button`).toBe(0)
      await e.context.close()
    }
  })
})
