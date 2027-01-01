// A Stop that arrives while the CLI is still starting must not be followed by the prompt it was meant to stop.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { SessionBridge } from '../src/runners/session-bridge'
import type { CliRunner } from '../src/runners/types'

const ptyFlag = process.env.REMO_PTY_INTERACTIVE
beforeEach(() => { delete process.env.REMO_PTY_INTERACTIVE })
afterEach(() => {
  if (ptyFlag === undefined) delete process.env.REMO_PTY_INTERACTIVE
  else process.env.REMO_PTY_INTERACTIVE = ptyFlag
})

function setup() {
  const sentToCli: string[] = []
  let cancels = 0
  let ready = false
  let emit: (e: any) => void = () => {}
  const runner = {
    get isReady() { return ready },
    start: (l: (e: any) => void) => void (emit = l),
    sendMessage: (p: string) => void sentToCli.push(p),
    cancel: () => void cancels++,
    stop: () => {},
    stopGracefully: async () => {},
  } as unknown as CliRunner
  const ws = {
    onopen: null, onmessage: null as null | ((e: { data: string }) => void), onclose: null, onerror: null,
    readyState: WebSocket.OPEN,
    sent: [] as any[],
    send(s: string) { this.sent.push(JSON.parse(s)) },
    close() {},
    emit(o: object) { this.onmessage?.({ data: JSON.stringify(o) }) },
  }
  const bridge = new SessionBridge(
    {
      runId: 'r', repoPath: '/repo', apiKey: 'k', hubUrl: 'http://localhost:3040', allowDangerousSkipPermissions: false,
      wsFactory: () => ws as unknown as WebSocket, runnerFactory: () => runner,
    },
    { onLog: () => {}, onExit: () => {}, onSpawned: () => {} },
  )
  bridge.start()
  ws.emit({ type: 'auth_ok', session_id: 's1' })
  return {
    ws, sentToCli, cancels: () => cancels, becomeReady: () => void (ready = true),
    cliExits: () => emit({ type: 'exited', code: 1 }),
  }
}

const settle = () => Bun.sleep(600)

test('a cancel before the CLI is ready drops the waiting prompt and reports idle', async () => {
  const t = setup()
  t.ws.emit({ type: 'user_message', content: 'do work' })
  t.ws.emit({ type: 'cancel', session_id: 's1' })
  t.becomeReady()
  await settle()
  expect(t.sentToCli).toEqual([])
  expect(t.cancels()).toBe(0)
  expect(t.ws.sent).toContainEqual({ type: 'status', session_id: 's1', state: 'idle' })
})

test('a waiting prompt is still sent once the CLI is ready, and a later cancel reaches the CLI', async () => {
  const t = setup()
  t.ws.emit({ type: 'user_message', content: 'do work' })
  t.becomeReady()
  await settle()
  t.ws.emit({ type: 'cancel', session_id: 's1' })
  expect(t.sentToCli).toEqual(['do work'])
  expect(t.cancels()).toBe(1)
})

test('a prompt waiting on a CLI that died does not swallow a later cancel', async () => {
  const t = setup()
  t.ws.emit({ type: 'user_message', content: 'first' })
  t.cliExits()
  t.ws.emit({ type: 'cancel', session_id: 's1' })
  expect(t.ws.sent.filter((m) => m.type === 'status')).toEqual([])
})
