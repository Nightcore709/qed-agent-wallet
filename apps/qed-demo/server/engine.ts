/**
 * The engine: the continuously running service. It ingests market data, claims due runs, enforces authority, executes
 * on the paper venues, books the ledger, reconciles and issues receipts. It has no connection to any browser: a
 * program signed yesterday runs today whether or not anyone is looking.
 *
 * Honesty about downtime is built in. The engine writes a heartbeat every few seconds. When it starts and finds the
 * last heartbeat old, it records the gap, tells every owner, and marks the scheduled runs inside the gap as missed.
 * Nothing is executed for the time it was not running.
 *
 * One engine per database (ADR-0013, docs/research/qed-systems-architect/adr/). Three guards, strongest first:
 *   1. An exclusive lock on `<database>.engine-lock`, an empty file, held through SQLite (so by the operating system)
 *      for as long as the engine runs. The operating system releases it when the process exits in any way, a kill
 *      included; a process that is merely stalled or suspended keeps it, so nothing takes over from it. Two engines
 *      started together, two engines with the same pid (every container's first process is pid 1) and an engine
 *      whose heartbeat only looks old (a stalled process, a clock step) are all refused.
 *   2. The heartbeat check at start: a fresh heartbeat of another live process on this QED installation refuses the start.
 *   3. Ownership on every tick and beat: the heartbeat row names this engine's instance. If another engine has
 *      written it (a lock that could not exclude: a network file system, a lock file deleted while held), this engine
 *      stops acting at once and reports it, rather than acting beside the other.
 * Guards 1 and 2 hold only on one computer, as SQLite itself does: the database must not be shared over a network.
 */
import { inServerScope } from './home-currency.ts'
import { declareDeploymentFor } from './deployment.ts'
import { setEgressMode } from './egress.ts'
import { recordEgressRefusals } from './egress-audit.ts'
import { randomBytes } from 'node:crypto'
import { chmodSync } from 'node:fs'
import { hostname } from 'node:os'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { bankTick } from './bank.ts'
import { reconcileAllPurchases } from './commerce.ts'
import { abroadTick } from './abroad.ts'
import { audit, type Clock, type Config, type Db, emit, ist, j, openDb, parse, systemClock } from './core.ts'
import { applyDueChanges, relyingParty } from './passkeys.ts'
import { expectRelyingParty, recordEngineRelyingParty } from './approval-proof.ts'
import { unprovenAuthority } from './authority-rests.ts'
import { applyDueDeletions } from './records.ts'
import { endDueExamples } from './example-account.ts'
import { recoveryTick } from './recovery.ts'
import { configureDelivery, dispatchQueued } from './delivery.ts'
import { postmarkAdapter } from './postmark.ts'
import { log } from './log.ts'
import { notice, stepAllActions } from './execute.ts'
import { disputeTick } from './owner.ts'
import { retryRevocations } from './revocation.ts'
import { escrowTick } from './escrow.ts'
import { assertLivePreflight } from './live-preflight.ts'
import { NoPartnerBacking } from './ledger.ts'
import type { MoneyMode } from './mode.ts'
import { buildProviders, checkClock, Market, type Provider, refreshCoindcxRules } from './market.ts'
import { assertPresentationDb, bookFetcher, SyntheticProvider } from './synthetic.ts'
import { flushHeld, incidentOpen, openIncident, probeStorage, resolveIncident, storageErrorKind } from './incidents.ts'
import { railPolicySchedule } from './rail.ts'
import { chainBooksSchedule } from './chain-books.ts'
import { vaultWatch } from './vault-watch.ts'
import { reconcileUser } from './recon.ts'
import { registerTick } from './register-tick.ts'
import { RegisterChecker } from './register-checker.ts'
import { liveHouseholds, NOT_HOUSE, notEndedExample } from './owners.ts'
import { CUTOVER_INCIDENT_TITLE, cutoverRecorded } from './cutover.ts'
import { instruments, seedRegistry } from './registry.ts'
import { notifyTick } from './notify.ts'
import { runTick, schedulerTick, triggerTick } from './runner.ts'
import type { Ctx } from './types.ts'
import { buildVenues } from './venues.ts'
import { SecuritiesProvider } from './securities.ts'
import { usPriceAdapter } from './us-prices.ts'
import { securitiesTick } from './securities-books.ts'
import { EXPIRE_CHUNK, expireSeries, KEEP_MS, pruneQuoteHistory, quoteSeries, thinQuoteHistory, THIN_WINDOW_MS, type ThinResult } from './quote-thinning.ts'
import { DiskWatch, lowDiskFraction, type SpaceReader } from './disk-space.ts'
import { HouseholdSweeps, PACING, type Pacing, type SweepPass } from './engine-sweeps.ts'

export const HEARTBEAT_MS = 3000
/** A heartbeat older than this at start-up means the engine was down. */
export const DOWN_AFTER_MS = 20_000
/**
 * R17 (ADR-4 A5): the heartbeat is written by a timer of its own, between the engine's units of work, so it never waits for
 * a pass to end. It is written only while the engine makes progress: a tick in which nothing has finished for this long (a
 * step that hangs) stops it, and the engine is reported stalled as it was before, when the heartbeat came only at a tick's end.
 */
export const STALL_MS = HEARTBEAT_MS
/** R17: rows deleted per statement when the hourly pruning clears old events, rate counters and price ticks. */
const PRUNE_CHUNK = 2000

/** The file whose exclusive lock the running engine of `dbPath` holds. It stays empty: it holds no data. */
export const engineLockPath = (dbPath: string): string => `${dbPath}.engine-lock`

/** Another engine holds this database's lock: this one must not start. */
export class EngineLocked extends Error {
  readonly lockPath: string
  constructor(lockPath: string, holder: { pid: number; beatAgoMs: number; host: string | null } | null) {
    super(`Another engine holds this database's engine lock (${lockPath})${holder ? `; its heartbeat names pid ${holder.pid}${holder.host ? ` on ${holder.host}` : ''}, ${Math.round(holder.beatAgoMs / 1000)} s ago` : ''}. Two engines would both claim runs: start only one. The lock is released by the operating system when its holder exits, so if no engine is running it is free.`)
    this.name = 'EngineLocked'
    this.lockPath = lockPath
  }
}

/**
 * Take the engine lock of `dbPath`, or throw EngineLocked. The lock is an exclusive transaction that is never committed,
 * on an empty file: SQLite takes the operating system's lock at BEGIN EXCLUSIVE and writes nothing, so the file stays
 * empty (no journal, no database page) and is never mistaken for a copy of the database. Closing the returned connection,
 * or the process ending, releases it.
 */
function holdEngineLock(dbPath: string, db: Db, now: number): DatabaseSync | null {
  if (dbPath === ':memory:') return null
  const path = engineLockPath(dbPath)
  const lock = new DatabaseSync(path)
  try {
    lock.exec('PRAGMA busy_timeout = 0')
    lock.exec('BEGIN EXCLUSIVE')
  } catch (e) {
    try { lock.close() } catch { /* nothing held */ }
    const code = (e as { errcode?: number }).errcode
    if (code === 5 || code === 6 || /locked|busy/i.test(e instanceof Error ? e.message : '')) {
      const hb = db.get<{ pid: number; beat_at: number; detail_json: string }>(`SELECT pid, beat_at, detail_json FROM heartbeats WHERE service = 'engine'`)
      throw new EngineLocked(path, hb ? { pid: hb.pid, beatAgoMs: now - hb.beat_at, host: (parse<{ host?: string }>(hb.detail_json, {}).host) ?? null } : null)
    }
    throw e
  }
  try { chmodSync(path, 0o600) } catch { /* not ours to change */ }
  return lock
}

