/**
 * The egress scan's parser (R17 stage 2 item 1, hardened). It reads a source file with oxc (through rolldown/parseAst: this repository's TypeScript has no JavaScript parser API) and lists
 * every OUTBOUND form: a `fetch` call; any other reference to `fetch` or to a network function (an alias such as `const f = fetch`, a default parameter, a computed access such as
 * `globalThis['fetch']`); `new WebSocket`; calls on `http`, `https`, `net`, `tls`, `dgram`, `http2` and `undici` (named, namespace or aliased imports); a dynamic `import()` or a `require`
 * of any of them; every import of a known HTTP or WebSocket client package; a child process; and an Anthropic SDK client built without a `fetch` option that names the door.
 * Servers (createServer, listen) are inbound and are not forms.
 */
import { parseAst } from 'rolldown/parseAst'

type N = { type: string; start: number; end: number; [k: string]: unknown }
const isNode = (x: unknown): x is N => typeof x === 'object' && x !== null && typeof (x as N).type === 'string'
export const NET_MODULES = new Set(['http', 'https', 'net', 'tls', 'dgram', 'http2', 'undici', 'dns'])
/** Third-party HTTP and WebSocket clients: importing one is a form in itself, since what it does with a URL is out of the door's sight. */
export const CLIENT_PACKAGES = new Set(['axios', 'got', 'node-fetch', 'cross-fetch', 'isomorphic-fetch', 'isomorphic-ws', 'ws', 'websocket', 'socket.io-client', 'superagent', 'request', 'needle', 'ky', 'ofetch', 'phin', 'bent', 'wreq', 'eventsource', 'undici', 'follow-redirects', 'http-proxy', 'sockjs-client', 'reconnecting-websocket'])
/** Libraries that are mostly not clients, but whose named exports build one: importing those names is a form. */
export const CLIENT_NAMES: Record<string, ReadonlySet<string>> = { viem: new Set(['createPublicClient', 'createWalletClient', 'createTestClient', 'http', 'webSocket', 'fallback']), ethers: new Set(['JsonRpcProvider', 'WebSocketProvider', 'providers', 'FetchRequest']), web3: new Set(['Web3']) }
const CHILD_FUNCS = new Set(['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'])
const NET_FUNCS = new Set(['request', 'get', 'connect', 'createConnection', 'createSocket', 'fetch', 'WebSocket', 'Socket', 'Agent', 'Client', 'Pool', 'stream', 'pipeline', 'lookup', 'resolve', 'resolve4', 'resolve6'])
const NET_GLOBALS = new Set(['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest'])
const bare = (m: string): string => m.replace(/^node:/, '')
/** Type-only subtrees are not code. */
const TYPE_NODE = /^TS(?!AsExpression|NonNull|Satisfies|TypeAssertion|InstantiationExpression)/

