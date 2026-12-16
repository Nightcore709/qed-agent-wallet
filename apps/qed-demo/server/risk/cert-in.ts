/**
 * CERT-In log retention and time synchronisation (R17 RISK lane, RR-7.12). The CERT-In Directions of 28 Apr 2022 under section 70B(6) of the IT Act bind QED as a
 * body corporate (research row IN-082, source S28, read by the compliance lane on 10 Dec 2026, "Verified"; https://www.cert-in.org.in/PDF/CERT-In_Directions_70B_28.04.2022.pdf):
 * ICT system clocks synchronised to the NTP servers of the National Informatics Centre or the National Physical Laboratory, or servers traceable to them; logs kept
 * "for a rolling period of 180 days" and "within the Indian jurisdiction".
 *
 * WHAT THIS DOES. It does not make a log store in India: that is a hosting decision only the owner can make (IN-094; Railway has no Indian region, PROD section
 * 13). It CHECKS, and says plainly what is not met. `logRetentionCheck` takes what the installation has configured and answers met or not met for each requirement.
 * `timeSyncCheck` asks the configured NTP servers (SNTP, RFC 4330) for the offset of this machine's clock and says met only when one answers within the allowed
 * offset. No NTP host is hard-coded: the two organisations' host names were not verified by the compliance lane, so the owner sets `QED_NTP_SERVERS` and, until
 * then, the answer is "not met: none configured".
 */
import { createSocket } from 'node:dgram'

export const CERT_IN = { logDays: 180, jurisdiction: 'IN', maxOffsetMs: 1000 } as const

export interface LogConfig { retentionDays: number | null; region: string | null; format?: string | null }
export interface Requirement { id: string; met: boolean; need: string; have: string }
export interface CheckResult { met: boolean; requirements: Requirement[]; source: string }

const SOURCE = 'CERT-In Directions 28 Apr 2022, No. 20(3)/2022-CERT-In (research IN-082, S28; compliance lane, 10 Dec 2026)'

export const logConfigFromEnv = (env: NodeJS.ProcessEnv = process.env): LogConfig => ({
  retentionDays: Number.isFinite(Number(env.QED_LOG_RETENTION_DAYS)) && env.QED_LOG_RETENTION_DAYS ? Number(env.QED_LOG_RETENTION_DAYS) : null,
  region: env.QED_LOG_REGION?.trim().toUpperCase() || null, format: env.QED_LOG_FORMAT ?? null,
})

/** Whether the log store keeps 180 days and sits in India. Anything not stated is not met: a store nobody has named is not one in India. */
export function logRetentionCheck(c: LogConfig): CheckResult {
  const days: Requirement = { id: 'log-days', need: `logs kept at least ${CERT_IN.logDays} days (rolling)`, have: c.retentionDays === null ? 'not stated' : `${c.retentionDays} days`, met: c.retentionDays !== null && c.retentionDays >= CERT_IN.logDays }
  const where: Requirement = { id: 'log-india', need: 'logs kept within India', have: c.region === null ? 'no log store region stated' : `region ${c.region}`, met: c.region === CERT_IN.jurisdiction }
  return { met: days.met && where.met, requirements: [days, where], source: SOURCE }
}

/** One SNTP exchange (RFC 4330): the offset of the server's clock from ours, in ms, or throws on silence. */
export function sntpOffset(host: string, port = 123, timeoutMs = 2000, nowMs: () => number = Date.now): Promise<number> {
  return new Promise((resolve, reject) => {
    const sock = createSocket('udp4')
    const pkt = Buffer.alloc(48); pkt[0] = 0x23 // version 4, client mode
    const t1 = nowMs()
    const timer = setTimeout(() => { sock.close(); reject(new Error('no answer')) }, timeoutMs)
    sock.once('error', (e) => { clearTimeout(timer); sock.close(); reject(e) })
    sock.once('message', (m) => {
      const t4 = nowMs()
      clearTimeout(timer); sock.close()
      if (m.length < 48) return reject(new Error('short answer'))
      const secs = (o: number): number => (m.readUInt32BE(o) - 2_208_988_800) * 1000 + (m.readUInt32BE(o + 4) / 2 ** 32) * 1000
      const t2 = secs(32), t3 = secs(40)
      resolve(((t2 - t1) + (t3 - t4)) / 2)
    })
    sock.send(pkt, port, host, (e) => { if (e) { clearTimeout(timer); sock.close(); reject(e) } })
  })
}

export interface TimeSyncResult extends CheckResult { offsetMs: number | null; server: string | null }
/** Met only when a configured server answers and the offset is within the allowance. Servers are tried in order. */
export async function timeSyncCheck(servers: string[], probe: (host: string) => Promise<number> = (h) => { const [host, port] = h.split(':'); return sntpOffset(host!, port ? Number(port) : 123) }): Promise<TimeSyncResult> {
  const need = `clock within ${CERT_IN.maxOffsetMs} ms of an NIC or NPL time server`
  if (!servers.length) return { met: false, offsetMs: null, server: null, requirements: [{ id: 'time-sync', met: false, need, have: 'no time server configured (QED_NTP_SERVERS)' }], source: SOURCE }
  for (const s of servers) {
    try {
      const off = await probe(s)
      return { met: Math.abs(off) <= CERT_IN.maxOffsetMs, offsetMs: off, server: s, requirements: [{ id: 'time-sync', met: Math.abs(off) <= CERT_IN.maxOffsetMs, need, have: `offset ${Math.round(off)} ms from ${s}` }], source: SOURCE }
    } catch { /* try the next */ }
  }
  return { met: false, offsetMs: null, server: null, requirements: [{ id: 'time-sync', met: false, need, have: `none of ${servers.length} configured time servers answered` }], source: SOURCE }
}
