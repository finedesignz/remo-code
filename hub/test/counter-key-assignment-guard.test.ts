/**
 * PTYCAP-04-03: `counterKey` is a server-set budget identity. It may only be ASSIGNED
 * (object property, shorthand property, or member assignment) in the allowlisted modules;
 * a new construction site (e.g. one spreading a request body into a DispatchRequest) fails
 * CI until reviewed. Mirrors human-interactive-flag-guard.test.ts. The counter gate also
 * blocks lifetime_counter_key_missing at runtime when a key is absent (belt and braces).
 */
import { describe, test, expect } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const SRC = join(import.meta.dir, '..', 'src')
const ALLOWED = new Set([
  'dispatch/pipeline.ts', //            the type declaration + release args
  'dispatch/automation-controls.ts', // the reservation / ledger arguments
  'api/automation.ts', //               reset route: passes a key the caller already owns ledger rows for (04-05); never a DispatchRequest
  'dispatch/pty-preflight.ts', //       the PTY door (plan 04-05)
  'orchestrator/inject.ts', //          orchestrator task key
  'scheduler/senders/agent.ts', //      task:<scheduled_tasks.id>
  'scheduler/senders/triage.ts', //     triage:<userId>:<application_uuid>
  'api/sessions.ts', //                 POST /heal reserves heal:<userId>:<repo> (04-07, panel F-2); server-set from the validated repo, never a DispatchRequest
  'scheduler/senders/task-qc.ts', //    taskqc:<userId> (08-07, D-22); server-set from the run's user id, never a DispatchRequest
  'heal/route.ts', //                   the heal seam assigns the lifetime key from the shared buildHealKey (07-05, AM-F4-3)
  'corch/dispatcher.ts', //             CORCH-01: buildCorchRequest assigns the key from buildCorchKey (LD-4)
])

// property (`counterKey: x`, `counterKey?: x`), shorthand (`{ counterKey }`), member (`.counterKey = x`)
const ASSIGNMENT = [/\bcounterKey\s*\??\s*:/, /\.counterKey\s*=[^=]/, /[{,]\s*counterKey\s*[,}]/]

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : []
  })
}

function sitesByFile(): Map<string, number> {
  const out = new Map<string, number>()
  for (const f of walk(SRC)) {
    const lines = readFileSync(f, 'utf8').split(/\r?\n/)
    const n = lines.filter((l) => ASSIGNMENT.some((re) => re.test(l))).length
    if (n > 0) out.set(relative(SRC, f).split('\\').join('/'), n)
  }
  return out
}

describe('counterKey assignment trust boundary', () => {
  test('counterKey is assigned only in allowlisted hub/src modules', () => {
    const offenders = [...sitesByFile().keys()].filter((f) => !ALLOWED.has(f))
    expect(offenders).toEqual([])
  })

  test('self-check: the scanner finds the known sites (inject, agent, triage) so a broken scanner fails', () => {
    const found = sitesByFile()
    for (const known of ['orchestrator/inject.ts', 'scheduler/senders/agent.ts', 'scheduler/senders/triage.ts']) {
      expect(found.has(known)).toBe(true)
    }
    expect(found.size).toBeGreaterThanOrEqual(3)
  })

  test('agent and triage derive the key from server-side data only (task row / webhook payload uuid)', () => {
    const agent = readFileSync(join(SRC, 'scheduler/senders/agent.ts'), 'utf8')
    const triage = readFileSync(join(SRC, 'scheduler/senders/triage.ts'), 'utf8')
    expect(agent).toContain('counterKey: `task:${task.id}`')
    expect(triage).toContain('counterKey: `triage:${ctx.userId}:${payload.application_uuid}`')
  })
})

describe('taskqc: counter key family (PTYCAP-08-07, D-22)', () => {
  const textOf = (rel: string) => readFileSync(join(SRC, rel), 'utf8')
  // files that spell a `taskqc:` string: the ledger key producer, plus the per-user advisory-lock NAME
  // in run-claim.ts and load.ts (a lock identity hashed by pg_advisory_xact_lock, never a ledger
  // counter key). Any other file fails.
  const KEY_FAMILY_FILES = new Set(['scheduler/senders/task-qc.ts', 'task-qc/run-claim.ts', 'task-qc/load.ts'])

  test('only the QC sender and the two advisory-lock names spell a taskqc: string', () => {
    const hits = walk(SRC)
      .map((f) => relative(SRC, f).split('\\').join('/'))
      .filter((rel) => /['"`]taskqc:/.test(textOf(rel)))
    expect(hits.filter((h) => !KEY_FAMILY_FILES.has(h))).toEqual([])
    expect(hits.sort()).toEqual([...KEY_FAMILY_FILES].sort()) // self-check: both are found
  })

  test('the sender derives the key from the run user id only, and the lock-name files never mention a counterKey', () => {
    expect(textOf('scheduler/senders/task-qc.ts')).toContain('const counterKey = `taskqc:${ctx.userId}`')
    for (const rel of ['task-qc/run-claim.ts', 'task-qc/load.ts']) expect(/counterKey/.test(textOf(rel))).toBe(false)
  })
})

describe('PTYCAP-07-10 (AM-F4-3): the heal lifetime key', () => {
  test('self-check: the scanner finds the heal seam site', () => {
    expect(sitesByFile().has('heal/route.ts')).toBe(true)
  })

  test('within hub/src/heal only route.ts assigns the key', () => {
    const healFiles = [...sitesByFile().keys()].filter((f) => f.startsWith('heal/'))
    expect(healFiles).toEqual(['heal/route.ts'])
  })

  test('every heal assignment takes its value from the shared builder (or the request already carrying it)', () => {
    const lines = readFileSync(join(SRC, 'heal/route.ts'), 'utf8')
      .split(/\r?\n/)
      .filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*'))
      .filter((l) => ASSIGNMENT.some((re) => re.test(l)))
    expect(lines.length).toBeGreaterThanOrEqual(2)
    for (const l of lines) expect([l.trim(), /buildHealKey\(|req\.counterKey/.test(l)]).toEqual([l.trim(), true])
    expect(readFileSync(join(SRC, 'heal/counter-key.ts'), 'utf8')).toContain('export function buildHealKey')
  })
})

describe('CORCH-01 (LD-4): the corch lifetime key', () => {
  test('self-check: the scanner finds the corch dispatcher site', () => {
    expect(sitesByFile().has('corch/dispatcher.ts')).toBe(true)
  })

  test('within hub/src/corch only dispatcher.ts assigns the key', () => {
    const corchFiles = [...sitesByFile().keys()].filter((f) => f.startsWith('corch/'))
    expect(corchFiles).toEqual(['corch/dispatcher.ts'])
  })

  test('every corch assignment takes its value from buildCorchKey, which is defined only in corch/keys.ts', () => {
    const lines = readFileSync(join(SRC, 'corch/dispatcher.ts'), 'utf8')
      .split(/\r?\n/)
      .filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*'))
      .filter((l) => ASSIGNMENT.some((re) => re.test(l)))
    expect(lines.length).toBeGreaterThanOrEqual(1)
    for (const l of lines) expect([l.trim(), /buildCorchKey\(/.test(l)]).toEqual([l.trim(), true])
    expect(readFileSync(join(SRC, 'corch/keys.ts'), 'utf8')).toContain('export function buildCorchKey')
    const definers = walk(SRC).filter((f) => /function\s+buildCorchKey\b/.test(readFileSync(f, 'utf8')))
    expect(definers.map((f) => relative(SRC, f).split('\\').join('/'))).toEqual(['corch/keys.ts'])
  })
})
