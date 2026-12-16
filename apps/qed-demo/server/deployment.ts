import type { Db } from './core.ts'
import { deploymentMode } from '../shared/deployment-mode.ts'
import { bindStoreMode, DEFAULT_MONEY_MODE, modeOfRecord, type MoneyMode } from './mode.ts'
import { canonicalProvider, KNOWN_PROVIDER_IDS, mayUse, PROVIDER_ALIASES, PROVIDER_RIGHTS, PRICE_USES, type PriceUse } from '../shared/price-rights.ts'

/**
 * What this deployment is, and what the owner has recorded (read from the environment at boot). A deployment with QED_PUBLIC_ORIGIN is a public
 * address; without it, it is the owner's own local review. `permission` holds each provider whose written permission the owner recorded
 * (QED_PROVIDER_PERMISSION_<ID>=approved, the id upper-cased, "-" as "_": COINDCX, AMFI, MFAPI_HISTORY, BINANCE, COINBASE, FRANKFURTER, NYFED, FINNHUB).
 * `approved` is the Finnhub display statement, a condition and not a permission.
 */
export interface BoundaryContext { approved: ReadonlySet<string>; permission: ReadonlySet<string>; public: boolean; why: string }
export const permissionVar = (provider: string): string => `QED_PROVIDER_PERMISSION_${provider.toUpperCase().replace(/-/g, '_')}`
export { deploymentMode }
export const boundaryContextFrom = (env: Record<string, string | undefined>): BoundaryContext => ({
  approved: new Set((env.QED_FINNHUB_DISPLAY ?? '').trim() === 'approved' ? ['finnhub'] : []),
  permission: new Set(KNOWN_PROVIDER_IDS.filter((id) => (env[permissionVar(PROVIDER_ALIASES[id] ?? id)] ?? '').trim() === 'approved')),
  ...(() => { const m = deploymentMode(env); return { public: m.public, why: m.why } })(),
})
/** The one question every fetch, store, read and show asks: may this deployment use this provider's price for this use? An id with no rights row is not allowed. */
export const providerMay = (bc: BoundaryContext, provider: string, use: PriceUse): { allowed: boolean; status: string; why: string } => {
  const id = PROVIDER_ALIASES[provider] ?? provider
  return mayUse(id, use, { approved: bc.approved.has(id), permission: bc.permission.has(id), ownerReview: !bc.public })
}
/** Fail closed: on a public installation only what is positively allowed for every use the code checks (display, storage, derived, export) passes; a string with no canonical id never does. On the owner's own local review everything does, as before. */
export const providerAllowedHere = (bc: BoundaryContext, provider: string): boolean => !bc.public || (canonicalProvider(provider) !== null && PRICE_USES.every((u) => providerMay(bc, provider, u).allowed))
/** The ids a public installation may use, QED's own synthetic included (the register's `synthetic` entries answer for every use); null on local review (no limit). */
export const allowedProviders = (bc: BoundaryContext): string[] | null => (bc.public ? KNOWN_PROVIDER_IDS.filter((id) => providerAllowedHere(bc, id)) : null)
/** The register's providers a public installation may NOT use: not fetched, shown or stored; their markets are generated. Not a deny-list for the guard (an unknown id is refused too): the list of what to generate. */
export const deniedProviders = (bc: BoundaryContext): Set<string> => new Set(!bc.public ? [] : Object.keys(PROVIDER_RIGHTS).filter((id) => !providerAllowedHere(bc, id)))

/**
 * SQL for the stored-price readers, an ALLOW-LIST: on a public installation the column must be one of the providers it may use (QED's own synthetic
 * sources named), and when none may be used the condition is never true; an id not in the register matches nothing. On the owner's own local review it
 * is always true. Read from the environment at each call, so a test can change it.
 */
export function allowedSql(column: string, env: Record<string, string | undefined> = process.env): string {
  const list = allowedProviders(boundaryContextFrom(env))
  if (list === null) return '1 = 1'
  return list.length ? `${column} IN (${list.map((d) => `'${d.replace(/'/g, "''")}'`).join(', ')})` : '1 = 0'
}

/** The line logged once at start (ids only), shown on the readiness page. */
export function deploymentSummary(env: Record<string, string | undefined> = process.env): { mode: 'local' | 'public'; why: string; allowed: string[] | 'all'; denied: string[] } {
  const bc = boundaryContextFrom(env), allowed = allowedProviders(bc)
  return { mode: bc.public ? 'public' : 'local', why: bc.why, allowed: allowed ?? 'all', denied: [...deniedProviders(bc)] }
}

