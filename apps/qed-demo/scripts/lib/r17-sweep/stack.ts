/**
 * R17 sweep: the one isolated test stack (QED_TEST_STACK=1, its own fresh data folder, scripted Ask, synthetic prices, no
 * network provider) on the sweep's port block 14100 to 14119. Never the review build, never ports 5174 to 5176.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startExtraStack } from '../../../browser/support/stack.ts'

export const APP = join(import.meta.dirname, '..', '..', '..')
export const SWEEP_PORT = 14100
/**
 * The port a sweep's stack runs on: QED_SWEEP_PORT, else 14100. Two sweeps can run side by side as shards (each its own
 * worktree, run id and currencies) at 14100 and 14110: a stack takes its port, the next one, and two ports 3,300 above that.
 */
export function sweepPort(env: Record<string, string | undefined> = process.env): number {
  const raw = env.QED_SWEEP_PORT
  if (raw === undefined || raw === '') return SWEEP_PORT
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 14100 || port > 14118) throw new Error(`QED_SWEEP_PORT=${raw} is outside the sweep's block 14100 to 14118. Nothing was done.`)
  return port
}

export async function startSweepStack(port = SWEEP_PORT, rail = true) {
  if (port < 14100 || port > 14119) throw new Error(`Port ${port} is outside the sweep's block 14100 to 14119. Nothing was done.`)
  const dir = mkdtempSync(join(tmpdir(), 'qed-r17-sweep-ctl-'))
  const clockFile = join(dir, 'clock-offset'), navFile = join(dir, 'nav-through')
  writeFileSync(clockFile, '0')
  const env: Record<string, string> = {
    QED_PRESENTATION: '1', QED_TEST_CLOCK_FILE: clockFile, QED_TEST_SYNTHETIC_NAV_FILE: navFile,
    QED_AI_PROVIDER: 'scripted', QED_AI_SCRIPT: join(APP, 'browser', 'support', 'ask-script.json'),
    QED_SESSION_IDLE_MINUTES: '720', QED_SESSION_MAX_MINUTES: '10080',
  }
  const s = await startExtraStack(port, env, { rail })
  mkdirSync(join(dir), { recursive: true })
  return { ...s, clockFile, navFile, ctl: dir }
}
export type SweepStack = Awaited<ReturnType<typeof startSweepStack>>
