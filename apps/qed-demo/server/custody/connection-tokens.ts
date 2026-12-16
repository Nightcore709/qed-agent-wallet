/**
 * The store for a bank link's access and refresh tokens (R17 CUSTODY round 3, for the BANKING lane: bank-link and account-aggregator providers issue per-household tokens,
 * and some rotate on EVERY use). Named "tokens" because the repository's ignore rules hide file names with "secret" or "credential" in them.
 *
 *   - Each token is sealed under the keyring (purpose `wallet-secret`, injected as a `Sealer`), its context (AAD) bound to household, provider, connection AND generation, so a
 *     copy under another household, provider, connection or generation does not open.
 *   - Rotation is safe: the NEW generation is written (a temporary file, flushed, renamed: atomic) and committed BEFORE the old is dropped; `read` takes the highest generation
 *     that opens. A crash between the two leaves both (the newer is read); a torn or corrupt newer file falls back to the older. There is never a moment with none.
 *   - `remove` (consent withdrawn, connection removed) and `removeHousehold` overwrite each generation with zeros, then delete it and its folders: nothing readable is left.
 *   - RE-CONSENT: if a provider rotated a token and QED never stored the new one (a crash after the provider answered and before `rotate` committed, or a lost answer), the stored
 *     token is dead and no call can recover the new one. The connection is marked needs-reconsent by the BANKING lane, `remove` clears it, and the household is asked to link the bank
 *     again (a new consent, a new first token by `put`). Nothing here guesses or retries with an old token.
 *   - The token is never in an error, a log line, an outbox row or a hint: errors are fixed words and carry ids only; the outbox carries a `TokenRef` (ids), never a token;
 *     an object of this module serialises to nothing of value.
 *   - Only the outbox worker reads: `read` needs a `ReadGrant`, which `outboxWorkerGrant('outbox-worker')` gives and nothing else does, and a scan (connection-tokens.test.ts)
 *     fails any non-test importer other than the worker and the connections flow. The framework strips adapter secrets from every other process.
 */
import { createHash } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, openSync, readdirSync, readFileSync, rmdirSync, statSync, unlinkSync, writeSync } from 'node:fs'
import { acquireLock } from './lock.ts'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { ensurePrivateFolder, replacePrivateFile } from '../keys.ts'
import type { Sealer } from './types.ts'

export interface TokenRef { readonly household: string; readonly provider: string; readonly connection: string }
declare const grant: unique symbol
export interface ReadGrant { readonly [grant]: true }
const G = Object.freeze({}) as ReadGrant
/**
 * The worker's capability to read: the role name AND the operating-system user the worker runs as (`qedoutbox` once the platform lane's separate users land; the supervisor passes
 * it). The real barrier is the OS: the store's folder is mode 700 and checked to belong to the running user, so another user (`qedapp`, the API) cannot enter it whatever it calls itself.
 * Until that separation lands, API and worker share one user here and this check is a convention that the scan and the folder mode back; say so to the owner.
 * The API never reads OR writes: the first token comes from the worker's own token exchange, and a withdrawal reaches the worker as a command, so the whole module is the worker's.
 */
export function outboxWorkerGrant(role: string, o: { workerUser: string }): ReadGrant {
  if (role !== 'outbox-worker' || userInfo().username !== o.workerUser) throw new TokenError('not_worker', 'Only the outbox worker reads connection tokens.')
  return G
}

export type TokenErrorCode = 'busy' | 'bad_ref' | 'bad_token' | 'exists' | 'no_token' | 'tampered' | 'not_worker'
export class TokenError extends Error { readonly code: TokenErrorCode; constructor(code: TokenErrorCode, message: string) { super(message); this.name = 'TokenError'; this.code = code } }

const HOUSEHOLD = /^[A-Za-z0-9_-]{1,64}$/, PROVIDER = /^[a-z][a-z0-9-]{1,31}$/, CONNECTION = /^[A-Za-z0-9_.:-]{1,128}$/
function check(r: TokenRef): void { if (!HOUSEHOLD.test(r.household) || !PROVIDER.test(r.provider) || !CONNECTION.test(r.connection)) throw new TokenError('bad_ref', 'A token is named by a household, a provider and a connection, in their documented forms.') }
const h = (s: string): string => createHash('sha256').update(`qed/connection-token/name/v1:${s}`).digest('hex').slice(0, 32)
const contextOf = (r: TokenRef, gen: number): string => `qed/connection-token/v1:${r.household}:${r.provider}:${r.connection}:${gen}`
const MAX_TOKEN = 8192

export type Step = 'new-committed' | 'old-dropped'
export class ConnectionTokens {
  private readonly dir: string
  private readonly sealer: Sealer
  private readonly onStep: ((s: Step, r: TokenRef) => void) | undefined
  constructor(o: { dir: string; sealer: Sealer; onStep?: (s: Step, r: TokenRef) => void }) { this.dir = o.dir; this.sealer = o.sealer; this.onStep = o.onStep }
  toJSON(): Record<string, never> { return {} }
  [Symbol.for('nodejs.util.inspect.custom')](): string { return 'ConnectionTokens {}' }

