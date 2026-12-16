/** Prints a count from the scratch database (QED_DB), read-only. Default: every ledger entry. --own: only the entries the load's money-in made (their reference starts in:key:k6-), which the engine's own postings never are. */
import '../lib/scratch-first.ts'
import { DatabaseSync } from 'node:sqlite'
import { requireScratch } from '../lib/scratch-only.ts'

requireScratch('count-entries')
const d = new DatabaseSync(process.env.QED_DB!, { readOnly: true })
const own = process.argv.includes('--own')
console.log(Number((d.prepare(own ? `SELECT COUNT(*) n FROM entries WHERE ref LIKE 'in:key:k6-%'` : 'SELECT COUNT(*) n FROM entries').get() as { n: number }).n))
d.close()
