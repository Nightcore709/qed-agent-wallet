/**
 * The household's home time zone in the interface. R17 G-SETUP (the owner, 14 Dec 2026): set-up no longer asks it. The home zone is
 * this device's (Intl), sent when the household is opened (POST /api/household profile.timeZone) and named in set-up's summary;
 * Safeguards shows it and changes it (a change waits out the protection delay: server/loosening.ts); the shell says so, once a
 * visit, when this device's zone is another (DeviceZoneNotice). Schedules keep the home zone, as a bank's standing orders do.
 *
 * The list of zones is the browser's own; India appears under its current name, because Intl's list still says "Asia/Calcutta"
 * (shared/zone.ts) and QED knows India's clock as "Asia/Kolkata" everywhere.
 */
import { DEFAULT_ZONE, isZone } from '../../shared/zone.ts'

const current = (z: string): string => (z === 'Asia/Calcutta' ? DEFAULT_ZONE : z)

/**
 * A zone as a person reads it: India's by its name, as the shell's clock line says it (core.ts zoneName), any other by its IANA name
 * with spaces for underscores. R17 round 3: "India Standard Time (Asia/Kolkata)" was cut mid-word in the select at 320 px.
 */
export const zoneWords = (zone: string): string => (current(zone) === DEFAULT_ZONE ? 'India Standard Time' : zone.replaceAll('_', ' '))

/** The choices: India first, then every zone the runtime knows (and the device's own), each once, in order. */
export function zoneChoices(supported: readonly string[], device: string | null): { value: string; label: string }[] {
  const rest = [...new Set([...supported, ...(device ? [device] : [])].map(current))].filter((z) => z !== DEFAULT_ZONE && isZone(z)).sort()
  return [DEFAULT_ZONE, ...rest].map((value) => ({ value, label: zoneWords(value) }))
}

/** The zones this browser names (none on an engine without Intl.supportedValuesOf). */
export const browserZones = (): string[] => (Intl as { supportedValuesOf?: (key: 'timeZone') => string[] }).supportedValuesOf?.('timeZone') ?? []

/** The device's own zone, if the runtime names one it knows. */
export function deviceZone(): string | null {
  try { const z = current(Intl.DateTimeFormat().resolvedOptions().timeZone); return isZone(z) ? z : null } catch { return null }
}

/**
 * A zone as a sentence says it: "India time", "London time", "New York time"; a zone that names no place by its name ("UTC").
 * "QED runs your household on India time."
 */
export function zoneTimeWords(zone: string): string {
  const z = current(zone)
  if (z === DEFAULT_ZONE) return 'India time'
  if (!z.includes('/') || z.startsWith('Etc/')) return z.replace(/^Etc\//, '')
  return `${z.split('/').at(-1)!.replaceAll('_', ' ')} time`
}

/** Whether this device's zone is another than the household's home zone (both read as zones; India by either of its names). */
export const zonesDiffer = (device: string | null, home: string): boolean => !!device && current(device) !== current(home)

/**
 * A zone as a time field's label names it, "At (New York time)": India's as "IST", as the rupee home has always read; any other
 * in words (R17 DELTA-G D-04: "At (America/New_York)" was the one raw zone name a person still read).
 */
export const zoneFieldWords = (zone: string): string => (current(zone) === DEFAULT_ZONE ? 'IST' : zoneTimeWords(zone))
