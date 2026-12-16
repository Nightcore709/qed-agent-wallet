/**
 * The platform scripts (scripts/load/*, scripts/dr-drill.ts, scripts/metrics-check.ts) touch only a SCRATCH database and a SCRATCH home.
 * They refuse to start unless QED_DB and HOME are both set, absolute, inside a scratch folder (the system's temporary folder, /tmp, or
 * QED_SCRATCH_ROOT), and neither is the checkout's data folder, the real home, or anything under ~/.qed (the owner's key escrow).
 * An unset HOME would make the application look in ~/.qed/keys for the migration-copy key; an unset QED_DB opens the checkout's data/qed.db.
 *   import { requireScratch } from './lib/scratch-only.ts'; requireScratch('name')     (exits 2 with the reason)
 *   node scripts/lib/scratch-only.ts <name>                                           (for shell scripts)
 */
import { realpathSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

type Env = Record<string, string | undefined>
const real = (p: string): string => { let q = resolve(p); const tail: string[] = []; for (;;) { try { return join(realpathSync(q), ...tail.reverse()) } catch { const up = dirname(q); if (up === q) return resolve(p); tail.push(q.slice(up.length + 1)); q = up } } }
const under = (p: string, root: string): boolean => p === root || p.startsWith(root + sep)

/** The reasons these variables are not a scratch pair; empty when they are. */
export function scratchProblems(env: Env = process.env): string[] {
  const out: string[] = []
  const tmpRoots = [tmpdir(), '/tmp', '/private/tmp'].map(real)
  // QED_SCRATCH_ROOT may only NARROW the scratch area: it must itself be under the system's temporary folder, and QED_DB and HOME must be under it
  const narrow = env.QED_SCRATCH_ROOT ? real(env.QED_SCRATCH_ROOT) : null
  if (narrow !== null && (!env.QED_SCRATCH_ROOT!.startsWith('/') || !tmpRoots.some((r) => under(narrow, r)))) out.push(`QED_SCRATCH_ROOT=${env.QED_SCRATCH_ROOT} is not under the system's temporary folder`)
  const roots = narrow !== null && tmpRoots.some((r) => under(narrow, r)) ? [narrow] : tmpRoots
  const app = real(join(dirname(fileURLToPath(import.meta.url)), '..', '..'))
  const homes = [real(userInfo().homedir)] // the account's own home, never $HOME (which is what is being checked)
  for (const name of ['QED_DB', 'HOME'] as const) {
    const v = env[name]
    if (!v) { out.push(`${name} is not set (it must be an explicit scratch path)`); continue }
    if (!v.startsWith('/')) { out.push(`${name} is not an absolute path`); continue }
    const p = real(v)
    if (!roots.some((r) => under(p, r))) out.push(`${name}=${v} is not inside a scratch folder (${roots.slice(0, 3).join(', ')})`)
    if (under(p, join(app, 'data')) || /\/apps\/qed-demo\/data(\/|$)/.test(p)) out.push(`${name} is inside a checkout's data folder`)
    if (/\/\.claude\/worktrees(\/|$)/.test(p)) out.push(`${name} is inside a .claude/worktrees folder`)
    if (homes.some((h) => under(p, join(h, '.qed')) || under(p, join(h, 'qed-approved-release')))) out.push(`${name} is inside ~/.qed (the owner's key escrow) or ~/qed-approved-release`)
    if (name === 'HOME' && homes.includes(p)) out.push('HOME is the real home folder')
  }
  return out
}

export function requireScratch(who: string, env: Env = process.env): void {
  const p = scratchProblems(env)
  if (p.length) { console.error(`${who}: refusing to start: ${p.join('; ')}. Run with QED_DB=<scratch>/qed.db and HOME=<scratch>/home.`); process.exit(2) }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) requireScratch(process.argv[2] ?? 'script')
