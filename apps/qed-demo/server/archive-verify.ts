/** The verification that lets one wallet-service archive stand in for an older one (server/space-retention.ts): the archive's own check. */
import { join } from 'node:path'
import { openKeyring } from './key-config.ts'
import { verifyArchive } from './plaintext-archive.ts'
import type { Keyring } from './keys.ts'

/** `(id) => ok`: verifyArchive (the manifest's record and every sealed entry) on `<dir>/<id>/archive.json`, with the backup keyring. False when it fails or cannot run. */
export function archiveVerifier(dir: string, keyring?: Keyring): (id: string) => boolean {
  let ring: Keyring | null | undefined = keyring
  return (id) => {
    try {
      if (ring === undefined) { try { ring = openKeyring('backup') } catch { ring = null } }
      if (!ring) return false
      return verifyArchive({ manifest: join(dir, id, 'archive.json'), keyring: ring }).ok
    } catch { return false }
  }
}
