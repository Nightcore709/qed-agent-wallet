/**
 * ADR-6 decision 10 and amendment A7: TLS wherever QED ends it itself (server/api.ts `serve`, only when a certificate file
 * is set: the local rehearsal and the documented hop from a load balancer; on today's host the platform's edge ends TLS).
 *
 *   - The minimum is TLS 1.3, set in `serve` itself (the SECURITY lane's line; this file sets no minimum of its own), so
 *     that the key exchange is one of TLS 1.3's groups: TLS 1.2 has no hybrid group at all.
 *   - The groups, by name, the hybrid first: X25519MLKEM768 (RFC 10024), then X25519 and P-256 for clients that offer no
 *     hybrid. Naming them means a change of the runtime's defaults cannot change QED's choice silently. A classical client
 *     is still served (the system stack of macOS 15.4.1 offers nothing else) and its session is recordable; making `live`
 *     hybrid-only is the owner's decision at the gate.
 *   - The one exception (A7): QED_TLS_MIN_VERSION=1.2 keeps TLS 1.2 for the documented internal hop from a load balancer,
 *     and only as a RECORDED exception. Where the start checks the preflight (`live`), the record is a launch permit for
 *     the item `tls-1.2-internal-hop`, for this installation, unexpired, signed by two different operators (decision 14's
 *     exceptions, read by server/legal.ts checkPermit through the preflight's own context): without one that counts, the
 *     listener refuses to start. In `paper` and `sandbox` the setting is the record, and it is logged at every start.
 */
import { checkPermit } from './legal.ts'
import { contextOf, type PreflightContext } from './live-preflight.ts'
import { modeRules, type MoneyMode } from './mode.ts'

export const TLS_GROUPS = 'X25519MLKEM768:X25519:prime256v1'
export const TLS_EXCEPTION_ITEM = 'tls-1.2-internal-hop'
/** What the policy adds to the listener's options: the groups always; a lower minimum only under the recorded exception. */
export interface TlsPolicy { options: { ecdhCurve: string; minVersion?: 'TLSv1.2' }; exception: string | null }

export function tlsPolicy(env: Record<string, string | undefined>, moneyMode: MoneyMode, context: () => Pick<PreflightContext, 'permits' | 'installationId' | 'now'> = () => contextOf(env)): TlsPolicy {
  const v = env.QED_TLS_MIN_VERSION
  if (v === undefined || v === '' || v === '1.3') return { options: { ecdhCurve: TLS_GROUPS }, exception: null }
  if (v !== '1.2') throw new Error(`Configuration: QED_TLS_MIN_VERSION is 1.3 (the default) or 1.2 for the documented internal hop from a load balancer (it was "${String(v).slice(0, 20)}").`)
  if (modeRules(moneyMode).preflight) {
    const c = context()
    const results = c.permits.map((p) => checkPermit(p, { installationId: c.installationId, now: c.now, item: TLS_EXCEPTION_ITEM }))
    if (!results.some((r) => r.accepted)) {
      const why = results.length ? `none counts (${[...new Set(results.flatMap((r) => r.problems))].join('; ')})` : 'there is none'
      throw new Error(`Configuration: QED_TLS_MIN_VERSION=1.2 needs a recorded exception here: a launch permit for "${TLS_EXCEPTION_ITEM}" for this installation, signed by two operators (ADR-6 A7, decision 14); ${why}. Without it this listener is TLS 1.3 only.`)
    }
    return { options: { ecdhCurve: TLS_GROUPS, minVersion: 'TLSv1.2' }, exception: `TLS 1.2 is accepted for the internal hop from a load balancer under a recorded exception signed by two operators (${TLS_EXCEPTION_ITEM}): a client held to TLS 1.2 gets a classical key exchange` }
  }
  return { options: { ecdhCurve: TLS_GROUPS, minVersion: 'TLSv1.2' }, exception: `TLS 1.2 is accepted by exception (QED_TLS_MIN_VERSION=1.2) for the internal hop from a load balancer: a client held to TLS 1.2 gets a classical key exchange (${moneyMode} mode)` }
}
