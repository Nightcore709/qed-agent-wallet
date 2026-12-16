/**
 * Where a spec's photographs go. A whole browser run used to rewrite 76 tracked pictures under `evidence/` (a run that
 * checks the product must not change the repository). The tracked folder is written only when the person running asks
 * for it with QED_WRITE_EVIDENCE=1; otherwise the same relative path is made under browser/results/shots, which git ignores.
 */
import { join } from 'node:path'

const APP = join(import.meta.dirname, '..', '..')

/** `evidence/<parts>` when QED_WRITE_EVIDENCE=1, else `browser/results/shots/<parts>`. `env` is for tests. */
export function evidenceDir(parts: string[], env: Record<string, string | undefined> = process.env): string {
  return env.QED_WRITE_EVIDENCE === '1' ? join(APP, 'evidence', ...parts) : join(APP, 'browser', 'results', 'shots', ...parts)
}
