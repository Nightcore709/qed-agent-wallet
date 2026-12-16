/**
 * The blocking bridge (R17, ADR-4 decision 2 as amended by A1): the calling thread's half. A request is posted to the
 * worker thread that holds the connections (server/pg-worker.ts) and this thread sleeps in Atomics.wait on a shared
 * buffer until the worker has posted its reply, which is then taken synchronously with receiveMessageOnPort. That is what
 * lets 1,791 synchronous call sites stay as they are (docs/handoff/r17/pg-readings.md, part b, for the two primitives).
 *
 * Every wait has a limit (server/db-limits.ts). What passing it means is decided by the commit gate (server/pg-wire.ts), a
 * compare-and-swap that the worker and this thread race for:
 *   - the worker had CLAIMED the gate (it may have sent COMMIT): DbCommitUnknown, the one case in which the process exits;
 *   - this thread abandoned it first: the worker's claim will fail, it sends no COMMIT: DbUnreachable, nothing committed.
 * The worker is then stopped (its connections close, so the server rolls back whatever was open) and a new one is started;
 * nothing continues on a connection whose state is not known.
 * While the connection a call needs is not up, the call fails AT ONCE: the calling thread never waits on a database that is
 * known to be unreachable (A1), and the worker reconnects by itself, off this thread.
 */
import { MessageChannel, type MessagePort, receiveMessageOnPort, Worker } from 'node:worker_threads'
import { DbCommitUnknown, DbUnreachable, DbValueRefused, fromWire } from './db-errors.ts'
import { commitDeadlineMs, openWaitMs, type PgLimits, waitLimitMs } from './db-limits.ts'
import { abandonRequest, openGate, type PgConnect, type Reply, type RequestBody, SLOT, SLOTS, STATE, type StatusNote, type WorkerData } from './pg-wire.ts'

export type BridgeState = 'starting' | 'up' | 'down' | 'closed'
type Answer = Extract<Reply, { ok: true }>

/**
 * A process's node options as the bridge's worker may take them: --input-type and an inline program (-e, --eval, -p, --print), with their
 * values, left out. Node refuses --input-type for a worker started from a file (ERR_INPUT_TYPE_NOT_ALLOWED); the rest are kept as they are.
 */
export function workerArgv(argv: readonly string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    if (a === '--input-type' || a === '-e' || a === '--eval' || a === '-p' || a === '--print') { i++; continue }
    if (/^--(input-type|eval|print)=/.test(a)) continue
    out.push(a)
  }
  return out
}

export class PgBridge {
  private readonly target: PgConnect
  private readonly limits: PgLimits
  private worker: Worker | null = null
  private view: Int32Array = new Int32Array(new SharedArrayBuffer(SLOTS * 4))
  private port: MessagePort | null = null
  /** The next request id: 1 to 2^31 - 1, then 1 again (an id is never stored outside 32 bits). */
  nextId = 1
  /** The id of the last request posted, for tests and diagnosis. */
  lastId = 0
  private closed = false
  private respawn: NodeJS.Timeout | null = null
  private respawnMs: number
  private note = ''
  /** Raised each time a worker is started: a transaction belongs to the worker that opened it. */
  generation = 0

  constructor(target: PgConnect, limits: PgLimits) {
    this.target = target
    this.limits = limits
    this.respawnMs = limits.reconnectMinMs
    this.spawn()
  }

