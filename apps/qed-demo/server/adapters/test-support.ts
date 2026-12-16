/** Test support: the simulator host with every simulator of the registry mounted, and one adapter built against it. Tests only. */
import type { AdapterInstance } from './types.ts'
import { ADAPTERS } from './registry.generated.ts'
import { outboundFor } from './outbound.ts'
import { startSimHost, type SimHost } from '../../sim/host.ts'
import { SIMULATORS } from '../../sim/registry.generated.ts'

export async function simHostWithAll(): Promise<SimHost> { return startSimHost({ providers: SIMULATORS.map((s) => s()) }) }

/** The adapter `id`, as a paper-mode simulator flavour, over the one transport. */
export function against(host: SimHost, id: string, o: { secret?: string | null; settings?: Record<string, string>; now?: () => number } = {}): AdapterInstance {
  const mod = ADAPTERS[id]
  if (!mod) throw new Error(`no adapter ${id}`)
  const baseUrl = `${host.origin}${mod.flavours.simulator.path}`
  return mod.create({ baseUrl, secret: o.secret ?? null, transport: outboundFor(id, 'simulator', baseUrl), now: o.now ?? Date.now, settings: o.settings ?? {} })
}
