/** The durable-file tools, by what a second process sees. */
import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { writeAtomic } from './durable-file.ts'

const here = fileURLToPath(new URL('.', import.meta.url))

describe('writeAtomic', () => {
  it('a write that fails AFTER the temp file exists leaves the target and the folder as they were', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-df-'))
    try {
      const target = join(dir, 'target'); mkdirSync(target); writeFileSync(join(target, 'keep'), 'x') // a rename onto a non-empty folder fails
      expect(() => writeAtomic(target, 'new')).toThrow()
      expect(readFileSync(join(target, 'keep'), 'utf8')).toBe('x')
      expect(readdirSync(dir)).toEqual(['target'])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('withFileLock across processes', () => {
  it('eight processes racing for one stale lock never hold it together: a read-modify-write counter reaches 8', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-df-race-'))
    try {
      const f = join(dir, 'counter'); writeFileSync(f, '0')
      writeFileSync(`${f}.lock`, JSON.stringify({ pid: 2_000_000_000, at: Date.now() })) // a dead holder
      const child = join(here, 'durable-file.race-child.mjs')
      const codes = await Promise.all(Array.from({ length: 8 }, () => new Promise<number>((res) => { const p = spawn(process.execPath, [child, f], { stdio: 'ignore' }); p.on('exit', (c) => res(c ?? -1)) })))
      expect(codes).toEqual(Array(8).fill(0))
      expect(readFileSync(f, 'utf8')).toBe('8')
      expect(existsSync(`${f}.lock`)).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }, 30_000)
})
