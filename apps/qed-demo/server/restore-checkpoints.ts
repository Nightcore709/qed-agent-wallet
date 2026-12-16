/**
 * ADR-6 A5, as the review of stage 1 fixed it (review B): what a restore does with its checkpoint check, decided in one
 * place, so that nothing about checkpoints can stop a start AFTER the live database was replaced.
 *
 *   checkBeforeRestore  runs `scripts/checkpoint.ts restore-check --manifest`, which opens the backup in a private scratch
 *                       folder and checks it against the fetched checkpoint set; the live database is not read or written.
 *                       `strict` (the mode's start checks the preflight: live): any failure stops here, nothing changed.
 *                       Otherwise any failure (a refusal, a failed self-test, a refused configuration, a crash) is recorded
 *                       and the restore goes on.
 *   markAfterRestore    runs `mark-restored` after the restore and its verify: the mark follows the restored chains. Its
 *                       failure is recorded and never stops the start (the next checkpoint then refuses, which is an incident).
 * The supervisor (scripts/deploy/supervise.ts restoreIfAsked) calls the first before it touches the live database and the
 * second after, and writes both records into its restore record, which stops the restore being applied twice.
 */
export interface Ran { code: number | null }
type Say = (level: 'info' | 'warn' | 'error', event: string, fields?: Record<string, unknown>) => void

async function exitOf(run: () => Promise<Ran>): Promise<number | null | 'threw'> {
  try { return (await run()).code } catch { return 'threw' }
}

export async function checkBeforeRestore(o: { strict: boolean; room?: () => Promise<{ stop: boolean; reason?: string }>; run: () => Promise<Ran>; say: Say }): Promise<{ stop: boolean; record: string }> {
  // review round 3: the scratch copy of the backup needs room first; without it, live stops here and elsewhere the check is skipped
  if (o.room) {
    let d: { stop: boolean; reason?: string }
    try { d = await o.room() } catch (e) { d = { stop: true, reason: (e as Error).message } }
    if (d.stop) {
      if (o.strict) {
        o.say('error', 'no room for the restore\'s checkpoint check, before the live database was touched', { reason: d.reason })
        return { stop: true, record: `refused before the restore: no room for the scratch copy (${d.reason ?? 'no reason given'})` }
      }
      o.say('warn', 'no room for the restore\'s checkpoint check: recorded, the check skipped, and the restore goes on', { reason: d.reason })
      return { stop: false, record: `not checked: no room for the scratch copy (${d.reason ?? 'no reason given'})` }
    }
  }
  const code = await exitOf(o.run)
  if (code === 0) return { stop: false, record: 'checked against the checkpoints' }
  if (o.strict) {
    o.say('error', 'the checkpoint check refused this restore before the live database was touched', { exit: code })
    return { stop: true, record: `refused before the restore (exit ${code})` }
  }
  o.say('warn', 'the checkpoint check of this restore did not pass or could not run: recorded, and the restore goes on', { exit: code })
  return { stop: false, record: `the checkpoint check did not pass or could not run (exit ${code}); recorded, and the restore went on` }
}

export async function markAfterRestore(o: { run: () => Promise<Ran>; say: Say }): Promise<{ record: string }> {
  const code = await exitOf(o.run)
  if (code === 0) return { record: 'the mark follows the restored chains' }
  o.say('warn', 'the checkpoint mark was not set to the restored chains: the next checkpoint will refuse and open an incident', { exit: code })
  return { record: `the mark was not set (exit ${code})` }
}
