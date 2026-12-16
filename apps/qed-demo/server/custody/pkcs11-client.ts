/**
 * A minimal PKCS #11 client over `node:ffi` (R17 CUSTODY lane; Node 26 ships `node:ffi`, experimental: "unsafe... invalid pointers... can crash the process").
 * Read 10 Dec 2026: https://nodejs.org/docs/latest/api/ffi.md and OASIS PKCS #11 Cryptographic Token Interface Base Specification v3.0
 * (https://docs.oasis-open.org/pkcs11/pkcs11-base/v3.0/os/pkcs11-base-v3.0-os.html: the function names, CK_ATTRIBUTE and CK_MECHANISM layouts, CKR codes).
 *
 * THIS MODULE IS LOADED ONLY BY `pkcs11-helper.ts`, a child process of its own: a crash in a native library kills the helper and the call fails, it never
 * takes QED's API or worker down, and no PKCS #11 library is ever mapped into the server's own process. It uses the 64-bit LP64 layouts (CK_ULONG is
 * 8 bytes: macOS and Linux on arm64 and x86-64), and refuses to run elsewhere.
 *
 * What it does, and no more: find a token by label, log in as the user, make a key pair (private key sensitive, non-extractable, token object), find a key
 * by label, read a public key, sign. It never reads CKA_VALUE of a private key, and a test proves the module will not give it up.
 */
import { dlopen, getRawPointer } from 'node:ffi'
import { arch } from 'node:os'

export const CKR_OK = 0n
export const CKR: ReadonlyMap<bigint, string> = new Map<bigint, string>([
  [0x00n, 'CKR_OK'], [0x03n, 'CKR_SLOT_ID_INVALID'], [0x05n, 'CKR_GENERAL_ERROR'], [0x07n, 'CKR_ARGUMENTS_BAD'], [0x10n, 'CKR_ATTRIBUTE_READ_ONLY'], [0x11n, 'CKR_ATTRIBUTE_SENSITIVE'], [0x12n, 'CKR_ATTRIBUTE_TYPE_INVALID'], [0x13n, 'CKR_ATTRIBUTE_VALUE_INVALID'], [0x50n, 'CKR_DEVICE_ERROR'], [0x54n, 'CKR_FUNCTION_NOT_SUPPORTED'], [0x60n, 'CKR_KEY_FUNCTION_NOT_PERMITTED'], [0x70n, 'CKR_MECHANISM_INVALID'], [0x82n, 'CKR_OBJECT_HANDLE_INVALID'], [0xa0n, 'CKR_PIN_INCORRECT'], [0xa4n, 'CKR_PIN_LOCKED'], [0xb3n, 'CKR_SESSION_HANDLE_INVALID'], [0x100n, 'CKR_USER_ALREADY_LOGGED_IN'], [0x101n, 'CKR_USER_NOT_LOGGED_IN'], [0x191n, 'CKR_CRYPTOKI_ALREADY_INITIALIZED'],
])

const CKF_RW_SESSION = 0x2n, CKF_SERIAL_SESSION = 0x4n, CKU_USER = 1n
const CKA = { CLASS: 0x0n, TOKEN: 0x1n, PRIVATE: 0x2n, LABEL: 0x3n, VALUE: 0x11n, KEY_TYPE: 0x100n, ID: 0x102n, SENSITIVE: 0x103n, SIGN: 0x108n, VERIFY: 0x10an, EXTRACTABLE: 0x162n, EC_PARAMS: 0x180n, EC_POINT: 0x181n, ALWAYS_SENSITIVE: 0x165n, NEVER_EXTRACTABLE: 0x164n } as const
const CKO_PUBLIC_KEY = 2n, CKO_PRIVATE_KEY = 3n
export const CKM = { EC_KEY_PAIR_GEN: 0x1040n, ECDSA_SHA256: 0x1044n, EC_EDWARDS_KEY_PAIR_GEN: 0x1055n, EDDSA: 0x1057n } as const
/** DER of the curve identifiers (CKA_EC_PARAMS): prime256v1 = 1.2.840.10045.3.1.7; Ed25519 = 1.3.101.112 (RFC 8410). */
const P256_PARAMS = Buffer.from('06082a8648ce3d030107', 'hex')
const ED25519_PARAMS = Buffer.from('06032b6570', 'hex')

