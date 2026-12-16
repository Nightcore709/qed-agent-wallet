/**
 * R17 MODE lane, stage 2 item 1: the scan. The TypeScript compiler of this repository has no JavaScript parser API, so, as server/document-door.r17-docv.scan.test.ts does,
 * this uses oxc's parser through rolldown/parseAst. It fails on any `fetch`, `http(s)` request or get, `net`, `tls`, `dgram` or `undici` call, `WebSocket`, child process, or
 * an Anthropic SDK client built without the door's fetch, in server/, scripts/, chain/ and shared/, outside server/egress.ts and the named exceptions (server/egress-exceptions.ts).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { findForms } from './egress-scan.ts'
import { describe, expect, it } from 'vitest'
import { EGRESS_SITES } from './egress-exceptions.ts'

const norm = (t: string): string => t.slice(0, 100)

const APP = join(import.meta.dirname, '..')
const SKIP = new Set(['node_modules', 'dist', 'evidence', 'vendor', 'out', 'cache', 'broadcast', 'artifacts', 'third-party-source', 'test', 'browser'])
function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    if (SKIP.has(n) || n.startsWith('.')) continue
    const p = join(dir, n)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.(ts|mjs|js)$/.test(n) && !/\.(test|spec)\.|\.d\.ts$/.test(n)) out.push(p)
  }
  return out
}

describe('no outbound call outside the egress door', () => {
  const files = ['server', 'scripts', 'chain', 'shared'].flatMap((d) => walk(join(APP, d))).map((f) => ({ rel: relative(APP, f), f }))
  it('scans a real number of files', () => { expect(files.length).toBeGreaterThan(300) })
  it('every raw network call, socket, WebSocket, alias, dynamic import, require, client package and child process is in server/egress.ts or is a named call site with its reason', () => {
    const left = EGRESS_SITES.map((e) => ({ ...e, used: false }))
    const bad: string[] = []
    for (const { rel, f } of files) {
      if (rel === 'server/egress.ts' || rel === 'server/egress-scan.ts') continue
      for (const x of findForms(readFileSync(f, 'utf8'), rel)) {
        const hit = left.find((e) => !e.used && e.file === rel && e.form === x.form && norm(x.text) === e.text)
        if (hit) hit.used = true; else bad.push(`${rel}:${x.line} ${x.form}: ${x.text}`)
      }
    }
    expect(bad).toEqual([])
    expect(left.filter((e) => !e.used).map((e) => `${e.file} ${e.form}: ${e.text}`)).toEqual([]) // a stale entry is removed
  })
  it('every exception has a reason someone can read', () => { for (const e of EGRESS_SITES) expect(e.reason.length, `${e.file} ${e.text}`).toBeGreaterThan(20) })
  it('the server\'s own market, wallet, provider and model calls go through the door', () => {
    for (const rel of ['server/market.ts', 'server/rail.ts', 'server/postmark.ts', 'server/google.ts', 'server/offsite.ts', 'server/us-prices.ts', 'server/commerce.ts', 'server/probes.ts', 'server/ask-models.ts']) expect(findForms(readFileSync(join(APP, rel), 'utf8'), rel), rel).toEqual([])
  })
})

describe('the scan itself: one planted call per form', () => {
  const planted: [string, string][] = [
    ['fetch', "await fetch('https://x.example/')"], ['fetch', "await globalThis.fetch('https://x.example/')"],
    ['new WebSocket', "const w = new WebSocket('wss://x.example/')"],
    ['net:http.request', "import http from 'node:http'\nhttp.request('http://x.example/')"], ['net:https.get', "import https from 'node:https'\nhttps.get('https://x.example/')"],
    ['net:net.connect', "import net from 'node:net'\nnet.connect(80, 'x.example')"], ['net:tls.connect', "import * as tls from 'node:tls'\ntls.connect(443, 'x.example')"],
    ['net:dgram.createSocket', "import dgram from 'node:dgram'\ndgram.createSocket('udp4')"], ['net:request', "import { request } from 'undici'\nrequest('https://x.example/')"],
    ['net:get', "import { get } from 'node:https'\nget('https://x.example/')"],
    ['child:spawn', "import { spawn } from 'node:child_process'\nspawn('curl', ['https://x.example/'])"], ['child:cp.execFileSync', "import * as cp from 'node:child_process'\ncp.execFileSync('curl', [])"],
    ['child:spawnSync', "import { spawnSync as run } from 'node:child_process'\nrun('wget', [])"],
    ['alias:fetch', "const f = fetch\nawait f('https://x.example/')"], ['alias:fetch', "function g(fetchImpl = fetch) { return fetchImpl }"], ['alias:fetch', "run(fetch)"],
    ['computed:fetch', "const f = globalThis['fetch']"], ['computed-call:fetch', "await globalThis['fetch']('https://x.example/')"],
    ['dynamic-import:https', "const h = await import('node:https')"], ['dynamic-import:computed', "const m = await import(name)"], ['dynamic-import:child_process', "const c = await import('node:child_process')"],
    ['require:https', "const h = require('https')"], ['require:computed', "const h = require(name)"], ['createRequire', "import { createRequire } from 'node:module'"],
    ['package:ws', "import WS from 'ws'"], ['package:axios', "import axios from 'axios'"], ['package:node-fetch', "import nf from 'node-fetch'"], ['package:got', "import got from 'got'"], ['package:undici', "import { request } from 'undici'"],
    ['net:h.request', "import https from 'node:https'\nconst h = https\nh.request('https://x.example/')"],
    ['new W', "import { WebSocket as W } from 'undici'\nnew W('wss://x.example/')"],
    ['new Anthropic without the door', "import Anthropic from '@anthropic-ai/sdk'\nconst c = new Anthropic({ maxRetries: 0 })"],
    ['new Anthropic without the door', "import Anthropic from '@anthropic-ai/sdk'\nimport { egressFetch } from './egress.ts'\nconst x = egressFetch\nconst c = new Anthropic({ maxRetries: 0 })"],
  ]
  for (const [form, src] of planted) it(`finds ${form}`, () => {
    const found = findForms(src, 'planted.ts').map((f) => f.form)
    if (form === 'child:spawnSync') expect(found.some((f) => f.startsWith('child:'))).toBe(true)
    else expect(found, src).toContain(form)
  })
  it('passes the door and a server', () => {
    expect(findForms("import { egressFetch } from './egress.ts'\nawait egressFetch('market', 'https://x/')", 'ok.ts')).toEqual([])
    expect(findForms("import { createServer } from 'node:http'\ncreateServer(() => {}).listen(0)", 'ok.ts')).toEqual([])
    expect(findForms("import Anthropic from '@anthropic-ai/sdk'\nimport { egressFetch } from './egress.ts'\nnew Anthropic({ fetch: egressFetch })", 'ok.ts')).toEqual([])
    expect(findForms("function f(x: typeof fetch) { return x }\nconst o = { fetch: 1 }\nthis.fetch(1)\nconst { fetch: g } = o", 'ok.ts')).toEqual([])
    expect(findForms('const { fetch } = this; db.get("select 1")', 'ok.ts')).toEqual([])
  })
})
