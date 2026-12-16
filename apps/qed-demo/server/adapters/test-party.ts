/** Test support: a person as the framework hands an adapter AFTER it resolved a `party:` reference at send time. Tests only. */
import type { Party } from '../ports/common.ts'

export const party = (name: string, accountRef = '', o: Partial<Party> = {}): Party => ({ name, accountRef, institution: null, country: null, email: null, phone: null, dateOfBirth: null, ...o })
/** The household's payer / person in the adapters' tests. */
export const PAYER: Party = party('Asha Rao', '', { country: 'IN', email: 'asha@example.com', phone: '+919123456780' })
/** What the REQUEST holds for that person (the outbox row): a reference only. */
export const PAYER_REF = 'party:asha000001' as const
