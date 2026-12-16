/**
 * The READ side of the persistent public-key pins (R17 CUSTODY round 4; the write side is `pin-writer.ts`, run only by the supervisor's command).
 *
 * What protects the pins, and what does not. The file is an append-only hash chain, but the chain is UNKEYED SHA-256: anyone who can write the file can rebuild it from the
 * start. So the chain only catches accidents and clumsy edits. What catches a rebuild is the ANCHOR (`<file>.anchor`): the chain's length and head hash, SIGNED with an
 * Ed25519 key that only the supervisor's command holds. The runtime holds the anchor's PUBLIC key (`anchorPublicKey`, from the build or the supervisor's configuration) and
 * refuses a file whose anchor is missing, was signed by another key, or does not match the chain (a rebuilt chain, or the last lines cut off). The runtime cannot write pins at
 * all: this class has no write method (only `PinStore.memory()`, for tests and paper, has `record`).
 * WHAT HOLDS UNTIL THE PLATFORM LANE'S SEPARATE USERS LAND (`qedapp` for the API, `qedoutbox` for the worker, on claude/r14 soon): the runtime and the supervisor's command run as
 * the same operating-system user on this machine, so the anchor's signing key is only as private as the file that holds it. Keep it off the machine that runs the API (the
 * supervisor runs the command from an operator's computer) or at least outside the API's reach; once `qedapp` cannot write the pin folder or read the signing key, the anchor is
 * a real barrier. Say so to the owner; do not call the pins tamper-proof before then.
 * THE ANCHOR KEY IS A BUILD CONSTANT (`PIN_ANCHOR_PUBLIC_KEY`, key-statement.ts), null today, never configuration: a key read from a file the API's user can write would let that user
 * rebuild the chain, sign their own anchor and swap the key. WHILE IT IS NULL the anchor is NOT checked outside live and live does not open: pins are protected against ACCIDENTAL change,
 * not against the API's own user, until the anchor key is built in. (`anchorPublicKey` and `trustRoot` below are for tests; a scan fails any other non-test file that sets them.)
 * LIVE: the store opens only with the key ceremony's signed key statement verified against the trust root compiled into the build (`key-statement.ts`), and until that exists
 * live refuses. A pin whose key is not in the statement is refused at check.
 */
import { createHash, createPublicKey, verify as edVerify } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { KEY_CEREMONY_TRUST_ROOT, PIN_ANCHOR_PUBLIC_KEY, verifyKeyStatement } from './key-statement.ts'
import type { PinCheck, Pins } from './pins.ts'
import { custodyFailure } from './types.ts'

export interface PinEvents {
  audit(action: 'custody.pin.recorded' | 'custody.pin.changed' | 'custody.pin.refused', detail: Record<string, unknown>): void
  incident(i: { keyRef: string; kind: 'key_changed' }): void
}
export interface Line { seq: number; kind: 'pin' | 'change'; keyRef: string; publicKeyHex: string; at: number; reason: string; operator?: string; prev: string; hash: string; statementSeq?: number }
export const GENESIS = '0'.repeat(64)
export const hashOf = (l: Omit<Line, 'hash'>): string => createHash('sha256').update(JSON.stringify(l)).digest('hex')
export const anchorPayload = (seq: number, head: string): Buffer => Buffer.from(JSON.stringify({ seq, head }))
export const anchorPath = (path: string): string => `${path}.anchor`

/** Read the chain and check every link. Throws if an edited or removed line breaks it. */
export function readChain(path: string): Line[] {
  const lines: Line[] = []
  if (!existsSync(path)) return lines
  let prev = GENESIS
  for (const raw of readFileSync(path, 'utf8').split('\n').filter(Boolean)) {
    let l: Line
    try { l = JSON.parse(raw) as Line } catch { throw new Error(`The pin file ${path} is not valid: the hash chain cannot be read.`) }
    const { hash, ...rest } = l
    if (l.prev !== prev || l.seq !== lines.length || hashOf(rest) !== hash) throw new Error(`The pin file ${path} fails its hash chain at line ${lines.length + 1}: it was edited or a line was removed.`)
    lines.push(l); prev = hash
  }
  return lines
}
/** The signed anchor must exist and match the chain's length and head, under the given public key. */
export function checkAnchor(path: string, lines: readonly Line[], anchorPublicKeyHex: string): void {
  const refuse = (why: string): never => { throw new Error(`The pin file ${path} fails its signed anchor (${why}): it was rebuilt, cut back or its anchor replaced.`) }
  const ap = anchorPath(path)
  const head = lines.at(-1)?.hash ?? GENESIS
  if (!existsSync(ap)) { if (lines.length === 0) return; return refuse('no anchor file') }
  let a: { seq?: unknown; head?: unknown; signature?: unknown }
  try { a = JSON.parse(readFileSync(ap, 'utf8')) as typeof a } catch { return refuse('unreadable') }
  if (typeof a.seq !== 'number' || typeof a.head !== 'string' || typeof a.signature !== 'string') return refuse('malformed')
  try {
    const key = createPublicKey({ key: Buffer.from(anchorPublicKeyHex, 'hex'), format: 'raw-public', asymmetricKeyType: 'ed25519' })
    if (!edVerify(null, anchorPayload(a.seq, a.head), key, Buffer.from(a.signature, 'hex'))) return refuse('signature')
  } catch { return refuse('signature') }
  if (a.seq !== lines.length || a.head !== head) return refuse('length or head differ from the chain')
}

