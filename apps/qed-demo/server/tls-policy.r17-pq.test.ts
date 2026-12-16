/**
 * ADR-6 decision 10 and amendment A7 (A9: "a TLS 1.2 client refused"), on the product's own listener (server/api.ts
 * `serve`) with a certificate made here: a default client gets TLS 1.3 and X25519MLKEM768, the group read from the
 * connection; a client that offers only X25519 is still served (and recordable); a client held to TLS 1.2 is refused;
 * the 1.2 exception works only in `paper` or `sandbox` and is refused in `live`. Ports come from the system (port 0).
 */
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect, type ConnectionOptions } from 'node:tls'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { serve } from './api.ts'
import { permitHash } from './legal.ts'
import { TLS_EXCEPTION_ITEM, TLS_GROUPS, tlsPolicy } from './tls-policy.ts'

const der = (tag: number, ...parts: Buffer[]): Buffer => { const b = Buffer.concat(parts); const l = b.length < 128 ? [b.length] : b.length < 256 ? [0x81, b.length] : [0x82, b.length >> 8, b.length & 255]; return Buffer.concat([Buffer.from([tag, ...l]), b]) }
const seq = (...p: Buffer[]) => der(0x30, ...p)
const oid = (s: string): Buffer => { const a = s.split('.').map(Number); const out = [40 * a[0]! + a[1]!]; for (let n of a.slice(2)) { const st = [n & 0x7f]; n = Math.floor(n / 128); while (n > 0) { st.unshift((n & 0x7f) | 0x80); n = Math.floor(n / 128) } out.push(...st) } return der(0x06, Buffer.from(out)) }
const utc = (d: Date) => der(0x17, Buffer.from(`${d.toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`))
/** A self-signed ECDSA P-256 certificate for localhost and 127.0.0.1, for this test only. */
function certificate(): { cert: string; key: string } {
  const k = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const name = seq(der(0x31, seq(oid('2.5.4.3'), der(0x0c, Buffer.from('localhost')))))
  const alg = seq(oid('1.2.840.10045.4.3.2'))
  const san = seq(oid('2.5.29.17'), der(0x04, seq(der(0x82, Buffer.from('localhost')), der(0x87, Buffer.from([127, 0, 0, 1])))))
  const serial = randomBytes(8); serial[0] = (serial[0]! & 0x7f) | 1
  const tbs = seq(der(0xa0, der(0x02, Buffer.from([2]))), der(0x02, serial), alg, name, seq(utc(new Date(Date.now() - 3600e3)), utc(new Date(Date.now() + 86400e3))), name, k.publicKey.export({ type: 'spki', format: 'der' }), der(0xa3, seq(san)))
  const certDer = seq(tbs, alg, der(0x03, Buffer.from([0]), sign('sha256', tbs, k.privateKey)))
  return { cert: `-----BEGIN CERTIFICATE-----\n${certDer.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`, key: k.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string }
}

let dir = '', pem = { cert: '', key: '' }
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'qed-tls-policy-'))
  pem = certificate()
  writeFileSync(join(dir, 'cert.pem'), pem.cert); writeFileSync(join(dir, 'key.pem'), pem.key, { mode: 0o600 })
})
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

async function withServer<T>(mode: string, env: Record<string, string | undefined>, fn: (port: number) => Promise<T>): Promise<T> {
  const server = serve({ tls: { certFile: join(dir, 'cert.pem'), keyFile: join(dir, 'key.pem') }, moneyMode: mode as 'paper' }, (_req, res) => { res.end('ok') }, env)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  try { return await fn((server.address() as AddressInfo).port) } finally { server.closeAllConnections?.(); await new Promise((r) => server.close(r)) }
}
function hello(port: number, o: ConnectionOptions = {}): Promise<{ protocol: string | null; group: string | null } | { error: string }> {
  return new Promise((resolve) => {
    const s = connect({ host: '127.0.0.1', port, servername: 'localhost', ca: pem.cert, ...o }, () => { const r = { protocol: s.getProtocol(), group: (s.getEphemeralKeyInfo() as { name?: string } | null)?.name ?? null }; s.end(); resolve(r) })
    s.on('error', (e: NodeJS.ErrnoException) => resolve({ error: e.code ?? e.message }))
  })
}

