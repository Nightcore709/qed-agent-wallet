/**
 * The PKCS #11 custodian (R17 CUSTODY lane; ADR-3 key custody port): signs with keys held by a PKCS #11 token: SoftHSM 2.7.0 in tests, a hardware module in
 * live (the same call, a different library path in the operator's configuration). Read 10 Dec 2026: OASIS PKCS #11 Base Specification v3.0
 * (https://docs.oasis-open.org/pkcs11/pkcs11-base/v3.0/os/pkcs11-base-v3.0-os.html: C_Initialize, C_Login, C_GenerateKeyPair, C_SignInit, C_Sign,
 * CKA_SENSITIVE, CKA_EXTRACTABLE; mechanisms CKM_EC_EDWARDS_KEY_PAIR_GEN and CKM_EDDSA of v3.0, CKM_ECDSA_SHA256 of v2.40) and SoftHSM 2.7.0 (`strings` of
 * libsofthsm2.so: CKM_EDDSA and CKM_EC_EDWARDS_KEY_PAIR_GEN present, no ML-DSA, ML-KEM or SLH-DSA mechanism).
 *
 * Each call runs `pkcs11-helper.ts` as a child process (see there): the PIN goes over its standard input, a crash or a hang ends only the child (a 15 s limit
 * kills it), and the answer is parsed strictly. Algorithms: Ed25519 and ECDSA P-256 (what SoftHSM 2.7.0 and a hardware module hold); ML-DSA is NOT held here:
 * a request to generate or sign with it is refused with `wrong_algorithm`, never faked (ADR-6's ML-DSA half goes to the sealed file or a cloud key service).
 */
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { type Algorithm, assertKeyRef, contextOf, isAlgorithm, isKeyRef, messageOf, verifySignature, verifyVia } from './algorithms.ts'
import type { Keyed } from '../ports/common.ts'
import { assertPurpose, checkPin, type PinSource, requirePinned, type Purposes } from './pins.ts'
import { type Custodian, custodyFailure, type PublicKeyInfo, sha256Hex, type SignListener } from './types.ts'

const HELPER = fileURLToPath(new URL('./pkcs11-helper.ts', import.meta.url))
export const HELPER_TIMEOUT_MS = 15_000

export interface Pkcs11Config {
  /** The PKCS #11 module (a path in the operator's configuration, never taken from a request). */
  readonly library: string
  /** The token's label. */
  readonly token: string
  /** The user PIN, read when needed: a function, so that a configuration object that is logged or serialised does not carry it. */
  readonly pin: () => string
  /** The only environment the library is given besides PATH: SoftHSM's configuration file (a test token's store). */
  readonly softhsmConf?: string
  /** The expected public key of each reference (review M1): a signature is accepted only from the pinned key. */
  readonly pins?: PinSource
  /** When given, a reference signs only messages with its purpose's prefix (review M4). */
  readonly purposes?: Purposes
}
const HOLDS: readonly Algorithm[] = ['ed25519', 'ecdsa-p256']

interface Answer { ok: boolean; code?: string; message?: string; algorithm?: Algorithm; publicKeyHex?: string; signatureHex?: string; extractable?: boolean }

export class Pkcs11Custodian implements Custodian {
  readonly kind = 'pkcs11' as const
  private readonly cfg: Pkcs11Config
  private readonly onSign: SignListener | undefined
  private readonly now: () => number
  /** Set by a wrong PIN: every later call is refused without asking the token again (a locked token is never tried against). An operator clears it by making a new custodian. */
  private denied = false
  constructor(cfg: Pkcs11Config, onSign?: SignListener, now: () => number = Date.now) { this.cfg = cfg; this.onSign = onSign; this.now = now }

