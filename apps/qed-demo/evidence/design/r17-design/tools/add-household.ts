// R17 design lane: one more throwaway household on the lane's OWN seeded stack, made through the public API exactly as
// scripts/demo-seed.ts makes its accounts (sign up with an address and a random password, add a software passkey, open the
// household), so a currency or a state the seed does not make can be looked at: a pound household (DF-2's rendered check), a
// rupee household with no blockchain wallet (the wallet page's "not set up" state).
//
//   QED_WALK_BASE=http://localhost:<port> [QED_ADD_ZONE=Europe/London] node evidence/design/r17-design/tools/add-household.ts <accounts in> <accounts out> <key> <handle> <display name> <currency> [example]
//
// It reads the seed's accounts file and writes a COPY with the new person added (mode 600; never the seed's own file), so
// browser/support/r15.ts enter() can sign in as <key>. No secret is printed. Refused on the review build's ports.
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { makeSession } from '../../../../scripts/lib/demo-kit.ts'
import { signIn } from '../../../../scripts/lib/passkey-client.ts'
import { PersistentAuthenticator } from '../../../../scripts/lib/persistent-authenticator.ts'

const [src, out, key, handle, displayName, currency, example] = process.argv.slice(2)
if (!src || !out || !key || !handle || !displayName || !currency) { console.error('usage: add-household.ts <accounts in> <accounts out> <key> <handle> <display name> <currency> [example]'); process.exit(2) }
const base = (process.env.QED_WALK_BASE ?? '').replace(/\/$/, '')
if (!base) throw new Error('QED_WALK_BASE is not set: there is no default stack. Nothing was done.')
if ([5174, 5175, 5176].includes(Number(new URL(base).port || 80))) throw new Error(`${base} is the review build's: this makes accounts only on the lane's own stack. Nothing was done.`)
const file = JSON.parse(readFileSync(existsSync(out) ? out : src, 'utf8')) as { base: string; origin: string; people: Record<string, Record<string, unknown>> }
if (new URL(file.base).port !== new URL(base).port) throw new Error(`${src} was made for ${file.base}, not ${base}. Nothing was done.`)
if (file.people[key]) { console.log(`${key} is already in ${out}: nothing made`); process.exit(0) }

const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
const secret = (n: number): string => Array.from(randomBytes(n), (b) => alphabet[b % alphabet.length]).join('')
const rec = { kind: 'returning', role: `an R17 design household in ${currency}`, handle, email: `${handle.replace(/\./g, '-')}@example.in`, displayName, password: `${secret(5)}-${secret(5)}-${secret(5)}-${secret(5)}`, passkey: null as unknown, second: null, recoveryCodes: [] as string[], userId: null as string | null }
const save = (): void => { file.people[key] = rec; writeFileSync(out, `${JSON.stringify(file, null, 1)}\n`, { mode: 0o600 }); chmodSync(out, 0o600) }
const auth = new PersistentAuthenticator(file.origin)
save() // the credentials are on disk before the first request that could use them
const s0 = makeSession(base)
rec.userId = String((await s0.ok('POST', '/api/auth/signup', { email: rec.email, password: rec.password, displayName, handle })).userId); save()
const b = await s0.ok('POST', '/api/security/passkeys/begin')
const f = await s0.ok('POST', '/api/security/passkeys/finish', { challengeId: b.challengeId, response: auth.create(b.options), passkeyName: 'Demo software passkey' })
rec.recoveryCodes = (f.recoveryCodes ?? []) as string[]
rec.passkey = auth.snapshot(); save()
const s = makeSession(base)
await signIn(s.ok, auth)
const d = await s.ok('GET', `/api/household/defaults?currency=${encodeURIComponent(currency)}`)
// QED_ADD_ZONE (R17 D-c's pictures): the household's zone, chosen at set-up as the server takes it (profile.timeZone); India's when unset
const zone = process.env.QED_ADD_ZONE
await s.ok('POST', '/api/household', { opening: d.opening, profile: { ...d.profile, homeCurrency: currency, ...(zone ? { timeZone: zone } : {}) }, ...(example ? { exampleHistory: true } : {}) })
rec.passkey = auth.snapshot(); save()
const session = await s.ok('GET', '/api/session')
console.log(`made ${key} (@${handle}): home currency ${String(session.homeCurrency)}, set up ${String(session.setup)}; written to ${out}`)
