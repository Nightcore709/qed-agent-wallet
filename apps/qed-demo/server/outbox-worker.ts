/**
 * The outbox worker (R17, ADR-3 section 3 and amendments A1 and A2): the ONE place a call that moves money, or reaches an outside rail, broker,
 * card processor or identity provider, is made. It is its OWN PROCESS (server/outbox-worker-main.ts), with its own lock, not stopped when the engine is fenced,
 * and (by the platform lane, later) its own operating-system user: live credentials are readable by that user only, never by the API's.
 *
 * It imports the adapters; nothing else in the server may (server/adapters/boundary.test.ts). For every row it:
 *   1. RE-PROVES the row against the owner's passkey approval before ANY call (server/outbox.ts reproveRow): a row rewritten by another process pays nobody;
 *   2. makes the call with the row's idempotency key, through the adapter's one transport;
 *   3. settles the row by what the adapter says, in QED's words:
 *        answered                 -> `accepted`, with the provider's reference
 *        refused                  -> `failed`, final
 *        not sent (no byte went)  -> back to `pending`, a few times, then an operator
 *        in doubt                 -> `in_doubt`; settled by ASKING the provider for the operation by QED's reference, never by sending again
 *   4. a crash between the provider's answer and our commit leaves the row `sending`; the next pass makes it `in_doubt`, and the lookup settles it.
 *
 * "In doubt" (A2): where the provider can be asked by QED's reference, a found operation settles the row; a DEFINITE not-found permits another attempt only
 * while the provider's documented idempotency window is open (the flag in the adapter), else an operator. Where it cannot be asked, the row waits for the
 * next statement (settleFromStatement in server/outbox.ts), which settles it without a person; only what a statement cannot settle goes to an operator.
 * No blind retry with back-off exists for a money call.
 */
import { audit, type Db, emit } from './core.ts'
import { adapterSecret } from './outbox-provider-keys.ts'
import { watchOutbox } from './outbox-health.ts'
import { checkStoreMode, type MoneyMode } from './mode.ts'
import { fromRequestJson, LostClaim, logMove, moveRow, reverseCallEntry, type OutboxRow, reproveRow, STATEMENT_WAIT_MS, toRequestJson } from './outbox.ts'
import { PartyGone, resolveParties } from './party-records.ts'
import { allowListed } from './recordings.ts'
import { callScope } from './adapters/http.ts'
import { CallFailure } from './ports/common.ts'
import type { AdapterInstance, AdapterModule } from './adapters/types.ts'
import { buildAdapter } from './adapters/select.ts'

export const SENDING_STALE_MS = 2 * 60_000
export const NOT_SENT_RETRY_MS = 30_000
export const MAX_NOT_SENT = 5
export const LOOKUP_EVERY_MS = 60_000
export const LOOKUP_GIVE_UP_MS = 24 * 3_600_000
const BATCH = 20

/** Another worker holds this database's worker lease: this one must not start. */
export class WorkerLocked extends Error { constructor(holder: string) { super(`Another outbox worker (${holder}) holds the worker lease. Two workers would both claim rows: start only one.`); this.name = 'WorkerLocked' } }
/** A worker that has not beat for this long has lost its lease. */
export const LEASE_MS = 30_000

/**
 * The worker's own lease, held in the database (the `outbox-worker` heartbeat row), not in the engine's lock and not in a file only SQLite could lock (the same
 * rule on either engine). A second worker is refused while the holder's beat is fresh and its process is alive; the holder renews it on every beat and stops
 * when it finds another instance holds it. The file `<db>.outbox-lock` (worker-main) marks the worker for the image's ownership and backup steps.
 */
export function holdWorkerLease(db: Db, instance: string, now: number): void {
  db.tx(() => {
    const hb = db.get<{ pid: number; beat_at: number; detail_json: string }>("SELECT pid, beat_at, detail_json FROM heartbeats WHERE service = 'outbox-worker'")
    const holder = hb ? (JSON.parse(hb.detail_json) as { instance?: string }).instance ?? '' : ''
    if (hb && holder && holder !== instance && now - hb.beat_at < LEASE_MS && processAlive(hb.pid)) throw new WorkerLocked(holder)
    db.run("INSERT INTO heartbeats (service, pid, started_at, beat_at, detail_json) VALUES ('outbox-worker', ?, ?, ?, ?) ON CONFLICT(service) DO UPDATE SET pid = excluded.pid, started_at = excluded.started_at, beat_at = excluded.beat_at, detail_json = excluded.detail_json", process.pid, now, now, JSON.stringify({ instance }))
  })
}
const processAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }

