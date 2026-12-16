// R17 design lane: an account that has signed up and has not opened its household, on the lane's OWN seeded stack, so the set-up
// screen can be looked at (the money mode's set-up, ADR-5 A2's line). Made through the public API as add-household.ts makes one
// (sign up with an address and a random password, add a software passkey) and stopped before POST /api/household.
//
//   QED_WALK_BASE=http://localhost:<port> node evidence/design/r17-design/tools/signup-only.ts <accounts in> <accounts out> <key> <handle> <display name>
//
// It writes a COPY of the accounts file with the person added (mode 600; never the seed's own file). No secret is printed.
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { makeSession } from '../../../../scripts/lib/demo-kit.ts'
import { PersistentAuthenticator } from '../../../../scripts/lib/persistent-authenticator.ts'

const [src, out, key, handle, displayName] = process.argv.slice(2)
if (!src || !out || !key || !handle || !displayName) { console.error('usage: signup-only.ts <accounts in> <accounts out> <key> <handle> <display name>'); process.exit(2) }
const base = (process.env.QED_WALK_BASE ?? '').replace(/\/$/, '')
if (!base) throw new Error('QED_WALK_BASE is not set: there is no default stack. Nothing was done.')
if ([5174, 5175, 5176].includes(Number(new URL(base).port || 80))) throw new Error(`${base} is the review build's: this makes accounts only on the lane's own stack. Nothing was done.`)
const file = JSON.parse(readFileSync(existsSync(out) ? out : src, 'utf8')) as { base: string; origin: string; people: Record<string, Record<string, unknown>> }
if (new URL(file.base).port !== new URL(base).port) throw new Error(`${src} was made for ${file.base}, not ${base}. Nothing was done.`)
if (file.people[key]) { console.log(`${key} is already in ${out}: nothing made`); process.exit(0) }
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
const secret = (n: number): string => Array.from(randomBytes(n), (b) => alphabet[b % alphabet.length]).join('')
const rec = { kind: 'first-time', role: 'an R17 design account that has not opened its household', handle, email: `${handle.replace(/\./g, '-')}@example.in`, displayName, password: `${secret(5)}-${secret(5)}-${secret(5)}-${secret(5)}`, passkey: null as unknown, second: null, recoveryCodes: [] as string[], userId: null as string | null }
const save = (): void => { file.people[key] = rec; writeFileSync(out, `${JSON.stringify(file, null, 1)}\n`, { mode: 0o600 }); chmodSync(out, 0o600) }
const auth = new PersistentAuthenticator(file.origin)
save()
const s0 = makeSession(base)
rec.userId = String((await s0.ok('POST', '/api/auth/signup', { email: rec.email, password: rec.password, displayName, handle })).userId); save()
const b = await s0.ok('POST', '/api/security/passkeys/begin')
const f = await s0.ok('POST', '/api/security/passkeys/finish', { challengeId: b.challengeId, response: auth.create(b.options), passkeyName: 'Demo software passkey' })
rec.recoveryCodes = (f.recoveryCodes ?? []) as string[]
rec.passkey = auth.snapshot(); save()
console.log(`made ${key} (@${handle}): signed up, household not opened; written to ${out}`)
