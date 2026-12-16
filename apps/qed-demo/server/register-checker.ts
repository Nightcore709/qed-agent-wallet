/**
 * The engine's checker thread (R17 round I, I-ENGINE). The register's and the house books' hourly checks (registerChecks,
 * server/register-tick.ts) read the whole register and every household's books: about 33 s at 10,000 households. On the
 * engine's own thread they held its loop that long, so nothing scheduled ran and no heartbeat was written (block 2's soak: the
 * stall alert, then engine-down). Here they run on a worker thread of the engine, on a connection of its own, and the loop goes on.
 *
 * The checks are the same function, unchanged, over one consistent snapshot: the thread holds a read cursor open for the whole
 * check, and SQLite keeps a connection on one snapshot while any of its statements is open (writers are not held back: the
 * store is in WAL mode). The checks only read. What they find is recorded by the engine, on its own connection and inside its own
 * pass (registerTick calls settle), as before: an incident while they fail, closed when they pass (recordChecks), with one audit
 * line per check saying where it ran, how long it took and how many breaks it found. Nothing is skipped without a word:
 *   - a snapshot in which the house books were behind the register compares nothing, so that check is not counted as a pass: what
 *     it did find is recorded, and the hour's check is due again at the next pass (checksDueAgain);
 *   - a check that could not run is a failed check (an incident), as on the engine's thread;
 *   - if the thread itself fails, it is logged, the check under way is due again, and the checks run on the engine's thread from
 *     then on, as before.
 * SQLite only (the read cursor is SQLite's): on PostgreSQL, and on an in-memory store, the engine starts no checker and the checks
 * run in its pass as before. The thread lives and ends with the engine (start, stop, a fence) and never keeps the process alive.
 *
 * SEC-I's review (R17 round I, H-SECFIX): the thread's connection only reads. It opens with no schema step (openDb takes the write
 * lock, runs schema.sql and rewrites the schema version: a thread that waited more than 8 s for that lock died), reads the schema
 * version, and SQLite refuses every write on it (PRAGMA query_only). A check unanswered for CHECK_ANSWER_BOUND_MS takes the thread as
 * lost; and checks that keep comparing nothing open the incident at the BEHIND_IN_A_ROW_LIMIT-th in a row.
 */
import type { DatabaseSync } from 'node:sqlite'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { audit, Db, SCHEMA_VERSION } from './core.ts'
import { log } from './log.ts'
import { type ChecksRunner, type ChecksVerdict, checksDueAgain, checksVerdict, failedChecks, recordChecks, registerChecks, runChecksElsewhere } from './register-tick.ts'

/**
 * How long one check may run before the thread is taken as lost (SEC-I Minor 4): five minutes. One check read 10,000 households in
 * 28.9 s (block 2's soak), so this is ten times that; the hour it waited before let a hung thread leave the checks undone for an hour.
 */
export const CHECK_ANSWER_BOUND_MS = 5 * 60_000
/**
 * Checks in a row whose snapshot found the house books behind the register (so they compared nothing) before the incident opens
 * (SEC-I Minor 3): each is retried at the next pass, said in the log; the fifth in a row is an incident, closed by the next check
 * that compares and passes.
 */
export const BEHIND_IN_A_ROW_LIMIT = 5
const behindInARow = new WeakMap<Db, number>()

/** What the thread answers for one check: what it found, as of `now`, and whether the house books were behind in its snapshot; or why it could not run. */
export type CheckAnswer = { now: number; ms: number; behind: number; verdict: ChecksVerdict } | { now: number; ms: number; error: string }

/**
 * Records one answer on the engine's connection, inside its pass. A break is always recorded; a pass only from a check that
 * compared the house books with the households' books (its snapshot had caught up). True when the answer counts as the hour's check.
 */
export function settleAnswer(db: Db, a: CheckAnswer): boolean {
  if ('error' in a) {
    recordChecks(db, a.now, failedChecks(new Error(a.error)))
    note(db, a.now, { where: 'checker', ok: false, breaks: 1, ms: a.ms, error: a.error.slice(0, 200) })
    return true
  }
  if (a.verdict.why !== null || a.behind === 0) {
    recordChecks(db, a.now, a.verdict)
    note(db, a.now, { where: 'checker', ok: a.verdict.why === null, breaks: a.verdict.count, ms: a.ms, ...(a.behind > 0 ? { behind: a.behind } : {}) })
  }
  if (a.behind > 0) {
    const n = (behindInARow.get(db) ?? 0) + 1
    behindInARow.set(db, n)
    if (n >= BEHIND_IN_A_ROW_LIMIT && a.verdict.why === null) {
      recordChecks(db, a.now, { count: 0, why: `the hourly checks compared nothing ${n} times in a row: in each snapshot the house books were behind the record of movements (${a.behind} step(s) the last time), so nothing was compared` })
      note(db, a.now, { where: 'checker', ok: false, breaks: 0, ms: a.ms, behind: a.behind, behindInARow: n })
    }
    checksDueAgain(db)
    return false
  }
  behindInARow.delete(db)
  return true
}
function note(db: Db, now: number, detail: Record<string, unknown>): void {
  try { audit(db, now, null, 'engine', 'engine.register-checks', null, detail) } catch { /* the store refuses it (a full disk): the incident is the record */ }
}