export interface WorkerOptions {
  db: Db
  mode: MoneyMode
  adapters: Readonly<Record<string, AdapterModule>>
  /** The instance of an adapter for this installation. Default: the mode's flavour, over the one transport, with the worker's own credentials. */
  build?: (mod: AdapterModule) => AdapterInstance
  env?: Record<string, string | undefined>
  /** The credentials directory (default /run/qed-outbox); see server/outbox-provider-keys.ts. */
  secretsDir?: string
  /** `QED_SIM_ORIGIN`-like: where the simulator host is (paper). */
  simulatorOrigin?: string
  instance?: string
  /** The clock, read at the moment of each claim (default: the system clock). */
  clock?: () => number
  /** Tests only: called after a provider answered and before the row is written: a throw here is a crash between the answer and our commit. */
  afterCall?: (row: OutboxRow) => void
  /** Tests only: the longest one call may take before it is treated as a timeout (in doubt). */
  callTimeoutMs?: number
}

export interface PassReport { claimed: number; accepted: number; failed: number; refused: number; inDoubt: number; settled: number; retried: number; operator: number; errors: number; skipped: boolean; blocked: number }
const empty = (): PassReport => ({ claimed: 0, accepted: 0, failed: 0, refused: 0, inDoubt: 0, settled: 0, retried: 0, operator: 0, errors: 0, skipped: false, blocked: 0 })

/** What is kept of a failed call: a FIXED reading by kind, and the HTTP status number; never the adapter's or the provider's own text, which can carry a person's data into a log that is kept for good. */
export function fixedError(e: unknown): string {
  if (!(e instanceof CallFailure)) return 'the call failed in a way the adapter did not classify: it may have acted'
  const st = e.detail.status ? ` (HTTP ${e.detail.status})` : ''
  return e.kind === 'refused' ? `the provider refused the call${st}` : e.kind === 'not-sent' ? 'the provider could not be reached: nothing was sent' : `the provider may have acted${st}`
}

export class OutboxWorker {
  readonly db: Db
  readonly mode: MoneyMode
  private readonly o: WorkerOptions
  private readonly instances = new Map<string, AdapterInstance>()
  /** Adapters that could not be built (a missing credential, a refused flavour): their rows wait, and the health figures say so. */
  readonly broken = new Map<string, string>()
  private passing: Promise<PassReport> | null = null
  private lost = false
  private leased = false
  readonly instance: string
  constructor(o: WorkerOptions) {
    this.o = o; this.db = o.db; this.mode = o.mode
    this.instance = o.instance ?? `wrk_${process.pid}_${Math.random().toString(36).slice(2, 8)}`
    // the store holds its money mode for life: a worker of another mode refuses to touch it
    checkStoreMode(o.db, o.mode)
    // every adapter is built NOW, one by one: one that cannot be built is recorded and the others work (review M3)
    for (const mod of Object.values(o.adapters)) {
      try {
        this.instances.set(mod.id, o.build ? o.build(mod) : buildAdapter(mod, o.mode, { secret: adapterSecret(mod.id, o.env ?? process.env, o.secretsDir), simulatorOrigin: o.simulatorOrigin ?? 'http://127.0.0.1:0' }).instance)
      } catch (e) { this.broken.set(mod.id, e instanceof Error ? e.name : 'error') }
    }
  }
  /** Take the worker lease (worker-main does, once, before its first pass): throws WorkerLocked when another live worker holds it. From then on every beat renews it, and a worker that finds another holder stops. */
  holdLease(now?: number): void { holdWorkerLease(this.db, this.instance, this.now(now)); this.leased = true }
  /** Explicit time (a test's) for the whole pass, else the clock read now. */
  private fixed: number | undefined
  private now(explicit?: number): number { return explicit ?? this.fixed ?? (this.o.clock ?? Date.now)() }

