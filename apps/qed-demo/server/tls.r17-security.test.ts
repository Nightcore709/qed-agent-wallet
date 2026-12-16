/**
 * R17 security lane (ASVS 5.0 V12.1.1, V12.1.2; ADR-6 A7), round 3: every TLS listener QED ends is TLS 1.3 only unless a recorded exception says otherwise.
 * (QED's public host terminates TLS at the platform's edge; this is the listener QED itself serves when it is given a certificate.) The test makes its own
 * self-signed certificate in Node: no openssl, no outside tool.
 */
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from 'node:tls'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startApi } from './api.ts'
import { loadConfig } from './core.ts'

const der = (tag: number, ...parts: Buffer[]): Buffer => { const body = Buffer.concat(parts); const n = body.length; const len = n < 128 ? Buffer.from([n]) : n < 256 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 255]); return Buffer.concat([Buffer.from([tag]), len, body]) }
const oid = (b: number[]): Buffer => der(0x06, Buffer.from(b))
const ECDSA_SHA256 = oid([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]), CN = oid([0x55, 0x04, 0x03])
const name = (cn: string): Buffer => der(0x30, der(0x31, der(0x30, CN, der(0x0c, Buffer.from(cn)))))
const utc = (d: Date): Buffer => der(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'))
/** A self-signed P-256 certificate for CN=qed.localhost, valid for a day. */
function selfSigned(): { cert: string; key: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const tbs = der(0x30, der(0xa0, der(0x02, Buffer.from([2]))), der(0x02, Buffer.from([1, 2, 3, 4])), der(0x30, ECDSA_SHA256), name('qed.localhost'),
    der(0x30, utc(new Date(Date.now() - 3600_000)), utc(new Date(Date.now() + 86_400_000))), name('qed.localhost'), Buffer.from(publicKey.export({ type: 'spki', format: 'der' })))
  const sig = sign('sha256', tbs, { key: privateKey, dsaEncoding: 'der' })
  const cert = der(0x30, tbs, der(0x30, ECDSA_SHA256), der(0x03, Buffer.concat([Buffer.from([0]), sig])))
  const pem = (b: Buffer, t: string): string => `-----BEGIN ${t}-----\n${b.toString('base64').replace(/(.{64})/g, '$1\n')}\n-----END ${t}-----\n`
  return { cert: pem(cert, 'CERTIFICATE'), key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string }
}

const PORT = 15017
const dir = mkdtempSync(join(tmpdir(), 'qed-tls-'))
let api: ReturnType<typeof startApi>
beforeAll(async () => {
  const c = selfSigned(); writeFileSync(join(dir, 'c.pem'), c.cert); writeFileSync(join(dir, 'k.pem'), c.key, { mode: 0o600 })
  api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT), QED_PUBLIC_ORIGIN: `https://qed.localhost:${PORT}`, QED_TLS_CERT_FILE: join(dir, 'c.pem'), QED_TLS_KEY_FILE: join(dir, 'k.pem'), QED_AI_PROVIDER: 'none', QED_DELIVERY: 'none' }))
  await new Promise((r) => setTimeout(r, 300))
})
afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })
const hello = (o: Record<string, unknown>): Promise<{ ok: boolean; protocol?: string | null; cipher?: string }> => new Promise((done) => {
  const s = connect({ host: '127.0.0.1', port: PORT, servername: 'qed.localhost', rejectUnauthorized: false, ...o }, () => { const r = { ok: true, protocol: s.getProtocol(), cipher: s.getCipher().name }; s.destroy(); done(r) })
  s.on('error', () => done({ ok: false })); setTimeout(() => { s.destroy(); done({ ok: false }) }, 4000)
})
describe('the API\'s own TLS listener', () => {
  it('answers TLS 1.3 with an AEAD suite', async () => {
    const r = await hello({ minVersion: 'TLSv1.3' })
    expect(r.protocol).toBe('TLSv1.3'); expect(r.cipher).toMatch(/^TLS_(AES_(128|256)_GCM_SHA(256|384)|CHACHA20_POLY1305_SHA256)$/)
  })
  it('refuses TLS 1.2, 1.1 and 1.0, with any suite', async () => {
    expect((await hello({ minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' })).ok).toBe(false)
    expect((await hello({ minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2', ciphers: 'ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES128-GCM-SHA256' })).ok).toBe(false)
    expect((await hello({ maxVersion: 'TLSv1.1' })).ok).toBe(false)
  })
})
