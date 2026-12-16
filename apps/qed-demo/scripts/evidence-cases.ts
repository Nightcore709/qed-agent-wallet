/**
 * Evidence cases with the product's own approval records (D-259): a household signs up and sets up its wallet with a
 * passkey through the API (the node software authenticator the judge journey uses), then provisions, sets money aside,
 * schedules a change and cancels it. Each step's case is taken from the API (/api/evidence/cases/:id), verified offline,
 * and checked against the stack's own chain: an owner-account step must be "verified against the chain" with its passkey
 * checked against the approvers the owner account recorded; a stripped signature must read "who approved was not checked".
 *
 *   QED_BROWSER_PORT=<port> node scripts/evidence-cases.ts --out <dir>
 *
 * An isolated stack (browser/support/stack.ts startExtraStack): its own database, vault service and chain, scripted model.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { startExtraStack } from '../browser/support/stack.ts'
import { ChainSocket } from '../chain/rail/chain-socket.ts'
import { type EvidenceCase, sealCase, verifyCase, verifyOnChain } from '../server/evidence-verify.ts'
import { act, job, makeClient, outcome } from './lib/journey-kit.ts'
import { authenticatorFor, signUp, signVault, stepUp } from './lib/passkey-client.ts'
import { exampleHousehold } from './lib/example-household.ts' // R17 G-SETUP: set-up takes every field

type J = Record<string, any>
const args = process.argv.slice(2)
const OUT = args[args.indexOf('--out') + 1]
if (!OUT || args.indexOf('--out') < 0) { console.error('usage: node scripts/evidence-cases.ts --out <dir>'); process.exit(2) }
mkdirSync(join(OUT, 'cases'), { recursive: true })
// The stack serves the built interface (dist): a build older than the sources it is built from shows an older page (the
// Proof tab's words among them). Refused rather than run on it (the reviewer's run of 28 Nov failed its browser step so).
const APP = join(import.meta.dirname, '..')
const newest = (dir: string): number => readdirSync(dir, { withFileTypes: true }).reduce((m, e) => Math.max(m, e.isDirectory() ? newest(join(dir, e.name)) : statSync(join(dir, e.name)).mtimeMs), 0)
const built = existsSync(join(APP, 'dist', 'index.html')) ? statSync(join(APP, 'dist', 'index.html')).mtimeMs : 0
const sources = Math.max(newest(join(APP, 'src')), newest(join(APP, 'shared')))
if (built < sources) { console.error(`The interface was built ${built ? `at ${new Date(built).toISOString()}` : 'never'}, before its newest source (${new Date(sources).toISOString()}): run "npm run build" in apps/qed-demo first. Nothing was started.`); process.exit(2) }
const PORT = Number(process.env.QED_BROWSER_PORT ?? 5591)
// the bounty board's test-only positive controls, revealed and settled by the person (bounty 4 can be refuted: tests only)
const stack = await startExtraStack(PORT, { QED_PRESENTATION: '1', QED_TEST_STACK: '1', QED_AI_PROVIDER: 'none' }, { rail: true, railEnv: { QED_RAIL_BOUNTY_CONTROLS: '1', QED_RAIL_BOUNTY_AUTO: '0' } })
const sockets = new Map<string, ChainSocket>()
const rpc = (m: string, p: unknown[]): Promise<unknown> => { const { socket } = JSON.parse(readFileSync(join(stack.dir, 'vault', 'rail', 'anvil.endpoint.json'), 'utf8')) as { socket: string }; return (sockets.get(socket) ?? sockets.set(socket, new ChainSocket(socket)).get(socket)!).rpc(m, p) }
const rows: J[] = []
let failed = 0
const check = (name: string, pass: boolean, observed: string) => { if (!pass) failed++; rows.push({ name, pass, observed }); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}  (${observed.slice(0, 260)})`) }
try {
  const owner = makeClient(stack.base), passkey = authenticatorFor(PORT)
  await signUp(owner.ok, passkey, `cases-${randomBytes(3).toString('hex')}`, 'Evidence cases owner')
  await owner.ok('POST', '/api/household', await exampleHousehold((p) => owner.ok('GET', p)))
  await stepUp(owner.ok, passkey)
  await owner.ok('POST', '/api/vault/setup', { origin: `http://localhost:${PORT}` })
  const steps: [string, J, { approvers: number }][] = []
  const provision = await act(owner, passkey, 'provision'); steps.push(['provisioning', provision.job, { approvers: 1 }])
  const fence = await act(owner, passkey, 'ring-fence', { creditor: 'CloudCo', amount: '2.00', dueInDays: 1 }); steps.push(['a set-aside', fence.job, { approvers: 1 }])
  const sched = await act(owner, passkey, 'rotate-key', { role: 'operator' }); steps.push(['a scheduled change', sched.job, { approvers: 1 }])
  const pending = ((await owner.ok('GET', '/api/vault/scheduled')).scheduled as J[] ?? []).find((x) => x.status === 'pending')
  if (pending) { const cancel = await act(owner, passkey, 'cancel-change', { changeId: pending.changeId }); steps.push(['its cancellation', cancel.job, { approvers: 0 }]) }
  else check('a pending change to cancel', false, JSON.stringify(await owner.ok('GET', '/api/vault/scheduled')).slice(0, 200))
  // a bounty-board step: the household's claimant commits a refutation of bounty 4 (the test-only positive control whose
  // rule under-reports by 7 tUSD), built from the release's own clearing fixture; the board's events, no owner account
  const FIX = join(APP, 'chain', 'vendor', 'contracts', 'test', 'fixtures')
  const cfx = JSON.parse(readFileSync(join(FIX, 'clearing.json'), 'utf8')) as { members: number; debtors: number[]; creditors: number[]; amounts: string[]; optimal: { x: string[]; potential: string[]; y: string[] } }
  const claim = { economy: { members: String(cfx.members), debtor: cfx.debtors.map(String), creditor: cfx.creditors.map(String), d: cfx.amounts.map(String) }, certified: { x: cfx.optimal.x.map(String), potential: cfx.optimal.potential.map(String), y: cfx.optimal.y.map(String) }, larger: cfx.optimal.x.map(String) }
  const committed = await owner.ok('POST', '/api/bounties/4/claims', { key: `cases-${randomBytes(6).toString('hex')}`, claim })
  steps.push(['a bounty-board step (a commitment)', await job(owner, String(committed.jobId)), { approvers: 0 }])
  // two approvers: a second passkey of the same person, its cool-off waited out (6 s on a test stack), added as a signer,
  // the threshold raised to 2, then a step both passkeys sign
  const second = authenticatorFor(PORT)
  await stepUp(owner.ok, passkey)
  const begun = await owner.ok('POST', '/api/security/passkeys/begin')
  const added = await owner.ok('POST', '/api/security/passkeys/finish', { challengeId: begun.challengeId, response: second.create(begun.options), passkeyName: 'Second device' })
  await new Promise((r) => setTimeout(r, 8_000))
  const run = async (path: string, body: J, signers: typeof passkey[]): Promise<J> => {
    await stepUp(owner.ok, passkey)
    const p = await owner.ok('POST', path, body)
    for (const a of signers) await signVault(owner.ok, a, String(p.approvalId), String(p.docHash))
    const x = await owner.ok('POST', `/api/vault/proposals/${String(p.proposal.id)}/execute`, { approvalId: p.approvalId })
    return job(owner, String(x.jobId))
  }
  const addSigner = await run('/api/vault/signers/add', { credentialId: added.passkey.id }, [passkey])
  check('the second passkey becomes a signer', addSigner.result?.outcome === 'executed', outcome(addSigner))
  const raise = await run('/api/vault/signers/thresholds', { threshold: 2 }, [passkey])
  check('the threshold is raised to 2', raise.result?.outcome === 'executed', outcome(raise))
  const both = await run('/api/vault/proposals', { kind: 'ring-fence', params: { creditor: 'CloudCo', amount: '1.00', dueInDays: 1 } }, [passkey, second])
  steps.push(['a step two passkeys signed', both, { approvers: 2 }])
  for (const [what, j, expect] of steps) {
    const ok = j.status === 'done' && ['executed', 'scheduled'].includes(String(j.result?.outcome))
    if (!ok) { check(`${what}: the step ran`, false, outcome(j)); continue }
    const c = (await owner.ok('GET', `/api/evidence/cases/vault.${String(j.id)}`)) as EvidenceCase
    writeFileSync(join(OUT, 'cases', `vault.${String(j.id)}.json`), `${JSON.stringify(c, null, 1)}\n`)
    const off = verifyCase(c), on = await verifyOnChain(c, rpc)
    const ch = on.chain!
    const viaAccount = expect.approvers > 0
    check(`${what}: verified offline and against the chain in full${viaAccount ? ', its passkey checked against the approvers the owner account recorded' : ' (no Executed event: a cancel, or a key of the service)'}${expect.approvers > 1 ? ` (${expect.approvers} approvers)` : ''}`,
      off.ok && ch.verdict === 'verified' && (ch.approvalsChecked ?? 0) === expect.approvers, `offline ${off.ok}; ${ch.words}${on.failures.length ? `; ${on.failures.join(' | ')}` : ''}`)
    if (viaAccount) {
      // the signatures stripped and the case re-sealed: the events still agree, but who approved is not checked
      const bare = JSON.parse(JSON.stringify(c)) as J
      const strip = (v: unknown): unknown => Array.isArray(v) ? v.filter((x) => !(x && typeof x === 'object' && (x as J).type === 'webauthn-es256')).map(strip) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as J).map(([k, x]) => [k, strip(x)])) : v
      bare.sections = strip(bare.sections)
      const { hashes: _h, ...unsealed } = bare
      const r = await verifyOnChain(sealCase(unsealed as never), rpc)
      check(`${what}: with its signatures stripped and re-sealed, "who approved was not checked", not verified`, r.chain?.verdict === 'approvers-unchecked', r.chain?.words ?? '')
    }
  }
  // the Proof tab's words for the verdicts, as a person reads them, at 1440 and 390 px
  if (process.env.QED_SHOTS_OF_PROOF !== '0' && steps.length) {
    const { chromium } = await import('@playwright/test')
    const browser = await chromium.launch({ channel: 'chrome', headless: true })
    try {
      const [name, value] = owner.cookie().split('=')
      for (const width of [1440, 390]) {
        const ctx = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 } })
        await ctx.addCookies([{ name: name!, value: value!, url: stack.base }])
        const page = await ctx.newPage()
        await page.goto(`${stack.base}/evidence/vault.${String(steps[2]![1].id)}`)
        await page.getByText('Verify it yourself, offline').click()
        const panel = page.locator('details.ac-offline')
        const text = await panel.innerText()
        check(`the Proof tab says what each verdict means (${width} px)`, /who approved was not checked/.test(text) && /a digest the chain shows no execution for is reported too/.test(text) && /partly compared/.test(text) && /first of them in the decoding order/.test(text), text.replace(/\s+/g, ' ').slice(0, 200))
        await panel.screenshot({ path: join(OUT, `proof-verdicts-${width}.png`) })
        await ctx.close()
      }
    } finally { await browser.close() }
  }
} catch (e) { check('the run', false, e instanceof Error ? e.stack ?? e.message : String(e)) }
finally { await stack.stop().catch(() => undefined) }
writeFileSync(join(OUT, 'summary.json'), `${JSON.stringify({ at: new Date().toISOString(), rows, failed }, null, 1)}\n`)
console.log(`${rows.length - failed} passed, ${failed} failed.`)
process.exit(failed ? 1 : 0)
