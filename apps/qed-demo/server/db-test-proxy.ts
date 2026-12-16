/**
 * A TCP proxy for tests, run as a worker thread (the test's own thread blocks in the bridge, so the proxy cannot live
 * there). It sits between the Postgres engine and a real server and can fail in the two ways a network does when nothing
 * is closed: it goes silent, or it goes silent right after a COMMIT has been passed on (the outcome of that COMMIT is then
 * unknown to the client, and known to the test, which asks the server directly).
 *
 * Control is a shared Int32Array: [0] mode, [1] the listening port (written once the proxy is up).
 *   MODE.forward   everything passes
 *   MODE.afterCommit   a connection that has sent COMMIT to the server is cut off from the server's answers
 *   MODE.silent    nothing passes, in either direction (a partition)
 *   MODE.deaf      what the client sends reaches the server, and no answer comes back (the server did the work; nobody knows)
 *   MODE.cutOnLookup   the connection is cut when the client asks the catalogue where a column comes from (server/pg-worker.ts isBigAmount)
 */
import { createServer, connect, type Socket } from 'node:net'
import { isMainThread, workerData } from 'node:worker_threads'

export const MODE = { forward: 0, afterCommit: 1, silent: 2, deaf: 3, cutOnLookup: 4 } as const
const COMMIT = Buffer.from('COMMIT\0')

/** Runs only as a worker: the test file imports MODE from here and starts nothing. */
function run(): void {
  const { view, host, port } = workerData as { view: Int32Array; host: string; port: number }
  const server = createServer((client: Socket) => {
    const upstream = connect({ host, port })
    let muted = false
    const end = (): void => { client.destroy(); upstream.destroy() }
    client.on('error', end); upstream.on('error', end); client.on('close', end); upstream.on('close', end)
    client.on('data', (chunk: Buffer) => {
      const mode = Atomics.load(view, 0)
      if (mode === MODE.silent) return
      if (mode === MODE.cutOnLookup && chunk.indexOf('pg_catalog.pg_attribute') >= 0) { end(); return }
      if (mode === MODE.afterCommit && chunk.indexOf(COMMIT) >= 0) muted = true
      upstream.write(chunk)
    })
    upstream.on('data', (chunk: Buffer) => {
      const m = Atomics.load(view, 0)
      if (muted || m === MODE.silent || m === MODE.deaf) return
      client.write(chunk)
    })
  })
  server.listen(0, '127.0.0.1', () => {
    Atomics.store(view, 1, (server.address() as { port: number }).port)
    Atomics.notify(view, 1)
  })
}
if (!isMainThread) run()
