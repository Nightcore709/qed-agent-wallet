/**
 * The household's steps that scripts/design-fixture.ts and scripts/demo-seed.ts share, each taking an Actor
 * (scripts/lib/demo-kit.ts): a rupee household's paper activity, the on-chain wallet's first steps, the paper escrow's
 * states and the on-chain escrow's. Each step goes through the public API with a passkey approval over the exact terms.
 * Moved here from design-fixture.ts so a step is written once; its behaviour there is unchanged.
 */
import { DatabaseSync } from 'node:sqlite'
import { type Actor, DAY, type J, sleep } from './demo-kit.ts'

export type Tried = (name: string, fn: () => Promise<unknown>) => Promise<void>

/** Paper household: payees, a bitcoin and an index-fund purchase, the rent, bills, an earning job, instructions, goals. */
export async function paperActivity(a: Actor, tryStep: Tried, now: number): Promise<{ power: string; fibre: string; landlord: string }> {
  const { ok, byHand, instruction, payee, held, openPaperJob } = a
  let power = '', fibre = '', landlord = ''
  await tryStep('payees', async () => {
    power = await payee('City Power', 'citypower@upi', 'utility')
    fibre = await payee('Fibre Broadband', 'fibre@upi', 'utility')
    landlord = await payee('Meera Nair', 'meera.nair@upi', 'rent')
  })
  await tryStep('bought bitcoin by hand', () => byHand({ kind: 'order', instrumentId: 'coindcx:BTCINR', side: 'buy', amount: 300_000 }))
  await tryStep('bought an index fund by hand', () => byHand({ kind: 'order', instrumentId: 'amfi:120716', side: 'buy', amount: 500_000 }))
  await tryStep('paid the rent by hand', () => byHand({ kind: 'payment', purpose: 'spend', payeeId: landlord, amount: 2_500_000, memo: 'Rent for November' }))
  if (process.env.QED_FIXTURE_PAYEE_STATES === '1') await tryStep('a payment the rail leaves pending, then settles', async () => {
    const slow = await payee('Slow Test Account', 'slow@paper', 'other')
    await byHand({ kind: 'payment', purpose: 'spend', payeeId: slow, amount: 80_000, memo: 'Pending for 90 seconds' })
  })
  await tryStep('bills', async () => {
    await ok('POST', '/api/bills', { payeeId: power, amount: 245_000, dueAt: now + 26 * 3600_000, memo: 'Electricity, November' })
    await ok('POST', '/api/bills', { payeeId: fibre, amount: 99_900, dueAt: now + 2 * DAY, memo: 'Broadband, December' })
    await ok('POST', '/api/bills', { payeeId: power, amount: 612_000, dueAt: now + 5 * DAY, memo: 'Electricity arrears' })
  })
  await tryStep('earning work with a submitted milestone', async () => {
    const job = await openPaperJob({ title: 'Quarterly accounts for Lakeview Studio', client: 'Lakeview Studio', milestones: [{ title: 'Books closed for the quarter', amount: 1_800_000 }, { title: 'Filing prepared', amount: 1_200_000 }] })
    const earn = await ok('GET', '/api/earn')
    const first = (earn.jobs as J[]).find((j) => j.id === job.id)?.milestones?.[0]
    if (first) await ok('POST', `/api/earn/milestones/${String(first.id)}/submit`, { evidence: 'Trial balance and ledger export for July to September, shared with the client on 19 November.' })
  })
  // Since R12 (task comparison, gap 14) an instruction asks each time unless the owner chooses; these protective and
  // certified ones were seeded to run on their own, and say so.
  await tryStep('floor instruction', () => instruction('floor', { buffer: 0 }, { expiresAt: now + 60 * DAY, runMode: 'auto' }))
  await tryStep('bills instruction', () => instruction('bills', { payeeHandles: ['citypower@upi', 'fibre@upi'], capPerBill: 300_000, leadMinutes: 0 }, { expiresAt: now + 90 * DAY, runMode: 'notify', noticeSec: 3600, maxPerRun: 300_000, maxPerMonth: 1_000_000 }))
  // ₹200 a run (a bitcoin order needs about that: the venue's ₹100 minimum in whole steps, and its fee) every six hours
  // asks about ₹24,000 a month, inside its ₹25,000 limit. Every hour asked about ₹1,44,000, and the contradiction check
  // (rightly) held the draft. The first run is at the next whole minute.
  await tryStep('bitcoin every six hours', () => instruction('invest', { instrumentId: 'coindcx:BTCINR', amount: 20_000, schedule: { type: 'every', minutes: 360 } }, { expiresAt: now + 5 * DAY, runMode: 'auto', maxPerRun: 20_000, maxPerMonth: 2_500_000 }))
  await tryStep('index fund daily, asks first', () => instruction('invest', { instrumentId: 'amfi:120716', amount: 100_000, schedule: { type: 'daily', at: '10:30' } }, { expiresAt: now + 30 * DAY, runMode: 'approve', maxPerRun: 100_000, maxPerMonth: 3_100_000 }))
  // It protects the bitcoin bought by hand above, which the engine fills on its own tick: until then there is nothing to
  // protect, and the exit is refused. Wait (at most a minute) until the ledger holds it.
  await tryStep('protective sale', async () => {
    for (let i = 0; i < 120 && (await held('coindcx:BTCINR')) <= 0n; i++) await sleep(500)
    await instruction('exit', { instrumentId: 'coindcx:BTCINR', mode: 'trail', trailPct: 4, sellBps: 10_000 }, { expiresAt: now + 14 * DAY, runMode: 'auto' })
  })
  // Saving for goals (R12 task comparison, gap 5): one on track at QED's monthly figure, and one signed at a monthly
  // figure below what reaches it, so Save and Home show a goal that is behind with its remedies in figures.
  const isoIn = (days: number): string => new Date(now + days * DAY + 19_800_000).toISOString().slice(0, 10)
  await tryStep('a goal on track, with ₹5,000 set aside by hand', async () => {
    const id = await instruction('goal', { name: 'Holiday in Goa', target: 5_000_000, date: isoIn(127) }, {})
    await byHand({ kind: 'payment', purpose: 'goal', goalId: id, amount: 500_000 })
  })
  await tryStep('a goal behind', () => instruction('goal', { name: 'School fees', target: 12_000_000, date: isoIn(215), amount: 1_200_000 }, {}))
  return { power, fibre, landlord }
}