  private spawn(): void {
    const view = new Int32Array(new SharedArrayBuffer(SLOTS * 4))
    const { port1, port2 } = new MessageChannel()
    const data: WorkerData = { view, port: port2, connect: this.target, limits: this.limits }
    // env: {} so that no PG* variable of this process can redirect the client or switch it to a native add-on. execArgv: the process's own
    // node options, which a worker takes by default, without those only an inline program may carry (R17 PG5: in a process started as
    // `node --input-type=module -e ...` the worker inherited --input-type, Node refused it for the worker's file, and no connection was made)
    const worker = new Worker(new URL('./pg-worker.ts', import.meta.url), { workerData: data, transferList: [port2], env: {}, name: 'qed-postgres', execArgv: workerArgv(process.execArgv) })
    // an open database handle does not keep the process alive, as SQLite's does not
    worker.unref()
    port1.unref()
    worker.on('error', () => { /* the 'exit' that follows restarts it; the cause is in the shared buffer's note */ })
    worker.on('exit', () => { if (this.worker === worker) { this.worker = null; this.restartLater() } })
    if (this.port) this.port.close()
    this.worker = worker
    this.view = view
    this.port = port1
    this.generation++
  }

  private restartLater(): void {
    if (this.closed || this.respawn) return
    const pause = this.respawnMs
    this.respawnMs = Math.min(this.respawnMs * 2, this.limits.reconnectMaxMs)
    this.respawn = setTimeout(() => { this.respawn = null; if (!this.closed && !this.worker) this.spawn() }, pause)
    this.respawn.unref()
  }

  /** Stops the worker without waiting for it: its sockets close with it, and the server rolls back what was open. */
  private stop(): void {
    const worker = this.worker
    this.worker = null
    if (worker) worker.terminate().catch(() => { /* it had stopped already */ })
  }

  /** Reads what has been posted without waiting: status notes, and answers nobody is waiting for any more. */
  private take(id: number): Reply | null {
    if (!this.port) return null
    for (let m = receiveMessageOnPort(this.port); m; m = receiveMessageOnPort(this.port)) {
      const message = m.message as Reply | StatusNote
      if (message.id === 0) { this.note = (message as StatusNote).message; continue }
      if (message.id === id) return message as Reply
    }
    return null
  }

  private connection(slot: number): number { return Atomics.load(this.view, slot) }
  get state(): BridgeState {
    if (this.closed) return 'closed'
    if (!this.worker) return 'down'
    const w = this.connection(SLOT.write), r = this.connection(SLOT.read)
    if (w === STATE.closed || r === STATE.closed) return 'closed'
    if (w === STATE.up && r === STATE.up) return 'up'
    return w === STATE.starting || r === STATE.starting ? 'starting' : 'down'
  }
  /** Why the database is not reachable, in the worker's words; '' when it is. */
  get reason(): string { this.take(-1); return this.state === 'up' ? '' : this.note }

  /**
   * Waits, on the calling thread, for BOTH connections to be up: at most `ms`. For start-up and for tests; a request
   * handler must never call it (it would hold the process still for the length of an outage).
   */
  waitUntilUp(ms: number = openWaitMs(this.limits)): void {
    const deadline = performance.now() + ms
    for (;;) {
      if (this.closed) throw new DbUnreachable('closed', 'This database handle is closed.')
      if (!this.worker) throw new DbUnreachable('worker', 'The database bridge\'s worker thread stopped and is being restarted.')
      const w = this.connection(SLOT.write), r = this.connection(SLOT.read)
      if (w === STATE.up && r === STATE.up) return
      const left = deadline - performance.now()
      if (left <= 0 || Atomics.load(this.view, SLOT.dead) === 1) { this.take(-1); throw new DbUnreachable(w === STATE.starting || r === STATE.starting ? 'connect' : 'down', `The database cannot be reached${this.note ? `: ${this.note}` : ' (no connection yet)'}.`) }
      Atomics.wait(this.view, w === STATE.up ? SLOT.read : SLOT.write, w === STATE.up ? r : w, Math.min(left, 250))
    }
  }

  /** Which connection a request needs to be up: a lost read connection does not stop a transaction on the write one. */
  private needs(body: RequestBody): 'read' | 'write' | 'both' | 'none' {
    switch (body.op) {
      case 'statement': case 'describe': return body.route === 'read' ? 'read' : 'write'
      case 'ping': return 'both'
      case 'rollback': case 'close': return 'none'   // always delivered: the worker knows what to do with no connection
      default: return 'write'
    }
  }