/**
 * R17 (ADR-1, R3-3): a step that would post a kind no partner backs (the ledger of a sandbox or live store refuses it, `NoPartnerBacking`) is skipped, and one kept
 * audit line per step, kind and day says so. It is not an error: no tick-error event, no incident. Anything else the step throws is rethrown as before.
 */
function noteSkipped(db: Db, now: number, label: string, e: NoPartnerBacking): void {
  const subject = `${label}:${e.kind}`
  if (!db.get('SELECT 1 FROM audit WHERE action = ? AND subject = ? AND ts > ?', 'engine.paper-source-skipped', subject, now - 86_400_000)) db.keep(() => audit(db, now, null, 'engine', 'engine.paper-source-skipped', subject, { reason: e.message }))
}
export async function skippingOutside<T>(db: Db, now: number, label: string, step: () => T | Promise<T>): Promise<T | undefined> {
  try { return await step() } catch (e) { if (!(e instanceof NoPartnerBacking)) throw e; noteSkipped(db, now, label, e); return undefined }
}
/** The same for a step that is synchronous, so the engine's first tick still runs it in the same turn (an engine started across a deadline applies it on start). */
export function skippingOutsideSync<T>(db: Db, now: number, label: string, step: () => T): T | undefined {
  try { return step() } catch (e) { if (!(e instanceof NoPartnerBacking)) throw e; noteSkipped(db, now, label, e); return undefined }
}

export interface EngineOptions {
  clock?: Clock
  live?: boolean
  /** O-26: no pass runs while the register's cut-over mark is missing from a store with older books (server/cutover.ts). Default: the same as `live`; a test of the rule names it. */
  requireCutover?: boolean
  /** Called once if this engine finds that another engine has taken its heartbeat; it has already stopped acting. */
  onFenced?: (why: string) => void
  /** How free space is read (server/disk-space.ts); a test names its own. */
  space?: SpaceReader
  /**
   * R17 (ENGINE lane): 'due' (the default) visits a household in the bank's and reconciliation's sweeps only when it is due
   * (server/engine-sweeps.ts); 'every' is the engine before R17, every household on every pass in one go, kept so that the
   * differential test (server/engine-sweeps.differential.test.ts) can show both leave the same books.
   */
  sweeps?: 'due' | 'every'
  /** How the sweeps share the machine (server/engine-sweeps.ts PACING); a test that wants a whole pass in one tick gives sliceMs Infinity. */
  pacing?: Partial<Pacing>
}

/** Every workspace's items resting on approvals that no longer verify: kind, id and title only (no reasons, no figures). */
export function unprovenAtStart(db: Db): { workspace: string; kind: string; id: string; title: string }[] {
  return db.all<{ id: string }>(`SELECT DISTINCT user_id id FROM programs WHERE state IN ('active', 'paused') UNION SELECT DISTINCT user_id FROM commerce_mandates WHERE state = 'active' UNION SELECT DISTINCT user_id FROM actions WHERE origin = 'owner' AND state IN ('planned', 'awaiting_approval', 'held', 'submitting', 'working') UNION SELECT DISTINCT user_id FROM pv_orders WHERE venue = 'paper-cnhk' AND state IN ('new', 'accepted')`)
    .flatMap((w) => unprovenAuthority(db, w.id).map((x) => ({ workspace: w.id, kind: x.kind, id: x.id, title: x.title })))
}

export class Engine {
  readonly ctx: Ctx
  readonly db: Db
  private readonly clock: Clock
  private providers: Provider[] = []
  private timer: NodeJS.Timeout | null = null
  private mailTimer: NodeJS.Timeout | null = null
  private busy = false
  private stopped = false
  /** A graceful stop was asked for: no new tick starts, and a tick under way stops at its next step boundary. */
  private stopping = false
  /** The database is closed: stop() has run (a second call does nothing). */
  private closed = false
  private last = { heartbeat: 0, funds: 0, bank: 0, recon: 0, clock: 0, prune: 0, rules: 0, vault: 0, notify: 0, chainBooks: 0, commerce: 0 }
  /** The vault policy slots this engine has asked for (railPolicySchedule prunes past slots), and whether a pass is running. */
  private readonly vaultAsked = new Set<string>()
  private vaultBusy = false
  /** The slot whose missed tick was last recorded (one record per slot). */
  private vaultMissSlot = -1
  private readonly cfg: Pick<Config, 'dbPath' | 'moneyMode'> & { presentation?: boolean }
  private ticks = 0
  private lastTickMs = 0
  /** Wall-clock time of the previous tick. A long gap means this process was suspended (the machine slept) or stalled. */
  private lastTickAt = 0
  private readonly live: boolean
  private readonly needCutover: boolean
  private cutoverSeen = false
  readonly startedAt: number
  /** This engine's own identity in the heartbeat row: random, so two engines with the same pid are told apart. */
  readonly instance = randomBytes(12).toString('base64url')
  /** 'none' until start(); 'held' while this engine is the one engine; 'lost' once another engine took the heartbeat. */
  private lease: 'none' | 'held' | 'lost' = 'none'
  private lock: DatabaseSync | null = null
  private readonly onFenced: ((why: string) => void) | undefined
  /** Set while the database cannot be written (a full disk, an I/O error): the engine acts on nothing until a write succeeds again. */
  private storageFault: { since: number; kind: 'full' | 'io'; lastProbe: number; skipped: number } | null = null
  private vaultMisses = 0
  private tickFailing = false
  /** R17: the low-disk warning on the data folder's file system, read at most once a minute (server/disk-space.ts). */
  private readonly disk: DiskWatch
  /** R17 (ENGINE lane): the bank's and reconciliation's household sweeps, and the pass of each that is under way (it may span ticks). */
  readonly sweeps: HouseholdSweeps
  private readonly sweepMode: 'due' | 'every'
  private bankPass: SweepPass | null = null
  private reconPass: SweepPass | null = null
  /** R17 (ADR-4 A5): the heartbeat's own timer, and when the engine last finished a unit of work (performance.now()). */
  private beatTimer: NodeJS.Timeout | null = null
  private lastProgressAt = 0
  /**
   * R17 round I (I-ENGINE): the thread the register's hourly checks run on (server/register-checker.ts), so that they never hold
   * this engine's loop (33 s at 10,000 households, block 2's soak). Started with the engine on a SQLite file; null otherwise, and
   * then the checks run inside the pass as before.
   */
  checker: RegisterChecker | null = null