/** The on-chain vault: set up (a fresh passkey confirmation), accepted, then exact terms signed digest by digest. */
export async function vaultActivity(a: Actor, tryStep: Tried, origin: string): Promise<void> {
  await tryStep('vault set up and accepted', async () => {
    await a.stepUp()
    await a.ok('POST', '/api/vault/setup', { origin })
    const j = await a.act('provision')
    if (j.result?.outcome !== 'executed') throw new Error(`provision ${String(j.status)} ${String(j.error ?? '')}`)
  })
  await tryStep('vault mandate', () => a.act('mandate', { maxPerPayment: '2500', maxPerPeriod: '6000', maxTotal: '20000', validDays: 30 }))
  await tryStep('vault payment', () => a.act('pay', { payee: 'CloudCo', amount: '3' }))
  await tryStep('vault promise and money set aside', async () => { await a.act('pay', { payee: 'CloudCo', amount: '2', dueInDays: 30 }); await a.act('ring-fence', { creditor: 'CloudCo', amount: '4', dueInDays: 30 }) })
  await tryStep('vault conversion', () => a.act('convert', { amount: '10' }))
  await tryStep('vault standing policy', () => a.act('policy', { targetFree: '5' }))
}

/**
 * Earn's states on the chain between two households (the worker `asha` as provider, `rohan` as client), each milestone left
 * in a state the plain fixture never reaches: an offer that lapses, a step waiting for the owner's signature, one waiting for
 * the other side's, work in escrow waiting on the owner, and the other way round an offer the worker must fund as client.
 * Both need their wallets set up. Returns the milestone ids and when the offer lapses, and a function that asks again for the
 * waiting signatures (a request waiting for a signature lapses after ten minutes).
 */
