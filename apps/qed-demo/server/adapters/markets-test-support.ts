/** Test support for the markets adapters: an instance whose provider address has nothing listening, so that the connection is refused before a byte is written (`not-sent`). Tests only. */
import { createServer } from 'node:net'
import { ADAPTERS } from './registry.generated.ts'
import { outboundFor } from './outbound.ts'
import type { AdapterInstance } from './types.ts'

export async function closedPort(): Promise<number> {
  const s = createServer(); await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
  const p = (s.address() as { port: number }).port; await new Promise<void>((r) => s.close(() => r())); return p
}
export async function unreachable(id: string, settings: Record<string, string> = {}): Promise<AdapterInstance> {
  const base = `http://127.0.0.1:${await closedPort()}/${id}`
  return ADAPTERS[id]!.create({ baseUrl: base, secret: null, transport: outboundFor(id, 'simulator', base), now: Date.now, settings })
}
