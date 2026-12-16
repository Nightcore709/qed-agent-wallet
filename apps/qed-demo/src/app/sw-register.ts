/**
 * The installable app's service worker (public/sw.js), registered through a named Trusted Types policy (R17 SPECS-W fault 1).
 * `ServiceWorkerContainer.register()` is a script-URL sink: under the page's report-only `require-trusted-types-for 'script'`
 * (server/api.ts, TRUSTED_TYPES_REPORT) a plain string there is a violation, reported on every page by Chrome, Firefox and
 * WebKit. The policy `qed-sw` makes a TrustedScriptURL of exactly '/sw.js' and throws for any other URL, so the sink can
 * never be handed another script. Where a browser has no `trustedTypes`, the string itself is given (MDN,
 * ServiceWorkerContainer.register: "A TrustedScriptURL instance or a string"; read 11 Dec 2026).
 *
 * The page's policy has no `trusted-types` directive, so any policy name may be created; if one is added, it must name
 * `qed-sw`.
 */
export const SW_URL = '/sw.js'
export const SW_POLICY = 'qed-sw'

/** The part of the Trusted Types API used here (TypeScript's DOM types do not declare it). */
interface ScriptURLPolicy { createScriptURL(input: string): unknown }
export interface TrustedTypesFactory { createPolicy(name: string, rules: { createScriptURL(input: string): string }): ScriptURLPolicy }

const policies = new WeakMap<TrustedTypesFactory, ScriptURLPolicy>()

function scriptURL(tt: TrustedTypesFactory | null | undefined): unknown {
  if (!tt) return SW_URL
  let policy = policies.get(tt)
  if (!policy) {
    policy = tt.createPolicy(SW_POLICY, { createScriptURL: (input) => { if (input !== SW_URL) throw new TypeError(`Only ${SW_URL} may be registered as the service worker, not "${input}".`); return input } })
    policies.set(tt, policy)
  }
  return policy.createScriptURL(SW_URL)
}

const pageTrustedTypes = (): TrustedTypesFactory | undefined => (globalThis as { trustedTypes?: TrustedTypesFactory }).trustedTypes

/** `tt` is the page's `trustedTypes` unless given; null stands for a browser without them. */
export function registerServiceWorker(sw: { register(url: never): Promise<ServiceWorkerRegistration> }, tt: TrustedTypesFactory | null | undefined = pageTrustedTypes()): Promise<ServiceWorkerRegistration> {
  // the cast: TypeScript's DOM types give register() only `string | URL`; the browser takes the TrustedScriptURL as well
  return sw.register(scriptURL(tt) as never)
}

/**
 * Whether there is a new version to offer (R17 SPECS-W fault 5): a worker waits AND a worker already controls this page. On a
 * first visit the new worker is `waiting` while it is 'installed' (MDN, ServiceWorkerRegistration.waiting), before it activates,
 * and nothing controls the page (MDN, ServiceWorkerContainer.controller: null when there is no active worker, and on a force
 * refresh; both read 11 Dec 2026): that is an install, not an update. A force-refreshed page was fetched from the network
 * whole, so it has nothing newer to be offered either.
 */
export const updateWaiting = (r: { waiting: unknown }, controller: unknown): boolean => r.waiting != null && controller != null