export class Pkcs11Error extends Error {
  readonly rv: bigint
  constructor(fn: string, rv: bigint) { super(`${fn} failed: ${CKR.get(rv) ?? `0x${rv.toString(16)}`}`); this.name = 'Pkcs11Error'; this.rv = rv }
}

export class LabelInUse extends Error { constructor(label: string) { super(`The token already holds a key labelled ${label}; it is never replaced.`); this.name = 'LabelInUse' } }

type Attr = { type: bigint; value: Buffer }
const u64 = (n: bigint): Buffer => { const b = Buffer.alloc(8); b.writeBigUInt64LE(n); return b }
const bool = (v: boolean): Buffer => Buffer.from([v ? 1 : 0])

/** CK_ATTRIBUTE { type, pValue, ulValueLen } x n, each 24 bytes; `keep` holds the value buffers so they stay alive for the call. */
function template(attrs: Attr[]): { buf: Buffer; keep: Buffer[] } {
  const buf = Buffer.alloc(24 * attrs.length)
  attrs.forEach((a, i) => { buf.writeBigUInt64LE(a.type, i * 24); buf.writeBigUInt64LE(a.value.length ? getRawPointer(a.value) : 0n, i * 24 + 8); buf.writeBigUInt64LE(BigInt(a.value.length), i * 24 + 16) })
  return { buf, keep: attrs.map((a) => a.value) }
}

export class Pkcs11 {
  private readonly lib: ReturnType<typeof dlopen>
  private readonly f: Record<string, (...a: unknown[]) => bigint>
  private session: bigint | null = null

  constructor(libraryPath: string) {
    if (arch() !== 'arm64' && arch() !== 'x64') throw new Error('This PKCS #11 client is written for 64-bit LP64 layouts (arm64 and x64).')
    const fn = (a: ('uint8' | 'uint64' | 'pointer' | 'buffer')[]) => ({ arguments: a, return: 'uint64' as const })
    this.lib = dlopen(libraryPath, {
      C_Initialize: fn(['pointer']), C_Finalize: fn(['pointer']),
      C_GetSlotList: fn(['uint8', 'buffer', 'buffer']), C_GetTokenInfo: fn(['uint64', 'buffer']),
      C_OpenSession: fn(['uint64', 'uint64', 'pointer', 'pointer', 'buffer']), C_CloseSession: fn(['uint64']),
      C_Login: fn(['uint64', 'uint64', 'buffer', 'uint64']), C_Logout: fn(['uint64']),
      C_GenerateKeyPair: fn(['uint64', 'buffer', 'buffer', 'uint64', 'buffer', 'uint64', 'buffer', 'buffer']),
      C_FindObjectsInit: fn(['uint64', 'buffer', 'uint64']), C_FindObjects: fn(['uint64', 'buffer', 'uint64', 'buffer']), C_FindObjectsFinal: fn(['uint64']),
      C_GetAttributeValue: fn(['uint64', 'uint64', 'buffer', 'uint64']),
      C_SignInit: fn(['uint64', 'buffer', 'uint64']), C_Sign: fn(['uint64', 'buffer', 'uint64', 'buffer', 'buffer']),
    })
    this.f = this.lib.functions as unknown as Record<string, (...a: unknown[]) => bigint>
  }
  private ok(name: string, rv: bigint): void { if (rv !== CKR_OK) throw new Pkcs11Error(name, rv) }

  initialize(): void { const rv = this.f.C_Initialize!(null); if (rv !== 0x191n) this.ok('C_Initialize', rv) }
  finalize(): void { try { if (this.session !== null) { this.f.C_Logout!(this.session); this.f.C_CloseSession!(this.session) } } finally { this.session = null; this.f.C_Finalize!(null); this.lib.lib.close() } }

