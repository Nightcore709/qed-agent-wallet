/**
 * The free-space reader and its override, in a leaf module that imports nothing from the application (only node:fs and node:path), so
 * the vitest setup file can set it without loading any app module before a test file's own vi.mock applies. Production never overrides it.
 */
import { existsSync, statfsSync } from 'node:fs'
import { dirname } from 'node:path'

export interface Space { freeBytes: number; totalBytes: number }
export type SpaceReader = (path: string) => Space

/** Space available to an ordinary process (bavail, not bfree) on the file system holding `path`; a path not made yet is read at its nearest folder that exists. */
export const realSpace: SpaceReader = (path) => {
  let p = path
  while (!existsSync(p) && dirname(p) !== p) p = dirname(p)
  const s = statfsSync(p)
  return { freeBytes: Number(s.bavail) * Number(s.bsize), totalBytes: Number(s.blocks) * Number(s.bsize) }
}

let current: SpaceReader = realSpace
/**
 * Replaces the reading everything uses unless it is given its own; the return value puts the previous reader back. `null` means the
 * real one. The vitest setup file server/test-space-default.ts sets "plenty of room" for every test; only tests about the disk set a low one.
 */
export function setSpaceReader(r: SpaceReader | null): () => void {
  const before = current
  current = r ?? realSpace
  return () => { current = before }
}
export const readSpace: SpaceReader = (path) => current(path)
