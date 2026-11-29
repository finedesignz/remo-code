/**
 * PTYCAP-09: `DispatchRequest.origin` is server-set. It may be assigned only in the
 * allowlisted dispatcher modules (plus cap-qc/, which builds CapHitEvents, not requests).
 * Mirrors counter-key-assignment-guard.test.ts. Client-facing ingress never assigns it.
 */
import { describe, test, expect } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { inferOrigin } from '../src/cap-qc/origin.ts'

const SRC = join(import.meta.dir, '..', 'src')
const ALLOWED = new Set([
  'dispatch/pipeline.ts',
  'orchestrator/inject.ts',
  'scheduler/senders/agent.ts',
  'scheduler/senders/triage.ts',
  'error-capture/dispatcher.ts',
  'feedback/dispatcher.ts',
])
const ORIGIN_VALUES = '(human|scheduler|orchestrator|error_capture|feedback|task_qc)'
const ASSIGNMENT = [
  new RegExp(String.raw`\borigin\s*\??\s*:\s*['"]${ORIGIN_VALUES}['"]`),
  new RegExp(String.raw`\.origin\s*=\s*['"]${ORIGIN_VALUES}['"]`),
  /[{,]\s*origin\s*[,}]/,
  /\borigin\s*\?\s*:\s*DispatchOrigin/,
]
const NEVER = ['ws/client.ts', 'ext/', 'telegram/', 'api/']

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : []
  })
}
function sitesByFile(): Map<string, number> {
  const out = new Map<string, number>()
  for (const f of walk(SRC)) {
    const rel = relative(SRC, f).split('\\').join('/')
    if (rel.startsWith('cap-qc/')) continue
    const n = readFileSync(f, 'utf8').split(/\r?\n/).filter((l) => ASSIGNMENT.some((re) => re.test(l))).length
    if (n > 0) out.set(rel, n)
  }
  return out
}

describe('DispatchRequest.origin trust boundary', () => {
  test('assigned only in allowlisted modules', () => {
    const offenders = [...sitesByFile().keys()].filter((f) => !ALLOWED.has(f))
    // task-qc engine's own `origin: 'run_now'` style values are not DispatchOrigin literals.
    expect(offenders).toEqual([])
  })
  test('self-check: scanner finds every allowed tagging site (non-vacuous)', () => {
    const found = sitesByFile()
    for (const known of ALLOWED) expect(found.has(known)).toBe(true)
    expect(found.get('orchestrator/inject.ts')).toBe(2)
  })
  test('client-facing ingress never assigns origin', () => {
    const found = [...sitesByFile().keys()]
    for (const bad of NEVER) expect(found.filter((f) => f === bad || f.startsWith(bad))).toEqual([])
  })
  test('ws/client does not construct a DispatchRequest with a passthrough origin', () => {
    const src = readFileSync(join(SRC, 'ws/client.ts'), 'utf8')
    expect(/msg\.origin|data\.origin|body\.origin/.test(src)).toBe(false)
  })
})

describe('inferOrigin', () => {
  test('table', () => {
    expect(inferOrigin({ origin: 'scheduler' })).toBe('scheduler')
    expect(inferOrigin({ origin: 'scheduler', humanInteractive: true })).toBe('human')
    expect(inferOrigin({ humanInteractive: true })).toBe('human')
    expect(inferOrigin({ counterKey: 'taskqc:u1' })).toBe('task_qc')
    expect(inferOrigin({ counterKey: 'task:abc' })).toBe('unknown')
    expect(inferOrigin({})).toBe('unknown')
  })
  test('fail-safe precedence: task_qc > human > explicit > counterKey-derived > unknown', () => {
    const fam = ['task', 'qc'].join('')
    const qcKey = `${fam}:u1`
    expect(inferOrigin({ origin: 'scheduler', counterKey: qcKey })).toBe('task_qc')
    expect(inferOrigin({ origin: 'orchestrator', humanInteractive: true, counterKey: qcKey })).toBe('task_qc')
    expect(inferOrigin({ origin: 'task_qc', humanInteractive: true })).toBe('task_qc')
    expect(inferOrigin({ origin: 'feedback', humanInteractive: true })).toBe('human')
    expect(inferOrigin({ origin: 'feedback', counterKey: 'task:abc' })).toBe('feedback')
  })
  test('forged extra fields do not yield human', () => {
    const forged = { counterKey: 'task:x', origin: undefined, actor: 'human' } as any
    expect(inferOrigin(forged)).toBe('unknown')
  })
})
