/**
 * The R15 walk: journeys over the seeded demo accounts (scripts/demo-seed.ts), against a stack that already runs.
 *
 *   QED_WALK_BASE=http://localhost:6760 npx playwright test -c browser/playwright.walk.config.ts --project=chrome
 *   ... --project=firefox     ... --project=webkit
 *
 * No stack is started (the suite's own config starts one; this one reads the seed's file, data/demo-accounts.json, and signs the
 * accounts in with their software passkeys from this process, so no credential is typed into a page). One worker, tracing off (a
 * trace would record what a journey fills in), screenshots only for failures. Tests tagged @chrome-only need a virtual authenticator, a
 * Chrome DevTools feature: Firefox and WebKit skip them and the report says so. Set QED_COVERAGE=1 to record the controls every
 * journey reaches for browser/coverage/report.ts (the walk specs record in any case).
 */
import { join } from 'node:path'
import { defineConfig, devices } from '@playwright/test'

// No default address and no default accounts file: a walk goes only where it is told, with the accounts made for that stack.
for (const v of ['QED_WALK_BASE', 'QED_DEMO_ACCOUNTS']) if (!process.env[v]) throw new Error(`${v} is not set. The walk runs only against a stack you name (QED_WALK_BASE) with the accounts file its seed wrote (QED_DEMO_ACCOUNTS); there is no default for either. See tooling/release-checks/gate-r15.sh, phase walk.`)

if ([5174, 5175, 5176].includes(Number(new URL(process.env.QED_WALK_BASE!).port || 80)) && process.env.QED_WALK_REVIEW_BUILD !== '1') throw new Error(`QED_WALK_BASE ${process.env.QED_WALK_BASE} is the review build's: set QED_WALK_REVIEW_BUILD=1 to walk it (and only read there). Nothing was done.`)

export default defineConfig({
  testDir: join(import.meta.dirname, 'tests'),
  testMatch: /r15-walk-.*\.spec\.ts$/,
  outputDir: join(import.meta.dirname, 'results', 'walk-output'),
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  workers: 1,
  timeout: 240_000,
  expect: { timeout: 12_000 },
  reporter: [['list'], ['json', { outputFile: join(import.meta.dirname, 'results', 'walk-report.json') }]],
  use: { baseURL: process.env.QED_WALK_BASE, headless: true, viewport: { width: 1440, height: 900 }, actionTimeout: 20_000, trace: 'off', screenshot: 'only-on-failure' },
  projects: [
    { name: 'chrome', use: { channel: 'chrome' } },
    { name: 'firefox', grepInvert: /@chrome-only/, use: { ...devices['Desktop Firefox'], viewport: { width: 1440, height: 900 } } },
    { name: 'webkit', grepInvert: /@chrome-only/, use: { ...devices['Desktop Safari'], viewport: { width: 1440, height: 900 } } },
  ],
})
