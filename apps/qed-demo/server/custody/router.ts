/**
 * The custody router (R17 CUSTODY lane; answers ADR-6's open point 8 on custody): ONE `KeyCustodyPort` over several custodians, each key reference routed to
 * the custodian that holds it. A composite key is two references (`signer/<role>/ed25519`, `signer/<role>/ml-dsa-65`); the half that a hardware module cannot hold (SoftHSM 2.7.0
 * has no ML-DSA mechanism) is routed to a sealed file, and the other half to the HSM, so a forger needs both places (ADR-6 gate-list row 3). NOTE (round 4): AWS KMS cannot hold
 * the composite's ML-DSA half, because RFC 10073 signs it with a non-empty context and KMS `Sign` has no context parameter.
 *
 * What the router enforces, for every call, so that no custodian is ever used bare: the reference is routed (never a default); its PINNED public key (and the persistent pin
 * store, when given, which raises the incident); the message's purpose prefix and the purpose's own rule (VAPID claims); the route's REQUIRED CONTEXT (an ML-DSA route cannot be
 * built without a non-empty one, and an empty, missing or other context is refused in sign and verify); and the signature itself is verified here under the pinned key.
 *
 * Round 4: the only way out of this file is `CustodyRouter` and `buildCustody`, and what `buildCustody` returns is a router. Raw custodians are built inside it and held in a
 * module-private table, so no import path and no property of a router reaches one (router-only.test.ts holds that). Tests build custodians directly, which production code cannot.
 */
import type { Keyed } from '../ports/common.ts'
import type { KeyCustodyPort } from '../ports/key-custody.ts'
import { type Algorithm, contextOf, isKeyRef, messageOf, verifySignature, verifyVia } from './algorithms.ts'
import { assertPurpose, type PinCheck, type PinSource, type Purposes } from './pins.ts'
import { type Pkcs11Config, Pkcs11Custodian } from './pkcs11.ts'
import { SealedFileCustodian } from './sealed-file.ts'
import { custodyFailure, type PublicKeyInfo, type Sealer, type SignListener } from './types.ts'

/** `publicKeyHex` is the PINNED public key (review M1). `requiredContextHex`: an ML-DSA route REQUIRES a non-empty context (RFC 10073); no other algorithm has one. */
export interface Route { readonly keyRef: string; readonly algorithm: Algorithm; readonly publicKeyHex: string; readonly requiredContextHex?: string; readonly custodian: KeyCustodyPort }
type Validators = Readonly<Record<string, (keyRef: string, message: Buffer) => void>>
interface Inner { routes: Map<string, Route>; purposes: Purposes | undefined; pinStore: PinCheck | undefined; validators: Validators }
/** Module-private: a router's custodians are not a property of the router. */
const inner = new WeakMap<CustodyRouter, Inner>()

