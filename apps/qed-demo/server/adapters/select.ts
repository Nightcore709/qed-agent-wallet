/**
 * Which flavour of an adapter a mode may use, and the one transport it gets (R17, ADR-1 decisions 2 and 4 with amendments A1 and A2, ADR-3 section 1).
 * The MONEY-MODE lane owns the mode table (server/mode.ts); this applies its rule to an adapter module until the egress door replaces `outboundFor`.
 *
 *   paper     the simulator only (a live credential given here is refused, not ignored). A public file that needs no credential may be read from its real
 *             address when the caller asks for it by name (`realPublicData`), and it is then said.
 *   sandbox   the provider's test environment when a credential PROVES test by its documented format; the simulator where no credential is set (said);
 *             a credential that proves live, or proves nothing, is refused.
 *   live      the provider's live service, with a credential that proves live; a test credential is refused.
 * The proof is, in the order of ADR-1 A1: the documented key format (no call); then the FIXED HOST of the flavour (a constant test host the live service does not
 * share: the key can reach nothing else); only then the provider's own lookup, which runs later and never as the first live contact.
 */
import type { MoneyMode } from '../mode.ts'
import { outboundFor } from './outbound.ts'
import type { AdapterInstance, AdapterModule, Flavour } from './types.ts'

export class FlavourRefused extends Error { constructor(message: string) { super(message); this.name = 'FlavourRefused' } }
export interface Selection { flavour: Flavour; baseUrl: string; secret: string | null; note: string; origins: Readonly<Record<string, string>> }

export function selectFlavour(mod: AdapterModule, mode: MoneyMode, o: { secret?: string | null; simulatorOrigin: string; realPublicData?: boolean }): Selection {
  const secret = o.secret && o.secret.length > 0 ? o.secret : null
  const proof = secret === null ? null : mod.proveCredential?.(secret) ?? 'unknown'
  const sim: Selection = { flavour: 'simulator', baseUrl: `${o.simulatorOrigin}${mod.flavours.simulator.path}`, secret: null, note: `${mod.name}: the local simulator`, origins: {} }
  if (mode === 'paper') {
    if (proof === 'live') throw new FlavourRefused(`${mod.name}: a live credential is refused in paper mode.`)
    if (o.realPublicData && mod.flavours.live?.credential === 'none') return { flavour: 'live', baseUrl: mod.flavours.live.baseUrl, secret: null, note: `${mod.name}: the public file at its own address, asked for by name`, origins: mod.flavours.live.origins ?? {} }
    return sim
  }
  if (mode === 'sandbox') {
    if (proof === 'live') throw new FlavourRefused(`${mod.name}: a credential that proves live is refused in sandbox mode.`)
    const fixedHost = mod.flavours['test-environment']?.proof === 'fixed-test-host' && !(mod.flavours.live?.hosts ?? []).some((h) => mod.flavours['test-environment']!.hosts.includes(h))
    if (secret !== null && proof !== 'test' && !fixedHost) throw new FlavourRefused(`${mod.name}: the credential's format proves neither a test nor a live key, so it is refused.`)
    if (proof === 'test' || (secret !== null && fixedHost)) {
      const t = mod['flavours']['test-environment']
      if (!t) throw new FlavourRefused(`${mod.name} has no test environment: only its simulator is used.`)
      return { flavour: 'test-environment', baseUrl: t.baseUrl, secret, note: `${mod.name}: the provider's test environment${proof === 'test' ? '' : ' (its credential is proved by the fixed test host it can only reach)'}`, origins: t.origins ?? {} }
    }
    if (o.realPublicData && mod.flavours.live?.credential === 'none') return { flavour: 'live', baseUrl: mod.flavours.live.baseUrl, secret: null, note: `${mod.name}: the public file at its own address, asked for by name`, origins: mod.flavours.live.origins ?? {} }
    return { ...sim, note: `${mod.name}: no test-environment key is set, so the local simulator stands in` }
  }
  const live = mod.flavours.live
  if (!live) throw new FlavourRefused(`${mod.name} has no live service: it is closed in live mode.`)
  if (live.credential === 'none') return { flavour: 'live', baseUrl: live.baseUrl, secret: null, note: `${mod.name}: the live service`, origins: live.origins ?? {} }
  if (secret === null) throw new FlavourRefused(`${mod.name}: live mode needs a credential.`)
  if (proof !== 'live') throw new FlavourRefused(`${mod.name}: a credential that does not prove live is refused in live mode.`)
  return { flavour: 'live', baseUrl: live.baseUrl, secret, note: `${mod.name}: the live service`, origins: live.origins ?? {} }
}

/** The adapter's instance for this mode, over the one transport (the egress door, once it is on the main line). */
export function buildAdapter(mod: AdapterModule, mode: MoneyMode, o: { secret?: string | null; simulatorOrigin: string; realPublicData?: boolean; settings?: Record<string, string>; now?: () => number; base?: typeof fetch }): { instance: AdapterInstance; selection: Selection } {
  const selection = selectFlavour(mod, mode, o)
  const transport = outboundFor(mod.id, selection.flavour, selection.baseUrl, o.base, Object.values(selection.origins))
  return { selection, instance: mod.create({ baseUrl: selection.baseUrl, origins: selection.origins, secret: selection.secret, transport, now: o.now ?? Date.now, settings: o.settings ?? {} }) }
}