  private move(row: Pick<OutboxRow, 'id' | 'state' | 'claimed_by' | 'claimed_at'>, set: Record<string, string | number | null>, now: number): void { moveRow(this.db, row, set, now, this.instance) }
  private note(row: Pick<OutboxRow, 'id' | 'state'>, now: number, detail: string): void { logMove(this.db, row.id, row.state, row.state, this.instance, detail, now) }
  private alert(row: OutboxRow, now: number, what: string): void {
    this.db.tx(() => { audit(this.db, now, row.user_id, 'outbox-worker', 'outbox.operator', row.id, { provider: row.provider, operation: row.operation, why: what }); emit(this.db, now, null, 'operator-alert', { kind: 'outbox', id: row.id, provider: row.provider, why: what }) })
  }

  /** One pass, and only one at a time: a call while another is running returns at once (a slow provider never sees a key twice). Every row is its own try. */
  runOnce(explicitNow?: number): Promise<PassReport> {
    if (this.passing || this.lost) return Promise.resolve({ ...empty(), skipped: true })
    const p = this.pass(explicitNow).finally(() => { this.passing = null })
    this.passing = p
    return p
  }
  /** Resolves when the pass in flight (and so the call in flight) has finished. */
  drain(): Promise<unknown> { return this.passing ?? Promise.resolve() }

  private async pass(explicitNow?: number): Promise<PassReport> {
    const rep = empty()
    this.fixed = explicitNow
    const guard = async (row: OutboxRow, f: () => Promise<void> | void): Promise<void> => {
      try { await f() } catch (e) {
        if (e instanceof LostClaim) return
        rep.errors++
        try { this.db.tx(() => audit(this.db, this.now(explicitNow), row.user_id, 'outbox-worker', 'outbox.worker-error', row.id, { provider: row.provider, error: e instanceof Error ? e.name : 'error' })) } catch { /* the log must not stop the pass */ }
      }
    }
    try { this.recoverStale(this.now(explicitNow), rep) } catch { rep.errors++ }
    const blocked = [...this.broken.keys()]
    const skip = blocked.length ? ` AND provider NOT IN (${blocked.map(() => '?').join(',')})` : ''
    rep.blocked = blocked.length ? this.db.get<{ n: number }>(`SELECT COUNT(*) n FROM outbox WHERE state IN ('pending', 'in_doubt') AND provider IN (${blocked.map(() => '?').join(',')})`, ...blocked)?.n ?? 0 : 0
    const claim = async (row: OutboxRow): Promise<void> => guard(row, async () => {
      const at = this.now(explicitNow) // read at the moment of the claim
      const changed = this.db.tx(() => this.db.run("UPDATE outbox SET state = 'sending', claimed_by = ?, claimed_at = ?, attempts = attempts + 1, updated_at = ? WHERE id = ? AND state = 'pending' AND claimed_by = ''", this.instance, at, at, row.id).changes)
      if (!changed) return
      this.db.tx(() => logMove(this.db, row.id, 'pending', 'sending', this.instance, '', at))
      rep.claimed++
      await this.send({ ...row, state: 'sending', claimed_by: this.instance, claimed_at: at, attempts: row.attempts + 1 }, at, rep)
    })
    // THE PROTECTIVE LANE: a freeze, a revoke, a cancel goes ahead of the queue, whatever else is waiting or in doubt on the same object, and is looked for again
    // between every two calls of the normal lane (a slow provider must not hold a protective call behind it).
    const protectiveSweep = async (): Promise<void> => {
      const rows = this.db.all<OutboxRow>(`SELECT * FROM outbox WHERE state = 'pending' AND lane = 'protective' AND next_attempt_at <= ?${skip} ORDER BY created_at, id LIMIT ?`, this.now(explicitNow), ...blocked, BATCH)
      for (const row of rows) await claim(row)
    }
    await protectiveSweep()
    const due = this.db.all<OutboxRow>(`SELECT * FROM outbox WHERE state = 'pending' AND lane = 'normal' AND next_attempt_at <= ?${skip} ORDER BY created_at, id LIMIT ?`, this.now(explicitNow), ...blocked, BATCH)
    for (const row of due) { await claim(row); await protectiveSweep() }
    const doubtful = this.db.all<OutboxRow>(`SELECT * FROM outbox WHERE state = 'in_doubt' AND next_attempt_at <= ?${skip} ORDER BY lane, created_at, id LIMIT ?`, this.now(explicitNow), ...blocked, BATCH)
    for (const row of doubtful) {
      await guard(row, async () => {
        const at = this.now(explicitNow)
        // claimed BEFORE it is asked about: one worker asks, the others see it held
        const got = this.db.tx(() => this.db.run("UPDATE outbox SET claimed_by = ?, claimed_at = ?, updated_at = ? WHERE id = ? AND state = 'in_doubt' AND (claimed_by = '' OR claimed_at <= ?)", this.instance, at, at, row.id, at - SENDING_STALE_MS).changes)
        if (!got) return
        await this.ask({ ...row, claimed_by: this.instance, claimed_at: at }, at, rep)
      })
      await protectiveSweep()
    }
    try { this.beat(this.now(explicitNow), rep) } catch { rep.errors++ }
    return rep
  }

