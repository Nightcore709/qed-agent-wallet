/**
 * Each process its own operating-system user (R17 platform lane; ADR-3 amendment A1). In the image three services run
 * unprivileged, each as a user of its own, under the supervisor:
 *
 *   api      qedapp      the HTTP service
 *   engine   qedengine   scheduling, reconciliation, prices
 *   outbox   qedoutbox   the outbox worker (the adapters lane's process: the only user that may read live provider credentials)
 *
 * They share the database file through ONE group (QED_DB_GID, "qedapp", the API's own group since R15: the data folder and the
 * database's files are the supervisor user's, group qedapp, 660; the folder is set-group-id and sticky, so no one of them can delete or rename another's
 * file). The API and the engine also share a second group (QED_TOKEN_GID, "qedtok") for the wallet service's token copy; the
 * outbox worker is NOT in it. Nothing else is shared: each user's primary group is its own, none holds a capability, none can
 * gain a privilege (setpriv --no-new-privs), none reads a key.
 *
 * This module is pure: it builds the setpriv command and checks the ids the entrypoint exported, so a test can read exactly
 * what the supervisor will run. The supervisor itself is the keys' user (the wallet service's, "node"): it holds the
 * key-encryption key for migrations, backups and the wallet service, and starts the wallet service as that same user; the
 * supervisor and the wallet service therefore share a user today (see docs/handoff/r17/platform/PLATFORM.md, "What is still shared").
 */
import { join, resolve, sep } from 'node:path'

export type Role = 'api' | 'engine' | 'outbox'
export const ROLES: readonly Role[] = ['api', 'engine', 'outbox']
export interface RoleIds { role: Role; uid: number; gid: number; groups: number[] }
type Env = Record<string, string | undefined>

const ID = /^[1-9]\d*$/
const NAMES: Record<Role, { uid: string; gid: string }> = {
  api: { uid: 'QED_API_UID', gid: 'QED_API_GID' },
  engine: { uid: 'QED_ENGINE_UID', gid: 'QED_ENGINE_GID' },
  outbox: { uid: 'QED_OUTBOX_UID', gid: 'QED_OUTBOX_GID' },
}
/** Which shared groups each role belongs to: the database for all three; the wallet token for the API and the engine only. */
const SHARED: Record<Role, ('QED_DB_GID' | 'QED_TOKEN_GID')[]> = { api: ['QED_DB_GID', 'QED_TOKEN_GID'], engine: ['QED_DB_GID', 'QED_TOKEN_GID'], outbox: ['QED_DB_GID'] }

/** The ids exported for a role, or null when none are set (a checkout, or a host that starts the container as one user). Throws when set but wrong. */
export function roleIds(role: Role, env: Env = process.env): RoleIds | null {
  const n = NAMES[role]
  const uid = env[n.uid], gid = env[n.gid]
  if (!uid && !gid) return null
  if (!ID.test(uid ?? '') || !ID.test(gid ?? '')) throw new Error(`${n.uid} and ${n.gid} must both be the numeric ids of an unprivileged user (not 0)`)
  const groups: number[] = []
  for (const g of SHARED[role]) {
    const v = env[g]
    if (v === undefined || v === '') continue
    if (!ID.test(v)) throw new Error(`${g} must be the numeric id of an unprivileged group (not 0)`)
    groups.push(Number(v))
  }
  return { role, uid: Number(uid), gid: Number(gid), groups }
}

export interface Plan { ids: Partial<Record<Role, RoleIds>>; problems: string[] }

/**
 * What the supervisor checks before it starts anything: every role that is to run has its own ids; no two roles share a user id
 * or a primary group id; no role's primary group is one of the shared groups; no id is the supervisor's own. `wanted` names the
 * roles this start will run (the outbox worker only when its entry point is configured). Each problem is a plain sentence.
 */
