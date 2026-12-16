/**
 * Credential-environment proof (R17, ADR-1 amendment A1). A money provider's credential is accepted for a mode only when proved to belong to that mode's environment:
 * paper holds no money credential at all, sandbox needs a TEST one, live needs a LIVE one. The proof runs in a fixed order:
 *   1. the credential's documented key FORMAT, checked with no network call; a format that says the other environment refuses at once;
 *   2. the FIXED HOST of the flavour: a constant in the provider's entry here, never configuration; a provider with no host for the flavour has no such flavour
 *      (no sandbox flavour: only the simulator is used);
 *   3. only then the provider's OWN LOOKUP on a read-only endpoint, against the flavour's host, so that the proof can never be the first live contact.
 * A credential whose format settles it and whose provider has no lookup is accepted on the format; one of no known format needs the lookup, and without one cannot be proved
 * and is refused. A value is never printed, logged or returned: every result and message names the provider and the variable only.
 * No money provider has an adapter yet, so the registry is empty today; an adapter registers its entry here (`registerCredentialProvider`) when it is built.
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { MODE_TABLE, type MoneyMode } from './mode.ts'

export type Environment = 'test' | 'live'
export interface CredentialProvider {
  id: string; label: string
  /** The environment variables that hold this provider's credential. */
  vars: readonly string[]
  /** Documented key formats of each environment; either list may be empty (the format then settles nothing). */
  formats: { test: readonly RegExp[]; live: readonly RegExp[] }
  /** The fixed base host of each flavour. A missing `test` means the provider has no sandbox flavour. */
  hosts: { test?: string; live: string }
  /** The provider's own answer, on a read-only endpoint, about the environment the credential belongs to; null: no answer. Called with the host of the flavour only. */
  lookup?: (value: string, host: string) => Promise<Environment | null>
}
export interface Proof { ok: boolean; environment?: Environment; by?: 'key-format' | 'lookup'; reason: string }

const providers = new Map<string, CredentialProvider>()
export function registerCredentialProvider(p: CredentialProvider): void { providers.set(p.id, p) }
export const credentialProviders = (): CredentialProvider[] => [...providers.values()]

const wordOf = (e: Environment): string => (e === 'test' ? 'sandbox' : 'live')
/** Steps 1 and 2: no network. `settled` is the environment the format proves, if it does. */
function offline(p: CredentialProvider, value: string, mode: MoneyMode): { refusal: string } | { settled: boolean } {
  const need = MODE_TABLE[mode].credentialEnvironment
  if (need === null) return { refusal: `${p.label}: paper holds no credential for any money service` }
  if (!p.hosts[need]) return { refusal: `${p.label} has no ${wordOf(need)} flavour here, so no credential of its can be used in this mode (only the simulator is)` }
  const isTest = p.formats.test.some((r) => r.test(value)), isLive = p.formats.live.some((r) => r.test(value))
  if (need === 'test' && isLive && !isTest) return { refusal: `${p.label}: the credential's format is a live one, refused in the sandbox mode` }
  if (need === 'live' && isTest && !isLive) return { refusal: `${p.label}: the credential's format is a test one, refused in the live mode` }
  return { settled: need === 'test' ? isTest && !isLive : isLive && !isTest }
}
export async function proveCredential(p: CredentialProvider, value: string, mode: MoneyMode): Promise<Proof> {
  const off = offline(p, value, mode)
  if ('refusal' in off) return { ok: false, reason: off.refusal }
  const need = MODE_TABLE[mode].credentialEnvironment!
  if (!p.lookup) return off.settled ? { ok: true, environment: need, by: 'key-format', reason: 'the format settles it' } : { ok: false, reason: `${p.label}: the credential's environment cannot be proved (its format settles nothing and the provider has no lookup)` }
  let answer: Environment | null
  try { answer = await p.lookup(value, p.hosts[need]!) } catch { return { ok: false, reason: `${p.label}: the provider's own lookup failed, so the credential's environment cannot be proved` } }
  if (answer === null) return { ok: false, reason: `${p.label}: the provider's own lookup gave no answer, so the credential's environment cannot be proved` }
  if (answer !== need) return { ok: false, reason: `${p.label}: the provider's own answer says this credential is for the ${answer} environment, not ${need === 'test' ? 'the sandbox' : 'live'}` }
  return { ok: true, environment: need, by: 'lookup', reason: 'the provider\'s own answer confirms it' }
}

export interface CredentialRefusal { variable: string; provider: string; why: string }
/** The variables set in this environment whose credential cannot fit the mode, by steps 1 and 2 (no network). Names only. */
export function credentialRefusals(mode: MoneyMode, env: Record<string, string | undefined>): CredentialRefusal[] {
  const out: CredentialRefusal[] = []
  for (const p of providers.values()) for (const v of p.vars) {
    const value = env[v]
    if (value === undefined || value === '') continue
    const off = offline(p, value, mode)
    if ('refusal' in off) out.push({ variable: v, provider: p.id, why: off.refusal })
  }
  return out
}
/** What loadConfig calls. */
export function assertCredentialsFit(mode: MoneyMode, env: Record<string, string | undefined>): void {
  const r = credentialRefusals(mode, env)
  if (r.length) throw new Error(`Configuration: ${r.map((x) => `${x.variable} (${x.why})`).join('; ')}. The value is not shown.`)
}

/**
 * The owner's file of sandbox keys (~/.qed/r17-sandbox.env). It is read ONLY here, ONLY in sandbox, ONLY if present, and no value is displayed: the object holds the values
 * privately, shows names, and hands one value over only to the adapter that asks for it by name.
 */
export class SandboxCredentials {
  readonly #values: Map<string, string>
  constructor(values: Map<string, string>) { this.#values = values }
  names(): string[] { return [...this.#values.keys()].sort() }
  describe(): string { return `${this.#values.size} sandbox credential(s) by name: ${this.names().join(', ') || 'none'}` }
  use(name: string): string | undefined { return this.#values.get(name) }
  toJSON(): { names: string[] } { return { names: this.names() } }
  toString(): string { return this.describe() }
  [Symbol.for('nodejs.util.inspect.custom')](): string { return this.describe() }
}
export function readSandboxCredentialFile(mode: MoneyMode, file: string = join(homedir(), '.qed', 'r17-sandbox.env')): SandboxCredentials {
  const values = new Map<string, string>()
  if (MODE_TABLE[mode].credentialEnvironment !== 'test' || !existsSync(file)) return new SandboxCredentials(values)
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line)
    if (!m || line.trim().startsWith('#')) continue
    values.set(m[1]!, m[2]!.replace(/^(['"])(.*)\1$/, '$2'))
  }
  return new SandboxCredentials(values)
}
