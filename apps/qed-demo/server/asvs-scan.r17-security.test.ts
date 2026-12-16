/**
 * R17 security lane: ASVS 5.0 Level 2 rows that are about what the code does NOT contain, proved by reading the source the
 * way a scanner would (a test that can fail: each pattern is shown to match a planted line first), and rows that are about
 * what the documentation must hold (the named sections exist). evidence/r17-security/ASVS-5.0-L2.md names each row.
 *
 *   V1.1.2, V1.2.1, V3.2.2   no HTML sink in the interface
 *   V1.3.2                   no eval, no new Function
 *   V1.2.5                   no shell: child processes are started with argument lists
 *   V4.1.3                   no forwarding header is read except by clientIp
 *   V6.2.6, V6.2.7           password fields are masked; paste, password managers and autofill are not blocked
 *   V6.2.10, V6.4.2, V6.6.1  no password expiry, no hints or secret questions, no SMS or telephone factor
 *   V12.3.2                  nothing turns certificate checking off
 *   V4.4.1                   no cleartext WebSocket
 *   V11.4.1                  no MD5 or SHA-1 as a hash
 *   V5.1.1 to V5.4.3         no file is accepted from a person (no multipart, no file input), so the upload rows do not apply
 *   V17.1.1 to V17.3.2       no WebRTC
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const app = join(import.meta.dirname, '..')
const SKIP = new Set(['node_modules', 'vendor', 'out', 'cache', 'dist', 'evidence', 'third-party-source', 'docs', 'data', 'sbom'])
function sources(dirs: string[], exts: RegExp, opts: { tests?: boolean } = {}): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = []
  const walk = (d: string): void => {
    let names: string[]
    try { names = readdirSync(d) } catch { return }
    for (const n of names) {
      const p = join(d, n)
      const st = statSync(p)
      if (st.isDirectory()) { if (!SKIP.has(n)) walk(p) } else if (exts.test(n) && (opts.tests || !/\.(test|spec)\.|\.fixtures?\.|-fixture\.|fake\./.test(n))) out.push({ file: relative(app, p), text: readFileSync(p, 'utf8') })
    }
  }
  for (const d of dirs) walk(join(app, d))
  return out
}
/** A source line with its comments and string-only lines left in: the patterns below are written to need code, so comments are cut. */
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n')
const hits = (files: { file: string; text: string }[], re: RegExp): string[] => files.flatMap((f) => code(f.text).split('\n').flatMap((l, i) => (re.test(l) ? [`${f.file}:${i + 1}`] : [])))

const ui = sources(['src'], /\.(ts|tsx)$/)
const backend = sources(['server', 'shared', 'chain/rail', 'chain/terms.ts', 'scripts/deploy'], /\.(ts|mjs)$/)
const everything = sources(['server', 'shared', 'src', 'chain/rail', 'scripts'], /\.(ts|tsx|mjs)$/)

