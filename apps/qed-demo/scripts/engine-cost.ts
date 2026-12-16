/**
 * The engine's cost, step by step, on a seeded database (R17 ENGINE lane, brief item 1). For each step of one engine pass:
 * its wall time, its time per household, how many write transactions it opened, the longest time one of them held the
 * writer, and the total. Beside it a PROBE, a second process that writes the way the API does (busy_timeout 8000, one
 * short BEGIN IMMEDIATE transaction every 50 ms), records how long each of its writes waited: what an API write meets.
 *
 *   node scripts/engine-cost.ts --db <a COPY of a seeded qed.db> [--passes 2] [--at <epoch ms>] [--mode legacy|sweeps] [--pacing none] [--out <file.json>]
 * --pacing none (sweeps only): no pauses between bursts, so the wall time is the sweeps' work alone (the cost table); without it
 * the sweeps pause as a running engine's do, and the probe shows what a second writer meets.
 *
 * It writes what the engine writes, so it refuses the app's own data folder and the owner's: give it a copy.
 * --mode legacy runs the pass exactly as the engine did before R17 (bankTick over every household, then reconcileUser over
 * every household); --mode sweeps runs the same steps through the engine's household sweeps (server/engine-sweeps.ts) when
 * that file exists. A step that is not due in a pass (funds every 10 s, notify every 60 s, prune hourly) is run anyway here,
 * once per pass, so that its cost is in the table.
 */
import { spawn } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'

const { values: v } = parseArgs({ options: { db: { type: 'string' }, passes: { type: 'string' }, at: { type: 'string' }, mode: { type: 'string' }, out: { type: 'string' }, probe: { type: 'boolean' }, every: { type: 'string' }, 'probe-out': { type: 'string' }, pacing: { type: 'string' }, steps: { type: 'string' } } })

// ------------------------------------------------------------------------------------------------ the probe (child mode)
if (v.probe) {
  // the app's own wrapper, as the API opens the database: the same busy timeout and the same one-writer transaction
  const { openDb } = await import('../server/core.ts')
  const db = openDb(v.db!)
  const every = Number(v.every ?? 50)
  const waits: number[] = []
  let failed = 0
  // the write the API makes on every request: a rate counter (a table of the schema's: only migrations make tables)
  const timer = setInterval(() => {
    const t0 = performance.now()
    try { db.tx(() => db.run(`INSERT INTO rate_limits (key, window_start, count) VALUES ('engine-cost-probe', ?, 1) ON CONFLICT(key) DO UPDATE SET count = count + 1`, Date.now())); waits.push(performance.now() - t0) } catch { failed++ }
  }, every)
  process.on('SIGTERM', () => {
    clearInterval(timer)
    db.close()
    writeFileSync(v['probe-out']!, JSON.stringify({ waits, failed }))
    process.exit(0)
  })
} else {
  await main()
}

interface StepCost { step: string; pass: number; wallMs: number; perHouseholdMs: number; writes: number; maxHoldMs: number; totalHoldMs: number }

