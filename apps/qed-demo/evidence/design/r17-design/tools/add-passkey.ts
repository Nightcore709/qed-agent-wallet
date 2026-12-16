// R17 design lane, DF-4's rendered check: a second passkey for a household on the lane's OWN seeded stack, added exactly as
// scripts/demo-seed.ts adds the returning household's ("second passkey, in its cool-off"): the account signs in with its software
// passkey, confirms with it (a fresh confirmation, as the server requires to add a device beside another), and registers a second
// software passkey. That passkey then cools off for its first 24 hours, so Security says what it may not approve, in the
// household's own currency. Nothing is approved or moved. No secret is printed; the new key is kept only in this process.
//
//   QED_WALK_BASE=http://localhost:<port> QED_DEMO_ACCOUNTS=<accounts file> node evidence/design/r17-design/tools/add-passkey.ts <key>
import { readFileSync } from 'node:fs'
import { makeSession } from '../../../../scripts/lib/demo-kit.ts'
import { signIn, stepUp } from '../../../../scripts/lib/passkey-client.ts'
import { PersistentAuthenticator } from '../../../../scripts/lib/persistent-authenticator.ts'

const [key] = process.argv.slice(2)
if (!key) { console.error('usage: add-passkey.ts <account key>'); process.exit(2) }
const base = (process.env.QED_WALK_BASE ?? '').replace(/\/$/, '')
if (!base) throw new Error('QED_WALK_BASE is not set: there is no default stack. Nothing was done.')
if ([5174, 5175, 5176].includes(Number(new URL(base).port || 80))) throw new Error(`${base} is the review build's: this adds a passkey only on the lane's own stack. Nothing was done.`)
const file = JSON.parse(readFileSync(process.env.QED_DEMO_ACCOUNTS ?? '', 'utf8')) as { base: string; origin: string; people: Record<string, { passkey: unknown }> }
if (new URL(file.base).port !== new URL(base).port) throw new Error(`the accounts file was made for ${file.base}, not ${base}. Nothing was done.`)
const rec = file.people[key]
if (!rec?.passkey) throw new Error(`no account "${key}" with a passkey in the accounts file. Nothing was done.`)
const auth = new PersistentAuthenticator(file.origin, rec.passkey as never)
const s = makeSession(base)
await signIn(s.ok, auth)
await stepUp(s.ok, auth)
const second = new PersistentAuthenticator(file.origin)
const b = await s.ok('POST', '/api/security/passkeys/begin')
await s.ok('POST', '/api/security/passkeys/finish', { challengeId: b.challengeId, response: second.create(b.options), passkeyName: 'R17 second device (cooling off)' })
console.log(`added a second passkey to ${key}: it cools off for its first 24 hours`)