export class CustodyRouter implements KeyCustodyPort {
  /** `pinStore`: the persistent store (pin-store.ts) that decides and raises an incident; without it the routes' own pins decide. `validators`: per purpose, a check of the message before signing. */
  constructor(routes: readonly Route[], o: { purposes?: Purposes; pinStore?: PinCheck; validators?: Validators } = {}) {
    const map = new Map<string, Route>()
    for (const r of routes) {
      if (!isKeyRef(r.keyRef)) throw new Error(`"${r.keyRef}" is not a key reference.`)
      if (map.has(r.keyRef)) throw new Error(`${r.keyRef} is routed twice.`)
      if (r.algorithm === 'ml-dsa-65') { if (typeof r.requiredContextHex !== 'string' || r.requiredContextHex.length === 0 || contextOf(r.requiredContextHex).length === 0) throw new Error(`${r.keyRef}: an ML-DSA route requires a non-empty context (RFC 10073 signs with one).`) } else if (r.requiredContextHex !== undefined) throw new Error(`${r.keyRef}: only ML-DSA has a context string.`)
      map.set(r.keyRef, r)
    }
    inner.set(this, { routes: map, purposes: o.purposes, pinStore: o.pinStore, validators: o.validators ?? {} })
  }
  private get s(): Inner { return inner.get(this)! }
  private route(keyRef: string): Route {
    const r = this.s.routes.get(keyRef)
    if (!r) throw custodyFailure('refused', 'unknown_key', `No custodian is configured for ${String(keyRef)}.`)
    return r
  }
  async publicKey(keyRef: string): Promise<PublicKeyInfo> {
    const r = this.route(keyRef)
    const k = await r.custodian.publicKey(keyRef) as PublicKeyInfo
    if (this.s.pinStore) this.s.pinStore.check(keyRef, k.publicKeyHex, { required: true })
    if (k.publicKeyHex !== r.publicKeyHex) throw custodyFailure('refused', 'key_changed', `The key behind ${keyRef} is not the key pinned for it.`)
    if (k.algorithm !== r.algorithm) throw custodyFailure('refused', 'wrong_algorithm', `${keyRef} is configured as ${r.algorithm} and its custodian says ${k.algorithm}.`)
    return k
  }
  /** The route's required context, or a refusal: empty, missing and other contexts all fail where one is required. */
  private context(r: Route, contextHex: string | undefined): Buffer {
    let c: Buffer
    try { c = contextOf(contextHex) } catch (e) { throw custodyFailure('refused', 'bad_request', (e as Error).message) }
    if (r.requiredContextHex !== undefined && contextHex !== r.requiredContextHex) throw custodyFailure('refused', 'context_required', `${r.keyRef} signs and verifies only with its route's context.`)
    return c
  }
  /** Verified HERE, under the pinned key, with the context: the router does not ask a custodian to vouch for a signature. */
  async verify(req: { keyRef: string; messageHex: string; signatureHex: string; contextHex?: string }): Promise<{ readonly valid: boolean }> {
    const r = this.route(req.keyRef)
    this.context(r, req.contextHex)
    return verifyVia(async () => ({ algorithm: r.algorithm, publicKeyHex: r.publicKeyHex }), req, true, (code, m) => custodyFailure('refused', code, m))
  }
  async sign(req: Keyed<{ keyRef: string; messageHex: string; contextHex?: string }>): Promise<{ readonly signatureHex: string }> {
    const r = this.route(req.keyRef)
    let message: Buffer
    try { message = messageOf(req.messageHex) } catch (e) { throw custodyFailure('refused', 'bad_request', (e as Error).message) }
    const context = this.context(r, req.contextHex)
    assertPurpose(req.keyRef, message, this.s.purposes) // a reference signs only its own purpose's messages (review M4)
    this.s.validators[req.keyRef.split('/')[0]!]?.(req.keyRef, message) // and the purpose's own rule for what the message may say (VAPID: the claims)
    await this.publicKey(req.keyRef) // the pinned key and the algorithm are proved before a signature is asked for
    const s = await r.custodian.sign(req)
    if (!verifySignature(r.algorithm, r.publicKeyHex, message, s.signatureHex, context)) throw custodyFailure('refused', 'tampered', `The signature for ${req.keyRef} does not verify under its pinned key.`)
    return s
  }
  /** The live start check (ADR-1 decision 8): the service answers and holds each signing key as configured. Returns what it found; throws on the first failure. */
  async check(): Promise<PublicKeyInfo[]> {
    const out: PublicKeyInfo[] = []
    for (const keyRef of this.s.routes.keys()) out.push(await this.publicKey(keyRef))
    return out
  }
}

/** What `buildCustody` is told, per key reference. The raw custodians it makes never leave this file. */
interface Common { readonly keyRef: string; readonly algorithm: Algorithm; readonly publicKeyHex: string; readonly requiredContextHex?: string }
export type RouteSpec =
  | (Common & { readonly kind: 'sealed-file'; readonly dir: string; readonly sealer: Sealer; readonly pins: PinSource })
  | (Common & { readonly kind: 'pkcs11'; readonly config: Pkcs11Config })
  /** A custodian someone else built and handed over as a PORT only (the cloud key service from the worker's registry). */
  | (Common & { readonly kind: 'external'; readonly port: KeyCustodyPort })

/** The ONLY factory: the answer is a `CustodyRouter`, never a custodian. */
export function buildCustody(specs: readonly RouteSpec[], o: { purposes?: Purposes; pinStore?: PinCheck; validators?: Validators; onSign?: SignListener } = {}): CustodyRouter {
  const routes: Route[] = specs.map((s) => {
    const custodian: KeyCustodyPort = s.kind === 'sealed-file' ? new SealedFileCustodian({ dir: s.dir, sealer: s.sealer, pins: s.pins, ...(o.onSign ? { onSign: o.onSign } : {}) })
      : s.kind === 'pkcs11' ? new Pkcs11Custodian(s.config, o.onSign) : s.port
    return { keyRef: s.keyRef, algorithm: s.algorithm, publicKeyHex: s.publicKeyHex, ...(s.requiredContextHex === undefined ? {} : { requiredContextHex: s.requiredContextHex }), custodian }
  })
  return new CustodyRouter(routes, { ...(o.purposes ? { purposes: o.purposes } : {}), ...(o.pinStore ? { pinStore: o.pinStore } : {}), ...(o.validators ? { validators: o.validators } : {}) })
}
