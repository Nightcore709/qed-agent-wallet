/**
 * R17 H-DEMO5 (DELTA-H2 N-02): Protect's QED card showed a person an operator's ticket ("The disk QED keeps its records on is
 * running low"). The server decides what a person may see: GET /api/incidents (incidentsFor) gives a person only the incidents
 * that affect their money. An operator's warning about the machine (the disk running low, a backup) stays the operator's; the
 * operator's view (incidentsView, the incidents table) is unchanged. A fault that does reach money (the disk full and requests
 * not saved, the engine stopped, the wallet service not answering) is still shown to the person.
 */
import { describe, expect, it } from 'vitest'
import { openDb } from './core.ts'
import { LOW_DISK_INCIDENT } from './disk-space.ts'
import { incidentsFor } from './incident-watch.ts'
import { incidentsView, openIncident } from './incidents.ts'

const T = 1_800_000_000_000

describe("a person's incidents: only what affects their money", () => {
  it('the disk running low and a backup failing are the operator\'s; the wallet service not answering is the person\'s too', () => {
    const db = openDb(':memory:')
    openIncident(db, T, { key: LOW_DISK_INCIDENT, source: 'disk', title: 'The disk QED keeps its records on is running low', detail: '12% free' })
    openIncident(db, T, { key: 'backup-failed', source: 'backup', title: 'The nightly backup did not finish', detail: 'test' })
    openIncident(db, T, { key: 'wallet-service', source: 'wallet-service', title: 'The blockchain wallet service is not answering', detail: 'test' })
    const person = incidentsFor(db, T + 1000)
    expect(person.open.map((i) => i.key)).toEqual(['wallet-service'])
    expect(JSON.stringify(person)).not.toContain('running low')
    // the operator's view is unchanged: every incident, its events included
    expect(incidentsView(db).open.map((i) => i.key).sort()).toEqual(['backup-failed', LOW_DISK_INCIDENT, 'wallet-service'].sort())
  })
})
