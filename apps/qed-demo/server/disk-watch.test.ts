/**
 * R17 hygiene, part 4: the low-disk warning (server/disk-space.ts). Under a named fraction of the disk (default 20%) or under a
 * named floor: an incident, and one log line a minute at most. The operators' health answer carries the free megabytes; the
 * public one stays reduced (on ports the system gives, so another lane's stack never collides).
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { startApi } from './api.ts'
import { loadConfig, openDb } from './core.ts'
import { diskStatus, DiskWatch, setSpaceReader, LOW_DISK_EVERY_MS, LOW_DISK_FLOOR_BYTES, LOW_DISK_FRACTION, lowDiskFraction, MB, readSpace } from './disk-space.ts'
import { Engine } from './engine.ts'
import { incidentOpen, incidentsView } from './incidents.ts'
import { freePort } from './r15-review-ports.ts'

const GB = 1024 * MB
describe('diskStatus', () => {
  it('names the defaults and the rule: low when under 20% of the disk or under the floor', () => {
    expect(LOW_DISK_FRACTION).toBe(0.2)
    expect(LOW_DISK_FLOOR_BYTES).toBe(1 * GB)
    expect(diskStatus({ freeBytes: 2 * GB, totalBytes: 5 * GB })).toMatchObject({ low: false, freeMb: 2048, totalMb: 5120, freePercent: 40 })
    expect(diskStatus({ freeBytes: 0.9 * GB, totalBytes: 5 * GB })).toMatchObject({ low: true, belowFraction: true, belowFloor: true })
    expect(diskStatus({ freeBytes: 1.5 * GB, totalBytes: 10 * GB })).toMatchObject({ low: true, belowFraction: true, belowFloor: false }) // 15% of a big disk
    expect(diskStatus({ freeBytes: 0.5 * GB, totalBytes: 1.2 * GB })).toMatchObject({ low: true, belowFraction: false, belowFloor: true }) // 42% of a small one, but under the floor
    expect(diskStatus({ freeBytes: 196 * MB, totalBytes: 4615 * MB + 196 * MB })).toMatchObject({ low: true }) // the public site on 10 Dec
  })
  it('the fraction can be set from 1 to 90 percent; anything else is refused with the reason', () => {
    expect(lowDiskFraction({})).toBe(0.2)
    expect(lowDiskFraction({ QED_LOW_DISK_PERCENT: '35' })).toBe(0.35)
    for (const bad of ['0', '91', 'x', '12.5', '-3']) expect(() => lowDiskFraction({ QED_LOW_DISK_PERCENT: bad })).toThrow('QED_LOW_DISK_PERCENT')
  })
  it('a bad QED_LOW_DISK_PERCENT stops the start (loadConfig) with its reason, and never throws in the engine\'s constructor', () => {
    for (const bad of ['0', '91', 'x', '12.5']) expect(() => loadConfig({ QED_AI_PROVIDER: 'none', QED_LOW_DISK_PERCENT: bad })).toThrow(/Configuration: QED_LOW_DISK_PERCENT must be a whole number from 1 to 90/)
    expect(() => loadConfig({ QED_AI_PROVIDER: 'none', QED_LOW_DISK_PERCENT: '25' })).not.toThrow()
    const old = process.env.QED_LOW_DISK_PERCENT
    process.env.QED_LOW_DISK_PERCENT = 'bad'
    const dir = mkdtempSync(join(tmpdir(), 'qed-disk-bad-'))
    try { const e = new Engine({ dbPath: join(dir, 'qed.db'), moneyMode: 'paper' }, { live: false }); expect(e).toBeTruthy(); void e.stopGracefully(100) } finally { if (old === undefined) delete process.env.QED_LOW_DISK_PERCENT; else process.env.QED_LOW_DISK_PERCENT = old; rmSync(dir, { recursive: true, force: true }) }
  })
  it('reads the real file system', () => {
    const s = readSpace(join(tmpdir(), 'a', 'folder', 'not', 'made', 'yet'))
    expect(s.totalBytes).toBeGreaterThan(s.freeBytes)
    expect(s.freeBytes).toBeGreaterThan(0)
  })
})

describe('DiskWatch', () => {
  const T = Date.parse('2026-12-10T12:00:00Z')
  function watch(free: { v: number }, total = 5 * GB) {
    const db = openDb(':memory:')
    const log: string[] = []
    let reads = 0
    const w = new DiskWatch({ db, path: '/data', read: () => { reads++; return { freeBytes: free.v, totalBytes: total } }, log: (l) => log.push(l) })
    return { w, db, log, reads: () => reads }
  }
  it('low disk: one incident and one log line; the same minute is read once, and a long fault is one incident, not many', () => {
    const free = { v: 196 * MB }
    const { w, db, log, reads } = watch(free)
    expect(w.check(T)?.low).toBe(true)
    expect(w.check(T + 1000)?.low).toBe(true) // within the minute: the earlier reading, no new read or line
    expect(w.check(T + 59_000)?.low).toBe(true)
    expect(reads()).toBe(1); expect(log.length).toBe(1)
    expect(log[0]).toContain('low disk'); expect(log[0]).toContain('196 MB free')
    expect(incidentOpen(db, 'disk-low')).toBe(true)
    for (let m = 1; m <= 30; m++) w.check(T + m * LOW_DISK_EVERY_MS)
    expect(log.length).toBe(31) // one line a minute at most
    expect(incidentsView(db).open.filter((i) => i.key === 'disk-low').length).toBe(1)
    expect(incidentsView(db).open[0]).toMatchObject({ source: 'disk', resolvedAt: null })
  })
  it('the incident closes when space is back, and says how much', () => {
    const free = { v: 300 * MB }
    const { w, db } = watch(free)
    w.check(T)
    expect(incidentOpen(db, 'disk-low')).toBe(true)
    free.v = 3 * GB
    expect(w.check(T + LOW_DISK_EVERY_MS)?.low).toBe(false)
    expect(incidentOpen(db, 'disk-low')).toBe(false)
    expect(incidentsView(db).recent[0]).toMatchObject({ key: 'disk-low', resolution: expect.stringContaining('3072 MB') })
  })
  it('a healthy disk writes nothing; a failed read is not a warning', () => {
    const { w, db, log } = watch({ v: 4 * GB })
    w.check(T); w.check(T + LOW_DISK_EVERY_MS)
    expect(log).toEqual([]); expect(incidentOpen(db, 'disk-low')).toBe(false)
    const broken = new DiskWatch({ db, path: '/data', read: () => { throw new Error('no such device') }, log: (l) => log.push(l) })
    expect(broken.check(T)).toBeNull()
    expect(log).toEqual([])
  })
})

describe('the engine runs the watch, and the operators\' health answer carries the free space', () => {
  const dirs: string[] = []
  afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })
  const get = (port: number, host: string): Promise<{ status: number; json: Record<string, any> }> => new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, method: 'GET', path: '/api/health', headers: { host } }, (res) => { let t = ''; res.on('data', (c: Buffer) => { t += c }); res.on('end', () => resolve({ status: res.statusCode ?? 0, json: JSON.parse(t) })) })
    r.on('error', reject); r.end()
  })
  const stack = (port: number, extra: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-disk-')); dirs.push(dir)
    const cfg = loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(port), QED_WEB_DIST: dir, QED_AI_PROVIDER: 'none', ...extra })
    const engine = new Engine(cfg, { live: false })
    engine.start()
    return { cfg, engine, dir }
  }

  it('local: /api/health has disk: free and total megabytes, the share and whether it is low', async () => {
    const port = await freePort()
    const { cfg, engine } = stack(port, {})
    const api = startApi(cfg)
    try {
      const a = await get(port, `127.0.0.1:${port}`)
      expect(a.status).toBe(200)
      expect(a.json.disk).toMatchObject({ freeMb: expect.any(Number), totalMb: expect.any(Number), freePercent: expect.any(Number), low: expect.any(Boolean) })
      expect(a.json.disk.freeMb).toBeGreaterThan(0)
    } finally { api.close(); await engine.stopGracefully(2_000) }
  })

  it('under a public origin the answer stays reduced: no disk figure, no engine detail', async () => {
    const port = await freePort()
    const { cfg, engine } = stack(port, { QED_PUBLIC_ORIGIN: 'https://qed.example.test', QED_HOST: '127.0.0.1', QED_DELIVERY: 'none' })
    const api = startApi(cfg)
    try {
      const a = await get(port, 'qed.example.test')
      expect(Object.keys(a.json).sort()).toEqual(['engine', 'now', 'ok'])
      expect(a.json.engine).toEqual({ running: true })
      expect(JSON.stringify(a.json)).not.toMatch(/disk|freeMb/)
    } finally { api.close(); await engine.stopGracefully(2_000) }
  })

  it('the engine\'s own tick opens the incident when the data folder\'s disk is low, and closes it when there is room again', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-disk-')); dirs.push(dir)
    const free = { v: 196 * MB }
    const engine = new Engine({ dbPath: join(dir, 'qed.db'), moneyMode: 'paper' }, { live: false, space: () => ({ freeBytes: free.v, totalBytes: 4811 * MB }) })
    engine.start()
    const reader = openDb(join(dir, 'qed.db'))
    try {
      await engine.tick()
      expect(incidentOpen(reader, 'disk-low')).toBe(true)
      free.v = 3000 * MB
      await new Promise((r) => setTimeout(r, 5)) // the watch reads once a minute by the engine's clock; a new engine with room reads at once
    } finally { await engine.stopGracefully(2_000) }
    const second = new Engine({ dbPath: join(dir, 'qed.db'), moneyMode: 'paper' }, { live: false, space: () => ({ freeBytes: 3000 * MB, totalBytes: 4811 * MB }) })
    second.start()
    try {
      await second.tick()
      expect(incidentOpen(reader, 'disk-low')).toBe(false) // the second engine's first reading found room: closed
    } finally { await second.stopGracefully(2_000); reader.close() }
  })
})

describe('the space reading is injectable; tests see plenty of room unless they say otherwise', () => {
  const dirs: string[] = []
  afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })
  const tickOnce = async (): Promise<boolean> => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-space-')); dirs.push(dir)
    const engine = new Engine({ dbPath: join(dir, 'qed.db'), moneyMode: 'paper' }, { live: false })
    engine.start()
    const reader = openDb(join(dir, 'qed.db'))
    try {
      for (let n = 0; n < 20 && (await engine.tick(), reader.get('SELECT 1 FROM heartbeats') === undefined); n++) await new Promise((r) => setTimeout(r, 20))
      await engine.tick()
      return incidentOpen(reader, 'disk-low')
    } finally { reader.close(); await engine.stopGracefully(2_000) }
  }
  it('the default reading in tests is plenty: the real machine\'s free space does not matter', async () => {
    expect(diskStatus(readSpace('/')).low).toBe(false)
    expect(await tickOnce()).toBe(false)
  })
  it('a test that sets a low reading through the injection point sees the incident, and the next test is unaffected again', async () => {
    const restore = setSpaceReader(() => ({ freeBytes: 100 * MB, totalBytes: 471_482 * MB }))
    try { expect(await tickOnce()).toBe(true) } finally { restore() }
    expect(await tickOnce()).toBe(false)
  })
  it('with no override, the reader reads the real file system', () => {
    const restore = setSpaceReader(null)
    try { const s = readSpace(tmpdir()); expect(s.totalBytes).toBeGreaterThan(s.freeBytes) } finally { restore() }
  })
})