  private call(req: Record<string, unknown>): Promise<Answer> {
    if (this.denied) return Promise.reject(custodyFailure('refused', 'denied', 'The token refused the PIN earlier: nothing is tried again until an operator restarts this custodian.'))
    return new Promise((resolve, reject) => {
      const env: Record<string, string> = { PATH: process.env.PATH ?? '/usr/bin:/bin' }
      if (this.cfg.softhsmConf) env.SOFTHSM2_CONF = this.cfg.softhsmConf
      const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', HELPER], { env, stdio: ['pipe', 'pipe', 'ignore'] })
      let out = ''
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(custodyFailure('in-doubt', 'unavailable', 'The PKCS #11 helper did not answer in time and was stopped.')) }, HELPER_TIMEOUT_MS)
      child.stdout.on('data', (c: Buffer) => { out += c.toString('utf8'); if (out.length > 20_000) child.kill('SIGKILL') })
      child.on('error', () => { clearTimeout(timer); reject(custodyFailure('refused', 'unavailable', 'The PKCS #11 helper could not be started.')) })
      child.on('close', (code) => {
        clearTimeout(timer)
        try { const a = JSON.parse(out) as Answer; if (typeof a.ok !== 'boolean') throw new Error('shape'); resolve(a) } catch { reject(custodyFailure('in-doubt', 'unavailable', `The PKCS #11 helper ended (${code}) without a usable answer.`)) }
      })
      child.stdin.on('error', () => { /* the child ended first: close handles it */ })
      child.stdin.end(JSON.stringify({ library: this.cfg.library, token: this.cfg.token, pin: this.cfg.pin(), ...req }))
    })
  }
  private fail(a: Answer): never {
    const code = a.code
    if (code === 'unknown_key') throw custodyFailure('refused', 'unknown_key', 'The token holds no such key.')
    if (code === 'key_exists') throw custodyFailure('refused', 'key_exists', 'The token already holds a key under that reference; it is never replaced.')
    if (code === 'denied') { this.denied = true; throw custodyFailure('refused', 'denied', 'The token did not accept the PIN.') }
    if (code === 'no_token') throw custodyFailure('refused', 'unavailable', 'The token was not found.')
    throw custodyFailure('in-doubt', 'unavailable', 'The token failed the request.')
  }

  /** The live start check (ADR-1 decision 8), failing CLOSED: the token answers, every key is there as the algorithm expected, matches its pin when it has one, and cannot be read out. Any difference throws. */
  async check(expect: readonly { keyRef: string; algorithm: Algorithm }[]): Promise<{ tokenFound: true; keys: { keyRef: string; algorithm: Algorithm; publicKeyHex: string }[] }> {
    const a = await this.call({ op: 'check' }); if (!a.ok) this.fail(a)
    const keys: { keyRef: string; algorithm: Algorithm; publicKeyHex: string }[] = []
    for (const e of expect) {
      assertKeyRef(e.keyRef)
      const k = await this.call({ op: 'publicKey', keyLabel: e.keyRef }); if (!k.ok) this.fail(k)
      if (k.algorithm !== e.algorithm) throw custodyFailure('refused', 'wrong_algorithm', `${e.keyRef} is a ${k.algorithm} key on the token, not ${e.algorithm}.`)
      if (k.extractable !== false) throw custodyFailure('refused', 'denied', `The token would give out the private key of ${e.keyRef}.`)
      checkPin(this.cfg.pins, e.keyRef, k.publicKeyHex!, { required: true })
      keys.push({ keyRef: e.keyRef, algorithm: k.algorithm, publicKeyHex: k.publicKeyHex! })
    }
    return { tokenFound: true, keys }
  }

  async generate(keyRef: string, algorithm: Algorithm): Promise<PublicKeyInfo> {
    try { assertKeyRef(keyRef) } catch (e) { throw custodyFailure('refused', 'bad_request', (e as Error).message) }
    if (!isAlgorithm(algorithm) || !HOLDS.includes(algorithm)) throw custodyFailure('refused', 'wrong_algorithm', 'A PKCS #11 token (SoftHSM 2.7.0 here) holds Ed25519 and ECDSA P-256 keys; it has no ML-DSA mechanism, and it is never faked.')
    const a = await this.call({ op: 'generate', keyLabel: keyRef, algorithm }); if (!a.ok) this.fail(a)
    if (a.extractable) throw custodyFailure('refused', 'denied', 'The token would give out the private key: the key was made and must be destroyed by the operator.')
    return { keyRef, algorithm: a.algorithm!, publicKeyHex: a.publicKeyHex! }
  }

  async publicKey(keyRef: string): Promise<PublicKeyInfo> {
    if (!isKeyRef(keyRef)) throw custodyFailure('refused', 'bad_request', 'That is not a key reference.')
    const a = await this.call({ op: 'publicKey', keyLabel: keyRef }); if (!a.ok) this.fail(a)
    checkPin(this.cfg.pins, keyRef, a.publicKeyHex!, { required: false })
    return { keyRef, algorithm: a.algorithm!, publicKeyHex: a.publicKeyHex! }
  }

  async verify(req: { keyRef: string; messageHex: string; signatureHex: string; contextHex?: string }): Promise<{ readonly valid: boolean }> {
    return verifyVia((r) => this.publicKey(r), req, false, (code, m) => custodyFailure('refused', code, m))
  }

  async sign(req: Keyed<{ keyRef: string; messageHex: string; contextHex?: string }>): Promise<{ readonly signatureHex: string }> {
    try { if (contextOf(req.contextHex).length > 0) throw custodyFailure('refused', 'context_unsupported', 'A PKCS #11 token here holds no ML-DSA key and has no context string: it does not sign with an empty one instead.') } catch (e) { if ((e as { name?: string }).name === 'CallFailure') throw e; throw custodyFailure('refused', 'bad_request', (e as Error).message) }
    if (!isKeyRef(req.keyRef)) throw custodyFailure('refused', 'bad_request', 'That is not a key reference.')
    let message: Buffer
    try { message = messageOf(req.messageHex) } catch (e) { throw custodyFailure('refused', 'bad_request', (e as Error).message) }
    if (this.cfg.purposes) assertPurpose(req.keyRef, message, this.cfg.purposes)
    requirePinned(this.cfg.pins, req.keyRef) // a key with no pin signs nothing
    const a = await this.call({ op: 'sign', keyLabel: req.keyRef, messageHex: req.messageHex }); if (!a.ok) this.fail(a)
    // the key that signed must be the PINNED key (not merely the key the same answer names), and the signature must verify under it
    checkPin(this.cfg.pins, req.keyRef, a.publicKeyHex!, { required: true })
    if (!verifySignature(a.algorithm!, a.publicKeyHex!, message, a.signatureHex!)) throw custodyFailure('refused', 'tampered', 'The token returned a signature that does not verify under its own public key.')
    this.onSign?.({ custodian: 'pkcs11', keyRef: req.keyRef, algorithm: a.algorithm!, idempotencyKey: req.idempotencyKey, messageSha256: sha256Hex(message), at: this.now() })
    return { signatureHex: a.signatureHex! }
  }
}