/** Stored rows of providers a public installation may not use, by table and (canonical or unknown) provider id: quotes, daily_values and quote_history (v11) name their provider. */
export function deniedDataReport(db: Pick<Db, 'all'>, env: Record<string, string | undefined> = process.env): { total: number; rows: { table: string; provider: string; rows: number }[] } {
  const rows: { table: string; provider: string; rows: number }[] = []
  for (const [table, col] of [['quotes', 'provider'], ['daily_values', 'source'], ['quote_history', 'provider']] as const) {
    // a NULL (a sample made before the provider was recorded) is of unknown origin: denied, and counted
    for (const r of db.all<{ p: string | null; n: number }>(`SELECT ${col} p, COUNT(*) n FROM ${table} WHERE ${col} IS NULL OR NOT (${allowedSql(col, env)}) GROUP BY ${col}`)) rows.push({ table, provider: r.p === null ? 'unknown (no provider recorded)' : canonicalProvider(r.p) ?? `unknown "${r.p}"`, rows: r.n })
  }
  return { total: rows.reduce((t, r) => t + r.rows, 0), rows }
}
/** Whether a process exists. EPERM from kill(pid, 0) means it does (another user's, as the API and the engine may be in the image); only ESRCH says it does not. */
export function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}
/** The engine and the API processes that recorded themselves in this database and are still running (pid, which): what the purge refuses to run beside. */
export function liveHolders(db: Pick<Db, 'get'>): { who: 'api' | 'engine'; pid: number }[] {
  const out: { who: 'api' | 'engine'; pid: number }[] = []
  for (const who of ['api', 'engine'] as const) {
    const rec = db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', `deployment.${who}`)
    if (!rec) continue
    try { const o = JSON.parse(rec.value) as { pid: number }; if (Number.isInteger(o.pid) && processAlive(o.pid) && o.pid !== process.pid) out.push({ who, pid: o.pid }) } catch { /* an unreadable record holds nothing */ }
  }
  return out
}
/**
 * THE decision behind every "priced by a source this installation may not display" (fill-provenance.ts) and behind the refusal over holdings: for each (household,
 * instrument) the kinds of fill behind it. A fill is DENIED when its snapshot names a provider this installation may not use, or names none; ALLOWED when it names one it may
 * use (the generator's own `synthetic` among them). In an EXAMPLE household (users.kind 'example') a fill that names no provider is ALLOWED: the example's history is
 * QED's own, made on this installation from its own stored values (which a public start checks separately), never a purchase at a provider's price; one that names a
 * provider is judged like anyone's (deployment-example.r17-k.test.ts). Public installations only; local review: empty.
 */
export function fillKinds(db: Pick<Db, 'all'>, env: Record<string, string | undefined> = process.env, userId: string | null = null): Map<string, { user: string; instrument: string; denied: boolean; allowed: boolean }> {
  const out = new Map<string, { user: string; instrument: string; denied: boolean; allowed: boolean }>()
  const bc = boundaryContextFrom(env)
  if (!bc.public) return out
  const fills = db.all<{ user_id: string; instrument_id: string; body: string | null; example: number | null }>(`SELECT f.user_id, f.instrument_id, s.body_json body, (u.kind = 'example') example FROM pv_fills f LEFT JOIN snapshots s ON s.id = f.snapshot_id LEFT JOIN users u ON u.id = f.user_id${userId ? ' WHERE f.user_id = ?' : ''}`, ...(userId ? [userId] : []))
  for (const f of fills) {
    let p: string | null = null
    if (f.body) { try { const b = JSON.parse(f.body) as { provider?: string | null; source?: string | null }; p = b.provider ?? b.source ?? null } catch { p = null } }
    const denied = p === null ? !f.example : !providerAllowedHere(bc, p) // naming none: denied, except QED's own example history
    const k = `${f.user_id}\u0000${f.instrument_id}`
    const e = out.get(k) ?? { user: f.user_id, instrument: f.instrument_id, denied: false, allowed: false }
    if (denied) e.denied = true; else e.allowed = true
    out.set(k, e)
  }
  return out
}

/**
 * Households holding an instrument (a non-zero `pos:` balance) behind which stands a fill priced by a provider a public installation may not use, or by none recorded
 * (D-241 (a)): the same decision as fill-provenance's (`fillKinds`' classification of one fill), one function. The refusal is about what is HELD NOW (D-252): only the
 * fills behind the present holding are judged, those since the household's position in the instrument was last nil (a running quantity over the fills in time order; earlier fills are
 * closed dealings and count for nothing). Where that walk cannot be trusted, because the running quantity does not reproduce the ledger's balance, the whole history is judged.
 * A held position with no fill recorded at all is judged by its instrument's own provider (fail closed: the refusal does not depend on every path having booked a fill).
 * A holding whose every fill names an allowed provider (the generator's stand-in: a practice trade made here) is counted by nobody. `mixed` names an instrument of one household with
 * BOTH kinds of fill behind the present holding, which can only arise if a permission was recorded and later withdrawn.
 */
