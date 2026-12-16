/**
 * The simulator host as a process: `node sim/main.ts [port]`. Mounts every provider's simulator found in the registry of simulators
 * (sim/registry.generated.ts, written with the adapters' registry by scripts/gen-adapters.ts) and prints the address of each.
 * Loopback only. It reads no credential and holds no state beyond its own memory.
 */
import { startSimHost } from './host.ts'
import { SIMULATORS } from './registry.generated.ts'

const port = Number(process.argv[2] ?? process.env.QED_SIM_PORT ?? 0)
if (!Number.isInteger(port) || port < 0 || port > 65535) { console.error('The simulator port is a number from 0 to 65535.'); process.exit(2) }
const host = await startSimHost({ port, providers: SIMULATORS.map((s) => s()) })
console.log(`simulator host on ${host.origin}`)
for (const s of SIMULATORS) console.log(`  ${s().id}: ${host.urlOf(s().id)}`)
const stop = (): void => { void host.close().then(() => process.exit(0)) }
process.on('SIGTERM', stop); process.on('SIGINT', stop)
