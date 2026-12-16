/**
 * AWS Signature Version 4 for one JSON POST (R17 CUSTODY lane). Read 10 Dec 2026: https://docs.aws.amazon.com/IAM/latest/UserGuide/create-signed-request.html
 * (canonical request = method, canonical URI, canonical query, canonical headers, signed headers, hex SHA-256 of the payload, joined by newlines; string to sign =
 * "AWS4-HMAC-SHA256", the ISO 8601 date-time, the credential scope `date/region/service/aws4_request`, the hex SHA-256 of the canonical request; the signing key is
 * HMAC("AWS4"+secret, date) -> region -> service -> "aws4_request"; the signature is the hex HMAC of the string to sign).
 *
 * The page does not print a numeric example in the form this lane could read, so the only check of this file is the simulator's own verifier, written separately
 * from the received request: AWS's published test vectors are NOT VERIFIED here.
 */
import { createHash, createHmac } from 'node:crypto'

const sha256 = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex')
const hmac = (k: string | Buffer, s: string): Buffer => createHmac('sha256', k).update(s).digest()
const enc = (s: string): string => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

export interface SignInput {
  method: string; url: URL; region: string; service: string; accessKey: string; secretKey: string; sessionToken?: string | undefined; now: number
  headers: Record<string, string>; body: string
}
/** The signing key: HMAC("AWS4"+secret, date) -> region -> service -> "aws4_request". Exported so AWS's published derivation example can be checked. */
export const deriveSigningKey = (secret: string, day: string, region: string, service: string): Buffer => hmac(hmac(hmac(hmac(`AWS4${secret}`, day), region), service), 'aws4_request')
/** The headers to send, including `Host` is NOT among them (the client sets it), `x-amz-date` and `Authorization`. */
export function signV4(i: SignInput): Record<string, string> { return signV4Parts(i).headers }
/** The same, with the two values AWS prints in its worked examples: the SHA-256 of the canonical request, and the signature. */
export function signV4Parts(i: SignInput): { headers: Record<string, string>; canonicalRequestHash: string; signature: string } {
  const amz = new Date(i.now).toISOString().replace(/[:-]|\.\d{3}/g, '') // 20151230T123600Z
  const day = amz.slice(0, 8)
  const headers: Record<string, string> = { ...i.headers, 'x-amz-date': amz }
  if (i.sessionToken) headers['x-amz-security-token'] = i.sessionToken
  const signed: Record<string, string> = { host: i.url.host, ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v.trim()])) }
  const names = Object.keys(signed).sort()
  const query = [...i.url.searchParams.entries()].map(([k, v]) => [enc(k), enc(v)] as const).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('&')
  const canonical = [i.method, i.url.pathname || '/', query, names.map((n) => `${n}:${signed[n]}\n`).join(''), names.join(';'), sha256(i.body)].join('\n')
  const scope = `${day}/${i.region}/${i.service}/aws4_request`
  const canonicalRequestHash = sha256(canonical)
  const toSign = ['AWS4-HMAC-SHA256', amz, scope, canonicalRequestHash].join('\n')
  const key = deriveSigningKey(i.secretKey, day, i.region, i.service)
  const signature = createHmac('sha256', key).update(toSign).digest('hex')
  return { headers: { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${i.accessKey}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` }, canonicalRequestHash, signature }
}