describe('TLS where QED ends it (ADR-6 decision 10, A7)', () => {
  it('the policy adds the groups, the hybrid first, and sets no minimum of its own (serve keeps TLS 1.3)', () => {
    expect(tlsPolicy({}, 'paper')).toEqual({ options: { ecdhCurve: TLS_GROUPS }, exception: null })
    expect(TLS_GROUPS.split(':')[0]).toBe('X25519MLKEM768')
  })
  it('a default client gets TLS 1.3 and X25519MLKEM768', async () => {
    expect(await withServer('paper', {}, (port) => hello(port))).toEqual({ protocol: 'TLSv1.3', group: 'X25519MLKEM768' })
  })
  it('a client that offers only X25519 is still served, classically (its session is recordable)', async () => {
    expect(await withServer('paper', {}, (port) => hello(port, { ecdhCurve: 'X25519' }))).toEqual({ protocol: 'TLSv1.3', group: 'X25519' })
  })
  it('A9: a client held to TLS 1.2 is refused, in every mode', async () => {
    for (const mode of ['paper', 'sandbox', 'live']) {
      const r = await withServer(mode, {}, (port) => hello(port, { maxVersion: 'TLSv1.2' }))
      expect(r, mode).toHaveProperty('error')
    }
  })
  it('A7: the 1.2 exception serves a TLS 1.2 client in paper and sandbox, with a classical exchange, and is logged as an exception', async () => {
    for (const mode of ['paper', 'sandbox']) {
      expect(tlsPolicy({ QED_TLS_MIN_VERSION: '1.2' }, mode as 'paper').exception).toMatch(/TLS 1\.2 is accepted by exception/)
      expect(await withServer(mode, { QED_TLS_MIN_VERSION: '1.2' }, (port) => hello(port, { maxVersion: 'TLSv1.2' }))).toEqual({ protocol: 'TLSv1.2', group: 'X25519' })
    }
  })
  it('A7: in live the 1.2 exception needs a launch permit for the item signed by two operators; one that does not count, or none, refuses the listener', () => {
    const body = { item: TLS_EXCEPTION_ITEM, reference: 'LB-HOP-1', installationId: 'inst_0000000000000001', expiresAt: '2099-01-01T00:00:00.000Z' }
    const oneSigner = { ...body, hash: permitHash(body), signatures: [{ operator: 'op-a', signature: 'x' }] }
    const ctx = (permits: unknown[]) => () => ({ permits, installationId: 'inst_0000000000000001', now: Date.parse('2026-12-10T00:00:00Z') })
    expect(() => tlsPolicy({ QED_TLS_MIN_VERSION: '1.2' }, 'live', ctx([]))).toThrow(/a launch permit for "tls-1\.2-internal-hop"[^]*there is none/)
    expect(() => tlsPolicy({ QED_TLS_MIN_VERSION: '1.2' }, 'live', ctx([oneSigner]))).toThrow(/none counts/)
    expect(() => tlsPolicy({ QED_TLS_MIN_VERSION: '1.2' }, 'live', ctx([{ ...oneSigner, item: 'something-else', hash: permitHash({ ...body, item: 'something-else' }) }]))).toThrow(/is for something-else, not tls-1\.2-internal-hop/)
    expect(() => serve({ tls: { certFile: join(dir, 'cert.pem'), keyFile: join(dir, 'key.pem') }, moneyMode: 'live' }, () => {}, { QED_TLS_MIN_VERSION: '1.2' })).toThrow(/two operators/)
    expect(() => tlsPolicy({ QED_TLS_MIN_VERSION: '1.1' }, 'paper')).toThrow(/QED_TLS_MIN_VERSION is 1\.3 \(the default\) or 1\.2/)
    expect(() => tlsPolicy({ QED_TLS_MIN_VERSION: '1.0' }, 'sandbox')).toThrow(/QED_TLS_MIN_VERSION/)
  })
})
