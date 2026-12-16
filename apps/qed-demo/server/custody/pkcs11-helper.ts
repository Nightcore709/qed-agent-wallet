/**
 * The PKCS #11 helper process (R17 CUSTODY lane): `node pkcs11-helper.ts`, one request as JSON on STANDARD INPUT, one answer as JSON on standard output, then exit.
 * The user PIN arrives on standard input only (never in an argument or the environment, which other processes can list), and is zeroed after login.
 * Every native call happens here, so a crash in the library ends this process and nothing else. Run by `pkcs11.ts`; never imported by the server.
 *
 *   {"op":"publicKey"|"sign"|"generate"|"check"|"list"?, "library":"/path/libsofthsm2.so", "token":"label", "pin":"...", "keyLabel":"...", "algorithm"?:..., "messageHex"?:...}
 *   -> {"ok":true, ...} or {"ok":false, "code":"...", "message":"..."}
 */
import { Pkcs11, Pkcs11Error } from './pkcs11-client.ts'
import { LabelInUse } from './pkcs11-client.ts'

interface Req { op: string; library: string; token: string; pin: string; keyLabel?: string; algorithm?: 'ed25519' | 'ecdsa-p256'; messageHex?: string }
const chunks: Buffer[] = []
process.stdin.on('data', (c: Buffer) => { chunks.push(c); if (Buffer.concat(chunks).length > 20_000) process.exit(3) })
process.stdin.on('end', () => {
  let out: Record<string, unknown>
  let p: Pkcs11 | null = null
  try {
    const r = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Req
    if (typeof r.library !== 'string' || typeof r.token !== 'string' || typeof r.pin !== 'string') throw new Error('bad request')
    p = new Pkcs11(r.library)
    p.initialize()
    const slot = p.slotOf(r.token)
    p.login(slot, r.pin, r.op === 'generate')
    r.pin = ''
    const label = r.keyLabel ?? ''
    if (r.op === 'check') out = { ok: true, tokenFound: true }
    else if (r.op === 'generate') { p.generate(label, r.algorithm!); const k = p.publicKey(label); out = { ok: true, algorithm: k.algorithm, publicKeyHex: k.raw.toString('hex'), extractable: p.privateValueReadable(label) } }
    else if (r.op === 'publicKey') { const k = p.publicKey(label); out = { ok: true, algorithm: k.algorithm, publicKeyHex: k.raw.toString('hex'), extractable: p.privateValueReadable(label) } }
    else if (r.op === 'sign') { const s = p.sign(label, Buffer.from(r.messageHex ?? '', 'hex')); out = { ok: true, algorithm: s.algorithm, signatureHex: s.signature.toString('hex'), publicKeyHex: p.publicKey(label).raw.toString('hex') } }
    else throw new Error('unknown op')
  } catch (e) {
    const rv = e instanceof Pkcs11Error ? e.rv : null
    // CKR_SLOT_ID_INVALID: no such token; CKR_PIN_INCORRECT / CKR_PIN_LOCKED; CKR_OBJECT_HANDLE_INVALID: no such key
    const code = e instanceof LabelInUse ? 'key_exists' : rv === 0x03n ? 'no_token' : rv === 0xa0n || rv === 0xa4n ? 'denied' : rv === 0x82n ? 'unknown_key' : 'failed'
    out = { ok: false, code, message: e instanceof Pkcs11Error || e instanceof LabelInUse ? e.message : 'The PKCS #11 helper failed.' }
  } finally { try { p?.finalize() } catch { /* the process exits next */ } }
  process.stdout.write(JSON.stringify(out!), () => process.exit(0))
})