export function deniedHoldingsReport(db: Pick<Db, 'all'>, env: Record<string, string | undefined> = process.env): { households: number; instruments: { id: string; name: string; provider: string }[]; mixed: string[] } {
  const bc = boundaryContextFrom(env)
  if (!bc.public) return { households: 0, instruments: [], mixed: [] }
  const held = db.all<{ user_id: string; code: string; amount_text: string }>("SELECT a.user_id, a.code, b.amount_text FROM accounts a JOIN balances b ON b.account_id = a.id WHERE LOWER(a.code) LIKE LOWER('pos:%') AND b.amount_text != '0'")
  const users = new Set<string>(), found = new Map<string, { id: string; name: string; provider: string }>(), mixed = new Set<string>()
  const examples = new Set(db.all<{ id: string }>("SELECT id FROM users WHERE kind = 'example'").map((r) => r.id)) // QED's own example households (fillKinds)
  const kindOf = (body: string | null, example: boolean): 'denied' | 'allowed' => {
    let p: string | null = null
    if (body) { try { const b = JSON.parse(body) as { provider?: string | null; source?: string | null }; p = b.provider ?? b.source ?? null } catch { p = null } }
    return (p === null ? !example : !providerAllowedHere(bc, p)) ? 'denied' : 'allowed'
  }
  for (const h of held) {
    const id = h.code.slice(4)
    const inst = db.all<{ name: string; provider: string }>('SELECT name, provider FROM instruments WHERE id = ?', id)[0]
    const fills = db.all<{ side: string; qty: string; body: string | null }>('SELECT f.side, CAST(f.qty AS TEXT) qty, s.body_json body FROM pv_fills f LEFT JOIN snapshots s ON s.id = f.snapshot_id WHERE f.user_id = ? AND f.instrument_id = ? ORDER BY f.ts, f.rowid', h.user_id, id)
    let kinds: ('denied' | 'allowed')[]
    const example = examples.has(h.user_id)
    if (fills.length === 0) kinds = [example || (inst && providerAllowedHere(bc, inst.provider)) ? 'allowed' : 'denied'] // no fill recorded: the instrument's own market decides (an example's holding is QED's own)
    else {
      let running = 0n, start = 0, trusted = true
      try {
        fills.forEach((f, i) => { running += f.side === 'buy' ? BigInt(f.qty) : -BigInt(f.qty); if (running < 0n) trusted = false; if (running === 0n) start = i + 1 }) // a quantity below nil at any step is not a walk to trust
        if (running !== BigInt(h.amount_text)) trusted = false // the walk does not reproduce the ledger's balance: do not trust it
      } catch { trusted = false }
      kinds = (trusted ? fills.slice(start) : fills).map((f) => kindOf(f.body, example))
    }
    if (!kinds.includes('denied')) continue
    users.add(h.user_id); found.set(id, { id, name: inst?.name ?? id, provider: inst?.provider ?? 'unknown' })
    if (kinds.includes('allowed')) mixed.add(inst?.name ?? id)
  }
  return { households: users.size, instruments: [...found.values()], mixed: [...mixed] }
}
export const PURGE_COMMAND = 'node scripts/purge-denied-provider-data.ts'

/**
 * The engine and the API compute the mode from the same environment; each records what it computed in the database (`meta`, with its process id) and
 * refuses to start if the other process, still alive, recorded a different mode: one saying "owner's review" while the other says "public" would show
 * what the other hides. The mode, why, and the allowed and denied provider ids (ids only) are logged once.
 */
