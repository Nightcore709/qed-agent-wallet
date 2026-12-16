/**
 * R17 SPECS-W fault 1: the service worker is registered through a named Trusted Types policy. `register()` is a script-URL
 * sink, and the page's report-only `require-trusted-types-for 'script'` (server/api.ts, TRUSTED_TYPES_REPORT) reported the
 * plain string '/sw.js' on every page in Chrome, Firefox and WebKit (browser/tests/csp.spec.ts saw one report per page, with
 * the sample "ServiceWorkerContainer register|/sw.js"). The policy turns exactly '/sw.js' into a TrustedScriptURL and refuses
 * every other URL; a browser without Trusted Types is given the string.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { registerServiceWorker, SW_POLICY, SW_URL, updateWaiting } from './sw-register.ts'

type Rules = { createScriptURL(input: string): string }
/** A stand-in for window.trustedTypes: it records each policy made, and wraps what a policy returns as the browser's TrustedScriptURL would. */
function factory() {
  const made: { name: string; rules: Rules }[] = []
  return {
    made,
    createPolicy(name: string, rules: Rules) { made.push({ name, rules }); return { createScriptURL: (input: string) => ({ trusted: rules.createScriptURL(input) }) } },
  }
}
function container() {
  const calls: unknown[] = []
  return { calls, register: (url: unknown) => { calls.push(url); return Promise.resolve({} as ServiceWorkerRegistration) } }
}

describe('the service worker registration and Trusted Types', () => {
  it('registers through the policy: register() is given the policy\'s TrustedScriptURL, never the plain string', async () => {
    const tt = factory(), sw = container()
    await registerServiceWorker(sw, tt)
    expect(tt.made.map((p) => p.name)).toEqual([SW_POLICY])
    expect(SW_POLICY).toBe('qed-sw')
    expect(sw.calls).toEqual([{ trusted: SW_URL }])
    expect(sw.calls).not.toContain('/sw.js')
  })

  it('the policy turns exactly /sw.js into a script URL and refuses every other URL', async () => {
    const tt = factory()
    await registerServiceWorker(container(), tt)
    const rules = tt.made[0]!.rules
    expect(rules.createScriptURL('/sw.js')).toBe('/sw.js')
    for (const other of ['/evil.js', '/sw.js?x=1', 'https://evil.example/sw.js', '//evil.example/sw.js', '/assets/sw.js', 'sw.js', 'data:text/javascript,1', ''])
      expect(() => rules.createScriptURL(other), other).toThrow(/Only \/sw\.js/)
  })

  it('makes the policy once, however often it registers', async () => {
    const tt = factory(), sw = container()
    await registerServiceWorker(sw, tt)
    await registerServiceWorker(sw, tt)
    expect(tt.made).toHaveLength(1)
    expect(sw.calls).toEqual([{ trusted: SW_URL }, { trusted: SW_URL }])
  })

  it('falls back to the string where the browser has no Trusted Types', async () => {
    const sw = container()
    await registerServiceWorker(sw, null)
    expect(sw.calls).toEqual(['/sw.js'])
  })

  it('the interface registers its worker only this way (src/main.tsx)', () => {
    const main = readFileSync(join(import.meta.dirname, '..', 'main.tsx'), 'utf8')
    expect(main).toMatch(/registerServiceWorker\(navigator\.serviceWorker\)/)
    expect(main).not.toMatch(/serviceWorker\.register\(/)
  })
})

/**
 * R17 SPECS-W fault 5: "A new version of QED is ready" is offered only for a real update: a worker waits AND a worker already
 * controls the page. On a first visit the new worker is `waiting` while it is 'installed' (MDN, ServiceWorkerRegistration.waiting:
 * a worker whose state is installed), before it activates, and no worker controls the page (MDN, ServiceWorkerContainer.controller:
 * null when there is no active worker, and on a force refresh; both read 11 Dec 2026). src/main.tsx raised the line on r.waiting
 * alone, so a fresh browser was offered an update, and its "Not now" took a click meant for the device step's
 * (browser/tests/password-prepared.spec.ts, 11 Dec).
 */
describe('when a new version is offered (updateWaiting)', () => {
  const worker = { state: 'installed' }, active = { state: 'activated' }
  it('a first install offers nothing: the new worker waits, and no worker controls the page', () => {
    expect(updateWaiting({ waiting: worker }, null)).toBe(false)
  })
  it('a real update is offered: a new worker waits while another controls the page', () => {
    expect(updateWaiting({ waiting: worker }, active)).toBe(true)
  })
  it('nothing waits, nothing is offered; a force refresh (no controller) offers nothing either', () => {
    expect(updateWaiting({ waiting: null }, active)).toBe(false)
    expect(updateWaiting({ waiting: null }, null)).toBe(false)
  })
  it('the interface raises its update line only through it (src/main.tsx)', () => {
    const main = readFileSync(join(import.meta.dirname, '..', 'main.tsx'), 'utf8')
    expect(main).toMatch(/if \(updateWaiting\(r, navigator\.serviceWorker\.controller\)\) window\.dispatchEvent\(new CustomEvent\('qed:update-ready'/)
    expect(main.match(/qed:update-ready/g) ?? []).toHaveLength(1)
  })
})