  private folder(r: TokenRef): string { return join(this.dir, h(r.household), h(`${r.provider}|${r.connection}`)) }
  private gens(r: TokenRef): number[] {
    const f = this.folder(r)
    return existsSync(f) ? readdirSync(f).map((n) => /^(\d{10})\.tok$/.exec(n)?.[1]).filter((x): x is string => x !== undefined).map(Number).sort((a, b) => a - b) : []
  }
  private write(r: TokenRef, gen: number, token: string): void {
    const t = Buffer.from(token, 'utf8')
    try { replacePrivateFile(join(this.folder(r), `${String(gen).padStart(10, '0')}.tok`), this.sealer.encrypt(t, contextOf(r, gen))) } finally { t.fill(0) }
  }
  private valid(token: unknown): asserts token is string { if (typeof token !== 'string' || token.length < 1 || token.length > MAX_TOKEN || /[\u0000-\u001f]/.test(token)) throw new TokenError('bad_token', 'A token is 1 to 8,192 printable characters.') }

  /** The first token of a connection. An existing connection is rotated, never overwritten. */
  put(r: TokenRef, token: string): void {
    check(r); this.valid(token)
    if (this.gens(r).length > 0) throw new TokenError('exists', 'This connection already has a token: it is rotated, not replaced.')
    ensurePrivateFolder(this.dir, 'The connection token folder'); ensurePrivateFolder(join(this.dir, h(r.household)), 'The household folder'); ensurePrivateFolder(this.folder(r), 'The connection folder')
    this.write(r, 1, token)
  }
  /** Write the new token as the next generation and commit it, THEN drop the older ones. A crash between leaves the new one readable and the old one behind. */
  rotate(r: TokenRef, token: string): void {
    check(r); this.valid(token)
    const gens = this.gens(r)
    if (gens.length === 0) throw new TokenError('no_token', 'This connection has no token to rotate.')
    // ONE writer per connection: a lease lock (lock.ts): a file made with O_EXCL, never judged by a process id (ids are reused), taken over only past its lease by an atomic rename
    const lock = acquireLock(join(this.folder(r), '.lock'))
    if (!lock) throw new TokenError('busy', 'Another rotation of this connection is in progress.')
    try {
      const fresh = this.gens(r) // read again under the lock: the generation is the next after what is there NOW
      this.write(r, fresh.at(-1)! + 1, token)
      this.onStep?.('new-committed', r)
      this.dropOlder(r)
      this.onStep?.('old-dropped', r)
    } finally { lock.release() }
  }
  /** Clear the leftovers of a crashed rotation: every generation older than the newest that opens. */
  recover(r: TokenRef): void { check(r); this.dropOlder(r) }
  private dropOlder(r: TokenRef): void {
    const g = this.gens(r)
    const good = [...g].reverse().find((n) => this.opens(r, n))
    if (good === undefined) return
    for (const n of g) if (n < good) this.shred(join(this.folder(r), `${String(n).padStart(10, '0')}.tok`))
    for (const n of g) if (n > good) this.shred(join(this.folder(r), `${String(n).padStart(10, '0')}.tok`)) // a newer file that does not open is a torn write: gone
  }
  private opens(r: TokenRef, gen: number): boolean {
    try { this.sealer.decrypt(readFileSync(join(this.folder(r), `${String(gen).padStart(10, '0')}.tok`)), contextOf(r, gen)).fill(0); return true } catch { return false }
  }
  /** The newest token that opens. Only the outbox worker holds a grant. */
  read(r: TokenRef, _by: ReadGrant): string {
    check(r)
    const g = this.gens(r)
    if (g.length === 0) throw new TokenError('no_token', 'This connection has no token.')
    for (const n of [...g].reverse()) {
      try { const b = this.sealer.decrypt(readFileSync(join(this.folder(r), `${String(n).padStart(10, '0')}.tok`)), contextOf(r, n)); try { return b.toString('utf8') } finally { b.fill(0) } } catch { /* a torn or foreign generation: the next older one */ }
    }
    throw new TokenError('tampered', 'No token of this connection opens: it was changed, or belongs to another household, provider or connection.')
  }
  has(r: TokenRef): boolean { check(r); return this.gens(r).length > 0 }

  private shred(path: string): void {
    try { const n = statSync(path).size; const fd = openSync(path, 'r+'); try { writeSync(fd, Buffer.alloc(n)); fsyncSync(fd) } finally { closeSync(fd) } } catch { /* already gone */ }
    try { unlinkSync(path) } catch { /* already gone */ }
  }
  /** Consent withdrawn or the connection removed: every generation overwritten with zeros and deleted, with its folders. */
  remove(r: TokenRef): void {
    check(r)
    const f = this.folder(r)
    if (!existsSync(f)) return
    for (const n of readdirSync(f)) this.shred(join(f, n))
    try { rmdirSync(f) } catch { /* not empty: left for the sweep below */ }
    try { rmdirSync(join(this.dir, h(r.household))) } catch { /* other connections remain */ }
  }
  /** The household leaves: every connection's tokens. */
  removeHousehold(household: string): void {
    if (!HOUSEHOLD.test(household)) throw new TokenError('bad_ref', 'That is not a household id.')
    const hd = join(this.dir, h(household))
    if (!existsSync(hd)) return
    for (const c of readdirSync(hd)) { const cd = join(hd, c); for (const n of readdirSync(cd)) this.shred(join(cd, n)); rmdirSync(cd) }
    rmdirSync(hd)
  }
}