export class RegisterChecker implements ChecksRunner {
  private readonly db: Db
  private worker: Worker | null
  private running = false
  private runningSince = 0
  private readonly answers: CheckAnswer[] = []
  /** Checks this thread has finished, and of them those that compared nothing (the house books behind) and were made due again. */
  finished = 0
  behind = 0

  constructor(db: Db, path: string) {
    this.db = db
    this.worker = new Worker(new URL(import.meta.url), { workerData: { registerChecker: path } })
    this.worker.unref() // the engine's process ends when the engine does, whatever the thread is doing
    this.worker.on('message', (a: CheckAnswer) => { this.running = false; this.answers.push(a) })
    this.worker.on('error', (e: Error) => this.lost(e))
    this.worker.on('exit', (code: number) => { if (this.worker) this.lost(new Error(`the checker thread exited (${code})`)) })
    runChecksElsewhere(db, this)
  }

  request(now: number): boolean {
    if (!this.worker) return false
    if (this.running) {
      // a check unanswered for longer than one can take (SEC-I Minor 4): the thread is taken as lost, so the checks never stop without a word
      if (performance.now() - this.runningSince > CHECK_ANSWER_BOUND_MS) this.lost(new Error(`a check has not answered for ${Math.round(CHECK_ANSWER_BOUND_MS / 60_000)} minutes`))
      return false
    }
    this.running = true
    this.runningSince = performance.now()
    this.worker.postMessage({ now })
    return true
  }

  settle(db: Db): void {
    for (const a of this.answers.splice(0)) {
      this.finished++
      const counted = settleAnswer(db, a)
      if (!counted) this.behind++
      log('engine', 'error' in a || a.verdict.why !== null ? 'warn' : 'info', 'register checks', { where: 'checker', ms: a.ms, ...('error' in a ? { error: a.error.slice(0, 200) } : { breaks: a.verdict.count, ...(counted ? {} : { behind: a.behind, dueAgain: true }) }) })
    }
  }

  /** The thread failed or stopped answering: said, ended, the check under way due again, and the checks back in the engine's pass. */
  private lost(e: Error): void {
    const w = this.worker
    if (!w) return
    this.worker = null
    this.running = false
    void w.terminate()
    runChecksElsewhere(this.db, null)
    try { checksDueAgain(this.db) } catch { /* closing */ }
    log('engine', 'error', 'the register checker thread failed; the hourly checks run in the engine\'s pass again', { error: e.message.slice(0, 200) })
  }

  /** Ends the thread (the engine stops, or another engine took over). A check under way is abandoned: it only read. */
  close(): void {
    runChecksElsewhere(this.db, null)
    const w = this.worker
    this.worker = null
    if (w) void w.terminate()
  }
}

/**
 * The thread's own connection to the store (SEC-I Major 1): it only reads. No schema step (openDb's BEGIN IMMEDIATE, schema.sql and
 * schema-version upsert, which the engine has run already): the schema version is read and must be this build's, and SQLite itself
 * refuses every write on the connection (PRAGMA query_only). It opens while another connection holds the write lock (WAL).
 */
export function openCheckerDb(path: string): Db {
  const db = new Db(path)
  try {
    db.exec('PRAGMA query_only = ON')
    const have = db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', 'schema_version')?.value
    if (have !== SCHEMA_VERSION) throw new Error(`the store ${path} is at schema version ${have ?? 'none'}; this build reads version ${SCHEMA_VERSION}, so the checker thread does not read it`)
    return db
  } catch (e) { db.close(); throw e }
}

// ------------------------------------------------------------------------------------------------ the thread itself
if (!isMainThread && (workerData as { registerChecker?: string } | null)?.registerChecker) {
  const db = openCheckerDb((workerData as { registerChecker: string }).registerChecker)
  parentPort!.on('message', ({ now }: { now: number }) => {
    const t0 = performance.now()
    let answer: CheckAnswer
    // one snapshot for the whole check: while this cursor is open the connection reads the register, the house books and every
    // household's books as of one instant (SQLite's own handle: this thread runs on SQLite stores only)
    let pin: Iterator<unknown> | undefined
    try {
      pin = (db.raw as DatabaseSync).prepare(`SELECT value FROM meta WHERE key = 'schema_version'`).iterate() // inside the try: a failure is a failed check, never a lost thread
      pin.next()
      const r = registerChecks(db, now)
      answer = { now, ms: Math.round(performance.now() - t0), behind: r.behind, verdict: checksVerdict(r) }
    } catch (e) { answer = { now, ms: Math.round(performance.now() - t0), error: e instanceof Error ? e.message : String(e) } }
    finally { pin?.return?.() }
    parentPort!.postMessage(answer)
  })
}