async function main(): Promise<void> {
  if (!v.db) { console.error('engine-cost: --db <a copy of a seeded qed.db> is required'); process.exit(2) }
  const dbPath = resolve(v.db)
  if (dbPath.includes('/apps/qed-demo/data/') || dbPath.includes('/.qed/') || !existsSync(dbPath)) { console.error(`engine-cost: refusing ${dbPath}: give a copy outside the app's and the owner's data`); process.exit(2) }
  const passes = Number(v.passes ?? 2)
  const at = Number(v.at ?? Date.now())
  const mode = (v.mode ?? 'legacy') as 'legacy' | 'sweeps'

  const { FakeClock } = await import('../server/core.ts')
  const { Engine, skippingOutside, skippingOutsideSync } = await import('../server/engine.ts')
  const { inServerScope } = await import('../server/home-currency.ts')
  const { applyDueChanges } = await import('../server/passkeys.ts')
  const { applyDueDeletions } = await import('../server/records.ts')
  const { recoveryTick } = await import('../server/recovery.ts')
  const { runTick, schedulerTick, triggerTick } = await import('../server/runner.ts')
  const { escrowTick } = await import('../server/escrow.ts')
  const { stepAllActions } = await import('../server/execute.ts')
  const { securitiesTick } = await import('../server/securities-books.ts')
  const { reconcileAllPurchases } = await import('../server/commerce.ts')
  const { bankTick } = await import('../server/bank.ts')
  const { disputeTick } = await import('../server/owner.ts')
  const { retryRevocations } = await import('../server/revocation.ts')
  const { abroadTick } = await import('../server/abroad.ts')
  const { reconcileUser } = await import('../server/recon.ts')
  const { notifyTick } = await import('../server/notify.ts')

  const clock = new FakeClock(at)
  const engine = new Engine({ dbPath, moneyMode: 'paper' }, { clock, live: false, sweeps: mode === 'legacy' ? 'every' : 'due', ...(v.pacing === 'none' ? { pacing: { burstMs: Number.POSITIVE_INFINITY, gapMs: 0 } } : {}) })
  const { ctx, db } = engine
  const households = db.all<{ p: string }>('SELECT profile_json p FROM users').filter((u) => (JSON.parse(u.p) as { setup?: boolean }).setup).length
  const users = db.get<{ n: number }>('SELECT COUNT(*) n FROM users')!.n

  // The writer's holds: an outermost db.tx from BEGIN IMMEDIATE to COMMIT, and a write outside any transaction (one statement).
  let writes = 0, maxHold = 0, totalHold = 0
  const holds: number[] = []
  const d = db as unknown as { tx: <T>(fn: () => T) => T; run: (sql: string, ...p: unknown[]) => { changes: number }; inTransaction: boolean }
  const origTx = d.tx.bind(db), origRun = d.run.bind(db)
  const note = (ms: number): void => { writes++; totalHold += ms; if (ms > maxHold) maxHold = ms; holds.push(ms) }
  d.tx = <T>(fn: () => T): T => { if (d.inTransaction) return origTx(fn); const t0 = performance.now(); try { return origTx(fn) } finally { note(performance.now() - t0) } }
  d.run = (sql: string, ...p: unknown[]) => { if (d.inTransaction || /^\s*(SELECT|WITH|PRAGMA)\b/i.test(sql)) return origRun(sql, ...(p as never[])); const t0 = performance.now(); try { return origRun(sql, ...(p as never[])) } finally { note(performance.now() - t0) } }

  const priv = engine as unknown as { recordRecon: (u: string, r: unknown, now: number) => void; prune: (now: number) => unknown; recordDowntime: (from: number, to: number, how: string) => void; tellOwners?: () => Promise<void> }
  const mode_ = 'paper' as const
  const sweeps = mode === 'sweeps' ? await import('../server/engine-sweeps.ts' as string).catch(() => null) : null
  if (mode === 'sweeps' && !sweeps) { console.error('engine-cost: --mode sweeps needs server/engine-sweeps.ts'); process.exit(2) }

  const steps: [string, (now: number) => unknown][] = [
    ['market.flush', () => ctx.market.flush()],
    ['applyDueChanges', (now) => applyDueChanges(ctx.db, now)],
    ['applyDueDeletions', (now) => applyDueDeletions(ctx.db, now)],
    ['recoveryTick', (now) => recoveryTick(ctx.db, now)],
    ['scheduler', (now) => skippingOutsideSync(db, now, 'scheduler', () => schedulerTick(ctx))],
    ['triggers', (now) => skippingOutsideSync(db, now, 'triggers', () => triggerTick(ctx))],
    ['runs', (now) => skippingOutsideSync(db, now, 'runs', () => runTick(ctx))],
    ['escrow', () => escrowTick(ctx, mode_)],
    ['actions', (now) => skippingOutside(db, now, 'actions', () => stepAllActions(ctx, () => true))],
    ['crypto-venue', (now) => skippingOutside(db, now, 'crypto-venue', () => ctx.venues.crypto.tick())],
    ['rail', (now) => skippingOutside(db, now, 'rail', () => ctx.venues.rail.tick())],
    ['securities', (now) => skippingOutside(db, now, 'securities', () => securitiesTick(ctx))],
    ['funds', (now) => skippingOutside(db, now, 'funds', () => ctx.venues.funds.tick())],
    ['actions (again)', (now) => skippingOutside(db, now, 'actions', () => stepAllActions(ctx, () => true))],
    ['commerce', () => reconcileAllPurchases(ctx)],
    ['runs (again)', (now) => skippingOutsideSync(db, now, 'runs', () => runTick(ctx))],
    ...(sweeps
      ? [['bank (sweep)', (now: number) => (sweeps as { measureBank: (e: unknown, now: number) => unknown }).measureBank(engine, now)] as [string, (now: number) => unknown]]
      : [['bank', () => bankTick(ctx, mode_)] as [string, (now: number) => unknown]]),
    ['disputes', () => disputeTick(ctx, mode_)],
    ['revocations', () => retryRevocations(ctx)],
    ['abroad', (now) => skippingOutside(db, now, 'abroad', () => abroadTick(ctx))],
    ...(sweeps
      ? [['reconciliation (sweep)', (now: number) => (sweeps as { measureRecon: (e: unknown, now: number) => unknown }).measureRecon(engine, now)] as [string, (now: number) => unknown]]
      : [['reconciliation', async (now: number) => { for (const u of db.all<{ id: string }>('SELECT id FROM users')) { const r = await skippingOutside(db, now, 'reconciliation', () => reconcileUser(ctx, u.id)); if (r) priv.recordRecon(u.id, r, now) } }] as [string, (now: number) => unknown]]),
    ['notify', (now) => notifyTick(db, now)],
    ['prune', async (now) => priv.prune(now)],
  ]

  if (v.steps) { const keep = new Set(v.steps.split(',')); for (let i = steps.length - 1; i >= 0; i--) if (!keep.has(steps[i]![0])) steps.splice(i, 1) }
  // the probe: a second process writing as the API does, for the whole measurement
  const probeOut = `${dbPath}.probe.json`
  const probe = spawn(process.execPath, [new URL(import.meta.url).pathname, '--probe', '--db', dbPath, '--every', '50', '--probe-out', probeOut], { stdio: 'inherit' })
  await new Promise((r) => setTimeout(r, 500))

  const out: StepCost[] = []
  const passWall: number[] = []
  for (let pass = 1; pass <= passes; pass++) {
    const tp = performance.now()
    await inServerScope('tick', 'engine tick', async () => {
      const now = clock.now()
      for (const [name, fn] of steps) {
        writes = 0; maxHold = 0; totalHold = 0
        const t0 = performance.now()
        await fn(now)
        const wallMs = performance.now() - t0
        out.push({ step: name, pass, wallMs, perHouseholdMs: wallMs / Math.max(1, households), writes, maxHoldMs: maxHold, totalHoldMs: totalHold })
      }
    })
    passWall.push(performance.now() - tp)
    clock.advance(31_000)
  }
  // the downtime record at start, measured alone (it writes a notice to every owner)
  writes = 0; maxHold = 0; totalHold = 0
  const td = performance.now()
  priv.recordDowntime(clock.now() - 3_600_000, clock.now(), 'stopped')
  await priv.tellOwners?.() // since R17 the owners are told by the next tick, paced; before, inside recordDowntime
  out.push({ step: 'recordDowntime (start after a gap)', pass: 0, wallMs: performance.now() - td, perHouseholdMs: (performance.now() - td) / Math.max(1, users), writes, maxHoldMs: maxHold, totalHoldMs: totalHold })

  probe.kill('SIGTERM')
  await new Promise((r) => probe.on('exit', r))
  const p = JSON.parse((await import('node:fs')).readFileSync(probeOut, 'utf8')) as { waits: number[]; failed: number }
  const w = [...p.waits].sort((a, b) => a - b)
  const q = (f: number): number => w[Math.min(w.length - 1, Math.floor(w.length * f))] ?? 0
  const allHolds = [...holds].sort((a, b) => b - a)
  const result = {
    db: dbPath, mode, households, users, at, passes, passWallMs: passWall.map((x) => Math.round(x)),
    longestEngineHoldMs: Math.round((allHolds[0] ?? 0) * 100) / 100, engineWrites: holds.length,
    probe: { writes: w.length, failed: p.failed, p50Ms: q(0.5), p95Ms: q(0.95), p99Ms: q(0.99), maxMs: w.at(-1) ?? 0 },
    steps: out.map((s) => ({ ...s, wallMs: Math.round(s.wallMs * 10) / 10, perHouseholdMs: Math.round(s.perHouseholdMs * 1000) / 1000, maxHoldMs: Math.round(s.maxHoldMs * 100) / 100, totalHoldMs: Math.round(s.totalHoldMs) })),
  }
  engine.stop()
  if (v.out) writeFileSync(v.out, `${JSON.stringify(result, null, 1)}\n`)
  const r1 = (x: number): string => (Math.round(x * 10) / 10).toLocaleString('en-GB')
  console.log(`engine-cost ${mode}${mode === 'sweeps' ? (v.pacing === 'none' ? ' (no pauses: work only)' : ' (paced as a running engine)') : ''}: ${households} households (${users} users), at ${new Date(at).toISOString()}, ${passes} passes, pass wall ${passWall.map((x) => `${r1(x)} ms`).join(', ')}`)
  console.log('| step | pass | wall ms | per household ms | writes | longest hold ms | total hold ms |')
  console.log('|---|---|---|---|---|---|---|')
  for (const s of result.steps) console.log(`| ${s.step} | ${s.pass} | ${r1(s.wallMs)} | ${s.perHouseholdMs} | ${s.writes} | ${s.maxHoldMs} | ${s.totalHoldMs} |`)
  console.log(`longest single engine hold: ${result.longestEngineHoldMs} ms over ${result.engineWrites} engine writes`)
  console.log(`probe (a writer like the API, every 50 ms): ${result.probe.writes} writes, ${result.probe.failed} failed, wait p50 ${r1(result.probe.p50Ms)} ms, p95 ${r1(result.probe.p95Ms)} ms, p99 ${r1(result.probe.p99Ms)} ms, max ${r1(result.probe.maxMs)} ms`)
}
