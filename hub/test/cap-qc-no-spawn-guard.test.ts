/**
 * PTYCAP-09 AR-1 structural proof: the cap-hit QC path can never spawn, inject, or raise a cap.
 * Source-scan guard (non-vacuous: asserts the expected file list). Mutate-and-fail check below.
 */
import { describe, test, expect } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(import.meta.dir, '..', 'src')
const CAP = join(SRC, 'cap-qc')
const EXPECTED = ['attribute.ts', 'budget.ts', 'dal.ts', 'emit.ts', 'escalate.ts', 'flags.ts', 'handle.ts', 'origin.ts', 'run.ts', 'types.ts']
const FORBIDDEN = [
  'launchSessionForUser', 'injectOrchestratorPrompt', 'enqueueQcRun', 'senders/agent', 'senders/supervisor',
  'task-macros', 'orchestrator/inject', 'reserveInject(', 'counterKey:', 'raise_cap', 'set_env',
]

const read = (p: string) => readFileSync(p, 'utf8')
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/.*$/gm, '$1')

export function scanForbidden(files: Record<string, string>): string[] {
  const hits: string[] = []
  for (const [name, src] of Object.entries(files)) {
    const code = stripComments(src)
    for (const f of FORBIDDEN) if (code.includes(f)) hits.push(`${name}: ${f}`)
    // dispatch/pipeline may be imported for types only
    for (const m of code.matchAll(/^\s*import\s+(?!type\b)[^;\n]*from\s+['"][^'"]*dispatch\/pipeline[^'"]*['"]/gm)) hits.push(`${name}: value import ${m[0].trim()}`)
  }
  return hits
}

function loadCap(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const f of readdirSync(CAP).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts'))) out[f] = read(join(CAP, f))
  return out
}

describe('cap-qc no-spawn guard (AR-1)', () => {
  const files = loadCap()

  test('non-vacuous: expected file list exists and is non-empty', () => {
    expect(Object.keys(files).sort()).toEqual([...EXPECTED].sort())
    for (const [n, s] of Object.entries(files)) expect(s.trim().length, n).toBeGreaterThan(0)
  })

  test('no spawn / inject / cap-raise / value-import of dispatch pipeline', () => {
    expect(scanForbidden(files)).toEqual([])
  })

  test('mutate-and-fail: guard goes red when a forbidden token is injected', () => {
    const mutated = { ...files, 'run.ts': files['run.ts'] + '\nlaunchSessionForUser()\n' }
    expect(scanForbidden(mutated)).toContain('run.ts: launchSessionForUser')
    const mutated2 = { ...files, 'emit.ts': "import { dispatch } from '../dispatch/pipeline.ts'\n" + files['emit.ts'] }
    expect(scanForbidden(mutated2).some((h) => h.includes('value import'))).toBe(true)
  })

  test('runTaskQcPass is referenced only in run.ts', () => {
    const users = Object.entries(files).filter(([, s]) => stripComments(s).includes('runTaskQcPass')).map(([n]) => n)
    expect(users).toEqual(['run.ts'])
    expect(files['run.ts']).toContain('.runTaskQcPass')
  })

  test('handle.ts claims (claimQcRun) before invoking the runner (runCapQc)', () => {
    const code = stripComments(files['handle.ts'])
    const claimAt = code.indexOf('deps.claimQcRun ??')
    const runAt = code.indexOf('deps.runCapQc ??')
    expect(claimAt).toBeGreaterThan(-1)
    expect(runAt).toBeGreaterThan(-1)
    expect(claimAt).toBeLessThan(runAt)
  })

  test('handleCapHit first statement is the origin === task_qc branch', () => {
    const code = stripComments(files['handle.ts'])
    const start = code.indexOf('export async function handleCapHit')
    const body = code.slice(code.indexOf('{', code.indexOf('): Promise<void>', start)) + 1)
    const compact = body.replace(/\s+/g, '')
    expect(compact.startsWith("if(event.origin==='task_qc'){awaitescalate(event,'qc_origin');return}")).toBe(true)
  })

  test('pipeline.ts references cap-qc only via static flags import and dynamic emit import', () => {
    const code = stripComments(read(join(SRC, 'dispatch', 'pipeline.ts')))
    const refs = [...code.matchAll(/cap-qc\/[A-Za-z-]+\.ts/g)].map((m) => m[0])
    expect(refs.length).toBeGreaterThan(0)
    expect([...new Set(refs)].sort()).toEqual(['cap-qc/emit.ts', 'cap-qc/flags.ts'])
    expect(code).toMatch(/import\s*\{\s*isCapQcEnabled\s*\}\s*from\s*'\.\.\/cap-qc\/flags\.ts'/)
    expect(code).toMatch(/import\(\s*'\.\.\/cap-qc\/emit\.ts'\s*\)/)
  })

  test('gates.ts and task-qc sender contain no cap-qc', () => {
    expect(read(join(SRC, 'dispatch', 'gates.ts'))).not.toContain('cap-qc')
    expect(read(join(SRC, 'scheduler', 'senders', 'task-qc.ts'))).not.toContain('cap-qc')
  })
})
