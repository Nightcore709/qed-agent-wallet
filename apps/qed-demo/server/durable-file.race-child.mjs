// A child of durable-file.test.ts: take the lock, read the counter, wait, write it plus one.
import { readFileSync, writeFileSync } from 'node:fs'
import { withFileLock } from './durable-file.ts'
const file = process.argv[2]
withFileLock(file, () => { const n = Number(readFileSync(file, 'utf8')); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30); writeFileSync(file, String(n + 1)) }, { waitMs: 20_000, staleMs: 60_000 })
