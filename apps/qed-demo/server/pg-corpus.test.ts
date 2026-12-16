/**
 * Every statement of the server planned on PostgreSQL (server/pg-corpus.ts), as a ratchet: a statement that PostgreSQL cannot plan is in the
 * baseline (server/db-ratchet/pg-corpus.txt) with its cause, and only ever leaves it. The statements that fail today are the list of what stage 2
 * (c) leaves for a person, and the reason the unit suite does not yet run on PostgreSQL. PostgreSQL only: skipped without a configured server.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { closeKit, engines, freshDb } from './db-kit.ts'
import { ratchet } from './db-ratchet-scan.ts'
import { planCorpus } from './pg-corpus.ts'
import { generatePgSchema, readSchemaSql } from './pg-schema.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const pg = engines().find((e) => e.engine === 'postgres')!
afterAll(() => closeKit())

describe.skipIf(pg.skip)(`the server's statements planned on ${pg.name}`, () => {
  it('no statement is newly unplannable, and the list of those that are is the baseline', () => {
    const rowid = JSON.parse(readFileSync(join(HERE, 'pg-rowid-tables.json'), 'utf8')) as string[]
    const schema = generatePgSchema(readSchemaSql(HERE), { rowidTables: rowid })
    const { db, close } = freshDb('postgres', { sqlite: '', postgres: schema.sql })
    try {
      const c = planCorpus(db as never)
      process.stdout.write(`\npg-corpus: ${c.total} literals, ${c.planned} planned, ${c.dynamic} built at run time or fragments, ${c.unreadable} unreadable, ${[...c.failures.values()].reduce((a, e) => a + e.count, 0)} refused\n`)
      // every literal is accounted for: planned, built at run time or a fragment, unreadable by the tokenizer, or refused by the server or by the engine's binding
      const refused = [...c.failures.values()].reduce((a, e) => a + e.count, 0)
      expect(c.planned + c.dynamic + c.unreadable + refused).toBe(c.total)
      expect(c.total).toBeGreaterThan(1_500)
      expect(c.planned).toBeGreaterThan(1_000)
      expect(ratchet('pg-corpus', c.failures)).toEqual([])
    } finally { close() }
  })
})
