/**
 * R17 sweep: one page visit. Settle (network idle, fonts, motion, then a re-check so a slow load is not reported), run the
 * detector, record console errors, failed requests and the API answers behind the page, take the full-page screenshot (scrolled to
 * the top first) and the crop of each new finding. Measurement only: it opens pages and clicks tabs; it never presses a
 * button that writes.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { overflowCulprits, type Culprit } from '../../../browser/support/overflow.ts'
import { detectInPage, type DetectResult, type RawFinding } from './detector.ts'
import { linksInPage, modeWordsInPage, noticeInPage, tabsInPage, wordsInPage } from './facts.ts'

export interface Combo { currency: string; household: string; width: number; theme: string }
export interface ApiCall { method: string; path: string; status: number; message: string }
export interface Capture {
  pageId: string; route: string; how: string; combo: Combo; finalPath: string; h1: string
  findings: (RawFinding & { crop?: string })[]
  overflow: DetectResult['overflow']; clipped: DetectResult['clipped']
  consoleErrors: string[]; failedRequests: string[]; api: ApiCall[]
  words: number; panel: { selector: string; words: number } | null
  modeWords: { text: string; selector: string; words: string[] }[]
  notice: { closedPage: boolean; text: string; inline: string[] }
  edges?: Culprit[]
  shot: string | null; tabs: { label: string; selected: boolean }[]; links: string[]; ms: number; elements: number
}

export const slug = (s: string): string => s.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 90) || 'home'
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
/** A file name for a crop: a plain FNV-1a hash (no cryptography is used by the sweep; the name only has to be stable). */
const hash = (s: string): string => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 } return h.toString(16).padStart(8, '0') + s.length.toString(16).padStart(2, '0') }

export interface VisitEnv { edges?: boolean; page: Page; base: string; outDir: string; combo: Combo; shots: boolean; detect: boolean; cropped: Set<string>; panelSelectors?: string[]
  listeners: { console: string[]; failed: string[]; api: ApiCall[] } }

/** Attach listeners once per page; their buffers are cleared at each capture. */
export function attach(page: Page): VisitEnv['listeners'] {
  const l: VisitEnv['listeners'] = { console: [], failed: [], api: [] }
  page.on('console', (m) => { if (m.type() === 'error') l.console.push(m.text().slice(0, 240)) })
  page.on('pageerror', (e) => l.console.push(`pageerror: ${e.message.slice(0, 240)}`))
  page.on('requestfailed', (r) => { const u = new URL(r.url()); if (!/\/(events|stream)$/.test(u.pathname)) l.failed.push(`${r.method()} ${u.pathname} ${r.failure()?.errorText ?? ''}`.trim()) })
  page.on('response', (res) => {
    const u = new URL(res.url())
    if (!u.pathname.startsWith('/api/')) return
    const st = res.status(), method = res.request().method()
    const call: ApiCall = { method, path: u.pathname, status: st, message: '' }
    l.api.push(call)
    if (st >= 400) void res.json().then((j: { error?: { message?: string; code?: string } }) => { call.message = `${j?.error?.code ?? ''}: ${j?.error?.message ?? ''}`.slice(0, 300) }).catch(() => undefined)
  })
  return l
}

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('domcontentloaded').catch(() => undefined)
  await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => undefined)
  await page.evaluate(() => document.fonts.ready.then(() => true)).catch(() => undefined)
  await page.evaluate(async () => { const t = Date.now(); while (document.getAnimations().some((a) => a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity) && Date.now() - t < 3000) await new Promise((r) => setTimeout(r, 100)) }).catch(() => undefined)
  await sleep(500)
}