export function declareDeploymentFor(db: Pick<Db, 'get' | 'run' | 'all' | 'tx'>, who: 'api' | 'engine', moneyMode: MoneyMode, env: Record<string, string | undefined> = process.env, log: (line: string) => void = (l) => console.log(l)): ReturnType<typeof deploymentSummary> {
  // R17 (ADR-1 decision 6): the store holds its money mode for life. A fresh database takes this start's; any other mismatch refuses, before anything else is done.
  bindStoreMode(db, moneyMode)
  const sum = deploymentSummary(env)
  // A PUBLIC start is refused (and nothing is served) over (a) stored rows of a provider it may not use, and (b) any household that holds an instrument whose market it may not show:
  // no stand-in price is ever put under a holding bought at a real one (D-241). One message names both, and the ways forward.
  if (sum.mode === 'public') {
    const d = deniedDataReport(db, env), h = deniedHoldingsReport(db, env)
    if (d.total > 0 || h.households > 0) {
      const parts: string[] = []
      if (d.total > 0) parts.push(`its database holds ${d.total} stored price rows of providers it may not use: ${d.rows.map((r) => `${r.rows} in ${r.table} from ${r.provider}`).join('; ')}. List and remove them with ${PURGE_COMMAND} (it lists by default; --apply <backup manifest> removes and records an audit row)`)
      if (h.households > 0) parts.push(`${h.households} household${h.households === 1 ? '' : 's'} hold${h.households === 1 ? 's' : ''} ${h.instruments.length} instrument${h.instruments.length === 1 ? '' : 's'} whose market it may not show (${h.instruments.map((i) => `${i.name} [${i.provider}]`).join(', ')}). The purge never touches holdings, and no stand-in price is put under a holding bought at a real one.${h.mixed.length ? ` ${h.mixed.join(', ')} has fills priced by this installation's own generator as well as by a provider it may not use: this can only arise if a permission was recorded and later withdrawn, so it is refused too.` : ''} Ways forward: record the provider's permission (${[...new Set(h.instruments.map((i) => `${permissionVar(i.provider)}=approved`))].join(', ')}), after which nothing is denied; or the owner's decision, which is not built`)
      throw new Error(`Configuration: this is a public installation (${sum.why}) and ${parts.join('. Also: ')}. Nothing is served. A local review start is unchanged.`)
    }
  }
  const other = who === 'api' ? 'engine' : 'api'
  const rec = db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', `deployment.${other}`)
  if (rec) {
    try {
      const o = JSON.parse(rec.value) as { mode: string; pid: number; moneyMode?: string }
      let alive = false
      alive = processAlive(o.pid) && o.pid !== process.pid
      // R17 (ADR-1 decision 1): the money mode is declared and compared the same way; a record from a build before it ran as paper
      if (alive && modeOfRecord(o.moneyMode) !== moneyMode) throw new Error(`Configuration: the ${other} (process ${o.pid}) runs in the ${modeOfRecord(o.moneyMode)} money mode and this ${who} computes ${moneyMode} from QED_MONEY_MODE. Both must read the same QED_MONEY_MODE; refusing to start.`)
      if (alive && o.mode !== sum.mode) throw new Error(`Configuration: the ${other} (process ${o.pid}) runs as the ${o.mode} installation and this ${who} computes ${sum.mode} from its environment (${sum.why}). Both must read the same QED_PUBLIC_ORIGIN and QED_HOST; refusing to start.`)
    } catch (e) { if (e instanceof Error && e.message.startsWith('Configuration:')) throw e }
  }
  db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', `deployment.${who}`, JSON.stringify({ mode: sum.mode, moneyMode, pid: process.pid }))
  log(JSON.stringify({ deployment: sum.mode, moneyMode, who, why: sum.why, allowedProviders: sum.allowed, deniedProviders: sum.denied }))
  return sum
}

/**
 * The four-argument form the older tests call: the mode is optional here and means paper. PRODUCTION CALLERS MUST NOT USE IT: they call declareDeploymentFor, in which the
 * mode is required (a scan test fails when anything outside a test file calls this one).
 */
export const declareDeployment = (db: Pick<Db, 'get' | 'run' | 'all' | 'tx'>, who: 'api' | 'engine', env: Record<string, string | undefined> = process.env, log: (line: string) => void = (l) => console.log(l), moneyMode: MoneyMode = DEFAULT_MONEY_MODE): ReturnType<typeof deploymentSummary> => declareDeploymentFor(db, who, moneyMode, env, log)

/**
 * What is true of THIS installation's prices, built from its own configuration and sent once with the session, so no screen writes it twice: presentation mode generates every
 * price; a public installation that may not show some providers generates those markets (the rest are real); otherwise the prices are real. `words` completes "uses ... prices";
 * `at` completes "holdings at ...".
 */
/** The providers whose markets a public installation's engine generates when it may not show them (market.ts buildProviders). */
export const MARKET_PROVIDERS: readonly string[] = ['binance', 'coinbase', 'coindcx', 'amfi', 'frankfurter', 'nyfed']
export function pricesStatement(presentation: boolean, env: Record<string, string | undefined> = process.env): { kind: 'real' | 'mixed' | 'generated'; words: string; at: string } {
  if (presentation) return { kind: 'generated', words: 'prices generated on this installation (no market is used)', at: 'generated prices' }
  // decided from the MARKET providers the engine would generate for (the pollers' set, market.ts buildProviders), not from every denied id: recorded reference and research sources are not markets
  const denied = deniedProviders(boundaryContextFrom(env))
  // R17 H-PUBFIX2 (M1): a public address with no market's permission recorded shows no live price at all: say what it shows
  if (MARKET_PROVIDERS.every((id) => denied.has(id))) return { kind: 'generated', words: 'prices generated on this installation, each labelled with its source and time', at: 'generated prices' }
  if (MARKET_PROVIDERS.some((id) => denied.has(id))) return { kind: 'mixed', words: 'live market prices from the sources this address may show, and prices generated here for the rest', at: 'live prices where this address may show them, generated prices elsewhere' }
  return { kind: 'real', words: 'live market prices', at: 'live prices' }
}
