/** `/status` automation line, and the rule that Telegram code can never release the kill switch. */
import { describe, expect, mock, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { automationStatusLine, handleHalt } from '../src/telegram/halt.ts'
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
  expect(parseCommand('/halt')).toEqual({ kind: 'halt', now: false })
  for (const t of ['/halt now', '/HALT NOW', '/halt@remo_bot now', '/halt, now!']) expect(parseCommand(t)).toEqual({ kind: 'halt', now: true })
  for (const t of ['/halt nowhere', '/halt not now', '/haltnow']) expect(parseCommand(t)).not.toEqual({ kind: 'halt', now: true })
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

describe('/halt now', () => {
  let running: () => Promise<{ stopped: number; failed: number }> = async () => ({ stopped: 0, failed: 0 })
  const calls: any[] = []
  mock.module('../src/dispatch/stop-running.ts', () => ({
    stopRunningAutomation: async (t: any) => (calls.push(t), running()),
  }))
  const halt = async (now: boolean, alreadyEngaged = false) => {
    calls.length = 0
    return handleHalt({ user: { id: 'u1' } as any, now, engageImpl: async () => ({ engaged: true, alreadyEngaged }) })
  }

  test('plain /halt leaves running turns alone and says how to stop them', async () => {
    const r = await halt(false)
    expect(calls).toEqual([])
    expect(r.reply).toContain('/halt now')
  })
  test("stops the sender's own running turns, also when automation was already stopped", async () => {
    running = async () => ({ stopped: 2, failed: 1 })
    for (const already of [false, true]) {
      const r = await halt(true, already)
      expect(calls).toEqual([{ scope: 'user', userId: 'u1' }])
      expect(r.reply).toContain('Stopped 2 running automated turns.')
      expect(r.reply).toContain('Could not reach 1 running automated turn:')
    }
  })
  test('a failure never claims they stopped, and the switch is still reported on', async () => {
    running = async () => {
      throw new Error('boom')
    }
    const r = await halt(true)
    expect(r.outcome).toBe('cmd_halt_ok')
    expect(r.reply).toContain('Running turns were NOT stopped')
  })
  test('nothing is stopped when the switch itself could not be engaged', async () => {
    calls.length = 0
    const r = await handleHalt({ user: { id: 'u1' } as any, now: true, engageImpl: async () => { throw new Error('db') } })
    expect(r.outcome).toBe('cmd_halt_failed')
    expect(calls).toEqual([])
  })
})