export async function earnStatesOnChain(asha: Actor, rohan: Actor, keys: { ashaHandle: string; rohanHandle: string; slug: string }): Promise<{ ids: Record<string, string>; lapsesAt: string | null; reask: () => Promise<void> }> {
  const { slug } = keys
  const created = await asha.ok('POST', '/api/earn/chain/jobs', {
    key: `${slug}-family-fund`, title: 'Lowest-risk mix for the family fund', clientHandle: keys.rohanHandle,
    problem: { kind: 'custom', assets: [{ name: 'Index fund', volatilityBps: 1500 }, { name: 'Gold', volatilityBps: 1600 }, { name: 'Bitcoin', volatilityBps: 6000 }] },
    milestones: [
      { title: 'Certified weights', amount: 25_075, deliverWithinHours: 1, validForHours: 1 },
      { title: 'Second opinion', amount: 4_000, deliverWithinHours: 48, validForHours: 24 },
      { title: 'Rebalancing note', amount: 9_000, deliverWithinHours: 48, validForHours: 24 },
      { title: 'Quarterly check', amount: 12_000, deliverWithinHours: 72, validForHours: 24 },
    ],
  })
  const [lapsing, mine, theirs, funded] = (created.milestones as { id: string }[]).map((m) => m.id) as [string, string, string, string]
  const step = (id: string, what: string) => `/api/earn/chain/milestones/${id}/${what}`
  // the shortest offer first, so its 45 minutes start as early as they can
  await asha.signed(step(lapsing, 'quote'))
  await asha.signed(step(theirs, 'quote'))
  await asha.signed(step(funded, 'quote'))
  await rohan.ok('GET', '/api/earn/chain') // read back from the chain: the three are offered
  await rohan.stepUp()
  await rohan.signed(step(funded, 'fund'))
  await rohan.ok('GET', '/api/earn/chain')
  await rohan.ok('POST', step(theirs, 'fund'), {}) // asked for, never signed: waits for Rohan's signature
  await asha.ok('POST', step(mine, 'quote'), {}) // asked for, never signed: waits for Asha's own
  // the other way round: Rohan offers work to Asha, who funds it as the client
  const back = await rohan.ok('POST', '/api/earn/chain/jobs', { key: `${slug}-tax-lots`, title: 'Tax-lot review', clientHandle: keys.ashaHandle, problem: { kind: 'helix' }, milestones: [{ title: 'Lots matched to the statement', amount: 15_000, deliverWithinHours: 48, validForHours: 24 }] })
  await rohan.signed(step((back.milestones as { id: string }[])[0]!.id, 'quote'))
  const view = await asha.ok('GET', '/api/earn/chain')
  const lapsesAt = ((view.asProvider as J[]).flatMap((x) => x.milestones as J[]).find((m) => m.id === lapsing)?.offerValidUntil ?? null) as string | null
  const reask = async (): Promise<void> => {
    const v = await asha.ok('GET', '/api/earn/chain')
    const m2 = (v.asProvider as J[]).flatMap((x) => x.milestones as J[]).find((m) => m.id === mine)
    if (m2 && !m2.pending && (m2.actions as string[]).includes('quote')) await asha.ok('POST', step(mine, 'quote'), {})
    const r = await rohan.ok('GET', '/api/earn/chain')
    const m3 = (r.asClient as J[]).flatMap((x) => x.milestones as J[]).find((m) => m.id === theirs)
    if (m3 && !m3.pending && (m3.actions as string[]).includes('fund')) await rohan.ok('POST', step(theirs, 'fund'), {})
  }
  return { ids: { lapsing, mine, theirs, funded }, lapsesAt, reask }
}

