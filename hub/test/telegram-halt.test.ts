/** `/status` automation line, and the rule that Telegram code can never release the kill switch. */
import { describe, expect, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { automationStatusLine } from '../src/telegram/halt.ts'
import { BOT_COMMANDS, HELP_TEXT, parseCommand } from '../src/telegram/commands.ts'

const line = (r: any) => automationStatusLine('u1', 's1', async () => r)

describe('automationStatusLine', () => {
  test('names the scope that stopped automation', async () => {
    expect(await line({ halted: false })).toContain('running')
    expect(await line({ halted: true, scope: 'user' })).toContain('stopped for your account')
    expect(await line({ halted: true, scope: 'global' })).toContain('stopped for all accounts')
    expect(await line({ halted: true, scope: 'env' })).toContain('server setting')
    expect(await line({ halted: true, scope: 'session' })).toContain('default session')
  })

  test('an unreadable switch is unknown, never running', async () => {
    const s = await line({ halted: true, scope: 'error' })
    expect(s).toContain('unknown')
    expect(s).not.toContain('running')
  })

  test('passes the user and session to the predicate', async () => {
    const seen: any[] = []
    await automationStatusLine('u1', null, async (a) => (seen.push(a), { halted: false }))
    expect(seen).toEqual([{ userId: 'u1', sessionId: undefined }])
  })
})

test('/halt is parsed, in the menu and in the help text', () => {
  expect(parseCommand('/halt')).toEqual({ kind: 'halt' })
  expect(parseCommand('/halting')).toEqual({ kind: 'unknown', raw: 'halting' })
  expect(parseCommand('/stop@remo_bot')).toEqual({ kind: 'stop' })
  expect(BOT_COMMANDS.some((c) => c.command === 'halt')).toBe(true)
  expect(HELP_TEXT).toContain('/halt')
})

test('no Telegram source can release the kill switch', () => {
  const src = join(import.meta.dir, '../src')
  const files = (readdirSync(join(src, 'telegram'), { recursive: true }) as string[])
    .filter((f) => f.endsWith('.ts'))
    .map((f) => join(src, 'telegram', f))
    .concat(join(src, 'api/telegram-webhook.ts'))
  expect(files.length).toBeGreaterThan(10)
  for (const f of files) expect(readFileSync(f, 'utf8').includes('releaseKillSwitch'), f).toBe(false)
})
