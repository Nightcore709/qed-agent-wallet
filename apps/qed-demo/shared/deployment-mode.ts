/**
 * THE rule, in one place (shared so that the wallet service and the supervisor read it too, R17 stage 2 item 4): an installation is the owner's own local review ONLY when it is
 * provably local: no public origin configured (QED_PUBLIC_ORIGIN unset or empty) AND the API bound to a loopback address (QED_HOST, default 127.0.0.1, as loadConfig reads it).
 * Anything else is public: a public origin, trusted proxy hops (a proxy stands in front), a non-loopback bind (the image sets QED_HOST=0.0.0.0), or a QED_HOST that is not a loopback name.
 */
const LOOPBACK = ['127.0.0.1', '::1', 'localhost']
/**
 * THE rule, in one place: an installation is the owner's own local review ONLY when it is provably local: no public origin configured
 * (QED_PUBLIC_ORIGIN unset or empty) AND the API bound to a loopback address (QED_HOST, default 127.0.0.1, as loadConfig reads it). Anything
 * else is public: a public origin, trusted proxy hops (a proxy stands in front), a non-loopback bind (the image sets QED_HOST=0.0.0.0), or a QED_HOST that is not a loopback name.
 */
export function deploymentMode(env: Record<string, string | undefined>): { public: boolean; why: string } {
  const origin = (env.QED_PUBLIC_ORIGIN ?? '').trim()
  const host = (env.QED_HOST ?? '127.0.0.1').trim() || '127.0.0.1'
  if (origin) return { public: true, why: `a public origin is configured (QED_PUBLIC_ORIGIN)` }
  if (Number((env.QED_TRUST_PROXY_HOPS ?? '').trim()) > 0) return { public: true, why: `a proxy stands in front (QED_TRUST_PROXY_HOPS is ${(env.QED_TRUST_PROXY_HOPS ?? '').trim()})` }
  if (!LOOPBACK.includes(host.toLowerCase())) return { public: true, why: `the API is bound to ${host}, not a loopback address` }
  return { public: false, why: `no public origin, and the API is bound to the loopback address ${host}` }
}