export function planUsers(env: Env = process.env, wanted: readonly Role[] = ['api', 'engine'], supervisorUid: number | undefined = process.getuid?.()): Plan {
  const ids: Partial<Record<Role, RoleIds>> = {}
  const problems: string[] = []
  for (const r of wanted) {
    try {
      const x = roleIds(r, env)
      if (x) ids[r] = x
      else if (env.QED_IN_IMAGE === '1') problems.push(`the ${r} has no user of its own (${NAMES[r].uid} and ${NAMES[r].gid} are not set)`)
    } catch (e) { problems.push((e as Error).message) }
  }
  const list = Object.values(ids)
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i]!, b = list[j]!
    if (a.uid === b.uid) problems.push(`the ${a.role} and the ${b.role} run as the same user (id ${a.uid})`)
    if (a.gid === b.gid) problems.push(`the ${a.role} and the ${b.role} share a primary group (id ${a.gid})`)
  }
  const shared = new Set(['QED_DB_GID', 'QED_TOKEN_GID'].map((k) => env[k]).filter((v): v is string => Boolean(v)).map(Number))
  for (const x of list) {
    // the API's own group IS the database group, as in the image since R15 (qedapp); no other role's may be a shared one
    if (shared.has(x.gid) && !(x.role === 'api' && String(x.gid) === env.QED_DB_GID)) problems.push(`the ${x.role}'s own group (id ${x.gid}) is one of the shared groups`)
    if (supervisorUid !== undefined && supervisorUid !== 0 && x.uid === supervisorUid) problems.push(`the ${x.role} runs as the supervisor's own user (id ${x.uid})`)
  }
  if (list.length && !env.QED_DB_GID) problems.push('QED_DB_GID is not set, so the services could not share the database file')
  return { ids, problems }
}

/**
 * The command that starts `file args` as the role's user: setpriv with that user and group, ONLY the shared groups it is entitled to
 * (never `--clear-groups` away from the database, never an extra), no capability, no new privilege. With no ids set: the command
 * unchanged apart from dropping capabilities when the container has them (the caller passes the existing fallback).
 */
export function serviceCommand(role: Role, file: string, args: string[], env: Env = process.env, fallback: (f: string, a: string[]) => { file: string; args: string[] } = (f, a) => ({ file: f, args: a })): { file: string; args: string[] } {
  const x = roleIds(role, env)
  if (!x) return fallback(file, args)
  const groups = x.groups.length ? [`--groups=${x.groups.join(',')}`] : ['--clear-groups']
  return { file: env.QED_SETPRIV || '/usr/bin/setpriv', args: [`--reuid=${x.uid}`, `--regid=${x.gid}`, ...groups, '--inh-caps=-all', '--ambient-caps=-all', '--no-new-privs', '--', file, ...args] }
}

/**
 * m8: QED_OUTBOX_ENTRY (the outbox worker's entry point) must be a file inside the app's own code folder (server/ or scripts/), which in the image is
 * root's and read-only to every service user: never a path in the data folder or the temporary folder, where a service user could have written the code
 * that would then run with the outbox worker's credentials. Returns the reason, or null when the path is acceptable.
 */
export function outboxEntryProblem(entry: string, appRoot: string, dataDirs: string[], realpath: (p: string) => string = (p) => p): string | null {
  const root = realpath(appRoot)
  let abs: string
  try { abs = realpath(resolve(appRoot, entry)) } catch { return `${entry} does not exist` }
  const inside = (p: string, d: string): boolean => p === d || p.startsWith(d.endsWith(sep) ? d : d + sep)
  if (!inside(abs, join(root, 'server')) && !inside(abs, join(root, 'scripts'))) return `${entry} is not inside the app's own server/ or scripts/ folder (it resolves to ${abs})`
  if (/\.\./.test(entry)) return `${entry} climbs out of the folder it starts in`
  for (const d of dataDirs) if (inside(abs, realpath(d))) return `${entry} is inside the data folder`
  if (!/\.(ts|js|mjs)$/.test(abs)) return `${entry} is not a script`
  return null
}

/** The names of the adapter credential variables in an environment (QED_ADAPTER_*), never their values. */
export const adapterVariables = (env: Record<string, string | undefined>): string[] => Object.keys(env).filter((k) => k.startsWith('QED_ADAPTER_') && env[k] !== undefined)
/** Refuses an environment that still holds an adapter credential: they live in files for the outbox worker alone (entrypoint.sh moves them). Names only in the message. */
export function assertNoAdapterEnv(env: Record<string, string | undefined>, whose: string): void {
  const names = adapterVariables(env)
  if (names.length) throw new Error(`${whose} has adapter credential variables in its environment (${names.join(', ')}): they belong in /run/qed-outbox files for the outbox worker alone, moved by the entrypoint`)
}