  /** A row left `sending` by a crash: the provider may or may not have acted. It is `in_doubt`, never sent again. */
  private recoverStale(now: number, rep: PassReport): void {
    for (const row of this.db.all<OutboxRow>("SELECT * FROM outbox WHERE state = 'sending' AND claimed_at <= ?", now - SENDING_STALE_MS)) {
      try { this.move(row, { state: 'in_doubt', in_doubt_since: now, next_attempt_at: now, claimed_by: '', claimed_at: 0, error: 'the call was begun and its outcome was not recorded' }, now); rep.inDoubt++ } catch (e) { if (!(e instanceof LostClaim)) throw e }
    }
  }

  /** The request as the adapter gets it: amounts exact, each `party:` reference resolved from its deletable record (never logged). */
  private requestFor(row: OutboxRow): Record<string, unknown> {
    const plain = fromRequestJson(JSON.parse(row.request_json))
    return { ...(resolveParties(this.db, row.user_id, plain) as object), idempotencyKey: row.idempotency_key }
  }

  private async send(row: OutboxRow, now: number, rep: PassReport): Promise<void> {
    const to = (set: Record<string, string | number | null>): void => this.move(row, set, now)
    // 1. re-prove against the authority, before any call
    const why = reproveRow(this.db, row, now)
    const wasInDoubt = row.in_doubt_since !== null && row.in_doubt_since > 0
    // A row that has ALREADY been in doubt may have acted at the provider: a failed re-proof must never end it as refused (final). It goes back to in doubt, for an operator.
    if (why && wasInDoubt) {
      to({ state: 'in_doubt', next_attempt_at: now + 3_600_000, claimed_by: '', claimed_at: 0, error: 'the authority no longer proves, and the call may already have acted: an operator decides' })
      this.db.tx(() => audit(this.db, now, row.user_id, 'outbox-worker', 'outbox.in-doubt-reproof-failed', row.id, { reason: why.slice(0, 200) }))
      this.alert(row, now, `an in-doubt row no longer re-proves: ${why.slice(0, 100)}`); rep.inDoubt++; return
    }
    if (why) { this.db.tx(() => { to({ state: 'refused', error: why.slice(0, 300) }); reverseCallEntry(this.db, row, now, 're-proof failed: the call was never made') }); this.db.tx(() => audit(this.db, now, row.user_id, 'outbox-worker', 'outbox.refused', row.id, { reason: why.slice(0, 300) })); this.alert(row, now, `re-proof failed: ${why.slice(0, 120)}`); rep.refused++; return }
    const mod = this.o.adapters[row.provider]
    const inst = mod ? this.instances.get(mod.id) : undefined
    const port = inst?.ports[row.port] as Record<string, unknown> | undefined
    const fn = port?.[row.operation]
    if (!mod || !inst || typeof fn !== 'function') { to({ state: 'operator', error: 'no adapter implements this operation' }); this.alert(row, now, 'no adapter implements this operation'); rep.operator++; return }
    // a retry after "the provider has no record of it" is allowed only while the idempotency window is still open NOW, not when it was decided
    if (wasInDoubt && mod.abilities.idempotency.supported) {
      const a = mod.abilities.idempotency
      if (!a.supported || a.windowMs === null || now - row.created_at >= a.windowMs) { to({ state: 'operator', error: 'the provider\'s idempotency window closed before the retry could be sent' }); this.alert(row, now, 'window closed before the retry'); rep.operator++; return }
    }
    // a RESEND is a call made after the row was in doubt. A provider with NO idempotency must never place on a resend: the worker does not call it; it is looked up and, short of a found call, stays in doubt
    if (wasInDoubt && !mod.abilities.idempotency.supported) {
      to({ state: 'in_doubt', next_attempt_at: now + LOOKUP_EVERY_MS, claimed_by: '', claimed_at: 0, error: 'a resend to a provider with no idempotency is never made: it is looked up, never placed again' })
      this.alert(row, now, 'resend refused: the provider has no idempotency'); rep.inDoubt++; return
    }
    let request: Record<string, unknown>
    try { request = { ...this.requestFor(row), resend: wasInDoubt, attempt: row.attempts } } catch (e) {
      if (e instanceof PartyGone) { this.db.tx(() => { to({ state: 'failed', error: 'a record this call names was deleted, so it is not sent' }); reverseCallEntry(this.db, row, now, 'a record the call named was deleted') }); rep.failed++; return }
      throw e
    }
    let result: unknown
    try {
      result = await Promise.race([
        // one scope per operation: once any request of it connected, a later "not sent" is in doubt (the shared transport reads this scope)
        callScope.run({ connected: false }, () => (fn as (r: unknown) => Promise<unknown>).call(port, request)),
        new Promise<never>((_, rej) => setTimeout(() => rej(new CallFailure('in-doubt', 'The provider did not answer in time: it may have acted.')), this.o.callTimeoutMs ?? 20_000).unref()),
      ])
    } catch (e) {
      const kind = e instanceof CallFailure ? e.kind : 'in-doubt'
      const text = fixedError(e)
      const t = this.now()
      if (kind === 'refused') { this.db.tx(() => { to({ state: 'failed', error: text }); reverseCallEntry(this.db, row, t, 'the provider refused the call') }); rep.failed++; return }
      if (kind === 'not-sent') {
        if (row.not_sent + 1 >= MAX_NOT_SENT) { to({ state: 'operator', not_sent: row.not_sent + 1, error: 'the provider could not be reached after several tries; nothing was sent' }); this.alert(row, t, 'unreachable'); rep.operator++; return }
        to({ state: 'pending', not_sent: row.not_sent + 1, attempts: row.attempts - 1, next_attempt_at: t + NOT_SENT_RETRY_MS, claimed_by: '', claimed_at: 0, error: text }); rep.retried++; return
      }
      to({ state: 'in_doubt', in_doubt_since: row.in_doubt_since ?? t, next_attempt_at: t + LOOKUP_EVERY_MS, claimed_by: '', claimed_at: 0, error: text }); rep.inDoubt++; return
    }
    // the provider answered. A crash from here to the commit leaves the row `sending`: recoverStale makes it in doubt, and the lookup settles it.
    this.o.afterCall?.(row)
    const ref = inst.refOf?.(row.port, row.operation, result) ?? providerRefOf(result)
    if (!ref) { to({ state: 'operator', error: 'the provider answered without a reference for what it did' }); this.alert(row, now, 'answer without a reference'); rep.operator++; return }
    try { to({ state: 'accepted', provider_ref: ref, outcome_json: JSON.stringify(toRequestJson(allowListed(row.port, result))).slice(0, 20_000), error: null }); rep.accepted++ } catch (e) {
      if (e instanceof LostClaim) throw e
      to({ state: 'operator', error: 'the provider\'s reference could not be recorded (it is already another call\'s)' }); this.alert(row, now, 'duplicate provider reference'); rep.operator++
    }
  }

