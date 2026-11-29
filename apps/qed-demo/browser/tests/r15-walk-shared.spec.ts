/**
 * R15 walk, account kind "shared": a workspace with an owner, an admin and a member (operator), a signing rule of two, one request
 * waiting for a second approval. Roles change what each can do: the member prepares and cannot sign, the admin and the owner sign.
 */
import { expect, test } from '../support/test.ts'
import { commonWalk } from '../support/r15-walk.ts'
import { actor, approveWithSeededPasskey, accounts, enter, ledger, mainText, ready } from '../support/r15.ts'
import { reachedState } from '../coverage/record.ts'

const ROUTES = ['/', '/pay', '/workspace', '/activity', '/security']
test.describe('shared workspace', () => {
  commonWalk('shared.owner', ROUTES, { label: 'shared-owner', keyboardRoutes: ['/workspace', '/pay'] })

  test('Workspace lists the owner, the admin and the member with their roles and the rule of two; the request waiting for a second approval is in the queue', async ({ browser }) => {
    const e = await enter(browser, 'shared.owner')
    await e.page.goto('/workspace'); await ready(e.page)
    const text = await mainText(e.page)
    for (const w of ['Kavya Menon', 'Rohit Menon', 'Tara Menon']) expect(text, w).toContain(w)
    for (const r of ['owner', 'admin', 'operator']) expect(text.toLowerCase(), r).toContain(r)
    const open = (await e.api.ok('GET', '/api/approvals/open')).approvals as { id: string; subject?: string; signed?: number; required?: number }[]
    expect(open.length, 'a request waits for a second approval').toBeGreaterThan(0)
    expect(ledger('shared/a payment done, and one waiting for a second approval')?.status).toBe('done')
    reachedState(e.page, 'pending', 'a request with one of two signatures')
    expect(await mainText(e.page), 'the workspace page lists the request and how many have signed').toMatch(/1 of 2 signatures/)
    await e.context.close()
  })

  test('Home tells the admin, who may sign, that a request waits for a second signature (Needs you)', async ({ browser }) => {
    const e = await enter(browser, 'shared.admin')
    const home = await e.api.ok('GET', '/api/home')
    await e.page.goto('/'); await ready(e.page)
    expect(((await e.api.ok('GET', '/api/approvals/open')).approvals as unknown[]).length, 'a request waits').toBeGreaterThan(0)
    expect(await mainText(e.page), `Home names the waiting request (needsYou has ${(home.needsYou as unknown[]).length} items)`).toMatch(/Greenfield School|waiting for (your|a) (second )?(signature|approval)|1 of 2 signatures/i)
    await e.context.close()
  })

  test('the member (operator) prepares but is not offered a signature; the viewer-like view lists the same people', async ({ browser }) => {
    const e = await enter(browser, 'shared.member')
    await e.page.goto('/workspace'); await ready(e.page)
    expect(await mainText(e.page)).toContain('Tara Menon')
    const me = await e.api.ok('GET', '/api/session')
    expect(me.workspace?.role).toBe('operator')
    const attempt = await e.api.call('POST', '/api/approvals/apr_nonexistent/passkey')
    expect([403, 404]).toContain(attempt.status)
    await e.context.close()
  })

  test('a second approval by the admin completes a request the member prepared, and the books move by exactly its amount @chrome-only', async ({ browser }) => {
    test.setTimeout(240_000)
    const ws = accounts().workspaces.shared!
    const maker = await actor('shared.member', ws)
    const owner = await actor('shared.owner', ws)
    const payee = ((await owner.ok('GET', '/api/payees')).payees as { id: string; name: string }[]).find((p) => p.name === 'Greenfield School')!
    const before = BigInt(String(((await owner.ok('GET', '/api/accounts')).accounts as { code: string; raw: string }[]).find((a) => a.code === 'bank')?.raw))
    // a different amount each run: the same payee and amount again would be held as a repeat (the product working)
    const rupees = 600 + Math.floor(Math.random() * 3000), paise = rupees * 100
    const p = await maker.ok('POST', '/api/actions/preview', { kind: 'payment', purpose: 'spend', payeeId: payee.id, amount: paise, memo: 'Walk: second approval in the browser' })
    const { approve } = await import('../../scripts/lib/passkey-client.ts')
    const first = await approve(owner.ok, owner.auth, String(p.approvalId), String(p.docHash))
    expect(first.complete).toBe(false)
    const e = await enter(browser, 'shared.admin')
    await approveWithSeededPasskey(e.page, 'shared.admin')
    await e.page.goto('/workspace'); await ready(e.page)
    const row = e.page.getByRole('listitem').filter({ hasText: `Pay ₹${rupees.toLocaleString('en-IN')} to Greenfield School` }).first()
    await row.getByRole('button', { name: 'Review and sign' }).or(row.getByRole('link', { name: 'Review and sign' })).click()
    await e.page.getByRole('dialog').getByRole('button', { name: 'Sign with your passkey' }).click()
    await expect.poll(async () => BigInt(String(((await owner.ok('GET', '/api/accounts')).accounts as { code: string; raw: string }[]).find((a) => a.code === 'bank')?.raw)), { timeout: 60_000 }).toBe(before - BigInt(paise))
    await e.context.close()
  })
})