  constructor(cfg: Pick<Config, 'dbPath' | 'moneyMode'> & { presentation?: boolean }, opts: EngineOptions = {}) {
    // R17 M5 and R4-4: the mode is never optional, and a live engine that is not complete never starts
    if (!cfg.moneyMode) throw new Error('Configuration: the engine was given no money mode. The configuration must carry moneyMode (loadConfig sets it).')
    assertLivePreflight(cfg.moneyMode)
    this.cfg = cfg
    // Messages the engine sends (a recovery's "ready" link) go through the configured adapter, with links to its origin.
    if ('delivery' in cfg && 'linkOrigin' in cfg) configureDelivery(cfg as Pick<Config, 'delivery' | 'linkOrigin'>)
    this.clock = opts.clock ?? systemClock
    this.live = opts.live ?? true
    this.needCutover = opts.requireCutover ?? this.live
    this.onFenced = opts.onFenced
    this.db = openDb(cfg.dbPath)
    this.disk = new DiskWatch({ db: this.db, path: dirname(resolve(cfg.dbPath)), ...(opts.space ? { read: opts.space } : {}), fraction: (() => { try { return lowDiskFraction() } catch { return undefined } })(), log: (l) => log('engine', 'warn', l) })
    // the relying party whose passkey signatures approve, as the API's (R15, review F-1): from the same configuration
    if ('apiPort' in cfg) expectRelyingParty(this.db, relyingParty(cfg as Config))
    // Presentation mode: a database of its own, no limits calibrated on provider history, synthetic prices only.
    if (cfg.presentation) assertPresentationDb(this.db)
    seedRegistry(this.db, { presentation: !!cfg.presentation })
    declareDeploymentFor(this.db, 'engine', cfg.moneyMode)
    setEgressMode(cfg.moneyMode); recordEgressRefusals(this.db, () => this.clock.now()) // R17 stage 2: the egress door knows this process's mode and keeps what it refuses
    const market = new Market(this.db, this.clock)
    this.ctx = { db: this.db, clock: this.clock, market, venues: buildVenues(this.db, market, this.clock, bookFetcher(cfg.presentation === true)) }
    this.startedAt = this.clock.now()
    this.sweepMode = opts.sweeps ?? 'due'
    this.sweeps = new HouseholdSweeps(this.ctx, cfg.moneyMode, {
      // between two units: a graceful stop asked for, or another engine holding the database, ends the pass there
      stop: (holder) => this.stopping || this.stopped || (holder && !this.stillOwner()),
      recordRecon: (userId, r, now) => this.recordRecon(userId, r, now),
      progress: () => { this.lastProgressAt = performance.now() },
    }, { ...PACING, ...opts.pacing })
  }

  /** Refuse to start beside another live engine on the same database; record any downtime since the last one stopped. */
  start(): void {
    const now = this.clock.now()
    // Guard 1: the operating system's lock. Throws EngineLocked while another engine (any pid, any clock) holds it.
    this.lock = holdEngineLock(this.cfg.dbPath, this.db, now)
    // the relying party this engine checks approvals against, for the API's readiness to compare with its own (R15, F-1)
    recordEngineRelyingParty(this.db)
    // R-4 (R15 re-review): instructions, mandates and waiting actions resting on approvals the proof now refuses (a password
    // approval from before 20 Nov, an origin since changed, a passkey since suspended or removed), listed once at start, ids
    // and titles only; Home's "needs you" tells each owner before any of them runs (server/views.ts needsYou)
    const unproven = unprovenAtStart(this.db)
    if (unproven.length) log('engine', 'warn', 'resting on approvals that no longer verify; each stops at its next use', { items: unproven })
    try {
      // Guard 2: a fresh heartbeat of another live process here. One that stopped cleanly said so and does not count.
      const hb = this.db.get<{ pid: number; beat_at: number; started_at: number; detail_json: string }>(`SELECT pid, beat_at, started_at, detail_json FROM heartbeats WHERE service = 'engine'`)
      const said = parse<{ stopped?: boolean }>(hb?.detail_json, {})
      if (hb && !said.stopped && now - hb.beat_at < DOWN_AFTER_MS / 2 && hb.pid !== process.pid && pidAlive(hb.pid)) {
        throw new Error(`Another engine (pid ${hb.pid}) is already running on this database. Two engines would both claim runs; start only one.`)
      }
      if (hb && now - hb.beat_at > DOWN_AFTER_MS) this.recordDowntime(hb.beat_at, now, 'stopped')
    } catch (e) {
      this.releaseLock()
      throw e
    }
    this.lease = 'held'
    this.lastTickAt = now
    this.beat(true)
    emit(this.db, now, null, 'engine', { state: 'started', pid: process.pid })
    // R17 round I: the register's hourly checks on a thread of their own (SQLite files; on PostgreSQL or in memory they stay in the pass)
    if (this.cfg.dbPath !== ':memory:' && process.env.QED_DB_ENGINE !== 'postgres') {
      try { this.checker = new RegisterChecker(this.db, this.cfg.dbPath) } catch (e) { log('engine', 'warn', 'the register checks run in the engine\'s pass: their thread did not start', { error: e instanceof Error ? e.message : String(e) }) }
    }
    if (this.live) {
      // the paper securities desks' prices are synthetic in both modes (securities.ts): no live data exists for them
      // US prices are observed only when the owner added a Finnhub key and this is not presentation mode; otherwise they are synthetic (us-prices.ts)
      const us = usPriceAdapter(this.ctx.market, process.env, !!this.cfg.presentation)
      this.providers = [...(this.cfg.presentation ? [new SyntheticProvider(this.ctx.market)] : [...buildProviders(this.ctx.market), ...(this.ctx.market.denied.size ? [new SyntheticProvider(this.ctx.market, { only: this.ctx.market.denied })] : [])]), new SecuritiesProvider(this.ctx.market, { observedUs: us.observedUs }), ...(us.id === 'synthetic' ? [] : [us])]
      for (const p of this.providers) p.start()
    }
    this.timer = setInterval(() => void this.tick(), 1000)
    // R17 (ADR-4 A5): the heartbeat between units of work, so a long pass never holds it back (beatBetween says when it stops)
    this.lastProgressAt = performance.now()
    this.beatTimer = setInterval(() => this.beatBetween(), 1000)
    // Email through Postmark (QED_DELIVERY=postmark): its own loop, apart from the tick, because a send may wait 10 seconds
    // for an answer and the tick must not. Several engines or APIs cannot send one message twice: dispatchQueued claims it.
    const pm = (this.cfg as Partial<Pick<Config, 'delivery' | 'postmark'>>)
    if (pm.delivery === 'postmark' && pm.postmark) {
      const adapter = postmarkAdapter(pm.postmark)
      let mailing = false
      this.mailTimer = setInterval(() => {
        if (mailing || this.stopped || this.stopping) return
        mailing = true
        inServerScope('run', 'email dispatch', () => dispatchQueued(this.db, adapter, this.clock.now())).then((r) => {
          // counts only: never an address, a body or a link
          if (r.sent || r.failed || r.retrying) log('engine', r.failed ? 'warn' : 'info', 'email dispatch', { sent: r.sent, failed: r.failed, retrying: r.retrying })
        }).catch((e: unknown) => log('engine', 'error', 'email dispatch stopped by an error', { error: e instanceof Error ? e.name : 'error' })).finally(() => { mailing = false })
      }, 1000)
    }
    void this.tick()
  }

