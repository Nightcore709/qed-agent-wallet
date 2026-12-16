/**
 * An isolated stack for the demo seed (scripts/demo-seed.ts) and the R15 walk: a presentation-mode installation (synthetic
 * prices, nothing contacted) with its own database, its own vault service and local chain, the test stack's controls
 * (a clock offset file, a published-NAV file) and shortened delays, all labelled as test mode in the interface. It never
 * touches the review database or the services on 5174 to 5176.
 *
 *   node scripts/demo-stack.ts [port]        default 6760; the vault service takes port + 1, its chains +3300/+3301
 *
 * Writes data/demo-stack.json (git-ignored, mode 600): the address, the scratch folder and the two control files. Stop it
 * with Ctrl-C or SIGTERM: the scratch folder is left for inspection.
 *
 * DEMO_REAL_DELAYS=1 keeps the product's own delays (24-hour cool-off of a passkey added beside another, 72-hour grant of
 * authority) so the rules can be seen as the owner will see them; the default shortens them to 6 seconds so the seed can
 * walk through every state in one run.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startExtraStack } from '../browser/support/stack.ts'
import { parseArgs, REVIEW_PORTS, refuse } from './lib/target.ts'

// D-268: it starts an isolated stack of its own; an unknown argument is refused, and the review build's ports are never taken (it makes a new stack, it never joins one)
let port = 6760
try {
  const p = parseArgs(process.argv.slice(2), { positional: true })
  if (p.bare.has('review-build')) throw new Error('demo-stack makes a stack of its own; --review-build has no meaning here. Nothing was done.')
  if (p.rest.length > 1 || (p.rest[0] !== undefined && !/^\d+$/.test(p.rest[0]))) throw new Error('Give at most one port. Nothing was done.')
  port = Number(p.rest[0] ?? 6760)
  if (REVIEW_PORTS.includes(port)) throw new Error(`Port ${port} is the review build's: demo-stack never takes it. Nothing was done.`)
} catch (e) { refuse(e) }
const app = join(import.meta.dirname, '..')
const dir = mkdtempSync(join(tmpdir(), 'qed-demo-stack-'))
const clockFile = join(dir, 'clock-offset'), navFile = join(dir, 'nav-through')
writeFileSync(clockFile, '0')
const real = process.env.DEMO_REAL_DELAYS === '1'
const env: Record<string, string> = {
  QED_PRESENTATION: '1', QED_TEST_CLOCK_FILE: clockFile, QED_TEST_SYNTHETIC_NAV_FILE: navFile,
  QED_AI_PROVIDER: 'scripted', QED_AI_SCRIPT: join(app, 'browser', 'support', 'ask-script.json'),
  // a walk takes hours and the test clock may be moved days forward: sessions outlast both (the product's are 1 hour idle, 24 hours in all)
  QED_SESSION_IDLE_MINUTES: '200000', QED_SESSION_MAX_MINUTES: '200000',
  // a stack on 127.0.0.1 is reached by that name in a browser; the relying party stays "localhost" for the software authenticator
  ...(process.env.QED_FIXTURE_WEB_PORT ? { QED_WEB_PORT: process.env.QED_FIXTURE_WEB_PORT } : {}),
}
if (real) Object.assign(env, { QED_RECOVERY_DELAY_SEC: String(72 * 3600), QED_PROTECTION_DELAY_SEC: String(72 * 3600), QED_COOL_OFF_SEC: String(24 * 3600) })
const s = await startExtraStack(port, env, { rail: true })
mkdirSync(join(app, 'data'), { recursive: true })
const infoFile = process.env.QED_DEMO_STACK_FILE ?? join(app, 'data', 'demo-stack.json')
mkdirSync(join(infoFile, '..'), { recursive: true })
writeFileSync(infoFile, `${JSON.stringify({ base: s.base, port, dir: s.dir, db: s.db, clockFile, navFile, realDelays: real, at: new Date().toISOString() }, null, 1)}\n`, { mode: 0o600 })
console.log(`[demo-stack] ready: ${s.base} (scratch ${s.dir}, delays ${real ? 'the product\'s own' : 'shortened to 6 s (test mode)'}). Ctrl-C to stop.`)
// QED_DEMO_STACK_CLEAN=1 (the gate): the stack's data and control files are removed when it stops
const stop = async () => { await s.stop(); if (process.env.QED_DEMO_STACK_CLEAN === '1') for (const d of [s.dir, dir]) { try { rmSync(d, { recursive: true, force: true }) } catch { /* already gone */ } } ; process.exit(0) }
process.on('SIGINT', () => { void stop() }); process.on('SIGTERM', () => { void stop() })
setInterval(() => {}, 1 << 30)