export async function capture(env: VisitEnv, pageId: string, route: string, how: string): Promise<Capture> {
  const { page, combo } = env
  const t0 = Date.now()
  env.listeners.console.length = 0; env.listeners.failed.length = 0; env.listeners.api.length = 0
  await settle(page)
  let r: DetectResult = { findings: [], overflow: { scrollWidth: 0, innerWidth: 0, px: 0 }, clipped: [], loadingNow: 0, elements: 0 }
  if (env.detect) {
    await sleep(300)
    r = await page.evaluate(detectInPage, {})
    if (r.findings.length || r.loadingNow) {
      // re-check once: a slow load is not a finding
      await sleep(1500)
      r = await page.evaluate(detectInPage, {})
      if (r.loadingNow) {
        await sleep(6000)
        const again = await page.evaluate(detectInPage, { only: 'loading' as const })
        r.findings = [...r.findings.filter((f) => f.rule !== 'stuck-loading'), ...again.findings]
      }
    }
  } else { await sleep(300) }
  await page.waitForLoadState('networkidle', { timeout: 1500 }).catch(() => undefined)
  const [words, modeWords, notice, tabs, links, h1] = await Promise.all([
    page.evaluate(wordsInPage, env.panelSelectors ?? []), page.evaluate(modeWordsInPage), page.evaluate(noticeInPage), page.evaluate(tabsInPage), page.evaluate(linksInPage),
    page.evaluate(() => (document.querySelector('main h1') as HTMLElement | null)?.innerText?.trim().slice(0, 80) ?? ''),
  ])
  const edges = env.edges ? await overflowCulprits(page).catch(() => []) : undefined
  let shot: string | null = null
  const dir = join(env.outDir, 'shots', combo.currency, combo.household, `${combo.theme}-${combo.width}`)
  if (env.shots) {
    mkdirSync(dir, { recursive: true })
    // pinned bars (the bottom bar) print across the middle of a full-page picture: hidden for the picture only, after the detector ran
    await page.evaluate(() => {
      // every element pinned to the bottom of the viewport (the bar and its fade) is hidden for the picture only, and put back after
      const hidden: HTMLElement[] = []
      for (const e of Array.from(document.body.querySelectorAll('*')) as HTMLElement[]) {
        const cs = getComputedStyle(e)
        if (cs.position !== 'fixed') continue
        const r = e.getBoundingClientRect()
        if (r.top > window.innerHeight * 0.45 && r.height < window.innerHeight * 0.5 && r.bottom >= window.innerHeight - 90) { e.setAttribute('data-r17-hid', e.style.visibility || '-'); e.style.setProperty('visibility', 'hidden', 'important'); hidden.push(e) }
      }
      // the bar's fade (.app::after, fixed to the bottom of the viewport) goes with it
      const sh = new CSSStyleSheet(); sh.replaceSync('.app::after { display: none !important }'); document.adoptedStyleSheets = [...document.adoptedStyleSheets, sh]
      window.scrollTo(0, 0)
    })
    shot = join('shots', combo.currency, combo.household, `${combo.theme}-${combo.width}`, `${slug(pageId)}.jpg`)
    await page.screenshot({ path: join(env.outDir, shot), type: 'jpeg', quality: 70, fullPage: true }).catch(() => { shot = null })
    await page.evaluate(() => { document.adoptedStyleSheets = document.adoptedStyleSheets.slice(0, -1); for (const e of Array.from(document.querySelectorAll('[data-r17-hid]')) as HTMLElement[]) { const v = e.getAttribute('data-r17-hid'); if (v === '-') e.style.removeProperty('visibility'); else e.style.setProperty('visibility', v!); e.removeAttribute('data-r17-hid') } })
  }
  const findings: Capture['findings'] = r.findings.map((f) => ({ ...f }))
  let n = 0
  for (const f of findings) {
    const key = `${pageId}|${combo.currency}|${combo.household}|${f.rule}|${f.selector}`
    if (env.cropped.has(key) || n >= 30 || f.box.w <= 0 || f.box.h <= 0) continue
    env.cropped.add(key); n++
    const rel = join('crops', f.rule, `${hash(key)}.png`)
    mkdirSync(join(env.outDir, 'crops', f.rule), { recursive: true })
    const x = Math.max(0, f.box.x - 24), y = Math.max(0, f.box.y - 24)
    const clip = { x, y, width: Math.min(f.box.w + 48, Math.max(48, r.overflow.scrollWidth - x)), height: Math.min(f.box.h + 48, 1400) }
    await page.screenshot({ path: join(env.outDir, rel), clip, fullPage: true }).then(() => { f.crop = rel }).catch(() => undefined)
  }
  const apiSettled = await (async () => { await sleep(150); return env.listeners.api.map((a) => ({ ...a })) })()
  return {
    pageId, route, how, combo, finalPath: new URL(page.url()).pathname + new URL(page.url()).search, h1, findings,
    overflow: r.overflow, clipped: r.clipped, consoleErrors: [...env.listeners.console], failedRequests: [...env.listeners.failed], api: apiSettled,
    ...(edges ? { edges: edges.slice(0, 12) } : {}), words: words.words, panel: words.panel, modeWords, notice, shot, tabs, links, ms: Date.now() - t0, elements: r.elements,
  }
}

/** Open one route and capture it; then click each other tab of the page and capture that. */
export async function visitRoute(env: VisitEnv, route: string, how: string, withTabs = true, idOverride?: string): Promise<Capture[]> {
  const { page, base } = env
  env.listeners.console.length = 0; env.listeners.failed.length = 0; env.listeners.api.length = 0
  await page.goto(base + route, { waitUntil: 'domcontentloaded' }).catch((e: Error) => env.listeners.failed.push(`goto ${route}: ${e.message.slice(0, 120)}`))
  const first = await capture(env, idOverride ?? route, route, how)
  const caps = [first]
  if (withTabs) {
    for (const t of first.tabs.filter((x) => !x.selected)) {
      const tab = page.locator('main [role=tab]', { hasText: t.label }).first()
      if (!(await tab.count())) continue
      env.listeners.console.length = 0; env.listeners.failed.length = 0; env.listeners.api.length = 0
      await tab.click({ timeout: 4000 }).catch(() => undefined)
      caps.push(await capture(env, `${route}::tab:${t.label}`, route, `tab "${t.label}" on ${route}`))
    }
  }
  return caps
}
