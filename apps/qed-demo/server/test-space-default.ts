/** Vitest setup (vite.config.ts test.setupFiles): every test sees plenty of free space; only tests about the disk set a low reading (server/disk-space.ts setSpaceReader). Not loaded in production. */
import { setSpaceReader } from './space-reader.ts'

setSpaceReader(() => ({ freeBytes: 500 * 1024 ** 3, totalBytes: 1024 ** 4 }))