  /**
   * Record a period in which the engine did not run, and tell every owner. `how` says what is known about the cause:
   * the process had been stopped and was started again, or it stayed alive but did not tick (the machine slept, or
   * the process was stalled). Either way nothing was watched and nothing was executed in that period.
   */
  private recordDowntime(from: number, to: number, how: 'stopped' | 'suspended' | 'storage'): void {
    const due = this.db.get<{ n: number }>(`SELECT COUNT(*) n FROM programs WHERE state = 'active' AND next_due_at IS NOT NULL AND next_due_at BETWEEN ? AND ?`, from, to)?.n ?? 0
    this.db.run('INSERT INTO downtime (service, from_ts, to_ts, missed_runs, note) VALUES (?, ?, ?, ?, ?)', 'engine', from, to, due,
      how === 'stopped' ? 'The engine process was not running. Detected at start-up from the last heartbeat.' : how === 'storage' ? 'The engine could not write to its database (the disk was full or reported an error), so it acted on nothing until a write succeeded again.' : 'The engine process was alive but did not run: the machine was asleep or the process was stalled. Detected from the gap between two ticks.')
    // the incident of this gap: opened when it began, closed now, with what it cost (an open one, seen by the API, is closed here)
    const why = how === 'stopped' ? 'The engine was not running' : how === 'storage' ? 'The engine could not save to its database' : 'The engine did not run: the machine was asleep or the process stalled'
    if (how !== 'storage') {
      openIncident(this.db, from, { key: 'engine-down', source: 'engine', title: 'QED’s engine was not running', detail: `${why}. Found from the last heartbeat.`, affected: { missedRuns: due } })
      resolveIncident(this.db, to, 'engine-down', `The engine is running again. ${due} scheduled run${due === 1 ? '' : 's'} inside the gap ${due === 1 ? 'was' : 'were'} marked missed and will not be run late.`, { missedRuns: due })
    }
    emit(this.db, to, null, 'engine', { state: 'gap', from, to, how })
    // R17 (ENGINE lane): every owner is told by tellOwners at the start of the next tick, a burst of owners at a time with pauses
    // (one notice per owner, back to back, held the API's writes for about a second at 10,000 households). The engine before
    // R17 ('every', kept for the differential test) tells them here, in one go, as it did.
    if (this.sweepMode === 'every') { for (const u of liveHouseholds(this.db)) this.tellOne(u.id, from, to, how) }
    else this.gapsToTell.push({ from, to, how, after: '' })
  }
  private gapsToTell: { from: number; to: number; how: 'stopped' | 'suspended' | 'storage'; /** the last owner told, in id order ('' before the first) */ after: string }[] = []

  /** One owner told of a gap: the notice recordDowntime has always written, unchanged. */
  private tellOne(userId: string, from: number, to: number, how: 'stopped' | 'suspended' | 'storage'): void {
    const span = (ms: number): string => { const m = Math.max(1, Math.round(ms / 60_000)); return m >= 2880 ? `${Math.round(m / 1440)} days` : m >= 120 ? `${Math.round(m / 60)} hours` : `${m} minute${m === 1 ? '' : 's'}` }
    const when = (ms: number): string => { const t = ist(ms); return `${t.date} ${t.hm}` }
    // One open notice per owner, rewritten as gaps accumulate, so a night of sleeping does not become a wall of warnings.
    const open = this.db.get<{ id: string; ts: number }>(`SELECT id, ts FROM notices WHERE user_id = ? AND kind = 'engine-was-down' AND resolved_at IS NULL ORDER BY ts DESC LIMIT 1`, userId)
    const since = open ? Math.min(open.ts, from) : from
    const gaps = this.db.all<{ from_ts: number; to_ts: number }>('SELECT from_ts, to_ts FROM downtime WHERE service = ? AND to_ts >= ? ORDER BY from_ts', 'engine', since)
    const total = gaps.reduce((t, g) => t + (g.to_ts - g.from_ts), 0)
    const title = gaps.length > 1 ? `QED was not running for ${span(total)} in ${gaps.length} periods` : `QED was not running for ${span(to - from)}`
    const list = gaps.slice(-4).map((g) => `${when(g.from_ts)} to ${when(g.to_ts)} IST`).join('; ')
    const body = `${gaps.length > 4 ? 'Most recently: ' : ''}${list}. ${how === 'suspended' ? 'This computer was asleep or the engine was stalled.' : how === 'storage' ? 'It could not save to its disk.' : 'The engine had been stopped.'} In those periods nothing was watched and nothing was executed. Scheduled runs that fell inside them are listed as missed and will not be run late. Price-triggered instructions were not evaluated. Fund orders already placed are still allotted by their NAV date.`
    if (open) this.db.run('UPDATE notices SET title = ?, body = ?, read_at = NULL WHERE id = ?', title, body, open.id)
    else notice(this.db, userId, { level: 'warning', kind: 'engine-was-down', title, body, dedupe: `down:${from}` }, since)
  }

  /**
   * Tells every owner of each gap recorded: the same notice as before, in id order, a burst of owners to a transaction with a
   * pause after each (at 10,000 owners about half a second of work). It is not cut short by a stop: it ends within that time.
   */
  private async tellOwners(): Promise<void> {
    const p = this.sweeps.pacing
    while (this.gapsToTell.length) {
      const gap = this.gapsToTell[0]!
      const { from, to, how } = gap
      // R17 round 1 review (item 3): the gap leaves the queue only once every owner is told. `after` is the last owner whose
      // transaction COMMITTED; a failure leaves it where it was, is logged, and opens an incident that the next tick's success
      // resolves. (Before, the gap was dropped on any failure and the owners after it were never told.)
      try {
        for (;;) {
          const page = this.db.all<{ id: string }>(`SELECT id FROM users WHERE id > ? AND ${NOT_HOUSE} AND ${notEndedExample()} ORDER BY id LIMIT 1000`, gap.after)
          if (!page.length) break
          for (let i = 0; i < page.length;) {
            const t0 = performance.now()
            let last = gap.after
            this.db.tx(() => { while (i < page.length) { this.tellOne(page[i]!.id, from, to, how); last = page[i]!.id; i++; if (performance.now() - t0 >= p.burstMs) break } })
            gap.after = last // committed
            const took = performance.now() - t0
            if (took >= p.burstMs) await new Promise((r) => setTimeout(r, Math.min(50, Math.max(p.gapMs, took))))
            this.lastProgressAt = performance.now()
          }
        }
      } catch (e) {
        if (storageErrorKind(e)) throw e // the disk watch's to handle, as before; the gap stays queued
        const why = e instanceof Error ? e.message : String(e)
        log('engine', 'error', 'owners could not be told of a downtime gap; it stays queued', { from, to, told: gap.after !== '', error: why })
        try { openIncident(this.db, this.clock.now(), { key: 'engine-gap-notices', source: 'engine', title: 'Some owners could not be told that QED was not running', detail: `The gap ${new Date(from).toISOString()} to ${new Date(to).toISOString()} stays queued and is retried at the next pass. ${why}`.slice(0, 300) }) } catch { /* the log line stands */ }
        return
      }
      this.gapsToTell.shift()
      if (incidentOpen(this.db, 'engine-gap-notices')) resolveIncident(this.db, this.clock.now(), 'engine-gap-notices', 'Every owner has now been told.')
    }
  }