  /** The slot holding a token with this label (exact match on the 32-byte space-padded label). */
  slotOf(label: string): bigint {
    const n = Buffer.alloc(8)
    this.ok('C_GetSlotList', this.f.C_GetSlotList!(1, null, n))
    const count = Number(n.readBigUInt64LE()); if (count === 0) throw new Pkcs11Error('C_GetSlotList', 0x03n)
    const slots = Buffer.alloc(8 * count)
    this.ok('C_GetSlotList', this.f.C_GetSlotList!(1, slots, n))
    for (let i = 0; i < Number(n.readBigUInt64LE()); i++) {
      const slot = slots.readBigUInt64LE(i * 8)
      const info = Buffer.alloc(256) // CK_TOKEN_INFO is 208 bytes on LP64; its label is the first 32
      if (this.f.C_GetTokenInfo!(slot, info) !== CKR_OK) continue
      if (info.subarray(0, 32).toString('utf8').trimEnd() === label) return slot
    }
    throw new Pkcs11Error('C_GetSlotList', 0x03n)
  }

  login(slot: bigint, pin: string, write: boolean): void {
    const h = Buffer.alloc(8)
    this.ok('C_OpenSession', this.f.C_OpenSession!(slot, CKF_SERIAL_SESSION | (write ? CKF_RW_SESSION : 0n), null, null, h))
    this.session = h.readBigUInt64LE()
    const p = Buffer.from(pin, 'utf8')
    try { this.ok('C_Login', this.f.C_Login!(this.session, CKU_USER, p, BigInt(p.length))) } finally { p.fill(0) }
  }
  private get s(): bigint { if (this.session === null) throw new Error('No session is open.'); return this.session }

  private find(attrs: Attr[]): bigint[] {
    const t = template(attrs)
    this.ok('C_FindObjectsInit', this.f.C_FindObjectsInit!(this.s, t.buf, BigInt(attrs.length)))
    try {
      const out = Buffer.alloc(8 * 16), n = Buffer.alloc(8)
      this.ok('C_FindObjects', this.f.C_FindObjects!(this.s, out, 16n, n))
      return Array.from({ length: Number(n.readBigUInt64LE()) }, (_, i) => out.readBigUInt64LE(i * 8))
    } finally { this.f.C_FindObjectsFinal!(this.s); void t.keep }
  }
  private labelAttr = (label: string): Attr => ({ type: CKA.LABEL, value: Buffer.from(label, 'utf8') })

  /** Make an Ed25519 or P-256 key pair under one label. The private key is a sensitive, non-extractable token object. Refuses a label already used. */
  generate(label: string, algorithm: 'ed25519' | 'ecdsa-p256'): void {
    if (this.find([this.labelAttr(label)]).length > 0) throw new LabelInUse(label)
    const ed = algorithm === 'ed25519'
    const mech = Buffer.alloc(24); mech.writeBigUInt64LE(ed ? CKM.EC_EDWARDS_KEY_PAIR_GEN : CKM.EC_KEY_PAIR_GEN, 0) // no parameter
    const pub = template([{ type: CKA.TOKEN, value: bool(true) }, { type: CKA.VERIFY, value: bool(true) }, { type: CKA.LABEL, value: Buffer.from(label, 'utf8') }, { type: CKA.EC_PARAMS, value: ed ? ED25519_PARAMS : P256_PARAMS }])
    const priv = template([{ type: CKA.TOKEN, value: bool(true) }, { type: CKA.PRIVATE, value: bool(true) }, { type: CKA.SENSITIVE, value: bool(true) }, { type: CKA.EXTRACTABLE, value: bool(false) }, { type: CKA.SIGN, value: bool(true) }, { type: CKA.LABEL, value: Buffer.from(label, 'utf8') }])
    const hp = Buffer.alloc(8), hs = Buffer.alloc(8)
    this.ok('C_GenerateKeyPair', this.f.C_GenerateKeyPair!(this.s, mech, pub.buf, 4n, priv.buf, 6n, hp, hs))
    void pub.keep; void priv.keep
  }

  private object(label: string, cls: bigint): bigint | null {
    const found = this.find([{ type: CKA.CLASS, value: u64(cls) }, this.labelAttr(label)])
    return found.length === 1 ? found[0]! : null
  }
  has(label: string): boolean { return this.object(label, CKO_PRIVATE_KEY) !== null && this.object(label, CKO_PUBLIC_KEY) !== null }

