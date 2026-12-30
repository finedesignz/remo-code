/**
 * PTYCAP-04-07 (D-09d): enumerating pin over every launchSessionForUser caller.
 *
 * launchSessionForUser is shared by MACHINE callers (orchestrator autospawn, scheduler agent
 * lazy launch, ext ask / work ensureOnline, ext launch) and HUMAN callers (Telegram /doctor and
 * /commands, the web launch route). Machine callers must pass `machine: true` so the kill switch refuses them
 * during a halt; human callers must never mention it (they must not be blocked by
 * automation controls). Default deny: a call site in any other file fails until classified.
 */
import { describe, test, expect } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const SRC = join(import.meta.dir, '..', 'src')

const MACHINE = new Set([
  // orchestrator/inject.ts no longer calls the primitive: BSA autospawn launches through the
  // shared adapter below (PTYCAP-07-04), which is the machine call site for it and for heal.
  'dispatch/governed-launch.ts', //    PTYCAP-07 shared governed autospawn adapter
  'scheduler/senders/agent.ts', //     maybeLaunchOfflineSession
  'ask/dispatch.ts', //                ensureOnline closure
  'work/dispatch.ts', //               ensureOnline closure
  'api/ext.ts', //                     POST /api/ext/sessions/:id/launch (scope ext:launch)
])
const HUMAN = new Set([
  'telegram/doctor.ts', //             /doctor autoheal relaunch
  'telegram/commands.ts', //           Telegram command relaunch (launchImpl)
  'api/sessions.ts', //                POST /api/sessions/:id/launch for an additional session (cookie auth)
])

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : []
  })
}

function codeLines(file: string): string[] {
  return readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter((l) => {
      const t = l.trim()
      return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*'))
    })
}

interface Site { file: string; line: string }

function sites(): Site[] {
  const out: Site[] = []
  for (const f of walk(SRC)) {
    const rel = relative(SRC, f).split('\\').join('/')
    for (const line of codeLines(f)) {
      if (/function\s+launchSessionForUser\b/.test(line)) continue // the definition
      if (/launchSessionForUser\s*\(/.test(line) || /\?\?\s*launchSessionForUser\b/.test(line)) {
        out.push({ file: rel, line })
      }
    }
  }
  return out
}

describe('launchSessionForUser caller classification', () => {
  const all = sites()

  test('self-check: the scanner finds all eight known call sites', () => {
    expect(all.length).toBeGreaterThanOrEqual(8)
    const files = new Set(all.map((s) => s.file))
    for (const f of [...MACHINE, ...HUMAN]) expect(files.has(f)).toBe(true)
  })

  test('default deny: every call site is classified machine or human', () => {
    const unclassified = all.filter((s) => !MACHINE.has(s.file) && !HUMAN.has(s.file)).map((s) => s.file)
    expect(unclassified).toEqual([])
  })

  test('MACHINE callers pass machine: true on the call', () => {
    const bad = all.filter((s) => MACHINE.has(s.file) && !/machine:\s*true/.test(s.line)).map((s) => s.file)
    expect(bad).toEqual([])
  })

  test('the governed-launch adapter passes the machine option to the launch call (PTYCAP-07-04)', () => {
    const src = readFileSync(join(SRC, 'dispatch/governed-launch.ts'), 'utf8')
    expect(/launchSessionForUser\(\{[^}]*machine:\s*true/.test(src)).toBe(true)
  })

  test('HUMAN callers never pass the machine option', () => {
    for (const f of HUMAN) {
      const src = readFileSync(join(SRC, f), 'utf8')
      expect(/machine\s*:\s*true/.test(src)).toBe(false)
    }
  })
})

describe('PTYCAP-07-10: heal reaches launch only through the governed adapter', () => {
  const healFiles = () => walk(join(SRC, 'heal')).map((f) => relative(SRC, f).split('\\').join('/'))

  test('self-check: the heal tree is found', () => {
    expect(healFiles().length).toBeGreaterThanOrEqual(10)
  })

  test('hub/src/heal contains no launchSessionForUser call', () => {
    const callers = healFiles().filter((f) => codeLines(join(SRC, f)).some((l) => /\blaunchSessionForUser\s*\(/.test(l)))
    expect(callers).toEqual([])
  })

  test('route.ts imports and calls governedLaunch', () => {
    const src = codeLines(join(SRC, 'heal/route.ts')).join('\n')
    expect(src).toMatch(/import \{ governedLaunch \} from '\.\.\/dispatch\/governed-launch\.ts'/)
    expect(src).toMatch(/\bgovernedLaunch\(/)
  })

  test('governed-launch.ts is classified MACHINE and is a scanned call site', () => {
    expect(MACHINE.has('dispatch/governed-launch.ts')).toBe(true)
    expect(sites().some((s) => s.file === 'dispatch/governed-launch.ts')).toBe(true)
  })
})

describe('CORCH-01: corch reaches launch only through the governed adapter', () => {
  const corchFiles = () => walk(join(SRC, 'corch')).map((f) => relative(SRC, f).split('\\').join('/'))

  test('self-check: the corch tree is found', () => {
    expect(corchFiles().length).toBeGreaterThanOrEqual(8)
  })

  test('no file under hub/src/corch contains the launchSessionForUser token', () => {
    const hits = corchFiles().filter((f) => readFileSync(join(SRC, f), 'utf8').includes('launchSessionForUser'))
    expect(hits).toEqual([])
  })

  test('dispatcher.ts imports and calls governedLaunch', () => {
    const src = codeLines(join(SRC, 'corch/dispatcher.ts')).join('\n')
    expect(src).toMatch(/import \{ governedLaunch \} from '\.\.\/dispatch\/governed-launch\.ts'/)
    expect(src).toMatch(/\bgovernedLaunch\(/)
  })
})
