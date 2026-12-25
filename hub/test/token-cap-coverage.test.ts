/**
 * Cap coverage guard (fix/stop-the-bleed, CONCERNS item 4).
 *
 * THE SAFETY RED LINE: the product's core promise is a hard ceiling on spend.
 * On a flat-rate Max subscription the DOLLAR cap is theatre — the ceiling that
 * actually bounds a runaway loop is the daily TOKEN cap. Before this fix
 * `dailyTokenCapGate` rode ONLY the orchestrator inject path: the scheduler,
 * triage, error-capture, feedback, revanote and telegram dispatchers could each
 * spend unbounded tokens with nothing but the meaningless dollar cap in front of
 * them.
 *
 * This test enumerates EVERY dispatch entry point (every `gates: [...]` list in
 * hub/src) and fails if any of them omits `dailyTokenCapGate` or
 * `dailyCostCapGate`. A new dispatcher that forgets the cap fails CI here.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-at-least-32-chars-long-aaaaaaaa'

import { describe, test, expect } from 'bun:test'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'

const SRC = join(import.meta.dir, '..', 'src')

function walk(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...walk(p))
    else if (p.endsWith('.ts')) out.push(p)
  }
  return out
}

/**
 * Every `gates: [ ... ]` literal in hub/src, with its file.
 *
 * Bracket-BALANCED scan, not `[^\]]*`. A naive regex terminates at the first `]`,
 * so a gate list containing a nested bracket (a gate factory taking an array arg, a
 * multi-line list with an inline array) would be truncated or skipped — and a
 * dispatcher could then omit `dailyTokenCapGate` without ever failing CI. A guard
 * with a hole in it is not a guard. Anything this scanner CANNOT parse is reported
 * as `unparsed` and HARD-FAILS the test; it is never silently ignored.
 */
function gateLists(): { lists: Array<{ file: string; list: string }>; unparsed: string[] } {
  const lists: Array<{ file: string; list: string }> = []
  const unparsed: string[] = []
  for (const file of walk(SRC)) {
    const src = readFileSync(file, 'utf-8')
    const rel = file.slice(SRC.length + 1).replace(/\\/g, '/')
    for (const m of src.matchAll(/gates:\s*\[/g)) {
      const open = m.index! + m[0].length - 1 // index of the '['
      let depth = 0
      let end = -1
      for (let i = open; i < src.length; i++) {
        const ch = src[i]
        if (ch === '[' || ch === '(' || ch === '{') depth++
        else if (ch === ']' || ch === ')' || ch === '}') {
          depth--
          if (depth === 0) { end = i; break }
        }
      }
      if (end === -1) {
        unparsed.push(`${rel}: unbalanced gates: [ at offset ${open}`)
        continue
      }
      lists.push({ file: rel, list: src.slice(open + 1, end) })
    }
  }
  return { lists, unparsed }
}

describe('daily TOKEN cap covers every dispatch entry point', () => {
  test('every gates: [ ... ] occurrence is PARSEABLE (an unparsed list must fail CI, never pass silently)', () => {
    expect(gateLists().unparsed).toEqual([])
  })

  test('at least the known dispatchers are present (the scan actually found them)', () => {
    const files = new Set(gateLists().lists.map((g) => g.file))
    for (const expected of [
      'orchestrator/inject.ts',
      'scheduler/senders/agent.ts',
      'scheduler/senders/triage.ts',
      'error-capture/dispatcher.ts',
      'feedback/dispatcher.ts',
      'revanote/dispatcher.ts',
      'telegram/dispatch.ts',
      // PTYCAP Phase 2 (SC-2): the PTY pre-flight gate chain (SC-1's exact
      // [thresholdGate, dailyTokenCapGate, dailyCostCapGate, sessionInjectRateGate]
      // order) lives here — see hub/src/dispatch/pty-preflight.ts.
      'dispatch/pty-preflight.ts',
      // PTYCAP Phase 7 (SC3): the single self-heal seam's pipeline builder.
      'heal/route.ts',
      // CORCH-01: the central orchestrator's pipeline builder.
      'corch/dispatcher.ts',
    ]) {
      expect(files.has(expected)).toBe(true)
    }
  })

  test('EVERY gates[] list carries dailyTokenCapGate AND dailyCostCapGate', () => {
    const offenders = gateLists().lists
      .filter((g) => !g.list.includes('dailyTokenCapGate') || !g.list.includes('dailyCostCapGate'))
      .map((g) => `${g.file}: gates: [${g.list.trim()}]`)
    expect(offenders).toEqual([])
  })

  // PTYCAP-05 (D-15): adding the proof gates must never displace the spend caps.
  test('PTYCAP-05: both orchestrator/inject.ts lists still carry the token cap alongside the proof gates', () => {
    const inject = gateLists().lists.filter((g) => g.file === 'orchestrator/inject.ts')
    // non-vacuous self-check: the scanner must find BOTH orchestrator lists
    expect(inject).toHaveLength(2)
    for (const g of inject) {
      expect(g.list.includes('dailyTokenCapGate')).toBe(true)
      expect(g.list.includes('proofBudgetGate')).toBe(true)
      expect(g.list.includes('proofProtectionGate')).toBe(true)
    }
  })
})

describe('PTYCAP-07-10 (SC3, SH-06): the heal gate list is discovered and ordered', () => {
  const heal = () => gateLists().lists.filter((g) => g.file.startsWith('heal/'))

  test('heal/route.ts holds the ONLY gate list under hub/src/heal', () => {
    expect(heal().map((g) => g.file)).toEqual(['heal/route.ts'])
  })

  test('the heal gate list holds the locked D-07 gates plus the PTY denial and the shared-tree refusal, in order', () => {
    const order = [
      'automationKillSwitchGate',
      'sharedTreeGate',
      'thresholdGate',
      'dailyCostCapGate',
      'dailyTokenCapGate',
      'governedAutomationPtyGate',
      'sessionInjectRateGate',
      'automationLifetimeCounterGate',
    ]
    const list = heal()[0]!.list
    const idx = order.map((g) => list.indexOf(g))
    for (const [i, g] of order.entries()) expect([g, idx[i]! > -1]).toEqual([g, true])
    expect(idx).toEqual([...idx].sort((a, b) => a - b))
    expect((list.match(/Gate\b/g) ?? []).length).toBe(8) // no ninth gate, no duplicate
  })
})

describe('CORCH-01 (CORCH-R1.9): the corch gate list is discovered and ordered', () => {
  const corch = () => gateLists().lists.filter((g) => g.file.startsWith('corch/'))

  test('corch/dispatcher.ts holds the ONLY gate list under hub/src/corch', () => {
    expect(corch().map((g) => g.file)).toEqual(['corch/dispatcher.ts'])
  })

  test('the corch gate list holds the locked 9 gates, in order', () => {
    const order = [
      'automationKillSwitchGate',
      'sharedTreeGate',
      'dailyCostCapGate',
      'dailyTokenCapGate',
      'corchProjectBudgetGate',
      'corchConcurrencyGate',
      'corchQuotaGate',
      'sessionInjectRateGate',
      'automationLifetimeCounterGate',
    ]
    const list = corch()[0]!.list
    const idx = order.map((g) => list.indexOf(g))
    for (const [i, g] of order.entries()) expect([g, idx[i]! > -1]).toEqual([g, true])
    expect(idx).toEqual([...idx].sort((a, b) => a - b))
    expect((list.match(/Gate\b/g) ?? []).length).toBe(9) // no tenth gate, no duplicate
    expect(list.includes('thresholdGate')).toBe(false) // A6: CORCH does not use thresholdGate
  })
})
