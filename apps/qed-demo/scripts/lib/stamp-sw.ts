/** Stamps public/sw.js's cache name with a hash of the built files (called by vite.config.ts after a build): one cache per release. */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function buildHash(dist: string): string {
  const h = createHash('sha256')
  const walk = (d: string): void => { for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name !== 'sw.js') h.update(e.name).update(readFileSync(p)) } }
  walk(dist)
  return h.digest('hex').slice(0, 12)
}
export function stampServiceWorker(dist: string): string | null {
  const f = join(dist, 'sw.js')
  if (!existsSync(f)) return null
  const hash = buildHash(dist)
  writeFileSync(f, readFileSync(f, 'utf8').replaceAll('__QED_BUILD__', hash))
  return hash
}