  /**
   * Write the heartbeat. A started engine writes it only while the row still names it (guard 3): if another engine has
   * taken the row, nothing is written and this engine stops acting. `last` marks the final beat of a clean stop, so a
   * successor may start at once and the health check reports the engine down at once.
   */
  private beat(first = false, last = false): boolean {
    const now = this.clock.now()
    const detail = j({ ticks: this.ticks, lastTickMs: Math.round(this.lastTickMs), live: this.live, instance: this.instance, host: hostname(), ...(last ? { stopped: true } : {}) })
    this.last.heartbeat = now
    if (first) this.db.run(`INSERT INTO heartbeats (service, pid, started_at, beat_at, detail_json) VALUES ('engine', ?, ?, ?, ?) ON CONFLICT(service) DO UPDATE SET pid = excluded.pid, started_at = excluded.started_at, beat_at = excluded.beat_at, detail_json = excluded.detail_json`, process.pid, now, now, detail)
    else if (this.lease === 'held') {
      const r = this.db.run(`UPDATE heartbeats SET beat_at = ?, detail_json = ? WHERE service = 'engine' AND pid = ? AND json_extract(detail_json, '$.instance') = ?`, now, detail, process.pid, this.instance)
      if (r.changes === 0) { this.fence('The heartbeat row names another engine.'); return false }
    } else return false // never started, refused, or fenced: the row is not this engine's to write
    return true
  }

  /**
   * R17 (ADR-4 A5): the heartbeat from its own timer, between units of work. Written every HEARTBEAT_MS while the engine is
   * the one engine, can write, and makes progress: in a tick in which nothing has finished for STALL_MS (a step that hangs)
   * it is not written, so the engine is then reported stalled, as when the heartbeat came only at a tick's end.
   */
  private beatBetween(): void {
    if (this.stopped || this.lease !== 'held' || this.storageFault) return
    if (this.clock.now() - this.last.heartbeat < HEARTBEAT_MS) return
    if (this.busy && performance.now() - this.lastProgressAt > STALL_MS) return
    try { this.beat() } catch (e) { if (!this.noteStorage(e, this.clock.now())) log('engine', 'error', 'heartbeat not written', { error: e instanceof Error ? e.name : 'error' }) }
  }

  /** Guard 3: whether the heartbeat row still names this engine. Always true for an engine that was never started. */
  private stillOwner(): boolean {
    if (this.lease !== 'held') return this.lease === 'none'
    const hb = this.db.get<{ pid: number; detail_json: string }>(`SELECT pid, detail_json FROM heartbeats WHERE service = 'engine'`)
    return !!hb && hb.pid === process.pid && parse<{ instance?: string }>(hb.detail_json, {}).instance === this.instance
  }

  /**
   * Stop acting because another engine has taken over this database: no further tick, no heartbeat written (the row is
   * the other engine's now), the lock let go. The caller is told so that the process can exit and be restarted by its
   * supervisor, which will then find the other engine and refuse to start beside it.
   */
  private fence(why: string): void {
    if (this.lease === 'lost') return
    this.lease = 'lost'
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    if (this.mailTimer) clearInterval(this.mailTimer)
    if (this.beatTimer) clearInterval(this.beatTimer)
    for (const p of this.providers) p.stop()
    this.checker?.close(); this.checker = null
    try { emit(this.db, this.clock.now(), null, 'engine', { state: 'fenced', pid: process.pid, instance: this.instance, why }) } catch { /* recorded in the caller's log instead */ }
    this.releaseLock()
    this.onFenced?.(why)
  }

  private releaseLock(): void {
    if (!this.lock) return
    try { this.lock.close() } catch { /* the operating system releases it when the process ends */ }
    this.lock = null
  }

  /**
   * O-26 (the lead, 11 Dec): true when the register's cut-over mark is recorded, or the store holds no books from before the register
   * (nothing to place: the first register write records the empty mark, server/cutover.ts requireCutover). Otherwise false, with the
   * incident 'engine-cutover' open; it is resolved at the first tick that finds the mark. A recorded mark is never read again.
   */
  private cutoverReady(now: number): boolean {
    if (this.cutoverSeen) return true
    const older = !cutoverRecorded(this.db) && this.db.get('SELECT 1 x FROM entries e WHERE NOT EXISTS (SELECT 1 FROM movement_events v WHERE v.entry_id = e.id) LIMIT 1')
    if (older) {
      if (!incidentOpen(this.db, 'engine-cutover')) {
        log('engine', 'error', 'no pass: the register cut-over is not recorded', {})
        openIncident(this.db, now, { key: 'engine-cutover', source: 'engine', title: CUTOVER_INCIDENT_TITLE, detail: 'The store holds books from before the register and the cut-over is not recorded. Run `node server/main.ts migrate` (it records the cut-over and the opening baseline once); the engine runs no pass until then.' })
      }
      return false
    }
    this.cutoverSeen = true
    if (incidentOpen(this.db, 'engine-cutover')) resolveIncident(this.db, now, 'engine-cutover', 'The update is complete: QED saves changes to money again and carries out its work.') // R17 G-START: Protect shows a person this
    return true
  }

