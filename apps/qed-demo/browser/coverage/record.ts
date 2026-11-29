/**
 * Marking what a journey exercised (R15 every-control coverage). Three ways, all writing JSON lines into one folder
 * (QED_COVERAGE_DIR, default browser/results/coverage, git-ignored):
 *
 *   1. attachRecorder(context, who): from then on every click, change, input, submit and the keys that operate a widget, on any page of
 *      the context, is recorded as the control it reached (role, accessible name, section, route). Journeys need no change: support/test.ts
 *      attaches it to every context a test opens when QED_COVERAGE is set, and the r15-walk specs attach it always.
 *   2. exercised(locator, how): a journey states that it operated a control (for one the recorder cannot see: a native file dialog, a drag).
 *   3. reachedState(page, state, note): a journey states that a page is in one of the states the owner listed (normal, empty, pending,
 *      refused, expired, interrupted, failed, recoverable).
 *
 * browser/coverage/report.ts reads the folder with controls.json (the inventory) and writes REPORT.md.
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserContext, Locator, Page } from '@playwright/test'
import { PAGE_SCRIPT } from './page-script.ts'

export const STATES = ['normal', 'empty', 'pending', 'refused', 'expired', 'interrupted', 'failed', 'recoverable'] as const
export type State = (typeof STATES)[number]

export const coverageDir = (): string => process.env.QED_COVERAGE_DIR ?? join(import.meta.dirname, '..', 'results', 'coverage')
let who = 'unknown'
/** The name the recorder files events under (the spec file and test title); set by the fixture or by a walk spec. */
export const setWho = (w: string): void => { who = w }

/** A route as the route table writes it: ids and tokens become :id so a journey's own account matches the inventory's. */
export function routePattern(path: string): string {
  const p = path.split('?')[0]!.replace(/\/+$/, '') || '/'
  return p
    .replace(/^\/record\/[^/]+\/pack$/, '/record/:id/pack').replace(/^\/record\/[^/]+$/, '/record/:id')
    .replace(/^\/receipts\/[^/]+$/, '/receipts/:id').replace(/^\/evidence\/[^/]+$/, '/evidence/:id')
    .replace(/^\/instructions\/[^/]+\/amend$/, '/instructions/:id/amend').replace(/^\/instructions\/(?!new$)[^/]+$/, '/instructions/:id')
    .replace(/^\/holdings\/idea\/[^/]+$/, '/holdings/idea/:id').replace(/^\/vault\/job\/[^/]+$/, '/vault/job/:id')
}

function write(file: string, row: Record<string, unknown>): void {
  try { mkdirSync(coverageDir(), { recursive: true }); appendFileSync(join(coverageDir(), file), `${JSON.stringify({ at: Date.now(), who, ...row })}\n`) } catch { /* a recorder must never fail a journey */ }
}

/** Record what every page of this context is asked to do. Safe to call more than once for a context. */
export async function attachRecorder(context: BrowserContext, label?: string): Promise<void> {
  if (label) who = label
  if ((context as unknown as { __qedCov?: boolean }).__qedCov) return
  ;(context as unknown as { __qedCov?: boolean }).__qedCov = true
  await context.exposeBinding('__qedCovMark', (_src, ev: Record<string, unknown>) => { write('events.jsonl', { ...ev, route: routePattern(String(ev.route ?? '')) }) })
  await context.addInitScript(`${PAGE_SCRIPT}; if (window.top === window && window.__qedCov && window.__qedCovMark) window.__qedCov.start((e) => window.__qedCovMark(e))`)
}

/** A journey says it operated this control. */
export async function exercised(target: Locator, how = 'click'): Promise<void> {
  const page = target.page()
  const i = await target.first().evaluate((el, src) => { const w = window as unknown as { __qedCov?: { info(e: Element): Record<string, unknown> } }; if (!w.__qedCov) { new Function(src)() } return (window as unknown as { __qedCov: { info(e: Element): Record<string, unknown> } }).__qedCov.info(el) }, PAGE_SCRIPT)
  write('events.jsonl', { route: routePattern(new URL(page.url()).pathname), width: page.viewportSize()?.width ?? 0, event: `explicit:${how}`, role: i.role, name: i.name, nameKey: i.nameKey, section: i.section })
}

/** A journey says this page is in this state. */
export function reachedState(page: Page, state: State, note: string, route?: string): void {
  write('states.jsonl', { route: routePattern(route ?? new URL(page.url()).pathname), state, note, width: page.viewportSize()?.width ?? 0 })
}
