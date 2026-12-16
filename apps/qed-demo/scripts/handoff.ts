/**
 * ADR-6 decision 5 (A2): the operator's two commands for the key-encryption key's hand-off.
 *
 *   On the host:              node scripts/handoff.ts public [--out <file>]
 *                             the installation's id, its receiving key's name and public half (made at the first start;
 *                             made here if missing), as JSON: public, nothing secret in it. Compare the name (rk_...) on
 *                             a second route where there is one.
 *   On the owner's computer:  node scripts/handoff.ts seal --to <public.json> --kek-file <the key record's file>
 *                             the record sealed to that receiving key for that installation: one line (qedho1:...), the
 *                             value of QED_KEK_HANDOFF. The record itself is never printed, and is never typed into a
 *                             session: only the sealed line travels.
 *
 * Both start with the post-quantum self-test. Exit codes: 0 done; 1 refused (the message says why); 2 usage.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { loadConfig } from '../server/core.ts'
import { ensureReceivingKey, forbiddenFor, handoffDir, publicHandOff, sealKekForHandOff, type PublicHandOff } from '../server/handoff.ts'
import { pqSelfTest, selfTestRefusal } from '../server/pq-selftest.ts'
import { makeInstallation, signingDir } from '../server/signing-keys.ts'

const APP = join(import.meta.dirname, '..')
const { positionals, values: v } = parseArgs({ allowPositionals: true, options: { to: { type: 'string' }, 'kek-file': { type: 'string' }, out: { type: 'string' } } })
const cmd = positionals[0]
const usage = (why: string): never => { console.error(`handoff: ${why}\nusage: handoff.ts public [--out <file>] | seal --to <public.json> --kek-file <file>`); process.exit(2) }
{ const r = selfTestRefusal(pqSelfTest(), `handoff ${cmd ?? ''}`); if (r) { console.error(r); process.exit(1) } }
try {
  if (cmd === 'public') {
    const cfg = loadConfig(process.env)
    const inst = makeInstallation(signingDir(process.env), cfg.moneyMode)
    const { key } = ensureReceivingKey(handoffDir(process.env), forbiddenFor(process.env, APP))
    const text = `${JSON.stringify(publicHandOff(key, inst.id))}\n`
    if (v.out) { writeFileSync(v.out, text); console.log(`The public half of receiving key ${key.id} for installation ${inst.id} is in ${v.out}.`) } else process.stdout.write(text)
  } else if (cmd === 'seal') {
    if (!v.to || !v['kek-file']) usage('seal needs --to <public.json> and --kek-file <file>')
    const to = JSON.parse(readFileSync(v.to!, 'utf8')) as PublicHandOff
    console.log(sealKekForHandOff(readFileSync(v['kek-file']!, 'utf8'), to))
    console.error(`Sealed to receiving key ${to.receivingKey} of installation ${to.installation}. Set it as QED_KEK_HANDOFF on that host only; QED_KEK must not be set there.`)
  } else usage(cmd ? `unknown command "${cmd}"` : 'no command')
} catch (e) { console.error(`handoff: ${e instanceof Error ? e.message : String(e)}`); process.exit(1) }