  /** One pass over everything that may have become due. Never overlaps with itself. */
  async tick(): Promise<void> { return inServerScope('tick', 'engine tick', () => this.tickInScope()) }
  private async tickInScope(): Promise<void> {
    if (this.busy || this.stopped || this.stopping) return
    // Guard 3, before anything is read or done: an engine that is no longer the one engine does nothing.
    if (!this.stillOwner()) { this.fence('Another engine has written the heartbeat row since this engine last did.'); return }
    // The database cannot be written: act on nothing, and try a write now and then (every 5 s) until one succeeds.
    if (this.storageFault && !this.tryRecoverStorage(this.clock.now())) return
    this.busy = true
    const t0 = performance.now()
    this.lastProgressAt = t0
    const now = this.clock.now()
    const { ctx } = this
    // A process that is suspended (the machine sleeps) does not restart, so the gap has to be noticed here, not only at start-up.
    if (this.lastTickAt > 0 && now - this.lastTickAt > DOWN_AFTER_MS) {
      try { this.recordDowntime(this.lastTickAt, now, 'suspended') } catch { /* the gap is still visible in the missed runs */ }
    }
    this.lastTickAt = now
    try {
      // O-26: no pass until the register's cut-over is recorded (by `main.ts migrate`); an incident says so meanwhile
      if (this.needCutover && !this.cutoverReady(now)) return
      // R17 (ENGINE lane): the owners of a gap recorded at start or just now are told first, as recordDowntime told them before;
      // a failure other than a full disk is logged and an incident opened by tellOwners, and the gap stays queued until every owner is told
      if (this.gapsToTell.length) { try { await this.tellOwners() } catch (e) { if (storageErrorKind(e)) throw e } }
      this.disk.check(now) // R17: one reading and at most one log line a minute; an incident while the disk is low
      ctx.market.flush()
      // Changes that reduce protection take effect when their delay ends, whether or not anyone is looking.
      applyDueChanges(ctx.db, now)
      // Account deletions whose delay has ended (server/records.ts); one that finds money in flight is cancelled, not applied.
      applyDueDeletions(ctx.db, now)
      // R17 H-DEMO: examples whose two hours are up are ended as a deleted account is (server/example-account.ts)
      endDueExamples(ctx.db, now)
      // A recovery started by email whose wait has ended: its "ready to finish" link goes out once (server/recovery.ts).
      recoveryTick(ctx.db, now)
      const skipSync = <T>(label: string, step: () => T): T | undefined => skippingOutsideSync(this.db, now, label, step)
      const skip = <T>(label: string, step: () => T | Promise<T>): Promise<T | undefined> => skippingOutside(this.db, now, label, step)
      skipSync('scheduler', () => schedulerTick(ctx))
      skipSync('triggers', () => triggerTick(ctx))
      skipSync('runs', () => runTick(ctx))
      // The paper escrow's stated defaults whose deadline has come (a review that ended, a refund unanswered, a dispute
      // unanswered or undecided), each applied once, whether or not the owner has paused QED (server/escrow.ts).
      escrowTick(ctx, this.cfg.moneyMode)
      // Guard 3 again after every wait: another engine may have taken over while this one was waiting, and a pass that
      // started as the one engine must not finish as a second one. A graceful stop also ends the pass here, at a step
      // boundary: every step is written before the next begins (execute.ts), so what is left is resumed by the next start.
      const mine = (): boolean => { this.lastProgressAt = performance.now(); if (this.stopping) return false; if (this.stillOwner()) return true; this.fence('Another engine wrote the heartbeat row during this pass.'); return false }
      await skip('actions', () => stepAllActions(ctx, () => !this.stopping))
      if (!mine()) return
      await skip('crypto-venue', () => ctx.venues.crypto.tick())
      if (!mine()) return
      await skip('rail', () => ctx.venues.rail.tick())
      if (!mine()) return
      await skip('securities', () => securitiesTick(ctx))
      if (!mine()) return
      if (now - this.last.funds >= 10_000) { await skip('funds', () => ctx.venues.funds.tick()); this.last.funds = now; if (!mine()) return }
      await skip('actions', () => stepAllActions(ctx, () => !this.stopping))
      if (!mine()) return
      // Purchases an agent made that were left 'paying' (the paper rail settled after the request had ended): delivered or ended (server/commerce.ts).
      if (now - this.last.commerce >= 10_000) { this.last.commerce = now; await reconcileAllPurchases(ctx); if (!mine()) return }
      skipSync('runs', () => runTick(ctx))
      // abroadTick: payments abroad whose value date has begun are credited on paper (server/abroad.ts, R13)
      if (this.sweepMode === 'every') {
        // The engine before R17, kept for the differential test only: every household on every pass, in one go.
        if (now - this.last.bank >= 30_000) { bankTick(ctx, this.cfg.moneyMode); disputeTick(ctx, this.cfg.moneyMode); retryRevocations(ctx); await skip('abroad', () => abroadTick(ctx)); this.last.bank = now }
        if (now - this.last.recon >= 30_000) { for (const u of liveHouseholds(this.db)) { const r = await skip('reconciliation', () => reconcileUser(ctx, u.id)); if (r) this.recordRecon(u.id, r, now) } this.last.recon = now }
      } else {
        // R17 (ENGINE lane): the same two steps on the same half-minute cadence, through the household sweeps
        // (server/engine-sweeps.ts): only the households that are due, one at a time with pauses, and at most a slice of this
        // tick. A pass that does not finish here goes on at the next tick, after the steps above have run again. What came
        // after the bank's tick (disputes, revocations, payments abroad) runs when its pass is complete, and reconciliation
        // starts after it, so both keep their order.
        this.sweeps.tick(true) // one slice of this tick for every sweep below
        if (!this.bankPass && now - this.last.bank >= 30_000) this.bankPass = { startedAt: now, after: '', visited: 0, failed: 0, firstError: undefined }
        if (this.bankPass) {
          if (await this.sweeps.bank(this.bankPass, now)) {
            const pass = this.bankPass
            this.bankPass = null
            if (pass.visited) log('engine', 'info', 'bank pass', { visited: pass.visited, failed: pass.failed, ms: this.clock.now() - pass.startedAt })
            disputeTick(ctx, this.cfg.moneyMode); retryRevocations(ctx); await skip('abroad', () => abroadTick(ctx)); this.last.bank = pass.startedAt
          }
          if (!mine()) return
        }
        if (!this.bankPass && !this.reconPass && now - this.last.recon >= 30_000) this.reconPass = { startedAt: now, after: '', visited: 0, failed: 0, firstError: undefined }
        if (!this.bankPass && this.reconPass) {
          if (await this.sweeps.recon(this.reconPass, now)) {
            const pass = this.reconPass
            this.reconPass = null
            this.last.recon = pass.startedAt
            if (pass.visited) log('engine', 'info', 'reconciliation pass', { visited: pass.visited, failed: pass.failed, ms: this.clock.now() - pass.startedAt })
            // a household whose reconciliation threw was left due and the others went on; the error is reported as a failed pass was before
            if (pass.failed) throw pass.firstError instanceof Error ? pass.firstError : new Error(String(pass.firstError))
          }
          if (!mine()) return
        }
      }
      registerTick(this.db, now) // R17 LEDGER (ADR-2 decisions 2 and 9): the house books projected, the register's checks hourly, the day's statements reconciled once; never throws
      // The blockchain wallets' books, on the same cadence: final movements booked and the books compared with the wallet
      // service's balances (server/chain-books.ts). Not awaited: the comparison it stores is read by the next reconciliation.
      if (this.live && now - this.last.chainBooks >= 30_000) {
        this.last.chainBooks = now
        chainBooksSchedule(this.cfg, this.db, now).catch((e: unknown) => this.stepFailed('chain-books', e, now)) // tried again in the next half minute; never silently
        // R13: a wallet operation a reorganisation undid, and a raise of the earned caps now in force (vault-watch.ts)
        vaultWatch(this.cfg, this.db, now).catch((e: unknown) => this.stepFailed('vault-watch', e, now))
      }
      // Notifications: plan new notices, escalate what waited too long for an acknowledgement, gather digests (notify.ts).
      if (now - this.last.notify >= 60_000) { notifyTick(this.db, now); this.last.notify = now }
      // The clock check asks Binance for its time: in presentation mode no provider is contacted, so it is not run.
      if (this.live && !this.cfg.presentation && this.ctx.market.allows('binance') && now - this.last.clock >= 10 * 60_000) { this.last.clock = now; checkClock(this.db, this.clock).catch(() => { /* recorded as absent; the status page shows the last successful check */ }) }
      if (this.live && !this.cfg.presentation && this.ctx.market.allows('coindcx') && now - this.last.rules >= 6 * 3600_000) { this.last.rules = now; refreshCoindcxRules(this.db, instruments(this.db).filter((i) => i.provider === 'coindcx'), now).catch(() => { /* seeded rules stay in force */ }) }
      if (now - this.last.prune >= 3600_000) { if (await this.prune(now)) this.last.prune = now; if (!mine()) return }
      // A standing policy on the on-chain vault is ticked on a five-minute grid, once per slot. The owner signed the
      // policy; the vault service decides each tranche. If that service is not running this does nothing. Looked at every
      // half minute, so a policy signed just now is ticked by the engine within about 30 s (R13, Topic F), not at the
      // next slot: vaultAsked holds the slot keys already asked for, so no policy is asked twice in one slot.
      if (this.live && !this.vaultBusy && now - this.last.vault >= 30_000) {
        this.last.vault = now
        this.vaultBusy = true
        const slot = Math.floor(now / 300_000)
        // a miss is recorded once per slot (the incident counts scheduled ticks; a pass every half minute would count one
        // slot's miss up to ten times); an accepted tick is recorded at once, which resolves the incident
        const missed = (w: string): boolean => w.startsWith('failed') || w.includes('(no answer)')
        railPolicySchedule(this.cfg, this.db, now, this.vaultAsked).then((what) => {
          if (this.stopped) return
          if (!missed(what) || this.vaultMissSlot !== slot) { if (missed(what)) this.vaultMissSlot = slot; this.recordVault(what, this.clock.now()) }
          // what each workspace's vault was asked is that workspace's own event (rail.ts railPolicySchedule); the line every
          // session reads says only that the scheduler ran, with counts (R13 review, lead L-08)
          if (what.startsWith('tick')) { try { emit(this.db, this.clock.now(), null, 'vault', { what: 'tick', asked: (what.match(/(^|; )tick /g) ?? []).length }) } catch { /* closing */ } }
        }, (e) => { if (!this.stopped && this.vaultMissSlot !== slot) { this.vaultMissSlot = slot; this.recordVault(`failed: ${e instanceof Error ? e.message : String(e)}`, this.clock.now()) } /* tried again in the next half minute */ }).finally(() => { this.vaultBusy = false })
      }
      if (this.tickFailing) { this.tickFailing = false; resolveIncident(this.db, this.clock.now(), 'engine-tick', 'The next pass completed without an error.') }
    } catch (e) {
      // A tick that was in flight when the engine was told to stop finds the database closed; that is not an error to report.
      if (!this.stopped) {
        if (!this.noteStorage(e, now)) {
          // every session is told the pass failed; its error text (which can name any workspace's data) goes to the
          // incident below and the engine's own log, not to everyone's event stream (lead L-08)
          try { emit(this.db, now, null, 'engine', { state: 'tick-error' }) } catch { /* nothing more can be recorded */ }
          if (!this.tickFailing) openIncident(this.db, now, { key: 'engine-tick', source: 'engine', title: 'The engine hit an error in a pass', detail: (e instanceof Error ? e.message : String(e)).slice(0, 300) })
          this.tickFailing = true
        }
      }
    } finally {
      this.sweeps.tick(false)
      this.ticks++
      this.lastTickMs = performance.now() - t0
      // a failed heartbeat must not end the process: an unwritable database is a fault to report and wait out
      if (!this.stopped && this.clock.now() - this.last.heartbeat >= HEARTBEAT_MS) { try { this.beat() } catch (e) { if (!this.noteStorage(e, this.clock.now())) throw e } }
      this.busy = false
    }
  }

