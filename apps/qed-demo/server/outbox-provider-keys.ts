/**
 * The ONE function that reads a provider credential for the worker (R17, ADR-3 A1, review M7). The entrypoint moves every `QED_ADAPTER_<ID>_SECRET` into a file
 * `/run/qed-outbox/QED_ADAPTER_<ID>_SECRET` (mode 0400, owned by the worker's user) and the supervisor strips the variables from every child, so the API, the
 * engine and the wallet service never hold one. The money-mode lane's credential proof (ADR-1 A1) sits on top of this function: it reads, it does not prove.
 * A development run with no such directory may still pass the variable itself. Never logged; never returned in an error.
 *
 * THE LIMIT THAT REMAINS (server/adapters/README.md): a process that can write the database can still add a passkey credential and sign an approval, and so
 * get a row the worker will pay; the worker's re-proof stops a rewritten row, not a forged approval. A credential file stops other processes reading a key; it
 * does not make the database trustworthy.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const OUTBOX_SECRETS_DIR = '/run/qed-outbox'
export const adapterSecretName = (id: string): string => `QED_ADAPTER_${id.toUpperCase().replace(/-/g, '_')}_SECRET`

export function adapterSecret(id: string, env: Record<string, string | undefined> = process.env, dir: string = OUTBOX_SECRETS_DIR): string | null {
  const name = adapterSecretName(id)
  try { const v = readFileSync(join(dir, name), 'utf8').trim(); if (v) return v } catch { /* no file: a development run, or no credential */ }
  return env[name]?.trim() || null
}
