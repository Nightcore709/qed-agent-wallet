/**
 * The few members of the `pg` client (node-postgres 8.23.1) that server/pg-worker.ts uses, typed here by hand so that the
 * client and its own dependencies are the only packages added (the package ships no types of its own). Each was read in
 * the installed source (node_modules/pg/lib/client.js, query.js, result.js; node_modules/pg-protocol) and is exercised by
 * the engine's tests against a real server. Nothing else of the client may be used without adding it here first.
 */
declare module 'pg' {
  import type { EventEmitter } from 'node:events'
  import type { Socket } from 'node:net'
  import type { ConnectionOptions } from 'node:tls'

  export interface FieldDef {
    name: string
    /** The table's OID when the column comes straight from a table; 0 for an expression. */
    tableID: number
    /** The column's number in that table; 0 for an expression. */
    columnID: number
    dataTypeID: number
    format: string
  }
  /** A result in rowMode 'array' with type parsing switched off: every value is the server's text, or null. */
  export interface RawResult {
    command: string | null
    rowCount: number | null
    rows: (string | null)[][]
    fields: FieldDef[]
  }
  export interface RawQuery {
    text: string
    /** Text for a text-format parameter, a Buffer for a binary one (bytea), null for NULL. */
    values?: (string | Buffer | null)[]
    rowMode: 'array'
    /** 'extended' forces Parse/Bind/Execute even without parameters, which refuses several statements in one text. */
    queryMode?: 'extended'
  }
  export interface ClientConfig {
    host: string
    port: number
    user: string
    /** A function: the client then never reads PGPASSWORD or a password file. */
    password: () => string
    database: string
    ssl: false | ConnectionOptions
    application_name: string
    client_encoding: string
    /** The `options` start-up parameter: "-c name=value ...". */
    options: string
    connectionTimeoutMillis: number
    keepAlive: boolean
    keepAliveInitialDelayMillis: number
    /** Queries are written as they are submitted, each with its own Sync, and answered in order. */
    pipeline: boolean
    types: { getTypeParser(oid: number, format?: string): (value: string) => unknown }
  }
  export class Client extends EventEmitter {
    constructor(config: ClientConfig)
    connect(): Promise<void>
    /** One statement gives one result; several statements in one simple query give an array. */
    query(config: RawQuery): Promise<RawResult | RawResult[]>
    end(): Promise<void>
    /** The backend's process id, once connected. */
    readonly processID: number | null
    /** 'I' idle, 'T' in a transaction, 'E' in a failed transaction: from the last ReadyForQuery. */
    getTransactionStatus(): string | null
    readonly connection: { stream: Socket }
  }
  /** An ErrorResponse from the server. A failure of the connection itself is a plain Error and is not one of these. */
  export class DatabaseError extends Error {
    /** The SQLSTATE. */
    code?: string
    severity?: string
    detail?: string
    constraint?: string
    table?: string
    column?: string
  }
  const pg: { Client: typeof Client; DatabaseError: typeof DatabaseError }
  export default pg
}