  /** One request, answered or failed within `waitMs`. `what` names the request in a failure's message. `tx`: the caller's open transaction, 0 for none. */
  call(body: RequestBody, what: string, waitMs: number = waitLimitMs(this.limits), tx = 0): Answer {
    if (this.closed) throw new DbUnreachable('closed', 'This database handle is closed.')
    const worker = this.worker
    if (!worker) throw new DbUnreachable('worker', 'The database bridge\'s worker thread stopped and is being restarted.')
    this.take(-1)
    // fail AT ONCE unless what this request needs is up: reconnecting is the worker's business, never this thread's wait (M5)
    const need = this.needs(body), w = this.connection(SLOT.write), r = this.connection(SLOT.read)
    if ((need === 'write' || need === 'both') && w !== STATE.up || (need === 'read' || need === 'both') && r !== STATE.up) {
      throw new DbUnreachable(w === STATE.starting || r === STATE.starting ? 'connect' : 'down', `The database cannot be reached${this.note ? `: ${this.note}` : ''}. The engine is reconnecting by itself.`)
    }
    const id = this.nextId
    this.nextId = id >= 0x7fffffff ? 1 : id + 1
    this.lastId = id
    const started = performance.now()
    let seen = Atomics.load(this.view, SLOT.reply)
    openGate(this.view)
    try { worker.postMessage({ ...body, id, tx, budgetMs: commitDeadlineMs(this.limits, waitMs) }) }
    catch (e) { throw new DbValueRefused('unbindable', `A value could not be sent to the database: ${e instanceof Error ? e.message : String(e)}`) }
    for (;;) {
      const reply = this.take(id)
      if (reply) {
        if (reply.ok) { this.respawnMs = this.limits.reconnectMinMs; return reply }
        throw fromWire(reply.error)
      }
      const stopped = Atomics.load(this.view, SLOT.dead) === 1
      const left = waitMs - (performance.now() - started)
      if (stopped || left <= 0) return this.giveUp(id, what, waitMs, stopped)
      Atomics.wait(this.view, SLOT.reply, seen, left)
      seen = Atomics.load(this.view, SLOT.reply)
    }
  }

  /** The wait ran out (or the worker died): the gate says whether a COMMIT may be on the wire. Always throws, or returns a late answer. */
  private giveUp(id: number, what: string, waitMs: number, stopped: boolean): Answer {
    const gate = abandonRequest(this.view)
    if (gate === 'done') {
      // COMMIT was answered and the reply is being posted: a moment for it to arrive
      Atomics.wait(this.view, SLOT.reply, Atomics.load(this.view, SLOT.reply), 250)
      const late = this.take(id)
      if (late) { if (late.ok) return late; throw fromWire(late.error) }
    }
    this.take(-1)
    const note = this.note
    this.stop()
    this.restartLater()
    if (gate !== 'abandoned') throw new DbCommitUnknown(stopped ? 'lost' : 'timeout', `No answer to COMMIT ${stopped ? 'before the database bridge\'s worker stopped' : `within ${waitMs} ms`}: the outcome is unknown. Request: ${what}`)
    throw stopped
      ? new DbUnreachable('worker', `The database bridge's worker thread stopped${note ? ` (${note})` : ''}. Request: ${what}`)
      : new DbUnreachable('timeout', `No answer from the database within ${waitMs} ms; nothing was committed. Request: ${what}`)
  }

  close(): void {
    if (this.closed) return
    try { if (this.worker && Atomics.load(this.view, SLOT.write) === STATE.up) this.call({ op: 'close' }, 'close', 2_000) } catch { /* it is stopped below whatever it answered */ }
    this.closed = true
    if (this.respawn) { clearTimeout(this.respawn); this.respawn = null }
    this.stop()
    if (this.port) { this.port.close(); this.port = null }
  }
}
