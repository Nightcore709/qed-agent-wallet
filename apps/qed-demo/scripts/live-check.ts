/**
 * npm run live:check: what `live` still needs (R17, ADR-1 decision 8). Prints every requirement with its status in any mode. A report: exit 0 in paper and
 * sandbox; in live exit 1 while anything is missing (the same list that stops the start). The mode comes from loadConfig, the one place that reads the
 * setting: a configuration that is refused (live on a local installation, a bad value) is printed and the list is still shown, but the exit is 2. Reads
 * nothing but the environment, the agreements and the launch permits on disk; it contacts nobody.
 */
import { loadConfig } from '../server/core.ts'
import { contextOf, reportText, runPreflight } from '../server/live-preflight.ts'
import { modeRules } from '../server/mode.ts'

let mode: ReturnType<typeof loadConfig>['moneyMode'] | null = null
let refused: string | null = null
try { mode = loadConfig(process.env).moneyMode } catch (e) { refused = e instanceof Error ? e.message : String(e) }
const p = runPreflight(contextOf(process.env))
console.log(`QED_MONEY_MODE: ${mode ?? 'not accepted'}`)
if (refused) console.log(refused)
console.log(reportText(p))
process.exit(refused ? 2 : modeRules(mode!).preflight && !p.ok ? 1 : 0)
