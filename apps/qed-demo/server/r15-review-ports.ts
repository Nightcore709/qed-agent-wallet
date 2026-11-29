/**
 * For the R15 FIN-B review files (*.r15-review.test.ts): ports and names that no other run on this computer can share. A port is one the
 * system gives (listen on 0, read it back, close), so two runs of a file, or another lane's stack, never collide; a run suffix keeps handles
 * apart where two runs could meet one server. Test use only.
 */
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'

/** A loopback port free right now, chosen by the system. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)) })
  })
}
/** A short suffix unique to this run, for handles and names (lower case letters and digits). */
export const RUN = randomBytes(3).toString('hex')
