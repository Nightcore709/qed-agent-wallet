/**
 * ADR-6 amendment A3: in `live` the key-encryption key never lies in a file. The supervisor opens the hand-off (decision
 * 5), holds the key record in memory, and hands it to each process of its own user that it starts, through an inherited
 * pipe on file descriptor 3, named by QED_KEK_FD=3. The process reads it once, at the first use of server/key-config.ts,
 * and removes the variable, so that what it starts in turn neither sees the name nor reads a descriptor it does not own.
 * A process started as the API's user (setpriv --reuid, chain/rail/caps.ts asApiUser) never gets the pipe or the name:
 * the API and the engine hold no key (R15).
 *
 * `paper` and `sandbox` keep today's file under the secrets folder (A3); nothing here runs for them.
 */
import { type ChildProcess, spawn as nodeSpawn, type SpawnOptions } from 'node:child_process'
import { closeSync, fstatSync, readFileSync } from 'node:fs'
import type { Writable } from 'node:stream'
import { EnvKekProvider } from './keys.ts'

let record: string | null = null
let provider: EnvKekProvider | null = null
/** Keeps the key record in this process's memory and checks it; later loads return the same key. */
export function holdKek(text: string): void {
  provider = new EnvKekProvider('QED_KEK', { QED_KEK: text.trim() })
  provider.load()
  record = text.trim()
}
export const kekHeld = (): boolean => record !== null
/**
 * The held key, for server/key-config.ts: the one this process holds, or the one on the pipe its parent gave it (read
 * once; the descriptor must be a pipe). Undefined when neither.
 */
export function heldKekProvider(env: Record<string, string | undefined> = process.env): EnvKekProvider | undefined {
  if (provider) return provider
  const fd = env.QED_KEK_FD
  if (fd === undefined || fd === '') return undefined
  delete env.QED_KEK_FD
  if (env !== process.env) delete process.env.QED_KEK_FD
  if (fd !== '3') throw new Error(`QED_KEK_FD is 3 or unset (it was "${String(fd).slice(0, 8)}")`)
  let st
  try { st = fstatSync(3) } catch { throw new Error('QED_KEK_FD=3 but this process has no descriptor 3: the key-encryption key pipe was not given') }
  // Node gives a child's extra 'pipe' as a socket pair on Unix; a FIFO is the shell's way. Anything else is refused.
  if (!st.isFIFO() && !st.isSocket()) throw new Error('QED_KEK_FD=3 but descriptor 3 is not a pipe; refusing to read it')
  let text: string
  try { text = readFileSync(3, 'utf8') } finally { try { closeSync(3) } catch { /* closed */ } }
  holdKek(text)
  return provider!
}

/**
 * What a spawn does about the key (review C of stage 1): the pipe goes to a child only when this process holds the key AND
 * the caller marks the child as one that reads it (`receivesKey`, false by default: scripts/deploy/children.ts and the
 * supervisor's one-off commands say it explicitly). As a second refusal, never to a child started as another user
 * (setpriv --reuid). The name QED_KEK_FD is removed from every child's environment unless it is given the pipe.
 */
export function keyPipePlan(args: readonly string[], opts: SpawnOptions, receivesKey: boolean): { pipe: boolean; stdio: SpawnOptions['stdio'] & unknown[]; env: NodeJS.ProcessEnv } {
  const env: NodeJS.ProcessEnv = { ...(opts.env ?? process.env) }
  delete env.QED_KEK_FD
  const stdio = (Array.isArray(opts.stdio) ? [...opts.stdio] : ['ignore', 'pipe', 'pipe']) as unknown[]
  while (stdio.length < 3) stdio.push('ignore')
  const pipe = record !== null && receivesKey && !args.some((a) => a.startsWith('--reuid='))
  return pipe ? { pipe, stdio: [stdio[0], stdio[1], stdio[2], 'pipe'] as SpawnOptions['stdio'] & unknown[], env: { ...env, QED_KEK_FD: '3' } } : { pipe, stdio: stdio.slice(0, 3) as SpawnOptions['stdio'] & unknown[], env }
}
/** The supervisor's spawn: the plan above, then node's own spawn; the record is written to the pipe and the pipe closed. */
export function spawnWithKek(file: string, args: readonly string[], opts: SpawnOptions, receivesKey = false): ChildProcess {
  const plan = keyPipePlan(args, opts, receivesKey)
  const c = nodeSpawn(file, args, { ...opts, shell: false, env: plan.env, stdio: plan.stdio }) // R17 lead, at merge: never a shell, whatever the caller passes (ASVS V1.2.5)
  if (plan.pipe) {
    const p = c.stdio[3] as Writable | null
    if (p) { p.on('error', () => { /* a child that dies before reading it */ }); p.end(`${record}\n`) }
  }
  return c
}

// A process given the pipe reads it at once, when this module is first imported (server/key-config.ts and
// server/kek-handoff.ts import it), and closes the descriptor: nothing it starts later can inherit it.
if (process.env.QED_KEK_FD !== undefined) heldKekProvider(process.env)
