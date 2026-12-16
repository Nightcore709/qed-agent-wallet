/**
 * R17 round 3, item 1 (Firefox): moving between pages runs a view transition, and its promises were left unanswered. A browser that
 * skips the animation (another transition starts, the page is hidden) rejects `ready`, and Firefox logs that as an uncaught error.
 * `finished` and `updateCallbackDone` reject only when the update itself failed (MDN, ViewTransition, read 11 Dec 2026): that failure
 * is reported once, never silenced. The browser test is browser/tests/cross-browser-r15.spec.ts:99 in Firefox (no console error).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { settleTransition } from './core.ts'

/** Runs `act`, lets every promise settle, and returns what was left unhandled and what was reported. */
async function watch(act: (report: (e: unknown) => void) => void): Promise<{ unhandled: unknown[]; reported: unknown[] }> {
  const unhandled: unknown[] = [], reported: unknown[] = []
  const on = (e: unknown): void => { unhandled.push(e) }
  process.on('unhandledRejection', on)
  try {
    act((e) => reported.push(e))
    await new Promise((r) => setTimeout(r, 20))
  } finally { process.off('unhandledRejection', on) }
  return { unhandled, reported }
}
const skipped = (): Promise<never> => Promise.reject(new DOMException('Skipped ViewTransition due to another transition starting', 'AbortError'))

describe('a page change\'s view transition: every promise answered', () => {
  it('a skipped transition (ready rejects; the page changed all the same): nothing is left unhandled and nothing is reported', async () => {
    const r = await watch((report) => settleTransition({ ready: skipped(), finished: Promise.resolve(), updateCallbackDone: Promise.resolve() }, report))
    expect(r).toEqual({ unhandled: [], reported: [] })
  })
  it('a transition the browser refuses to start (InvalidStateError on ready): the same', async () => {
    const r = await watch((report) => settleTransition({ ready: Promise.reject(new DOMException('Transition was aborted because of invalid state', 'InvalidStateError')), finished: Promise.resolve(), updateCallbackDone: Promise.resolve() }, report))
    expect(r).toEqual({ unhandled: [], reported: [] })
  })
  it('an update that failed: its error is reported exactly once (from updateCallbackDone); ready and finished, which carry the same error, are answered', async () => {
    const boom = new TypeError('the new page could not be drawn')
    const r = await watch((report) => settleTransition({ ready: Promise.reject(boom), finished: Promise.reject(boom), updateCallbackDone: Promise.reject(boom) }, report))
    expect(r).toEqual({ unhandled: [], reported: [boom] })
  })
  it('no transition object, or one without the promises (an older engine): nothing throws', () => {
    expect(() => { settleTransition(undefined); settleTransition(null); settleTransition({}) }).not.toThrow()
  })
  it('the router answers the transition it starts (src/lib/core.ts swapPage)', () => {
    const src = readFileSync(join(import.meta.dirname, 'core.ts'), 'utf8')
    const body = src.slice(src.indexOf('function swapPage('), src.indexOf('function swapPage(') + 800)
    expect(body).toContain('settleTransition(doc.startViewTransition(')
  })
})
