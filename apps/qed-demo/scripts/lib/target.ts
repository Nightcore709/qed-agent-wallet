/**
 * D-268: a script that makes an account, signs in, presses something or writes a file from a stack's state names its stack or does nothing.
 * Three rules, one place:
 *   1. the stack is NAMED (an address the caller gave; there is no default), local only;
 *   2. an argument the script does not know is refused, never skipped (a bare port in the wrong place once went to the review build);
 *   3. the review build's ports (5174 to 5176) are taken only with --review-build.
 * A script that only reads and has no stack may keep a default, if that default can never be 5174 to 5176.
 */
export const REVIEW_PORTS = [5174, 5175, 5176]

export interface Parsed { flags: Record<string, string>; bare: Set<string>; rest: string[] }

/**
 * Parse `--name value`, `--name` and (when `positional` is true) bare words. Anything else throws. `value` are flags that take a value,
 * `bare` are flags that do not.
 */
export function parseArgs(argv: string[], spec: { value?: string[]; bare?: string[]; positional?: boolean }): Parsed {
  const value = spec.value ?? [], bare = [...(spec.bare ?? []), 'review-build']
  const out: Parsed = { flags: {}, bare: new Set(), rest: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    if (a.startsWith('--')) {
      const n = a.slice(2)
      if (value.includes(n)) { const v = argv[++i]; if (v === undefined || v.startsWith('--')) throw new Error(`--${n} needs a value`); out.flags[n] = v }
      else if (bare.includes(n)) out.bare.add(n)
      else throw new Error(`Unknown argument ${a}. Known: ${[...value.map((v) => `--${v} <value>`), ...bare.map((b) => `--${b}`)].join(', ')}. Nothing was done.`)
    } else if (spec.positional) out.rest.push(a)
    else throw new Error(`Unexpected argument "${a}": every option is a --flag, and the stack is named with --api or --base. Nothing was done.`)
  }
  return out
}

/** A named stack: a port or a URL, local only; a review-build port only with --review-build. Returns the base URL without a trailing slash. */
export function namedStack(arg: string | undefined, what: string, reviewBuild: boolean): string {
  if (!arg) throw new Error(`${what} is not named. Give it explicitly; there is no default. Nothing was done.`)
  const base = /^\d+$/.test(arg) ? `http://localhost:${arg}` : arg.replace(/\/$/, '')
  let u: URL
  try { u = new URL(base) } catch { throw new Error(`${what} "${arg}" is not a port or a URL. Nothing was done.`) }
  if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(u.hostname)) throw new Error(`${what} must be a local address, not ${u.hostname}. Nothing was done.`)
  if (REVIEW_PORTS.includes(Number(u.port || 80)) && !reviewBuild) throw new Error(`Port ${u.port} is the review build's (5174 to 5176): it is taken only with --review-build. Nothing was done.`)
  return base
}

/** The same check for a script that reads its address from an environment variable or a file. */
export const refuseReviewBuild = (base: string, reviewBuild: boolean, what = 'the stack'): string => namedStack(base, what, reviewBuild)

/** Print the refusal and stop with status 2 (a refusal is not a failure of the work: nothing was done). */
export function refuse(e: unknown): never {
  console.error(e instanceof Error ? e.message : String(e))
  process.exit(2)
}

/**
 * For the scripts that read a design fixture's session (a stack scripts/design-fixture.ts made) and may be pointed at another interface with
 * QED_UI: the address is never the review build's, whatever the file or the variable says. The review build is not a fixture.
 */
export function fixtureBase(base: string): string {
  try { return namedStack(base, 'the interface (QED_UI or the fixture file)', false) } catch (e) { return refuse(e) }
}