describe('the scans can fail (each pattern matches a planted line)', () => {
  it('matches what it is meant to match', () => {
    expect(/\binnerHTML\b|dangerouslySetInnerHTML|document\.write\(|insertAdjacentHTML|\bouterHTML\b/.test('el.innerHTML = x')).toBe(true)
    expect(/\beval\(|new Function\(/.test('const f = new Function("a", "return a")')).toBe(true)
    expect(/\bexec(Sync)?\(|shell\s*:\s*true/.test("execSync('ls ' + x)")).toBe(true)
    expect(/rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED/.test('{ rejectUnauthorized: false }')).toBe(true)
    expect(/['"]ws:\/\/(?!127\.0\.0\.1|localhost|\[::1\]|\$\{)/.test(`new WebSocket('ws://example.com')`)).toBe(true)
    expect(/createHash\(\s*['"](md5|sha1)['"]/i.test(`createHash('md5')`)).toBe(true)
    expect(hits([{ file: 'x.ts', text: '// el.innerHTML = 1\n/* eval(x) */\nel.innerHTML = 2' }], /\binnerHTML\b/)).toEqual(['x.ts:3'])
  })
})

describe('V1.1.2, V1.2.1, V3.2.2: the interface writes text, never HTML', () => {
  it('no innerHTML, dangerouslySetInnerHTML, document.write, insertAdjacentHTML or outerHTML in src/', () => {
    expect(ui.length).toBeGreaterThan(50)
    expect(hits(ui, /\binnerHTML\b|dangerouslySetInnerHTML|document\.write\(|insertAdjacentHTML|\bouterHTML\b/)).toEqual([])
  })
})

describe('V1.3.2: no dynamic code', () => {
  it('no eval and no new Function in the interface, the server, the shared code, the wallet service or the scripts', () => {
    expect(hits([...ui, ...everything], /\beval\(|new Function\(/)).toEqual([])
  })
})

describe('V1.2.5: no shell', () => {
  it('processes are started with argument lists: only execFile, spawn or fork are imported from child_process, and none sets shell: true', () => {
    // R17 lead, at merge (11 Dec): SpawnOptions is allowed as a type only (an interface: it cannot start a process); server/kek-pipe.ts, which imports it, forces shell: false
    const imports = backend.flatMap((f) => [...code(f.text).matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]node:child_process['"]/g)].flatMap((m) => m[1]!.split(',').map((n) => n.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]!).filter(Boolean).map((n) => `${f.file}: ${n}`)))
    expect(imports.length).toBeGreaterThan(5)
    expect(imports.filter((i) => !/: (spawn|spawnSync|execFile|execFileSync|fork|ChildProcess|SpawnOptions)$/.test(i))).toEqual([])
    expect(hits(backend, /shell\s*:\s*true/)).toEqual([])
    expect(hits(backend, /child_process['"]\)\s*\.\s*exec\b/)).toEqual([])
  })
})

describe('V4.1.3: a header an intermediary sets is not read except where the proxy is declared', () => {
  it('X-Forwarded-*, X-Real-IP, CF-Connecting-IP and True-Client-IP are read in server/api.ts clientIp and listed there to be refused, and nowhere else', () => {
    const where = hits(backend, /x-forwarded|x-real-ip|cf-connecting-ip|true-client-ip|fastly-client-ip/i)
    expect(where.length).toBeGreaterThan(0)
    expect(where.filter((w) => !w.startsWith('server/api.ts:'))).toEqual([])
    const api = readFileSync(join(app, 'server/api.ts'), 'utf8')
    expect(api).toMatch(/export function clientIp\([^)]*\)[^{]*\{[\s\S]{0,400}hops <= 0\) return socket/)
  })
})

describe('V6.2.6, V6.2.7: password fields', () => {
  it('every password field is type password unless the person chose to show it, and nothing blocks paste or a password manager', () => {
    const kit = readFileSync(join(app, 'src/ui/kit.tsx'), 'utf8')
    expect(kit).toMatch(/type=\{show \? 'text' : 'password'\}/)
    expect(hits(ui, /\bonPaste\b|onCopy=|onCut=|onDrop=\{[^}]*preventDefault/)).toEqual([])
    const fields = ui.flatMap((f) => [...f.text.matchAll(/<PasswordField[^>]*autoComplete="([a-z-]+)"/g)].map((m) => m[1]))
    expect(fields.length).toBeGreaterThan(5)
    expect(fields.filter((a) => a !== 'current-password' && a !== 'new-password')).toEqual([])
    const typed = ui.flatMap((f) => [...f.text.matchAll(/type="password"[^>]*/g)].map((m) => m[0]))
    for (const t of typed) expect(t).not.toMatch(/autoComplete="off"/)
  })
})

describe('V6.2.10, V6.4.2, V6.6.1: what the account never has', () => {
  const schema = readFileSync(join(app, 'server/schema.sql'), 'utf8')
  it('no password expiry or rotation column or rule', () => {
    expect(schema).not.toMatch(/pw_expires|password_expires|pw_max_age|must_change|rotate_at/i)
    expect(hits(backend, /passwordExpir|pw_expires|forcePasswordChange|mustChangePassword/i)).toEqual([])
  })
  it('no hint, secret question or knowledge-based answer is stored or asked', () => {
    expect(schema).not.toMatch(/password_hint|pw_hint|secret_question|security_question|security_answer/i)
    expect(hits(ui, /secret question|security question|password hint|mother's maiden/i)).toEqual([])
  })
  it('no SMS or telephone factor: a text message is sent only to confirm a number for security notices and as a notice, never as a code that signs in, steps up, resets or recovers', () => {
    expect(schema).not.toMatch(/\b(msisdn|sms_code|otp_sms)\b/i)
    const sends = backend.flatMap((f) => [...code(f.text).matchAll(/channel:\s*'sms'[^\n]*?purpose:\s*([`'][^,`']*)/g)].map((m) => `${f.file}: ${m[1]}`))
    expect(sends.length).toBe(2)
    expect(sends.filter((x) => !/: (`notice:|'verify-phone)/.test(x))).toEqual([])
    expect(hits(backend, /twilio|messagebird|vonage|nexmo|sendSms/i).filter((h) => !h.startsWith('server/delivery.ts:'))).toEqual([])
  })
})

describe('V12.3.2, V4.4.1, V11.4.1: transport and hashes', () => {
  it('nothing turns certificate checking off, in the server, the shared code, the wallet service, the interface or the scripts', () => {
    expect(hits([...everything, ...ui], /rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED\s*[=:]\s*['"]?0|checkServerIdentity\s*:\s*\(\)\s*=>/)).toEqual([])
  })
  it('no WebSocket to a cleartext address other than this computer', () => {
    expect(hits([...everything, ...ui], /['"`]ws:\/\/(?!127\.0\.0\.1|localhost|\[::1\]|\$\{)/)).toEqual([])
  })
  it('no MD5 or SHA-1 anywhere QED hashes', () => {
    // the one use: RFC 6455 makes SHA-1 part of a WebSocket handshake, and a test script's stand-in listener has to answer it (it protects nothing)
    const found = hits([...everything, ...ui], /createHash\(\s*['"](md5|sha1|sha-1)['"]|createHmac\(\s*['"](md5|sha1|sha-1)['"]|subtle\.digest\(\s*['"]SHA-1['"]/i)
    expect(found.filter((h) => !h.startsWith('scripts/blocked-ports-check.ts:'))).toEqual([])
    expect(readFileSync(join(app, 'scripts/blocked-ports-check.ts'), 'utf8')).toMatch(/Sec-WebSocket-Accept/)
  })
})

describe('the documents the Level 1 and 2 documentation rows rest on (V2.1.x, V6.1.x, V7.1.x, V8.1.x, V11.1.1, V13.1.1, V14.1.x, V15.1.x, V16.1.1)', () => {
  const security = readFileSync(join(app, 'SECURITY.md'), 'utf8')
  const crypto = readFileSync(join(app, 'docs/CRYPTO.md'), 'utf8')
  const production = readFileSync(join(app, 'docs/PRODUCTION.md'), 'utf8')
  const permissions = readFileSync(join(app, 'docs/PERMISSIONS.md'), 'utf8')
  it('each named section exists', () => {
    for (const h of ['Communications', 'Data classification', 'Components', 'Logs']) expect(security, h).toMatch(new RegExp(`^\\*\\*${h}\\*\\*`, 'm'))
    expect(crypto).toMatch(/^## 2\. Key management policy/m)
    expect(production).toMatch(/NIST SP 800-63B|63B/)
    expect(permissions).toMatch(/^#{1,3} /m)
  })
})

describe('V5 (file handling) and V17 (WebRTC) do not apply: the code has neither', () => {
  it('no multipart body, no file input, no upload route in the interface or the server', () => {
    expect(hits([...ui, ...backend], /multipart\/form-data|type=["']file["']|\bFormData\b|createReadStream\(\s*req\b|busboy|multer|formidable/i)).toEqual([])
    const api = readFileSync(join(app, 'server/api.ts'), 'utf8')
    expect(api).toMatch(/!str\(req\.headers\['content-type'\]\)\.startsWith\('application\/json'\)\)\s*return send\(res, 415/)
  })
  it('no WebRTC: no peer connection, no media capture, no TURN or STUN address', () => {
    expect(hits([...ui, ...backend], /RTCPeerConnection|getUserMedia|getDisplayMedia|RTCDataChannel|['"`]stuns?:|['"`]turns?:/)).toEqual([])
  })
})