  /** An in-doubt row, claimed: ask, never send. */
  private async ask(row: OutboxRow, now: number, rep: PassReport): Promise<void> {
    const to = (set: Record<string, string | number | null>): void => this.move(row, set, now)
    const wait = (ms: number, extra: Record<string, string | number | null> = {}): void => to({ next_attempt_at: now + ms, claimed_by: '', claimed_at: 0, ...extra })
    const mod = this.o.adapters[row.provider]
    const since = row.in_doubt_since ?? row.updated_at
    if (!mod) { to({ state: 'operator', error: 'no adapter for this provider' }); this.alert(row, now, 'no adapter'); rep.operator++; return }
    const a = mod.abilities
    if (!a.lookupByReference) {
      // waits for the next statement (settleFromStatement); past the wait it is an operator's
      if (now - since >= STATEMENT_WAIT_MS) { to({ state: 'operator', error: 'no statement has settled this call' }); this.alert(row, now, 'no statement settled it'); rep.operator++ } else wait(3_600_000)
      return
    }
    const inst = this.instances.get(mod.id)
    this.db.tx(() => this.note(row, now, 'asked the provider by QED\'s reference'))
    let found: Awaited<ReturnType<NonNullable<AdapterInstance['lookup']>>>
    try {
      // the lookup gets the ORIGINAL request (resolved the same way as when it was sent): a provider that is asked by reference may need what was asked
      found = await inst!.lookup!(row.port, row.operation, row.idempotency_key, this.requestFor(row))
    } catch (e) {
      if (e instanceof PartyGone) { to({ state: 'operator', error: 'a record this call names was deleted, so the provider cannot be asked about it' }); this.alert(row, now, 'record deleted while in doubt'); rep.operator++; return }
      // the lookup itself failed: the answer is still unknown. Ask again later; after a day it is an operator's.
      if (now - since >= LOOKUP_GIVE_UP_MS) { to({ state: 'operator', error: 'the provider could not be asked for a day' }); this.alert(row, now, 'lookup failed for a day'); rep.operator++ } else wait(LOOKUP_EVERY_MS)
      return
    }
    if (found) {
      try { to({ state: 'settled', provider_ref: found.providerRef, outcome_json: JSON.stringify(toRequestJson(allowListed(row.port, found.outcome))).slice(0, 20_000), settled_by: 'lookup', error: null, claimed_by: '' }); rep.settled++ } catch (e) {
        if (e instanceof LostClaim) throw e
        to({ state: 'operator', error: 'the provider\'s reference could not be recorded (it is already another call\'s)' }); this.alert(row, now, 'duplicate provider reference'); rep.operator++
      }
      return
    }
    // A DEFINITE not found. Another attempt only while the provider's documented idempotency window is open (so the same key cannot act twice); the window is re-checked when it is sent.
    const window = a.idempotency.supported ? a.idempotency.windowMs : null
    if (window !== null && now - row.created_at < window) { to({ state: 'pending', next_attempt_at: now, claimed_by: '', claimed_at: 0, error: 'the provider has no record of the call: tried again with the same key inside its idempotency window' }); rep.retried++; return }
    to({ state: 'operator', error: 'the provider has no record of the call and cannot be sent it again safely: its idempotency window is closed or it has none' })
    this.alert(row, now, 'not found, and no safe retry'); rep.operator++
  }

