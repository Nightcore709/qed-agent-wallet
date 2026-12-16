/**
 * The snapshots a signed-out visitor is served (server/judge.ts adversarialSnapshot, octoberSnapshot): the historical evidence the judge
 * page shows beside the demonstration, copied once into evidence/public-snapshots/ so that no public route reads outside the evidence folder.
 *
 *   node scripts/public-snapshots.ts            write the two files
 *   node scripts/public-snapshots.ts --check    exit 1 if either differs from what its sources say now
 *
 * adversarial.json: the live adversarial evaluation of 24 November 2026 and its re-run, with their diagnoses (server/judge.ts
 * adversarialEvaluation and adversarialRerun, from docs/research/qed-qa-reliability). The files' repository paths are kept as plain
 * file names. october-sepolia.json: the transactions and contracts the QED team recorded on the Ethereum Sepolia test network on 19 and
 * 20 October 2026 (chain/rail/historical.ts), without the note that names the withheld file.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { historicalEvidence } from '../chain/rail/historical.ts'
import { adversarialEvaluation, adversarialRerun, publicLeaks } from '../server/judge.ts'

const APP = join(import.meta.dirname, '..')
const DIR = join(APP, 'evidence', 'public-snapshots')

export function snapshots(): Record<string, unknown> {
  const root = join(APP, '..', '..')
  const evaluation = adversarialEvaluation(root), rerun = adversarialRerun(root)
  const { excluded: _excluded, ...october } = historicalEvidence(join(APP, 'chain', 'vendor'))
  return {
    'adversarial.json': { format: 'qed-public-snapshot/1', what: 'The live adversarial evaluation of 24 November 2026 and its re-run, summarised from the files named in each part.', evaluation: evaluation && { ...evaluation, file: basename(evaluation.file) }, rerun: rerun && { ...rerun, file: basename(rerun.file) } },
    'october-sepolia.json': { format: 'qed-public-snapshot/1', ...october },
  }
}

if (import.meta.main) {
  const want = snapshots()
  let differs = 0
  mkdirSync(DIR, { recursive: true })
  for (const [name, value] of Object.entries(want)) {
    const text = `${JSON.stringify(value, null, 1)}\n`
    const leaks = publicLeaks(text)
    if (leaks.length) { console.error(`${name} carries what a public page must not: ${leaks.join('; ')}`); process.exit(1) }
    if (process.argv.includes('--check')) { let have = ''; try { have = readFileSync(join(DIR, name), 'utf8') } catch { /* missing */ } if (have !== text) { differs++; console.log(`${name} differs from its sources: run node scripts/public-snapshots.ts`) } }
    else { writeFileSync(join(DIR, name), text); console.log(`wrote evidence/public-snapshots/${name} (${text.length} bytes)`) }
  }
  process.exit(differs ? 1 : 0)
}
