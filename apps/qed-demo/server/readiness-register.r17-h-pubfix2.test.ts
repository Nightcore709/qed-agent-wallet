/**
 * R17 H-PUBFIX2 (CLAIMS-H2 B1): the team's risk register (docs/shared/RISK_REGISTER.md) is a working record of the
 * workspace and the release leaves it out (tooling/scripts/release.sh). Without it, a person's /readiness is identical, the
 * operator's view says plainly that the register is kept in the workspace and still holds (never ready), nothing else reads
 * the register, and the published tree's image, deployment watch list and CI do not name it.
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { personReadiness, readiness } from './readiness.ts'

const APP = join(import.meta.dirname, '..')
const ROOT = join(APP, '..', '..')
interface View { ready: boolean; verdict: string; because: string; blockers: { kind: string; id: string; title: string; detail: string; severity: string }[]; risks: unknown; plain: { reasons: string[] } }

describe('the release leaves the team\'s risk register in the workspace (R17 H-PUBFIX2, B1)', () => {
  it('a person\'s /readiness is identical without the register', () => {
    const without = personReadiness(readiness({ risks: null }))
    const withIt = personReadiness(readiness())
    expect(without).toEqual(withIt)
    expect(without.ready).toBe(false)
  })

  it('the operator\'s view says plainly that the register is kept in the workspace, and still holds: never ready, one more blocker in its place', () => {
    const v = readiness({ risks: null }) as unknown as View
    expect(v.ready).toBe(false)
    expect(v.verdict).toBe('Not ready for real money')
    expect(v.risks).toBeNull()
    expect(v.because).toMatch(/the risk register is kept in the team's workspace, not in this build/)
    expect(v.because).not.toMatch(/\b0 open critical or high risks\b/)
    expect(v.blockers.filter((b) => b.kind === 'standing').map((b) => b.id)).toEqual(['test-build', 'no-independent-review'])
    expect(v.blockers.find((b) => b.id === 'risk-register-in-workspace')).toMatchObject({ kind: 'risk', severity: 'Critical' })
    expect(v.plain.reasons.join(' ')).toMatch(/risk register is kept in the team's workspace/)
    // with the register, its own risks stand instead and the workspace line is absent
    if (existsSync(join(ROOT, 'docs', 'shared', 'RISK_REGISTER.md'))) {
      const w = readiness() as unknown as View
      expect(w.blockers.find((b) => b.id === 'risk-register-in-workspace')).toBeUndefined()
      expect(w.because).not.toMatch(/kept in the team's workspace/)
    }
  })

  it('nothing but the operator\'s readiness view reads the register: no preflight, mode change or route can be opened by its absence', () => {
    const readers: string[] = []
    const walk = (d: string): void => {
      for (const f of readdirSync(d)) {
        if (f === 'node_modules' || f === 'dist' || f === 'out' || f === 'cache' || f.startsWith('.')) continue
        const p = join(d, f)
        if (statSync(p).isDirectory()) walk(p)
        else if (/\.(ts|tsx|js|mjs)$/.test(f) && !/\.test\.tsx?$/.test(f) && readFileSync(p, 'utf8').includes('RISK_REGISTER')) readers.push(p.slice(APP.length + 1))
      }
    }
    for (const d of ['server', 'src', 'scripts', 'chain']) walk(join(APP, d))
    expect(readers).toEqual(['server/readiness.ts'])
  })

  it('the image, the deployment\'s watch list, the build context and CI do not need the register', () => {
    expect(readFileSync(join(APP, 'Dockerfile'), 'utf8')).not.toContain('RISK_REGISTER')
    expect(JSON.stringify(JSON.parse(readFileSync(join(APP, 'railway.json'), 'utf8')))).not.toContain('RISK_REGISTER')
    for (const f of ['.dockerignore', '.github/workflows/qed-demo.yml']) if (existsSync(join(ROOT, f))) expect(readFileSync(join(ROOT, f), 'utf8'), f).not.toContain('RISK_REGISTER')
  })
})
