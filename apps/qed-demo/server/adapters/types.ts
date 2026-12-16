/**
 * What an adapter module is (R17, ADR-3 section 1 and amendments A1 to A7). One folder per provider, `server/adapters/<id>/`:
 *
 *   index.ts   exports `adapter: AdapterModule`: the provider's implementation of one or more ports, written to the provider's official
 *              specification (the page and the date read are cited at the top of the file). It makes calls; it is therefore importable only
 *              by the worker (server/outbox-worker.ts) and by tests (server/adapters/boundary.test.ts holds that).
 *   hook.ts    exports `hook: HookVerifier`, when the provider sends webhooks. Pure: it reads bytes and headers and makes no call, so the API
 *              may import it (through the generated server/adapters/hook-registry.generated.ts).
 *
 * The server half of an adapter is the same code against the simulator, the provider's test environment and the live service; only the
 * base address and the proved credential differ (ADR-1 decision 4). Base addresses are CONSTANTS in the adapter, never configuration (ADR-1 A1).
 */
import type { Abilities } from '../ports/common.ts'

export type Flavour = 'simulator' | 'test-environment' | 'live'
export const FLAVOURS: readonly Flavour[] = ['simulator', 'test-environment', 'live']

/** A flavour that reaches a provider's own host: a constant address, and the credential's proof of environment. */
export interface HostedFlavour {
  /** The provider's address for this flavour, a constant (`https://...`, no trailing slash). */
  readonly baseUrl: string
  /** Every host this flavour may ever reach, for the mode table's allow-list. */
  readonly hosts: readonly string[]
  /** `none`: the flavour needs no credential (a public file). */
  readonly credential: 'none' | 'required'
  /**
   * ADR-1 A1, the SECOND step: this flavour's base address is a constant TEST host that the live service does not share, so a credential used here can only ever
   * reach that host (the transport allows no other origin), and `select.ts` accepts it in sandbox without a documented key format. Declared only on a
   * `test-environment` flavour whose hosts are disjoint from `live`'s (a test holds that).
   */
  readonly proof?: 'fixed-test-host'
  /**
   * A closed SET of further constant origins, each NAMED (an auth host, a second live origin, a data host), besides `baseUrl`. The transport may call only these and
   * the base; each is also checked by the money mode's egress door for the mode. Every origin's host is in `hosts` (a test holds that).
   */
  readonly origins?: Readonly<Record<string, string>>
}

export interface AdapterContext {
  /** The address to call: the simulator host's path for this provider, or the flavour's constant. */
  readonly baseUrl: string
  /** The flavour's further named origins (name -> origin), when it declares a set; an adapter reads `origins.auth` and the like, never builds an address. */
  readonly origins?: Readonly<Record<string, string>>
  /** The proved credential for a test environment or live service; null for the simulator and for a public file. Never logged. */
  readonly secret: string | null
  /** The one function every outbound call goes through (server/adapters/outbound.ts; the egress door replaces it in one line). */
  readonly transport: typeof fetch
  readonly now: () => number
  /** Settings that are not secrets (a sender address, a message stream): never a base address, which is a constant. */
  readonly settings: Readonly<Record<string, string>>
}

/** The result of asking a provider whether it has done what an in-doubt row asked: `null` is a DEFINITE "not found". */
export interface LookupResult { readonly providerRef: string; readonly outcome: unknown }

export interface AdapterInstance {
  /** The port implementations, by port id (server/ports). Each method a port declares is present. */
  readonly ports: Readonly<Record<string, object>>
  /** Look an operation up at the provider by QED's own reference. Present exactly when `abilities.lookupByReference` is true. */
  lookup?(port: string, operation: string, idempotencyKey: string, request: unknown): Promise<LookupResult | null>
  /** The provider's own reference for what a call did, read from the provider's answer (never guessed). Default: the result's `providerRef`. */
  refOf?(port: string, operation: string, result: unknown): string | null
}

export interface AdapterModule {
  /** The folder name; lower-case letters, digits and hyphens. */
  readonly id: string
  readonly name: string
  /** The ports this adapter implements. */
  readonly ports: readonly string[]
  /** From the provider's documentation, cited in `abilities.source`. The simulator offers exactly these (a test holds that). */
  readonly abilities: Abilities
  readonly flavours: {
    /** The path of this provider's simulator under the simulator host (`/<id>`). */
    readonly simulator: { readonly path: string }
    readonly 'test-environment': HostedFlavour | null
    readonly live: HostedFlavour | null
  }
  /** Which environment a credential belongs to, by its documented format and nothing else; no call (ADR-1 A1). `unknown` is refused everywhere. */
  proveCredential?(secret: string): 'test' | 'live' | 'unknown'
  create(ctx: AdapterContext): AdapterInstance
}

// ------------------------------------------------------------------------------------------------ webhooks (ADR-3 section 4)

export interface HookEvent {
  /** The provider's id for the event, or one derived from its content when it gives none: seen before changes nothing. */
  readonly eventId: string
  readonly kind: string
  /** The provider's id of the object the event is about. The household is found only through an object QED created itself. */
  readonly objectRef: string | null
  readonly eventTime: number | null
  /** The allow-listed fields kept of the event: no recipient, no personal data. */
  readonly hint: Readonly<Record<string, string | number | boolean | null>>
}
export type HookRefusal = 'unsigned' | 'bad-signature' | 'stale' | 'malformed'
export interface HookVerifier {
  /** The provider's documented scheme (cited at the top of the file). Checked over the exact bytes received. */
  readonly scheme: string
  /** How far the provider's timestamp may differ from now; null where the provider's scheme carries none. */
  readonly toleranceMs: number | null
  /** Checked on the HEADERS alone, before the body is read: a request that cannot pass (no credential, the wrong one, a malformed signature header) is refused without reading what it carries. */
  checkHeaders(headers: Readonly<Record<string, string | undefined>>, secret: string): 'ok' | HookRefusal
  verify(i: { rawBody: Buffer; headers: Readonly<Record<string, string | undefined>>; secret: string; now: number }): { ok: true; event: HookEvent } | { ok: false; reason: HookRefusal }
  /** The household an object belongs to, when QED holds a record of creating it (else null). Default (when absent): the outbox's `provider_ref`. */
  owner?(db: { get<T>(sql: string, ...p: (string | number | null)[]): T | undefined }, objectRef: string): string | null
  /** The largest body this provider's webhooks send. */
  readonly maxBytes: number
}