  private beat(now: number, rep: PassReport): void {
    const detail = JSON.stringify({ instance: this.instance, mode: this.mode, last: rep, broken: [...this.broken.keys()] })
    // renew the lease; if another instance holds it now, this worker stops (its next passes are skipped)
    this.db.tx(() => {
      const hb = this.db.get<{ detail_json: string }>("SELECT detail_json FROM heartbeats WHERE service = 'outbox-worker'")
      const holder = hb ? (JSON.parse(hb.detail_json) as { instance?: string }).instance : undefined
      if (this.leased && holder && holder !== this.instance) { this.lost = true; return }
      this.db.run("INSERT INTO heartbeats (service, pid, started_at, beat_at, detail_json) VALUES ('outbox-worker', ?, ?, ?, ?) ON CONFLICT(service) DO UPDATE SET pid = excluded.pid, beat_at = excluded.beat_at, detail_json = excluded.detail_json", process.pid, now, now, detail)
    })
    watchOutbox(this.db, now)
  }
}

/** The provider's reference as the adapter's result states it (`providerRef`); never guessed from other fields. */
const providerRefOf = (v: unknown): string | null => (typeof v === 'object' && v !== null && typeof (v as { providerRef?: unknown }).providerRef === 'string' && (v as { providerRef: string }).providerRef.length > 0 ? (v as { providerRef: string }).providerRef : null)
