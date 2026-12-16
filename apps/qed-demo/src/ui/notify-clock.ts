/**
 * R17 DELTA-G D-03 (Major): the clock the notification settings run on, in words. The server holds warnings in the quiet hours
 * and sends the daily digest on the household's own zone (server/notify.ts inQuiet and nextAt, from household.ts
 * householdZone; G-LAST), so the settings name that zone: the same one the page's foot names.
 */
import { zoneTimeWords } from './zone-choice.ts'

export function notifyClockWords(homeZone: string): string {
  return `On ${zoneTimeWords(homeZone)}, your household's home time zone`
}
