/** Recordings (ADR-3 amendment A5): an allow-list per port, a secret scan, and never inside the repository. */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { allowListed, FIELD_ALLOWLIST, prepareRecording, RecordingRefused, secretScan, writeRecording } from './recordings.ts'
import { PORT_FILES, PORTS } from './ports/index.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = resolve(HERE, '..')
const tmp = mkdtempSync(join(tmpdir(), 'qed-rec-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

describe('the allow-list', () => {
  it('has a list for every port and no list for a port that does not exist', () => {
    expect(Object.keys(FIELD_ALLOWLIST).sort()).toEqual(PORTS.map((p) => p.id).sort())
  })
  it('every allowed field is a field name of that port\'s own schema (or of the shared Amount): the list cannot name what the port does not', () => {
    const shared = new Set(['instrument', 'exponent', 'minor', 'text', 'url'])
    for (const p of PORTS) {
      const src = readFileSync(join(HERE, 'ports', PORT_FILES[p.id]!), 'utf8')
      for (const f of FIELD_ALLOWLIST[p.id]!) expect(shared.has(f) || new RegExp(`\\b${f}\\b`).test(src), `${p.id}: ${f}`).toBe(true)
    }
  })
  it('rebuilds a reply from the allowed fields only: a token, an address and a provider\'s internal field are not copied', () => {
    const reply = { paymentId: 'po_1', state: 'settled', amount: { instrument: 'INR', exponent: 2, minor: 5000n }, accessToken: 'abc', payer: { email: 'a@b.com', name: 'Asha' }, internal_trace: 'x', lines: [{ reference: 'r' }] }
    expect(allowListed('payments', reply)).toEqual({ paymentId: 'po_1', state: 'settled', amount: { instrument: 'INR', exponent: 2, minor: '5000' } })
    expect(() => allowListed('nonsense', reply)).toThrow(/no allow-list/)
  })
})

describe('the secret scan', () => {
  it('finds each kind of thing that must never be recorded, by name and never by value', () => {
    const cases: [string, string][] = [
      ['-----BEGIN PRIVATE KEY-----\nabc', 'private key'], ['Authorization: Bearer abcdefghijklmnop12345', 'bearer'], ['sk_live_abcdefgh12345678', 'secret key'],
      ['AKIAABCDEFGHIJKLMNOP', 'cloud access key'], ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefgh', 'JWT'], ['someone@example.com', 'email'],
      ['8c5a1f3e-1b2d-4e5f-9a0b-1c2d3e4f5a6b', 'UUID'], ['GB82WEST12345698765432', 'IBAN'], ['call +91 98765 43210 now', 'phone'], ['4111 1111 1111 1111', 'card'],
      ['QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU2Nzg5YWJjZGVm', 'base64'],
    ]
    for (const [text, name] of cases) expect(secretScan(text).length, name).toBeGreaterThan(0)
    expect(secretScan('the paper token abcd-12345-secret', ['abcd-12345-secret'])).toEqual(['a configured secret\'s own value'])
    for (const [text] of cases) for (const f of secretScan(text)) expect(text).not.toContain(f)
  })
  it('lets an ordinary reply through', () => {
    expect(secretScan('{"paymentId":"po_1","state":"settled","minor":"12345","rate":"1.0880","date":"2026-12-09"}')).toEqual([])
  })
  it('a recording that would carry a finding is refused, naming the pattern and not the value', () => {
    expect(() => prepareRecording({ port: 'payments', method: 'getPayment', reply: { paymentId: 'po_1', reason: 'sent by someone@example.com' }, recordedOn: '2026-12-10' })).toThrow(RecordingRefused)
    try { prepareRecording({ port: 'payments', method: 'getPayment', reply: { paymentId: 'po_1', reason: 'sent by someone@example.com' }, recordedOn: '2026-12-10' }) } catch (e) { expect((e as Error).message).toMatch(/an email address/); expect((e as Error).message).not.toMatch(/someone/) }
    expect(() => prepareRecording({ port: 'payments', method: 'getPayment', reply: { paymentId: 'po_my-secret-123456' }, secrets: ['my-secret-123456'], recordedOn: '2026-12-10' })).toThrow(/configured secret/)
  })
  it('a clean reply is recorded as allow-listed fields only', () => {
    const text = prepareRecording({ port: 'market-data', method: 'referenceRates', reply: { provider: 'ecb', base: 'EUR', date: '2026-01-02', rates: { USD: '1.2000' }, secretHeader: 'x', attribution: { text: 'ECB', url: 'https://www.ecb.europa.eu/' } }, recordedOn: '2026-12-10' })
    expect(JSON.parse(text).reply).toEqual({ provider: 'ecb', base: 'EUR', date: '2026-01-02', rates: { USD: '1.2000' }, attribution: { text: 'ECB', url: 'https://www.ecb.europa.eu/' } })
  })
})

describe('never inside the repository', () => {
  it('writes outside it, and refuses the repository, a folder inside it, and a link into it', () => {
    const text = prepareRecording({ port: 'message', method: 'lookup', reply: { providerRef: 'p1', status: 'sent' }, recordedOn: '2026-12-10' })
    const out = writeRecording(join(tmp, 'rec'), 'message-lookup.json', text)
    expect(statSync(out).mode & 0o077).toBe(0)
    expect(() => writeRecording(join(APP, 'server'), 'x.json', text)).toThrow(/outside the repository/)
    expect(() => writeRecording(join(APP, 'brand-new-folder'), 'x.json', text)).toThrow(/outside the repository/)
    symlinkSync(APP, join(tmp, 'link'))
    expect(() => writeRecording(join(tmp, 'link'), 'x.json', text)).toThrow(/outside the repository/)
    expect(() => writeRecording(join(tmp, 'rec'), '../x.json', text)).toThrow(RecordingRefused)
  })
  it('no recording is in the tracked tree, and nothing tracked carries the recording marker', () => {
    const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: APP, encoding: 'utf8' }).trim()
    const tracked = execFileSync('git', ['ls-files', '-z', '--', 'apps/qed-demo/server', 'apps/qed-demo/sim', 'apps/qed-demo/shared', 'apps/qed-demo/e2e', 'apps/qed-demo/browser', 'docs'], { cwd: root, encoding: 'utf8' }).split('\0').filter((f) => f.endsWith('.json'))
    const marked = tracked.filter((f) => { try { return readFileSync(join(root, f), 'utf8').slice(0, 400).includes('"qedRecording"') } catch { return false } })
    expect(marked).toEqual([])
    expect(readdirSync(join(APP, 'sim')).filter((f) => f.endsWith('.json'))).toEqual([])
  })
})
