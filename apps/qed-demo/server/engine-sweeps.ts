/**
 * The engine's household sweeps (R17, ENGINE lane; docs/handoff/r17/engine/ENGINE.md). Before R17 the paper bank's tick and
 * reconciliation visited every household on every pass, one after another without a pause: at 10,000 households a pass took
 * 13 s of work (31 s when the month's events fell due), and a write from the API, waiting for the writer, waited behind it
 * for seconds. Now the two sweeps:
 *   - visit a household only when something they read for it has changed since their last visit (the change count that the
 *     triggers on engine_households keep, server/schema.sql), or when its next due time has come: for the bank, the next
 *     salary, instalment or interest instant (nextBankDue, server/bank.ts); for reconciliation, RECON_FULL_MS after its last
 *     visit, so a household in which nothing has changed is still reconciled in full that often;
 *   - work in units of one household, in the order of its id: the bank's transaction of its own (bankHousehold, bankTick's
 *     body unchanged) and reconciliation's own writes (reconcileUser, called as before). After every burst of work they pause,
 *     so that another process's write (the API's) waits for at most one burst, and the event loop runs (a stop, the heartbeat);
 *   - stop between two units when asked, and spend at most a slice of each tick, so the engine's other steps (actions, the
 *     venues, the triggers: what protects) still run every tick while a long backlog is worked through;
 *   - keep where each household was left in the database (engine_households), so a restarted engine carries on from there.
 * Each step's decisions are unchanged: only which households are visited, and when, is decided here.
 */
import { type Db, parse } from './core.ts'
import { NOT_HOUSE, notEndedExample } from './owners.ts'
import { type BankHousehold, bankHousehold, nextBankDue } from './bank.ts'
import { skippingOutside } from './engine.ts'
import { storageErrorKind } from './incidents.ts'
import { homeCurrencyOfJson, inHomeCurrency, zoneOfJson } from './home-currency.ts'
import type { MoneyMode } from './mode.ts'
import { reconcileUser, type ReconResult } from './recon.ts'
import type { Ctx } from './types.ts'

/** A household in which nothing reconciliation reads has changed is still reconciled in full at least this often. */
export const RECON_FULL_MS = 5 * 60_000
/** A household that is not set up has no bank event by time: only a change (its set-up) makes it due. */
const NEVER = Number.MAX_SAFE_INTEGER

/**
 * How the sweeps share the machine. burstMs: work for about this long, then pause for gapMs (or for as long as the burst took,
 * up to 50 ms), so that the engine holds the writer at most half the time while it has a backlog and a waiting writer's
 * retries find it free. sliceMs: at most this long of a tick goes to the sweeps; the rest of the backlog waits for the next
 * tick, after the engine's other steps have run. page: households read per query of what is due. reconFullMs: RECON_FULL_MS
 * (the differential test gives Infinity, so that only the change count decides, which is the strictest comparison).
 * The defaults are for a running engine; a test that wants a whole pass inside one tick gives Infinity and 0.
 */
export interface Pacing { burstMs: number; gapMs: number; sliceMs: number; page: number; reconFullMs: number }
export const PACING: Pacing = { burstMs: 10, gapMs: 10, sliceMs: 800, page: 64, reconFullMs: RECON_FULL_MS }

/** Where one pass of a sweep has got to: the households are visited in the order of their ids, after `after`. */
export interface SweepPass { startedAt: number; after: string; visited: number; failed: number; firstError: unknown }

/**
 * What the engine lends the sweeps: whether to stop now, and its reconciliation record. stop(false) is the cheap question asked
 * after every unit (a graceful stop asked for); stop(true) also asks whether this engine still holds the database (a read of its
 * heartbeat row), once per burst and before every query of what is due.
 */
