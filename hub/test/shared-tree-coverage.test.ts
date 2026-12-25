/**
 * MSESS-08 (RISK-03): automation never reaches a session that shares its working tree.
 * Default deny: every `gates: [...]` list in hub/src carries sharedTreeGate unless it
 * is a human surface, and the two machine starts that no gate list precedes check too.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-at-least-32-chars-long-aaaaaaaa'

import { describe, test, expect } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(import.meta.dir, '..', 'src')
const HUMAN = ['telegram/dispatch.ts', 'cloud/send.ts']

const files = (readdirSync(SRC, { recursive: true }) as string[])
  .map((f) => f.replace(/\\/g, '/'))
  .filter((f) => f.endsWith('.ts'))
const code = (f: string) => readFileSync(join(SRC, f), 'utf-8')
/** Only ever applied to one gate list: file-wide, a glob inside a string would read as a comment. */
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '')

function gateLists(): { file: string; list: string }[] {
  const out: { file: string; list: string }[] = []
  for (const file of files) {
    const src = code(file)
    for (const m of src.matchAll(/\bgates:\s*\[(?!\])/g)) {
      let depth = 0
      let i = m.index! + m[0].length - 1
      const start = i
      do {
        if (src[i] === '[') depth++
        else if (src[i] === ']') depth--
        i++
      } while (depth > 0 && i < src.length)
      expect(depth, `unparsed gate list in ${file}`).toBe(0)
      out.push({ file, list: stripComments(src.slice(start, i)) })
    }
  }
  return out
}

describe('shared-tree gate coverage', () => {
  test('every gate list except the human ones carries sharedTreeGate', () => {
    const lists = gateLists()
    expect(lists.length).toBeGreaterThanOrEqual(15)
    expect(lists.filter((l) => !HUMAN.includes(l.file) && !/\bsharedTreeGate\b/.test(l.list)).map((l) => l.file)).toEqual([])
    for (const file of HUMAN) {
      const own = lists.filter((l) => l.file === file)
      expect(own.length).toBeGreaterThan(0)
      expect(own.some((l) => l.list.includes('sharedTreeGate'))).toBe(false)
    }
  })

  test('a human turn in the terminal is not refused; an automated one is', async () => {
    const { PTY_HUMAN_TURN_GATES, PTY_AUTOMATION_TURN_GATES } = await import('../src/dispatch/pty-preflight.ts')
    const { sharedTreeGate } = await import('../src/sessions/shared-tree.ts')
    expect(PTY_AUTOMATION_TURN_GATES).toContain(sharedTreeGate)
    expect(PTY_HUMAN_TURN_GATES).not.toContain(sharedTreeGate)
  })

  test('machine launches check the picked host before they reserve a slot', () => {
    const launch = code('telegram/launch.ts')
    const at = launch.search(/if \(args\.machine\) \{\s*const tree = await checkSessionTree\(/)
    expect(at).toBeGreaterThan(launch.indexOf(': await pickSupervisorForSession('))
    expect(launch).toContain('checkSessionTree(args.userId, session.id, pick.ok ? pick.hostname : undefined)')
    expect(at).toBeLessThan(launch.indexOf('await reserveSessionSlot('))
    const heal = code('api/sessions.ts')
    const healAt = heal.indexOf('await checkDirectoryTree(')
    expect(healAt).toBeGreaterThan(heal.indexOf("sessions.post('/heal'"))
    expect(healAt).toBeLessThan(heal.indexOf('await reserveInject('))
  })
})
