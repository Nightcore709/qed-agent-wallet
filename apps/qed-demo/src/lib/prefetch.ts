/**
 * Modules fetched before they are needed (R17 SPECS-W fault 3; src/lib/prefetch.test.ts).
 *
 * A prefetch is a hint. If it fails (the next page load cancelled the request, or the network dropped it) nothing is lost
 * and nothing is said: the module is fetched again when it is used, and a failure then reaches the page's error boundary.
 * Uncaught, the failure was an error on the page in Firefox and WebKit whenever a person left Earn before its chunks came.
 */
export function prefetch(load: () => Promise<unknown>): void {
  void load().catch(() => undefined)
}

/** One fetch of a module shared by every caller; a failed fetch is forgotten, so the next caller fetches again rather than failing for good. */
export function sharedLoad<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null
  return () => (pending ??= load().catch((e: unknown) => { pending = null; throw e }))
}