export interface SweepHooks {
  stop: (holder: boolean) => boolean
  recordRecon: (userId: string, r: ReconResult, now: number) => void
  /** Called after every unit, so the engine can say it is making progress (its heartbeat). */
  progress?: () => void
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export class HouseholdSweeps {
  private readonly db: Db
  /** The last pass of each sweep that finished: how many households it visited and how many failed (for the tests and the cost script). */
  readonly finished: { bank: SweepPass | null; recon: SweepPass | null } = { bank: null, recon: null }
  private readonly ctx: Ctx
  private readonly mode: MoneyMode
  private readonly hooks: SweepHooks
  pacing: Pacing
  /** When the engine's current tick began its sweeps (performance.now()): one slice a tick for all of them. 0 outside a tick. */
  private sliceFrom = 0
  constructor(ctx: Ctx, mode: MoneyMode, hooks: SweepHooks, pacing: Pacing = PACING) { this.ctx = ctx; this.db = ctx.db; this.mode = mode; this.hooks = hooks; this.pacing = pacing }

  /** The engine says a tick's sweeps begin (`on`) or end: everything the sweeps do in one tick shares one slice. */
  tick(on: boolean): void { this.sliceFrom = on ? performance.now() : 0 }

  /**
   * Run a step that works in bounded units, each its own transaction, `perCall` units a call, in the sweeps' bursts and pauses
   * and within the tick's slice, until a call does fewer than `perCall` (nothing left), the slice is spent, or a stop is asked
   * for. True when the step had nothing left. For the house books' projection (ADR-2 decision 2, LEDGER lane), whose own call
   * works through up to 500 register events back to back: called here a few events at a time.
   */
  async paced(step: (limit: number) => number, perCall: number): Promise<boolean> {
    const p = this.pacing
    const sliceStart = this.sliceFrom || performance.now()
    let burstStart = performance.now()
    for (;;) {
      if (this.hooks.stop(true)) return false
      const done = step(perCall)
      this.hooks.progress?.()
      if (done < perCall) return true
      const t = performance.now()
      if (t - sliceStart >= p.sliceMs) return false
      if (t - burstStart >= p.burstMs) { await sleep(Math.min(50, Math.max(p.gapMs, t - burstStart))); burstStart = performance.now() }
    }
  }

  /** The households the bank must visit at `now`, after `after`, in id order: a change it has not seen, a due time come, or never visited. */
  dueForBank(after: string, now: number, limit: number): BankHousehold[] {
    return this.db.all(`SELECT u.id, u.created_at, u.profile_json FROM users u LEFT JOIN engine_households h ON h.user_id = u.id WHERE u.${NOT_HOUSE} AND ${notEndedExample('u')}
      AND u.id > ? AND (h.user_id IS NULL OR h.bank_seen IS NULL OR h.changes <> h.bank_seen OR h.bank_due_at IS NULL OR h.bank_due_at <= ?) ORDER BY u.id LIMIT ?`, after, now, limit)
  }

  /** The households reconciliation must visit at `now`, after `after`, in id order: a change it has not seen, reconFullMs since its last visit, or never visited. */
  dueForRecon(after: string, now: number, limit: number): { id: string }[] {
    const full = Number.isFinite(this.pacing.reconFullMs) ? now - this.pacing.reconFullMs : Number.MIN_SAFE_INTEGER
    return this.db.all(`SELECT u.id FROM users u LEFT JOIN engine_households h ON h.user_id = u.id WHERE u.${NOT_HOUSE} AND ${notEndedExample('u')}
      AND u.id > ? AND (h.user_id IS NULL OR h.recon_seen IS NULL OR h.changes <> h.recon_seen OR h.recon_at IS NULL OR h.recon_at <= ?) ORDER BY u.id LIMIT ?`, after, full, limit)
  }

  private changesOf(userId: string): number {
    return this.db.get<{ changes: number }>('SELECT changes FROM engine_households WHERE user_id = ?', userId)?.changes ?? 0
  }

  /**
   * One household's paper-bank events, and where the bank leaves it: the change count at the start of its own transaction, and its
   * next due time. The household's row is made here if it has none, inside that same transaction: no other process can write
   * between its events and its mark, so no change is lost to a row that did not exist yet.
   */
  private bankUnit(u: BankHousehold): boolean {
    const t = this.ctx.clock.now()
    const set = (seen: number, due: number): void => this.db.tx(() => { this.db.run(`INSERT INTO engine_households (user_id, changes, bank_seen, bank_due_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET bank_seen = excluded.bank_seen, bank_due_at = excluded.bank_due_at`, u.id, seen, seen, due) })
    // R17 round 1 review (item 1): the mark is the count read at the START of the household's transaction, never the count at its
    // end. No other process can write between the start and the end of it, so a difference is the bank's own write; leaving the
    // household due again lets the next pass reach the fixed point the engine before R17 reached (an instalment refused for want
    // of money is taken at the next pass after the same visit credits interest), and costs one more visit that writes nothing.
    let began = 0
    const first = (): void => { this.db.tx(() => { this.db.run('INSERT INTO engine_households (user_id) VALUES (?) ON CONFLICT(user_id) DO NOTHING', u.id) }); began = this.changesOf(u.id) }
    const res = bankHousehold(this.ctx, u, this.mode, (profile) => set(began, nextBankDue(profile, t)), first)
    if (res === 'not-set-up') {
      // read again under the writer: set up since the page was read, it is left due and visited at the next pass
      this.db.tx(() => { if (!parse<{ setup?: boolean }>(this.db.get<{ profile_json: string }>('SELECT profile_json FROM users WHERE id = ?', u.id)?.profile_json, {}).setup) set(this.changesOf(u.id), NEVER) })
    }
    // 'failed': said by a notice, as before; nothing is noted, so it is visited again at the next pass, as before
    return res !== 'failed'
  }

  /**
   * One household's reconciliation, as the engine ran it before (a refusal that no partner backs is skipped and noted; the
   * result is recorded as an incident or its end), now in the household's own currency. The count is read BEFORE the visit: anything written during it, by
   * anyone, makes the household due again at the next pass.
   */
  private async reconUnit(userId: string, now: number, cursor: [string, number, number][]): Promise<void> {
    // its row first, so that a change made from here on is counted (the triggers only count rows that exist)
    if (!this.db.get('SELECT 1 x FROM engine_households WHERE user_id = ?', userId)) this.db.tx(() => this.db.run('INSERT INTO engine_households (user_id) VALUES (?) ON CONFLICT(user_id) DO NOTHING', userId))
    const seen = this.changesOf(userId)
    // R17 (the lead, 11 Dec): in the household's own currency and zone, as the bank's step is: a break in a clearing account is
    // written in its minor unit (before, with no household in scope, it was read in rupees, and under a test stack it threw)
    const profile = this.db.get<{ profile_json: string }>('SELECT profile_json FROM users WHERE id = ?', userId)?.profile_json
    const r = await skippingOutside(this.db, now, 'reconciliation', () => inHomeCurrency(homeCurrencyOfJson(profile), () => reconcileUser(this.ctx, userId), zoneOfJson(profile)))
    if (r) this.hooks.recordRecon(userId, r, now)
    cursor.push([userId, seen, now])
  }

  private flushRecon(cursor: [string, number, number][]): void {
    if (!cursor.length) return
    const rows = cursor.splice(0)
    this.db.tx(() => {
      for (const [id, seen, at] of rows) {
        this.db.run(`INSERT INTO engine_households (user_id, changes, recon_seen, recon_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET recon_seen = excluded.recon_seen, recon_at = excluded.recon_at`, id, seen, seen, at)
      }
    })
  }

  /**
   * Work on a pass of the bank's sweep. True when the pass is complete (no household due after its cursor); false when it
   * stopped early (the slice spent, or a stop asked for), to be continued at the next tick from where it stopped.
   */
  async bank(pass: SweepPass, now: number): Promise<boolean> {
    const done = await this.run(pass, async (after, limit) => this.dueForBank(after, now, limit), async (u) => {
      if (!this.bankUnit(u)) { pass.failed++ }
    })
    if (done) this.finished.bank = pass
    return done
  }

  /** Work on a pass of reconciliation's sweep: as bank(). A household whose reconciliation throws is left due and the pass goes on; the first error is kept for the engine to report. */
  async recon(pass: SweepPass, now: number): Promise<boolean> {
    const cursor: [string, number, number][] = []
    try {
      const done = await this.run(pass, async (after, limit) => this.dueForRecon(after, now, limit), async (u) => {
        try { await this.reconUnit(u.id, now, cursor) }
        catch (e) {
          // a full disk or an I/O error stops the pass at once, as before: the engine then acts on nothing until it can write
          if (storageErrorKind(e)) throw e
          pass.failed++
          if (pass.firstError === undefined) pass.firstError = e
        }
      }, () => this.flushRecon(cursor))
      if (done) this.finished.recon = pass
      return done
    } finally { this.flushRecon(cursor) }
  }

  private async run<T extends { id: string }>(pass: SweepPass, due: (after: string, limit: number) => Promise<T[]>, unit: (u: T) => Promise<void>, beforePause?: () => void): Promise<boolean> {
    const p = this.pacing
    const sliceStart = this.sliceFrom || performance.now()
    let burstStart = performance.now()
    for (;;) {
      if (this.hooks.stop(true)) return false
      const rows = await due(pass.after, p.page)
      if (!rows.length) return true
      for (const u of rows) {
        await unit(u)
        pass.after = u.id
        pass.visited++
        this.hooks.progress?.()
        const t = performance.now()
        if (t - sliceStart >= p.sliceMs) { beforePause?.(); return false }
        if (t - burstStart >= p.burstMs) {
          beforePause?.()
          // the pause: the writer is free and the event loop runs (a stop, the heartbeat, a timer)
          await sleep(Math.min(50, Math.max(p.gapMs, t - burstStart)))
          if (this.hooks.stop(true)) return false
          burstStart = performance.now()
        } else if (this.hooks.stop(false)) { beforePause?.(); return false }
      }
    }
  }
}

/** For scripts/engine-cost.ts: one whole pass of each sweep, as the engine runs it, on the engine's own sweeps. */
export async function measureBank(engine: { sweeps: HouseholdSweeps }, now: number): Promise<SweepPass> {
  const pass: SweepPass = { startedAt: now, after: '', visited: 0, failed: 0, firstError: undefined }
  const keep = engine.sweeps.pacing
  engine.sweeps.pacing = { ...keep, sliceMs: Number.POSITIVE_INFINITY }
  try { while (!(await engine.sweeps.bank(pass, now))) { /* a slice at a time */ } } finally { engine.sweeps.pacing = keep }
  return pass
}
export async function measureRecon(engine: { sweeps: HouseholdSweeps }, now: number): Promise<SweepPass> {
  const pass: SweepPass = { startedAt: now, after: '', visited: 0, failed: 0, firstError: undefined }
  const keep = engine.sweeps.pacing
  engine.sweeps.pacing = { ...keep, sliceMs: Number.POSITIVE_INFINITY }
  try { while (!(await engine.sweeps.recon(pass, now))) { /* a slice at a time */ } } finally { engine.sweeps.pacing = keep }
  return pass
}