export interface Form { line: number; form: string; text: string }
export function findForms(source: string, file = 'x.ts'): Form[] {
  let ast: N
  try { ast = parseAst(source, { lang: file.endsWith('.js') || file.endsWith('.mjs') ? 'js' : 'ts' }, file) as unknown as N } catch { ast = parseAst(source, { lang: 'js' }, file) as unknown as N }
  const out: Form[] = []
  const lineOf = (pos: number): number => source.slice(0, pos).split('\n').length
  const add = (n: N, form: string): void => { out.push({ line: lineOf(n.start), form, text: source.slice(n.start, n.end).slice(0, 100).replace(/\s+/g, ' ') }) }
  const netNs = new Set<string>(), netFns = new Set<string>(), childNs = new Set<string>(), childFns = new Set<string>()
  let sdk = false
  const nameOf = (e: unknown): string => {
    if (!isNode(e)) return ''
    if (e.type === 'Identifier') return String(e.name)
    if (e.type === 'ThisExpression') return 'this'
    if (e.type === 'MemberExpression' && isNode(e.property)) {
      const prop = e.computed ? (e.property.type === 'Literal' ? String(e.property.value) : '[computed]') : String(e.property.name)
      return `${nameOf(e.object)}.${prop}`
    }
    if (e.type === 'ChainExpression') return nameOf(e.expression)
    return ''
  }
  // pass 1: imports and requires bind names; aliases of those names are followed
  const bindImports = (n: unknown): void => {
    if (Array.isArray(n)) { n.forEach(bindImports); return }
    if (!isNode(n) || TYPE_NODE.test(n.type)) return
    if (n.type === 'ImportDeclaration') {
      const m = bare(String((n.source as N).value))
      if (CLIENT_PACKAGES.has(m)) add(n, `package:${m}`)
      for (const sp of (n.specifiers as N[])) {
        const local = String((sp.local as N).name), isNs = sp.type !== 'ImportSpecifier'
        const imported = sp.type === 'ImportSpecifier' ? String(((sp.imported as N).name ?? (sp.imported as N).value)) : ''
        if (NET_MODULES.has(m)) { if (isNs) netNs.add(local); else if (NET_FUNCS.has(imported)) netFns.add(local) }
        if (m === 'child_process') { if (isNs) childNs.add(local); else if (CHILD_FUNCS.has(imported)) childFns.add(local) }
        if (CLIENT_NAMES[m]?.has(imported)) add(n, `package:${m}.${imported}`)
        if (m === '@anthropic-ai/sdk') sdk = true
        if (m === 'module' && imported === 'createRequire') add(n, 'createRequire')
      }
    }
    for (const k of Object.keys(n)) if (k !== 'type' && k !== 'start' && k !== 'end') bindImports(n[k])
  }
  bindImports(ast.body)
  // pass 2: a name assigned from an imported namespace or function is the same thing under another name
  const aliasPass = (n: unknown): void => {
    if (Array.isArray(n)) { n.forEach(aliasPass); return }
    if (!isNode(n) || TYPE_NODE.test(n.type)) return
    if (n.type === 'VariableDeclarator' && isNode(n.id) && n.id.type === 'Identifier' && isNode(n.init)) {
      const from = nameOf(n.init)
      if (netNs.has(from)) netNs.add(String(n.id.name))
      if (childNs.has(from)) childNs.add(String(n.id.name))
      if (netFns.has(from)) netFns.add(String(n.id.name))
      if (childFns.has(from)) childFns.add(String(n.id.name))
    }
    for (const k of Object.keys(n)) if (k !== 'type' && k !== 'start' && k !== 'end') aliasPass(n[k])
  }
  aliasPass(ast.body); aliasPass(ast.body)
  const moduleOf = (arg: unknown): string | null => (isNode(arg) && arg.type === 'Literal' && typeof arg.value === 'string' ? bare(arg.value) : null)
  const visit = (n: unknown, parent?: N, key?: string, pattern = false): void => {
    if (Array.isArray(n)) { n.forEach((x) => visit(x, parent, key, pattern)); return }
    if (!isNode(n) || TYPE_NODE.test(n.type)) return
    if (n.type === 'CallExpression') {
      const callee = nameOf(n.callee), first = callee.split('.')[0]!, lastPart = callee.split('.').pop()!
      if (callee === 'fetch' || callee === 'globalThis.fetch' || callee === 'window.fetch' || callee === 'self.fetch') add(n, 'fetch')
      else if (netFns.has(callee)) add(n, `net:${callee}`)
      else if (callee.includes('.') && netNs.has(first) && NET_FUNCS.has(lastPart)) add(n, `net:${callee}`)
      else if (childFns.has(callee)) add(n, `child:${callee}`)
      else if (callee.includes('.') && childNs.has(first) && CHILD_FUNCS.has(lastPart)) add(n, `child:${callee}`)
      else if (callee === 'require' || callee.endsWith('.require')) {
        const m = moduleOf((n.arguments as unknown[])[0])
        if (m === null) add(n, 'require:computed'); else if (NET_MODULES.has(m) || m === 'child_process' || CLIENT_PACKAGES.has(m)) add(n, `require:${m}`)
      }
    }
    if (n.type === 'ImportExpression') {
      const m = moduleOf(n.source)
      if (m === null) add(n, 'dynamic-import:computed'); else if (NET_MODULES.has(m) || m === 'child_process' || CLIENT_PACKAGES.has(m)) add(n, `dynamic-import:${m}`)
    }
    if (n.type === 'NewExpression') {
      const c = nameOf(n.callee)
      if (NET_GLOBALS.has(c) || NET_GLOBALS.has(c.replace(/^(globalThis|window|self)\./, ''))) add(n, `new ${c}`)
      else if (netNs.has(c.split('.')[0]!) && NET_FUNCS.has(c.split('.').pop()!)) add(n, `new ${c}`)
      else if (netFns.has(c)) add(n, `new ${c}`)
      else if (sdk && c === 'Anthropic') {
        const arg = (n.arguments as unknown[])[0]
        const fetchProp = isNode(arg) && arg.type === 'ObjectExpression' && (arg.properties as N[]).find((p) => isNode(p.key) && (p.key.name === 'fetch' || p.key.value === 'fetch'))
        if (!fetchProp || !/egress/i.test(source.slice(fetchProp.start, fetchProp.end))) add(n, 'new Anthropic without the door')
      }
    }
    // a reference to fetch or to a network global that is not a call: an alias (`const f = fetch`), a default (`= fetch`), an argument (`x(fetch)`), a computed access (`globalThis['fetch']`)
    if (n.type === 'Identifier' && NET_GLOBALS.has(String(n.name)) && parent && !pattern) {
      const isCallee = parent.type === 'CallExpression' && parent.callee === n
      const isNew = parent.type === 'NewExpression' && parent.callee === n
      const isMemberProp = parent.type === 'MemberExpression' && parent.property === n && !parent.computed
      const isKey = (parent.type === 'Property' || parent.type === 'MethodDefinition' || parent.type === 'PropertyDefinition') && parent.key === n && !parent.computed
      const isDecl = (parent.type === 'VariableDeclarator' && parent.id === n) || parent.type === 'ImportSpecifier' || parent.type === 'ImportDefaultSpecifier' || parent.type === 'FunctionDeclaration' || parent.type === 'Identifier'
      const isMemberObjectOfOwn = parent.type === 'MemberExpression' && parent.object === n
      if (!isCallee && !isNew && !isMemberProp && !isKey && !isDecl && !isMemberObjectOfOwn && String(n.name) !== 'WebSocket') add(n, `alias:${String(n.name)}`)
      else if (!isCallee && !isNew && !isMemberProp && !isKey && !isDecl && String(n.name) === 'WebSocket') add(n, 'alias:WebSocket')
    }
    if (n.type === 'MemberExpression' && n.computed && isNode(n.property) && n.property.type === 'Literal' && NET_GLOBALS.has(String(n.property.value))) {
      const isCall = parent?.type === 'CallExpression' && parent.callee === n
      if (!isCall) add(n, `computed:${String(n.property.value)}`)
    }
    for (const k of Object.keys(n)) {
      if (k === 'type' || k === 'start' || k === 'end') continue
      // a destructuring pattern declares names (a local called fetch); its default values are expressions again
      const inPat = (n.type === 'ObjectPattern' || n.type === 'ArrayPattern') ? true : n.type === 'AssignmentPattern' ? k === 'left' : n.type === 'VariableDeclarator' ? (k === 'id' ? pattern || isNode(n.id) && /Pattern$/.test(n.id.type) : false) : (n.type === 'Property' || n.type === 'RestElement') ? pattern : false
      visit(n[k], n, k, inPat)
    }
  }
  visit(ast.body)
  // a computed CALL `globalThis['fetch'](...)` is a fetch call
  const computedCalls = (n: unknown): void => {
    if (Array.isArray(n)) { n.forEach(computedCalls); return }
    if (!isNode(n) || TYPE_NODE.test(n.type)) return
    if (n.type === 'CallExpression' && isNode(n.callee) && n.callee.type === 'MemberExpression' && n.callee.computed && isNode(n.callee.property) && n.callee.property.type === 'Literal' && NET_GLOBALS.has(String(n.callee.property.value))) add(n, `computed-call:${String(n.callee.property.value)}`)
    for (const k of Object.keys(n)) if (k !== 'type' && k !== 'start' && k !== 'end') computedCalls(n[k])
  }
  computedCalls(ast.body)
  return out
}