  /** A background step failed and will be tried again: one kept audit line per step and hour says so (a typed refusal, which is not a fault, has its own line). */
  private stepFailed(label: string, e: unknown, now: number): void {
    if (this.stopped) return
    try {
      const refused = e instanceof NoPartnerBacking
      const action = refused ? 'engine.paper-source-skipped' : 'engine.step-failed', subject = refused ? `${label}:${e.kind}` : label
      if (!this.db.get('SELECT 1 FROM audit WHERE action = ? AND subject = ? AND ts > ?', action, subject, now - (refused ? 86_400_000 : 3_600_000))) this.db.keep(() => audit(this.db, now, null, 'engine', action, subject, { reason: e instanceof Error ? e.message.slice(0, 300) : String(e).slice(0, 300) }))
    } catch { /* closing */ }
  }

  /** If `e` is a storage error: enter the fault state (once), and say so. False: not a storage error. */
  private noteStorage(e: unknown, now: number): boolean {
    const kind = storageErrorKind(e)
    if (!kind) return false
    if (!this.storageFault) {
      this.storageFault = { since: now, kind, lastProbe: now, skipped: 0 }
      console.error(`[engine] ${now} cannot write to the database (${kind === 'full' ? 'disk full' : 'I/O error'}); acting on nothing until it can`)
      openIncident(this.db, now, {
        key: 'engine-storage', source: 'engine',
        title: kind === 'full' ? 'The disk is full: the engine stopped acting' : 'The disk reported an error: the engine stopped acting',
        detail: `${e instanceof Error ? e.message : String(e)}. The pass that hit it was rolled back; the engine acts on nothing until a write succeeds.`,
      })
    }
    return true
  }

  /** Writes a probe at most every 5 s. On success the fault ends: held records are written, the gap is recorded, the incident closed. */
  private tryRecoverStorage(now: number): boolean {
    const f = this.storageFault!
    if (now - f.lastProbe < 5000) { f.skipped++; return false }
    f.lastProbe = now
    const err = probeStorage(this.db)
    if (err) { if (!storageErrorKind(err)) throw err; return false }
    this.storageFault = null
    try { flushHeld(this.db) } catch { this.storageFault = f; return false }
    const missed = this.db.get<{ n: number }>(`SELECT COUNT(*) n FROM programs WHERE state = 'active' AND next_due_at IS NOT NULL AND next_due_at BETWEEN ? AND ?`, f.since, now)?.n ?? 0
    try {
      this.recordDowntime(f.since, now, 'storage')
      this.last.heartbeat = 0
      this.beat()
      emit(this.db, now, null, 'engine', { state: 'storage-recovered', since: f.since })
    } catch (e) { if (storageErrorKind(e)) { this.storageFault = f; return false } throw e }
    resolveIncident(this.db, now, 'engine-storage', `Space returned and a write succeeded. The engine is acting again. ${missed} scheduled run${missed === 1 ? '' : 's'} inside the gap ${missed === 1 ? 'was' : 'were'} marked missed and will not be run late; ${f.skipped} pass${f.skipped === 1 ? '' : 'es'} did nothing meanwhile.`, { missedRuns: missed })
    console.error(`[engine] ${now} the database can be written again`)
    return true
  }

  /** Reconciliation: a difference with a venue opens an incident for that owner; agreement closes it. */
  private recordRecon(userId: string, r: { ok: boolean; breaks: string[]; repaired: string[] }, now: number): void {
    const key = `recon:${userId}`
    if (!r.ok) { if (!incidentOpen(this.db, key)) openIncident(this.db, now, { key, source: 'reconciliation', title: 'The books and a venue differ', detail: r.breaks.slice(0, 3).join(' | ').slice(0, 400), affected: { differences: r.breaks.length } }) }
    else if (incidentOpen(this.db, key)) resolveIncident(this.db, now, key, `The books and the venues agree again${r.repaired.length ? `; repaired: ${r.repaired.slice(0, 2).join(' | ').slice(0, 200)}` : ''}.`, { differences: 0 })
  }

