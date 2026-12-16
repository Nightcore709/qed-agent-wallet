/**
 * The supervisor's command for the key pins (R17 CUSTODY round 4). Run by an operator or the supervisor, never by the API or the worker, into a folder the API's user cannot write.
 *   QED_PIN_FILE=<path> QED_PIN_SIGNING_KEY_FILE=<pem> node scripts/custody-pins.ts record <keyRef> <publicKeyHex> <reason...>
 *   QED_PIN_FILE=<path> QED_PIN_SIGNING_KEY_FILE=<pem> node scripts/custody-pins.ts change <keyRef> <publicKeyHex> <operator> <reason...>
 * Each success prints one audit line as JSON (the supervisor appends it to its own log). The signing key is an Ed25519 private key in PEM; its public half is what the runtime
 * is given as the anchor key. Live also needs QED_PIN_STATEMENT_FILE (the key ceremony's signed statement, JSON), and refuses until the build has a trust root.
 */
import { readFileSync } from 'node:fs'
import { loadSigningKey, PinWriter } from '../server/custody/pin-writer.ts'

const [cmd, keyRef, hex, ...rest] = process.argv.slice(2)
const file = process.env.QED_PIN_FILE, keyFile = process.env.QED_PIN_SIGNING_KEY_FILE
if (!file || !keyFile || !cmd || !keyRef || !hex) { console.error('usage: see the header of scripts/custody-pins.ts'); process.exit(2) }
const live = process.env.QED_PIN_STATEMENT_FILE !== undefined // live is asked for by giving the key ceremony's statement
const w = PinWriter.open(file, { signingKey: loadSigningKey(keyFile), audit: (action, detail) => console.log(JSON.stringify({ at: Date.now(), action, ...detail })), live, ...(live && process.env.QED_PIN_STATEMENT_FILE ? { statement: JSON.parse(readFileSync(process.env.QED_PIN_STATEMENT_FILE, 'utf8')) as unknown } : {}) })
try {
  if (cmd === 'record') w.record(keyRef, hex, rest.join(' '))
  else if (cmd === 'change') w.change(keyRef, hex, { operator: rest[0] ?? '', reason: rest.slice(1).join(' ') })
  else { console.error('unknown command'); process.exit(2) }
} finally { w.close() }
