/**
 * Support for the R15 walk (browser/tests/r15-walk-*.spec.ts): the seeded demo accounts (scripts/demo-seed.ts) in a browser, and the
 * checks every walk repeats (layouts, zoom, themes, axe, downloads).
 *
 * A walk runs against a stack that already exists (QED_WALK_BASE, default http://localhost:6760: the seed's isolated stack; the lead
 * runs the same specs against the review build) and reads the seed's accounts file (QED_DEMO_ACCOUNTS, default data/demo-accounts.json,
 * git-ignored, mode 600). It signs an account in WITHOUT typing its password into a page: this process signs in with the account's
 * software passkey and gives the browser the session cookie, so no credential is in a page, a trace or a screenshot. The cookie is a
 * passkey session; that is how the account is "signed in with the passkey", and a password session is made the same way (login).
 *
 * The browser is addressed as localhost, not 127.0.0.1: the API redirects 127.0.0.1 to localhost (a passkey belongs to that name), and
 * every context has its own cookie jar, so it cannot collide with another stack's cookies.
 *
 * A virtual authenticator is a Chrome DevTools feature: a journey that needs the browser to approve with a passkey runs in Chrome only
 * (`approveWithSeededPasskey`). Everything else runs in Firefox and WebKit as well.
 */
import { existsSync, readFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { AxeBuilder } from '@axe-core/playwright'
import type { Browser, BrowserContext, Page } from '@playwright/test'
import { expect } from './test.ts'
import { type Actor, actorFor, type J, makeSession } from '../../scripts/lib/demo-kit.ts'
import { PersistentAuthenticator, type SavedAuthenticator } from '../../scripts/lib/persistent-authenticator.ts'
import { signIn } from '../../scripts/lib/passkey-client.ts'
import { overflowPx } from './overflow.ts'
import { attachRecorder } from '../coverage/record.ts'

for (const v of ['QED_WALK_BASE', 'QED_DEMO_ACCOUNTS']) if (!process.env[v]) throw new Error(`${v} is not set: the walk helpers have no default stack and no default accounts file (see browser/playwright.walk.config.ts).`)
export const WALK_BASE = process.env.QED_WALK_BASE!.replace(/\/$/, '')
// D-268: the review build's ports (5174 to 5176) only when the caller says so (QED_WALK_REVIEW_BUILD=1)
if ([5174, 5175, 5176].includes(Number(new URL(WALK_BASE).port || 80)) && process.env.QED_WALK_REVIEW_BUILD !== '1') throw new Error(`QED_WALK_BASE ${WALK_BASE} is the review build's: set QED_WALK_REVIEW_BUILD=1 to walk it (and only read there). Nothing was done.`)
const APP = join(import.meta.dirname, '..', '..')
export const ACCOUNTS_FILE = process.env.QED_DEMO_ACCOUNTS!
/** Where a walk's screenshots go: evidence for the defects file. */
export const SHOTS = process.env.QED_WALK_SHOTS ?? join(APP, '..', '..', 'docs', 'research', 'qed-qa-reliability', 'screens', 'r15-walk')

export interface PersonRec { kind: string; role: string; handle: string; displayName: string; password: string; passkey: SavedAuthenticator | null; second: SavedAuthenticator | null; userId: string | null }
export interface Accounts { base: string; origin: string; people: Record<string, PersonRec>; workspaces: Record<string, string>; ledger: Record<string, { status: string; note: string; ids?: Record<string, string> }> }
let cached: Accounts | null = null
export function accounts(): Accounts {
  if (!existsSync(ACCOUNTS_FILE)) throw new Error(`No demo accounts at ${ACCOUNTS_FILE}: run scripts/demo-seed.ts against the stack first (see browser/coverage/README or the seed's header).`)
  if (cached) return cached
  cached = JSON.parse(readFileSync(ACCOUNTS_FILE, 'utf8')) as Accounts
  // the file records the stack it was made for: another is refused
  if (cached.base && new URL(cached.base).port !== new URL(WALK_BASE).port) throw new Error(`${ACCOUNTS_FILE} was made for ${cached.base}, not ${WALK_BASE}. Nothing was done.`)
  return cached
}
export const person = (key: string): PersonRec => { const p = accounts().people[key]; if (!p) throw new Error(`The seed made no account "${key}"`); return p }
export const ledger = (name: string): { status: string; note: string; ids?: Record<string, string> } | undefined => accounts().ledger[name]

/** The origin the seed's relying party expects, as a URL for node's fetch (the API answers on WALK_BASE). */
const apiBase = (): string => WALK_BASE.replace('127.0.0.1', 'localhost')

/**
 * One authenticator and one signed-in session per account for the whole run: two authenticators made from the same saved key could sign in
 * the same hundredth of a second with the same counter (the server refuses a counter that does not grow), and a sign-in for every test
 * would meet the product's limit on sign-in attempts. A session lasts the run; a context only gets its cookie.
 */
const authCache = new Map<string, PersistentAuthenticator>()
const sessionCache = new Map<string, { s: ReturnType<typeof makeSession>; actor: Actor }>()
function authFor(key: string): PersistentAuthenticator {
  let a = authCache.get(key)
  if (!a) { a = new PersistentAuthenticator(accounts().origin, person(key).passkey!); authCache.set(key, a) }
  return a
}
async function sessionFor(key: string, mode: 'passkey' | 'password'): Promise<{ s: ReturnType<typeof makeSession>; actor: Actor }> {
  const k = `${key}|${mode}`
  let c = sessionCache.get(k)
  if (!c) {
    const s = makeSession(apiBase())
    if (mode === 'passkey') await signIn(s.ok, authFor(key)); else await s.ok('POST', '/api/auth/login', { handle: person(key).handle, password: person(key).password })
    c = { s, actor: actorFor(apiBase(), authFor(key), s) }
    sessionCache.set(k, c)
  }
  return c
}

/** A node-side actor for an account: reads its records through the API (to compare with the screen) and signs with its software passkey. */
export async function actor(key: string, workspace?: string): Promise<Actor> {
  const a = (await sessionFor(key, 'passkey')).actor
  if (workspace) await a.ok('POST', `/api/workspaces/${workspace}/switch`)
  return a
}

export interface Entered { context: BrowserContext; page: Page; api: Actor }
/** A browser context signed in as a seeded account (passkey session), in its workspace when it has one, with the recorder on. */
export async function enter(browser: Browser, key: string, o: { width?: number; height?: number; scale?: number; theme?: 'light' | 'dark' | 'system'; workspace?: boolean; auth?: 'passkey' | 'password'; label?: string } = {}): Promise<Entered> {
  const p = person(key)
  const context = await browser.newContext({ baseURL: WALK_BASE, viewport: { width: o.width ?? 1440, height: o.height ?? 900 }, deviceScaleFactor: o.scale ?? 1, reducedMotion: 'reduce', colorScheme: o.theme === 'dark' ? 'dark' : 'light' })
  if (o.theme && o.theme !== 'system') await context.addInitScript((t) => { try { localStorage.setItem('qed-theme', t) } catch { /* private */ } }, o.theme)
  await attachRecorder(context, o.label ?? `r15-walk ${key}`)
  const { s, actor: api } = await sessionFor(key, o.auth ?? 'passkey')
  const ws = o.workspace === false ? undefined : p.kind === 'shared' ? accounts().workspaces.shared : p.kind === 'business' ? accounts().workspaces.business : undefined
  if (ws) await api.ok('POST', `/api/workspaces/${ws}/switch`)
  const [name, ...rest] = s.cookie().split('=')
  await context.addCookies([{ name: name!, value: rest.join('='), url: WALK_BASE }])
  return { context, page: await context.newPage(), api }
}

/** Chrome only: load the seeded account's passkey into a virtual authenticator so the page's own "Approve with your passkey" works. The key goes to the browser over DevTools and nowhere else. */
export async function approveWithSeededPasskey(page: Page, key: string): Promise<void> {
  const p = person(key)
  const s = p.passkey!
  const { createPrivateKey } = await import('node:crypto')
  const der = createPrivateKey(s.privateKeyPem).export({ type: 'pkcs8', format: 'der' }).toString('base64')
  const client = await page.context().newCDPSession(page)
  await client.send('WebAuthn.enable', { enableUI: false })
  const { authenticatorId } = await client.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await client.send('WebAuthn.addCredential', { authenticatorId, credential: { credentialId: Buffer.from(s.credentialId, 'base64url').toString('base64'), isResidentCredential: true, rpId: new URL(accounts().origin).hostname, privateKey: der, userHandle: Buffer.from(s.userHandle, 'base64url').toString('base64'), signCount: Math.floor((Date.now() - Date.UTC(2026, 0, 1)) / 10) + 1000 } })
}

/** The layouts the owner named: desktop, laptop, tablet, phone and the narrowest phone. 200% zoom is measured as 640 px CSS at device scale 2 (the layout equivalent of 200% at 1280). */
export const LAYOUTS = [1440, 1024, 768, 390, 320] as const
export const ZOOM_200 = { width: 640, height: 450, scale: 2 } as const

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
/** Axe over the page as it is; with reduced motion nothing waits to arrive (DESIGN.md M5). Returns the violations as readable lines. */
export async function axeLines(page: Page): Promise<string[]> {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  const r = await new AxeBuilder({ page: page as never }).withTags(WCAG).analyze()
  return r.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(', ')}`)
}

/** Sideways scroll, in CSS pixels (0 when the page fits). */
export const overflowX = (page: Page): Promise<number> => overflowPx(page)

/** Wait for a page to draw its heading and for the data it fetches to settle. */
export async function ready(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: 30_000 })
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined)
}

/** A screenshot into the evidence folder; returns its repository-relative path for the defects file. */
export async function shot(page: Page, name: string): Promise<string> {
  mkdirSync(SHOTS, { recursive: true })
  const file = join(SHOTS, `${name}.png`)
  await page.screenshot({ path: file, fullPage: true }).catch(() => undefined)
  return process.env.QED_WALK_SHOTS ? file : `docs/research/qed-qa-reliability/screens/r15-walk/${name}.png`
}

/** What a download holds: the text of a link's file, fetched with the page's own session (not saved to disk). */
export async function downloaded(page: Page, href: string): Promise<{ status: number; type: string; disposition: string; text: string }> {
  const r = await page.context().request.get(href.startsWith('http') ? href : WALK_BASE + href)
  return { status: r.status(), type: r.headers()['content-type'] ?? '', disposition: r.headers()['content-disposition'] ?? '', text: await r.text() }
}
export type { J }

/** Minor units as the screen writes them: ₹8,53,038.71 (lakh grouping) and $1,234.50. */
export const inr = (paise: number | string): string => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(Number(paise) / 100)
/** The app writes a dollar figure as "USD 708,073.08". */
export const usd = (cents: number | string): string => `USD ${new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(cents) / 100)}`

/** The text of the page's main region, spaces collapsed. */
export const mainText = (page: Page): Promise<string> => page.locator('main').first().innerText().then((t) => t.replace(/\s+/g, ' '))

/**
 * One account's pages at every layout: each opens, draws its heading, does not scroll sideways, and has no axe violation. Failures are
 * collected, not thrown at the first, and returned as lines for the defects file (with a screenshot path for each).
 */
export async function layoutPass(entered: Entered, label: string, routes: string[], widths: readonly number[] = LAYOUTS): Promise<string[]> {
  const found: string[] = []
  for (const w of widths) {
    await entered.page.setViewportSize({ width: w, height: w > 700 ? 900 : 844 })
    for (const r of routes) {
      await entered.page.goto(r)
      await ready(entered.page)
      const over = await overflowX(entered.page)
      if (over > 0) found.push(`${label} ${r} at ${w} px scrolls sideways by ${over} px (${await shot(entered.page, `${label}-${r.replace(/[/:]/g, '_') || 'home'}-${w}-overflow`)})`)
      const ax = await axeLines(entered.page)
      if (ax.length) found.push(`${label} ${r} at ${w} px: axe ${ax.join(' | ')}`)
    }
  }
  return found
}

/**
 * The product allows 20 new accounts an hour from one address. On the gate's OWN isolated walk stack (QED_WALK_DB names its database) the
 * counter is cleared before a journey makes an account, as the suite does on its stack (browser/support/stack.ts allowSignups): nothing else is
 * touched and the limit stays in the product. Against any other stack (no QED_WALK_DB) this does nothing.
 */
export async function allowWalkSignups(): Promise<void> {
  const db = process.env.QED_WALK_DB
  if (!db) return
  const { DatabaseSync } = await import('node:sqlite')
  const d = new DatabaseSync(db)
  try { d.exec('PRAGMA busy_timeout = 5000'); d.exec("DELETE FROM rate_limits WHERE key LIKE 'signup:%'") } finally { d.close() }
}
