/**
 * R17 LEDGER lane (ADR-2 decision 11, amendment A9): the reserved owner of the house books, and the two named helpers that
 * replace bare loops over `users`.
 *
 * The house books (server/house-books.ts) belong to one reserved row of `users`, of its own kind ('house'), with no
 * credential ('!' is the password-hash marker sign-in answers as an unknown handle, server/auth.ts), no passkey, no
 * membership and a handle outside the handle pattern (server/auth.ts HANDLE_RE), so no one can sign up as it or type it.
 * It is made lazily, by the house books' first entry, so a fresh database stays fresh (server/mode.ts FRESH_TABLES).
 *
 * Every loop over households excludes it (`households`); every check of every ledger's integrity includes it
 * (`ledgerOwners`). A scan test (server/owners.r17-ledger.test.ts) fails on a new query over users that does neither and
 * is not on its reviewed list.
 */
import type { Db } from './core.ts'

export const HOUSE_OWNER = 'qed_house'
export const HOUSE_KIND = 'house'
export const HOUSE_HANDLE = '~house'
/** The condition that leaves the reserved owner out of a query over users. */
export const NOT_HOUSE = `kind <> '${HOUSE_KIND}'`

export interface HouseholdRow { id: string; handle: string; kind: string; created_at: number; profile_json: string }
/** Every household (a person's own and each business workspace), in the order the table keeps them; never the reserved owner. */
export const households = (db: Pick<Db, 'all'>): HouseholdRow[] => db.all<HouseholdRow>(`SELECT id, handle, kind, created_at, profile_json FROM users WHERE ${NOT_HOUSE}`)
/**
 * R17 H-DEMO2: the condition that leaves out an example household that has ended (erased, its rows kept on disk). `u` is the users alias.
 * Only the example kind is named, so no real account can be left out by it.
 */
export const notEndedExample = (u = 'users'): string => `NOT (${u}.kind = 'example' AND EXISTS (SELECT 1 FROM erasures e WHERE e.person_id = ${u}.id))`
/** Every household the engine's loops visit: `households` without the examples that have ended. */
export const liveHouseholds = (db: Pick<Db, 'all'>): HouseholdRow[] => db.all<HouseholdRow>(`SELECT id, handle, kind, created_at, profile_json FROM users WHERE ${NOT_HOUSE} AND ${notEndedExample()}`)
export const ledgerOwners = (db: Pick<Db, 'all'>): { id: string; handle: string }[] => db.all<{ id: string; handle: string }>('SELECT id, handle FROM users ORDER BY id')

/** The reserved owner's row, made once; `at` is the time of the house books' first entry, so a rebuild makes the same row. */
export function ensureHouseOwner(db: Pick<Db, 'run' | 'tx'>, at: number): void {
  db.tx(() => db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at, kind) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING',
    HOUSE_OWNER, HOUSE_HANDLE, 'QED house books (reserved: no sign-in, no membership)', '!', at, HOUSE_KIND))
}
