/**
 * The WRITE side of the pins (R17 CUSTODY round 4): run only by the supervisor's deliberate command (`scripts/custody-pins.ts`), never by the API or the worker. One writer at
 * a time: a lock file (`<file>.lock`, holding the writer's process id) is taken with O_EXCL; a second writer is refused while the first lives, and a lock left by a process
 * that is gone is taken over. Every append is made after re-reading and re-verifying the chain and its signed anchor under the lock, so two writers can never fork the chain,
 * and a writer refuses to extend a chain whose anchor does not match. Each append re-signs the anchor with the supervisor's Ed25519 key. In live a pin is written only
 * when its key is in the key ceremony's verified statement. A crash between the line and its anchor leaves a file the readers refuse (anchor mismatch): an operator inspects it
 * (the audit trail has every line) and re-runs; there is no automatic repair, on purpose.
 */
import { createPrivateKey, createPublicKey, sign as edSign, type KeyObject } from 'node:crypto'
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { replacePrivateFile } from '../keys.ts'
import { acquireLock } from './lock.ts'
import { KEY_CEREMONY_TRUST_ROOT, verifyKeyStatement } from './key-statement.ts'
import { anchorPath, anchorPayload, checkAnchor, GENESIS, hashOf, type Line, type PinEvents, readChain } from './pin-store.ts'
import { custodyFailure } from './types.ts'

/**
 * The signing key's file. It lives on the OPERATOR'S computer (or the supervisor's own account), never on the host account that runs the API, and is mode 0400: this refuses a looser mode
 * before reading it, so a file that the group or others can read is never used to sign a pin anchor.
 */
export function loadSigningKey(path: string): KeyObject {
  if ((statSync(path).mode & 0o377) !== 0) throw new Error('The pin signing key file must be mode 0400 (read by its owner only): refusing to sign with it.')
  return createPrivateKey(readFileSync(path))
}
const HEX = /^[0-9a-f]{64,4000}$/

export class PinWriter {
  private readonly path: string
  private readonly key: KeyObject
  private readonly audit: PinEvents['audit']
  private readonly now: () => number
  private readonly statementKeys: Readonly<Record<string, string>> | undefined
  private release: (() => void) | null = null
  private maxSeq = 0

  private constructor(path: string, key: KeyObject, audit: PinEvents['audit'], now: () => number, statementKeys: Readonly<Record<string, string>> | undefined) {
    this.path = path; this.key = key; this.audit = audit; this.now = now; this.statementKeys = statementKeys
  }

  static open(path: string, o: { signingKey: KeyObject; audit: PinEvents['audit']; now?: () => number; live?: boolean; statement?: unknown; trustRoot?: string | null }): PinWriter {
    let statementKeys: Readonly<Record<string, string>> | undefined
    let seq = 0
    if (o.live) {
      const root = o.trustRoot === undefined ? KEY_CEREMONY_TRUST_ROOT : o.trustRoot
      if (root === null) throw new Error('Live pins are written only with a key-ceremony trust root, and this build has none yet.')
      const st = verifyKeyStatement(o.statement, root)
      statementKeys = st.keys; seq = st.seq
    }
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const lock = acquireLock(`${path}.lock`)
    if (!lock) throw new Error('Another pin writer holds this file: one writer at a time.')
    const w = new PinWriter(path, o.signingKey, o.audit, o.now ?? Date.now, statementKeys)
    w.release = () => lock.release()
    try {
      const lines = w.verify()
      w.maxSeq = Math.max(0, ...lines.map((l) => l.statementSeq ?? 0))
      if (statementKeys !== undefined && seq < w.maxSeq) throw new Error('This key statement is older than one the pins were already written under: a replay is refused.')
      w.seq = seq
    } catch (e) { w.close(); throw e }
    return w
  }

  private verify(): Line[] {
    const lines = readChain(this.path)
    checkAnchor(this.path, lines, createPublicKey(this.key).export({ format: 'raw-public' }).toString('hex'))
    return lines
  }
  private seq = 0
  close(): void { this.release?.(); this.release = null }

  private ceremony(keyRef: string, hex: string): void {
    if (!HEX.test(hex)) throw custodyFailure('refused', 'bad_request', 'A pin is a lower-case hex public key.')
    if (this.statementKeys !== undefined && this.statementKeys[keyRef] !== hex) throw custodyFailure('refused', 'unpinned', `${keyRef}: this key is not in the key ceremony's signed key statement, so it cannot be pinned in live.`)
  }
  private append(lines: Line[], kind: Line['kind'], keyRef: string, publicKeyHex: string, reason: string, operator?: string): void {
    const prev = lines.at(-1)?.hash ?? GENESIS
    const rest: Omit<Line, 'hash'> = { seq: lines.length, kind, keyRef, publicKeyHex, at: this.now(), reason, ...(operator ? { operator } : {}), ...(this.seq > 0 ? { statementSeq: this.seq } : {}), prev }
    const l: Line = { ...rest, hash: hashOf(rest) }
    appendFileSync(this.path, `${JSON.stringify(l)}\n`, { mode: 0o600 }); chmodSync(this.path, 0o600)
    const seq = lines.length + 1
    replacePrivateFile(anchorPath(this.path), Buffer.from(JSON.stringify({ seq, head: l.hash, signature: edSign(null, anchorPayload(seq, l.hash), this.key).toString('hex') })))
  }
  /** The first pin of a reference. The same key again is a no-op; another key is refused: changing a pin is `change`. */
  record(keyRef: string, publicKeyHex: string, reason: string): void {
    this.ceremony(keyRef, publicKeyHex)
    const lines = this.verify()
    const have = [...lines].reverse().find((l) => l.keyRef === keyRef)?.publicKeyHex
    if (have === publicKeyHex) return
    if (have !== undefined) throw custodyFailure('refused', 'key_changed', `${keyRef} is already pinned to another key: changing a pin is the deliberate \`change\` command.`)
    this.append(lines, 'pin', keyRef, publicKeyHex, reason)
    this.audit('custody.pin.recorded', { keyRef, publicKeyHex, reason })
  }
  /** The deliberate command: a named operator, a reason, an audit row naming the old and the new key. */
  change(keyRef: string, publicKeyHex: string, o: { operator: string; reason: string }): void {
    if (!o.operator.trim() || !o.reason.trim()) throw custodyFailure('refused', 'bad_request', 'Changing a pin needs an operator and a reason.')
    this.ceremony(keyRef, publicKeyHex)
    const lines = this.verify()
    const from = [...lines].reverse().find((l) => l.keyRef === keyRef)?.publicKeyHex
    if (from === undefined) throw custodyFailure('refused', 'unpinned', `${keyRef} has no pin to change.`)
    this.append(lines, 'change', keyRef, publicKeyHex, o.reason, o.operator)
    this.audit('custody.pin.changed', { keyRef, from, to: publicKeyHex, operator: o.operator, reason: o.reason })
  }
  static exists(path: string): boolean { return existsSync(path) }
}
