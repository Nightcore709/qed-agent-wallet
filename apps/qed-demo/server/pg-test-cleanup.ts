/**
 * Vitest setup (vite.config.ts test.setupFiles), R17 PG5: on a PostgreSQL test server every clone a test made is dropped
 * when the test ends (one made inside a fast-check property's run, when the run ends), and every clone made outside a test
 * (a file's beforeAll or top level) when the file ends. Before
 * this, a clone that a test never closed lived until its process exited, and a test worker is ended without its exit
 * handlers: the whole suite on PostgreSQL grew the cluster to 90 GB and filled the disk (11 Dec, 17:22 IST).
 *
 * Without a test server (QED_TEST_POSTGRES unset: every ordinary run) it registers nothing and loads nothing.
 * The test's own hooks run first: this setup's beforeEach is the first registered, so its onTestFinished callback is
 * the last to run, after the test's afterEach hooks and its own onTestFinished callbacks (vitest runs those in reverse).
 */
import { aroundAll, beforeEach } from 'vitest'

if (process.env.QED_TEST_POSTGRES) {
  const kit = await import('./db-kit.ts')
  // the run a store path's database belongs to, for the processes a test starts (server/db-kit.ts openPathDb)
  process.env.QED_KIT_RUN = kit.RUN_ID
  const fc = await import('fast-check')
  aroundAll(async (runSuite) => {
    try { await runSuite() } finally { kit.kitScope(''); kit.dropClones(); kit.drainPool(); kit.closeKit() }
  }, 120_000)
  beforeEach((ctx) => {
    const id = ctx.task.id
    kit.kitScope(id)
    ctx.onTestFinished(() => { kit.dropClones(id); kit.kitScope('') })
  })
  // A property that opens a database in each run (makeKit inside the predicate) held one clone and two connections per run until its test
  // ended: one test had 197 open and the server refused new connections. A clone made inside a run is dropped when the run ends; one made
  // before the property, in the test, keeps the test's scope.
  let run = 0
  fc.installGlobalPlugin(fc.beforeEach(() => {
    const outer = kit.kitScope('')
    const mine = `${outer}/run${++run}`
    kit.kitScope(mine)
    return () => { kit.dropClones(mine); kit.kitScope(outer) }
  }))
}