  private attr(obj: bigint, type: bigint): Buffer {
    const probe = template([{ type, value: Buffer.alloc(0) }])
    this.ok('C_GetAttributeValue', this.f.C_GetAttributeValue!(this.s, obj, probe.buf, 1n))
    const len = Number(probe.buf.readBigUInt64LE(16)); const value = Buffer.alloc(len)
    const real = template([{ type, value }])
    this.ok('C_GetAttributeValue', this.f.C_GetAttributeValue!(this.s, obj, real.buf, 1n))
    return value
  }
  /** What the token says the key is, from its curve (CKA_EC_PARAMS): the token's own record, never the caller's claim. */
  algorithmOf(label: string): 'ed25519' | 'ecdsa-p256' {
    const o = this.object(label, CKO_PUBLIC_KEY); if (o === null) throw new Pkcs11Error('C_FindObjects', 0x82n)
    const params = this.attr(o, CKA.EC_PARAMS)
    if (params.equals(P256_PARAMS)) return 'ecdsa-p256'
    if (params.equals(ED25519_PARAMS) || params.toString('latin1') === '\x13\x0cedwards25519') return 'ed25519'
    throw new Error('The token holds a key whose curve this custodian does not sign with.')
  }
  /** The raw public key: 32 bytes for Ed25519, the 65-byte uncompressed point for P-256 (CKA_EC_POINT is a DER OCTET STRING around it). */
  publicKey(label: string): { algorithm: 'ed25519' | 'ecdsa-p256'; raw: Buffer } {
    const algorithm = this.algorithmOf(label)
    const o = this.object(label, CKO_PUBLIC_KEY)!
    const der = this.attr(o, CKA.EC_POINT)
    const want = algorithm === 'ed25519' ? 32 : 65
    let at = 0
    if (der[at++] !== 0x04) throw new Error('CKA_EC_POINT is not a DER OCTET STRING.')
    let len = der[at++]!; if (len & 0x80) { const n = len & 0x7f; len = 0; for (let k = 0; k < n; k++) len = (len << 8) | der[at++]! }
    const raw = der.subarray(at, at + len)
    if (raw.length !== want) throw new Error(`The token returned a ${raw.length}-byte public key; ${want} were expected.`)
    return { algorithm, raw: Buffer.from(raw) }
  }
  /** Whether the token will hand out the private key's value. It must not: CKA_SENSITIVE and not CKA_EXTRACTABLE. A test and the live start check ask. */
  privateValueReadable(label: string): boolean {
    const o = this.object(label, CKO_PRIVATE_KEY); if (o === null) throw new Pkcs11Error('C_FindObjects', 0x82n)
    const probe = template([{ type: CKA.VALUE, value: Buffer.alloc(0) }])
    const rv = this.f.C_GetAttributeValue!(this.s, o, probe.buf, 1n)
    return rv === CKR_OK && probe.buf.readBigUInt64LE(16) !== 0xffffffffffffffffn
  }

  sign(label: string, message: Buffer): { algorithm: 'ed25519' | 'ecdsa-p256'; signature: Buffer } {
    const algorithm = this.algorithmOf(label)
    const o = this.object(label, CKO_PRIVATE_KEY); if (o === null) throw new Pkcs11Error('C_FindObjects', 0x82n)
    const mech = Buffer.alloc(24); mech.writeBigUInt64LE(algorithm === 'ed25519' ? CKM.EDDSA : CKM.ECDSA_SHA256, 0)
    this.ok('C_SignInit', this.f.C_SignInit!(this.s, mech, o))
    const want = 64 // CKM_EDDSA gives the 64-byte RFC 8032 signature; CKM_ECDSA_SHA256 gives r then s, 32 bytes each: the P1363 form
    const out = Buffer.alloc(128), n = Buffer.alloc(8); n.writeBigUInt64LE(128n)
    this.ok('C_Sign', this.f.C_Sign!(this.s, message, BigInt(message.length), out, n))
    const got = Number(n.readBigUInt64LE())
    if (got !== want) throw new Error(`The token returned a ${got}-byte signature; ${want} were expected.`)
    return { algorithm, signature: Buffer.from(out.subarray(0, got)) }
  }
}