export class PinStore implements PinCheck {
  private readonly current = new Map<string, string>()
  private readonly ev: PinEvents
  private readonly statementKeys: Readonly<Record<string, string>> | undefined
  /** Only a memory store (tests, paper) can record. A store opened on a file cannot. */
  record?: (keyRef: string, publicKeyHex: string, reason: string) => void

  private constructor(lines: readonly Line[], ev: PinEvents, statementKeys: Readonly<Record<string, string>> | undefined) {
    this.ev = ev; this.statementKeys = statementKeys
    for (const l of lines) this.current.set(l.keyRef, l.publicKeyHex)
  }

  static open(path: string, o: { anchorPublicKey?: string; audit?: PinEvents['audit']; incident?: PinEvents['incident']; live?: boolean; statement?: unknown; trustRoot?: string | null }): PinStore {
    let statementKeys: Readonly<Record<string, string>> | undefined
    const anchorKey = o.anchorPublicKey ?? PIN_ANCHOR_PUBLIC_KEY
    if (o.live) {
      const root = o.trustRoot === undefined ? KEY_CEREMONY_TRUST_ROOT : o.trustRoot
      if (root === null) throw new Error('Live refuses to open the pins: this build has no key-ceremony trust root yet (the post-quantum lane\'s key ceremony provides one).')
      const st = verifyKeyStatement(o.statement, root)
      statementKeys = st.keys
      if (!anchorKey) throw new Error('Live opens the pins only with the anchor public key built into this build, and this build has none yet: the signed anchor is what catches a rebuilt chain.')
      const newest = Math.max(0, ...readChain(path).map((l) => l.statementSeq ?? 0))
      if (st.seq < newest) throw new Error('This key statement is older than one the pins were already written under: a replay is refused.')
    }
    const lines = readChain(path)
    if (anchorKey) checkAnchor(path, lines, anchorKey)
    return new PinStore(lines, { audit: o.audit ?? (() => undefined), incident: o.incident ?? (() => undefined) }, statementKeys)
  }
  /** A store that is not kept (tests, and paper before a key ceremony): same checks, and it can `record` (the sealed-file custodian pins what it generates). */
  static memory(o: { audit?: PinEvents['audit']; incident?: PinEvents['incident'] } = {}): PinStore {
    const s = new PinStore([], { audit: o.audit ?? (() => undefined), incident: o.incident ?? (() => undefined) }, undefined)
    s.record = (keyRef, publicKeyHex) => { const have = s.current.get(keyRef); if (have !== undefined && have !== publicKeyHex) s.refuse(keyRef); s.current.set(keyRef, publicKeyHex) }
    return s
  }

  snapshot(): Pins { return Object.fromEntries(this.current) }
  check(keyRef: string, publicKeyHex: string, o: { required: boolean }): void {
    const pin = this.current.get(keyRef)
    if (pin === undefined) { if (o.required) throw custodyFailure('refused', 'unpinned', `No public key is pinned for ${keyRef}: it signs nothing until the key ceremony has recorded one.`); return }
    if (this.statementKeys !== undefined && this.statementKeys[keyRef] !== pin) throw custodyFailure('refused', 'unpinned', `${keyRef}: the pin is not in the key ceremony's signed key statement, so live does not use it.`)
    if (pin !== publicKeyHex) this.refuse(keyRef)
  }
  private refuse(keyRef: string): never {
    this.ev.incident({ keyRef, kind: 'key_changed' })
    this.ev.audit('custody.pin.refused', { keyRef })
    throw custodyFailure('refused', 'key_changed', `The key behind ${keyRef} is not the key pinned for it: nothing was signed or accepted, and an incident was raised.`)
  }
}