  /** The wallet service as the engine meets it on each policy tick: no answer opens an incident, a tick that was accepted closes it. */
  private recordVault(what: string, now: number): void {
    const failed = what.startsWith('failed') || what.includes('(no answer)')
    if (failed) { this.vaultMisses++; openIncident(this.db, now, { key: 'wallet-service', source: 'wallet-service', title: 'The wallet service did not answer the engine', detail: what.slice(0, 300), affected: { missedTicks: this.vaultMisses } }) }
    else if (what.startsWith('tick') && incidentOpen(this.db, 'wallet-service')) { resolveIncident(this.db, now, 'wallet-service', `The wallet service answered and a tick was accepted. ${this.vaultMisses} scheduled tick${this.vaultMisses === 1 ? '' : 's'} had been missed.`, { missedTicks: this.vaultMisses }); this.vaultMisses = 0 }
  }

  /**
   * The hourly pruning. R17 (ENGINE lane): events and rate counters are deleted PRUNE_CHUNK rows at a time with a pause between
   * (one statement deleting every old event held the writer for 806 ms on a seeded database of 10,000 households); what is left
   * is what the single deletes left. False if a stop came first; the next run finishes it.
   */
  private async prune(now: number): Promise<boolean> {
    if (this.sweepMode === 'every') {
      // the engine before R17, kept for the differential test: each delete one statement
      this.db.run('DELETE FROM events WHERE ts < ?', now - 2 * 86_400_000)
      const q = pruneQuoteHistory(this.db, now)
      if (q.expired || q.thin.deleted) log('engine', 'info', 'price history pruned', { expired: q.expired, thinned: q.thin.deleted, thinnedUpTo: q.thin.upTo, done: q.thin.done })
      this.db.run('DELETE FROM rate_limits WHERE window_start < ?', now - 86_400_000)
      return true
    }
    if (!(await this.deleteInChunks('events', 'id', 'ts', now - 2 * 86_400_000))) return false
    // The price history (server/quote-thinning.ts), with the sweeps' pauses between statements: ticks older than 14 days deleted
    // one series and EXPIRE_CHUNK ticks at a time through the series index (never a scan of the table under the write lock), then
    // ticks older than 24 hours thinned to one per 5 minutes, one 5-minute window to a transaction
    const series = quoteSeries(this.db)
    const done = { expired: 0, thinned: 0, last: null as ThinResult | null }
    for (const s of series) {
      if (!(await this.sweeps.paced((limit) => { const n = expireSeries(this.db, s, now - KEEP_MS, limit); done.expired += n; return n }, EXPIRE_CHUNK))) return false
    }
    if (!(await this.sweeps.paced(() => { const t = thinQuoteHistory(this.db, now, { maxChunkMs: THIN_WINDOW_MS, budgetMs: 0, series }); done.thinned += t.deleted; done.last = t; return t.done ? 0 : 1 }, 1))) return false
    if (done.expired || done.thinned) log('engine', 'info', 'price history pruned', { expired: done.expired, thinned: done.thinned, thinnedUpTo: done.last?.upTo, done: done.last?.done, window: THIN_WINDOW_MS })
    return this.deleteInChunks('rate_limits', 'key', 'window_start', now - 86_400_000)
  }

  /** Deletes the rows of `table` whose `column` is before `cutoff`, PRUNE_CHUNK at a time in the order of its key, pausing between chunks. */
  private async deleteInChunks(table: 'events' | 'rate_limits', key: 'id' | 'key', column: 'ts' | 'window_start', cutoff: number): Promise<boolean> {
    for (;;) {
      const rows = this.db.all<{ k: number | string }>(`SELECT ${key} k FROM ${table} WHERE ${column} < ? ORDER BY ${key} LIMIT ${PRUNE_CHUNK}`, cutoff)
      if (!rows.length) return true
      this.db.tx(() => this.db.run(`DELETE FROM ${table} WHERE ${key} >= ? AND ${key} <= ? AND ${column} < ?`, rows[0]!.k, rows.at(-1)!.k, cutoff))
      if (rows.length < PRUNE_CHUNK) return true
      await new Promise((r) => setTimeout(r, Math.max(1, this.sweeps.pacing.gapMs)))
      this.lastProgressAt = performance.now()
      if (this.stopping || this.stopped) return false
    }
  }

  /**
   * Stop on SIGTERM (docs/DEPLOY.md, "Graceful shutdown"): no new tick starts; a tick under way finishes the step it is
   * in and stops at the next step boundary; after at most `graceMs` the engine stops anyway. Either way it then flushes,
   * writes its last heartbeat (so a successor starts at once), lets go of its lock and closes the database. A step cut off
   * by the grace running out is abandoned safely: it was written before its effect was sent, and the next engine resumes
   * it under the same economic id, which every venue and the ledger key on (PRODUCTION.md section 8).
   */
  async stopGracefully(graceMs: number): Promise<{ abandoned: boolean; waitedMs: number }> {
    this.stopping = true
    if (this.timer) { clearInterval(this.timer); this.timer = null }
    if (this.mailTimer) { clearInterval(this.mailTimer); this.mailTimer = null }
    // R17: the heartbeat's timer is left running while the pass under way reaches its next unit's end (it beats only on progress); stop() clears it
    const t0 = performance.now()
    while (this.busy && performance.now() - t0 < graceMs) await new Promise((r) => setTimeout(r, 20))
    const abandoned = this.busy
    this.stop()
    return { abandoned, waitedMs: Math.round(performance.now() - t0) }
  }

  stop(): void {
    if (this.closed) return
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    if (this.mailTimer) clearInterval(this.mailTimer)
    if (this.beatTimer) clearInterval(this.beatTimer)
    for (const p of this.providers) p.stop()
    this.checker?.close(); this.checker = null
    // Only the one engine writes its last beat and its stop. One that was fenced, refused or never started writes
    // nothing: the heartbeat row belongs to whichever engine holds the database.
    if (this.lease !== 'lost') { try { this.ctx.market.flush() } catch { /* closing anyway */ } }
    if (this.lease === 'held') {
      try { this.beat(false, true); emit(this.db, this.clock.now(), null, 'engine', { state: 'stopped', pid: process.pid }) } catch { /* closing anyway */ }
    }
    this.releaseLock()
    this.db.close()
    this.closed = true
  }
}

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

export interface EngineStatus { running: boolean; pid: number | null; startedAt: number | null; lastBeat: number | null; ageMs: number | null; ticks: number | null; lastTickMs: number | null }
/**
 * What another process (the API) can know about the engine: only what the heartbeat row says. An engine that stopped
 * cleanly said so in its last beat and is reported down at once; one that died or stalls is reported down once its
 * heartbeat is DOWN_AFTER_MS old.
 */
export function engineStatus(db: Db, now: number): EngineStatus {
  const hb = db.get<{ pid: number; started_at: number; beat_at: number; detail_json: string }>(`SELECT pid, started_at, beat_at, detail_json FROM heartbeats WHERE service = 'engine'`)
  if (!hb) return { running: false, pid: null, startedAt: null, lastBeat: null, ageMs: null, ticks: null, lastTickMs: null }
  const d = JSON.parse(hb.detail_json) as { ticks?: number; lastTickMs?: number; stopped?: boolean }
  const age = now - hb.beat_at
  return { running: age < DOWN_AFTER_MS && d.stopped !== true, pid: hb.pid, startedAt: hb.started_at, lastBeat: hb.beat_at, ageMs: age, ticks: d.ticks ?? null, lastTickMs: d.lastTickMs ?? null }
}
