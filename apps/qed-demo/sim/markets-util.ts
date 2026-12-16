/** Small helpers the markets simulators share (R17). A simulator imports no server code but the ports (server/adapters/boundary.test.ts holds that). */
import type { SimRequest, SimResponse } from './host.ts'

export const reply = (status: number, body: unknown, headers: Record<string, string> = {}): SimResponse => ({ status, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
export const bodyJson = (req: SimRequest): Record<string, unknown> | null => { try { const v: unknown = JSON.parse(req.body.toString('utf8')); return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null } catch { return null } }
export const header = (req: SimRequest, name: string): string | undefined => { const v = req.headers[name.toLowerCase()]; return Array.isArray(v) ? v[0] : v }