/**
 * The paper escrow's states on jobs of the worker's own, each opened on terms read and accepted by their fingerprint: work in
 * review; the client asking for the money back; a dispute both sides have answered (the simulated mediator's move, played by the
 * worker); one settled by the mediator's split; a job with a delivery date; money a timeout left locked (a review of 5 seconds
 * whose terms keep the money locked, which only an isolated test stack allows), with a settlement one side has offered. With
 * `db` (the stack's own database, a local stack only) one job as the wallet recorded it before terms were recorded.
 */
export async function paperEscrowStates(a: Actor, now: number, opts: { clientName?: string; db?: { path: string; userId: string }; testStack: boolean }): Promise<void> {
  const client = opts.clientName ?? 'Meera Nair'
  const job = await a.openPaperJob({ title: `Website copy for ${client}`, client, reviewDays: 3, milestones: [{ title: 'Home page draft', amount: 450_000 }, { title: 'About page', amount: 250_000 }, { title: 'Product pages', amount: 900_001 }, { title: 'Final edit', amount: 300_000 }] })
  const ids = (((await a.ok('GET', '/api/earn')).jobs as J[]).find((j) => j.id === job.id)!.milestones as J[]).map((m) => String(m.id))
  const [draft, about, product, final] = ids as [string, string, string, string]
  const step = (id: string, what: string, body: J) => a.ok('POST', `/api/earn/milestones/${id}/${what}`, body)
  await step(draft, 'submit', { evidence: 'Draft shared with the client on 24 November.' })
  await step(about, 'client', { decision: 'refund' })
  for (const id of [product, final]) {
    await step(id, 'submit', { evidence: 'Pages delivered as a shared document.' })
    await step(id, 'client', { decision: 'dispute', reason: 'Two product pages still carry last year\'s prices.' })
    await step(id, 'evidence', { side: 'earner', text: 'The prices came from the sheet the client sent on 18 November.' })
  }
  await step(final, 'decide', { outcome: 'split', earnerPaise: 200_000 })
  await a.openPaperJob({ title: 'Annual report layout', client: 'Lakeview Studio', reviewDays: 7, deliverBy: new Date(now + 5 * DAY + 19_800_000).toISOString().slice(0, 10), milestones: [{ title: 'Layout and type', amount: 1_500_000 }] })
  if (opts.testStack) {
    const lockedJob = await a.openPaperJob({ title: 'Product photographs', client: 'Kavya Iyer', testSeconds: { review: 5 }, onTimeout: { review: { kind: 'locked' } }, milestones: [{ title: 'Retouched set', amount: 600_001 }] })
    const shoot = String((((await a.ok('GET', '/api/earn')).jobs as J[]).find((j) => j.id === lockedJob.id)!.milestones as J[])[0]!.id)
    await step(shoot, 'submit', { evidence: 'Forty retouched photographs, shared as a folder.' })
    await sleep(9000) // the 5-second review runs out and the engine leaves the money locked, as the terms say
    await step(shoot, 'settle', { side: 'earner', outcome: 'split', earnerPaise: 450_000 })
  }
  if (opts.db) {
    // the fixture's one direct write, into its own isolated database: a job as the wallet recorded it before terms were recorded
    const db = new DatabaseSync(opts.db.path)
    try {
      db.exec('PRAGMA busy_timeout = 5000')
      db.prepare(`INSERT INTO earn_jobs (id, user_id, title, client, state, created_at, meta_json) VALUES ('job_fixture_before_terms', ?, 'Bookkeeping for Lakeview Studio', 'Lakeview Studio', 'open', ?, '{"paperClient":true}')`).run(opts.db.userId, now - 30 * DAY)
      db.prepare(`INSERT INTO earn_milestones (id, job_id, user_id, title, amount, state, evidence_hash, updated_at) VALUES ('mil_fixture_before_terms', 'job_fixture_before_terms', ?, 'Books closed for October', 1800000, 'submitted', ?, ?)`).run(opts.db.userId, 'ab'.repeat(32), now - 20 * DAY)
    } finally { db.close() }
  }
}
