/**
 * MSESS-03/04 - several sessions on one directory. Without a handle everything behaves as one session per directory;
 * with one, each session has its own runner, breaker, conversation and lifetime.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { delimiter, join } from 'path'
import { ProcessManager, dirKey, type RunSpec } from '../src/process-manager'
import { SupervisorClient } from '../src/hub-client'
import { ClaudeRunner } from '../src/runners/claude-runner'
import { SessionBridge, type SessionBridgeCallbacks, type SessionBridgeOptions } from '../src/runners/session-bridge'
import { isSessionHandle } from '../src/session-handle'

const H1 = '11111111-1111-4111-8111-111111111111'
const H2 = '22222222-2222-4222-8222-222222222222'

let ROOT: string
let REPO: string
const saved: Record<string, string | undefined> = {}
const setEnv = (k: string, v: string | undefined) => {
  if (!(k in saved)) saved[k] = process.env[k]
  if (v === undefined) delete process.env[k]
  else process.env[k] = v
}

beforeAll(() => {
  ROOT = mkdtempSync(join(tmpdir(), 'remo-handle-'))
  REPO = join(ROOT, 'repo')
  mkdirSync(join(REPO, '.git'), { recursive: true })
})
afterAll(() => rmSync(ROOT, { recursive: true, force: true }))
beforeEach(() => {
  setEnv('REMO_PTY_INTERACTIVE', undefined)
  setEnv('REMO_ACCOUNT_SLOT', undefined)
  setEnv('REMO_CODE_CONFIG_DIR', join(ROOT, 'cfg'))
})
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
    delete saved[k]
  }
})

const cfg = (): any => ({
  hubUrl: 'http://hub.local', apiKey: 'k', roots: [ROOT], maxConcurrent: 8, requireGitRepo: false,
  allowDangerousSkipPermissions: false, auditLogEnabled: false,
  scan: { max_depth: 2, ignore_globs: [], follow_symlinks: false },
})
const spec = (runId: string, sessionHandle?: string): RunSpec => ({
  runId, repoPath: REPO, sessionHandle, branch: null, initialPrompt: null, apiKey: 'k', hubUrl: 'http://hub.local',
})

async function until(cond: () => boolean, what: string, ms = 8000) {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}

type Stub = { opts: SessionBridgeOptions; cb: SessionBridgeCallbacks; stops: number }
function makePM() {
  const stubs: Stub[] = []
  const states: Array<{ state: string; info: any }> = []
  const pm = new ProcessManager({ onStateChange: (state, info) => states.push({ state, info }), onLog: () => {} }, cfg())
  pm.bridgeFactory = ((opts: SessionBridgeOptions, cb: SessionBridgeCallbacks) => {
    const s: Stub = { opts, cb, stops: 0 }
    stubs.push(s)
    return { start() {}, async stop() { s.stops++ }, isAlive: () => true, hasSpawnedRunner: () => true }
  }) as any
  return { pm, stubs, states }
}

describe('ProcessManager keys runners on the session, not the directory', () => {
  test('a filesystem root keeps its slash as a directory key', () => {
    expect(['/', '//', '\\'].map(dirKey)).toEqual(['/', '/', '/'])
    expect(dirKey('')).toBe('')
  })

  test('primary + two handles on one directory get three runners; a repeat of any is a duplicate', async () => {
    const { pm, stubs } = makePM()
    expect(await pm.start(spec('p'))).toBeNull()
    expect(await pm.start(spec('a', H1))).toBeNull()
    expect(await pm.start(spec('b', H2))).toBeNull()
    expect(stubs.map((s) => s.opts.sessionHandle)).toEqual([undefined, H1, H2])

    for (const [again, active] of [[spec('p2'), 'p'], [spec('a2', H1), 'a'], [spec('b2', H2), 'b']] as const) {
      const r = await pm.start(again)
      expect(r?.reason).toBe('duplicate_run')
      expect(r?.detail?.active_run_id).toBe(active)
    }
    expect(stubs.length).toBe(3)
  })

  test('the primary session is the same one however its directory is spelled', async () => {
    const { pm, stubs } = makePM()
    expect(await pm.start(spec('p'))).toBeNull()
    const r = await pm.start({ ...spec('p2'), repoPath: `${REPO}/` })
    expect(r?.reason).toBe('duplicate_run')
    expect(r?.detail?.active_run_id).toBe('p')
    expect(stubs.length).toBe(1)
  })

  test('a session waiting to restart blocks only its own repeat', async () => {
    const { pm, stubs } = makePM()
    await pm.start(spec('a', H1))
    stubs[0].cb.onSpawned({ pid: 1 })
    stubs[0].cb.onExit({ code: 1, reason: 'runner_exit' })
    expect((await pm.start(spec('a2', H1)))?.detail?.pending_restart).toBe(true)
    expect(await pm.start(spec('b', H2))).toBeNull()
    await pm.stopAll('test')
  })

  test('inventory reports the handle per entry and omits the key for the primary session', async () => {
    const { pm } = makePM()
    await pm.start(spec('p'))
    await pm.start(spec('a', H1))
    const [p, a] = pm.inventorySnapshot()
    expect('sessionHandle' in p).toBe(false)
    expect(a.sessionHandle).toBe(H1)
  })

  test('a crash-looping session trips only its own breaker', async () => {
    const { pm, stubs } = makePM()
    await pm.start(spec('p'))
    await pm.start(spec('a', H1))
    for (let i = 0; i < 5; i++) stubs[1].cb.onExit({ code: 1, reason: 'runner_exit' })
    expect(pm.circuitBreakerSnapshot()).toMatchObject([{ repo_path: REPO, session_handle: H1, state: 'open' }])
    expect((await pm.start(spec('a2', H1)))?.reason).toBe('circuit_open')
    expect(await pm.start(spec('b', H2))).toBeNull()
    expect(stubs[0].stops).toBe(0)
  })

  test('stopping one session leaves its siblings running', async () => {
    const { pm, stubs } = makePM()
    await pm.start(spec('p'))
    await pm.start(spec('a', H1))
    await pm.stop('a', 'user')
    expect(stubs.map((s) => s.stops)).toEqual([0, 1])
    expect(pm.activeRuns.map((r) => r.runId)).toEqual(['p'])
  })

  test('a final refusal ends the run without a restart and without reporting the supervisor stopped', async () => {
    const { pm, stubs, states } = makePM()
    await pm.start(spec('a', H1))
    stubs[0].cb.onExit({ code: null, reason: 'unknown_session_handle', final: true })
    expect(pm.activeRuns).toEqual([])
    expect(states.at(-1)).toMatchObject({ state: 'idle', info: { runId: 'a', lastExit: { reason: 'unknown_session_handle' } } })
    await new Promise((r) => setTimeout(r, 1200)) // past the first restart backoff
    expect(stubs.length).toBe(1)
  })
})

class FakeWs {
  onopen: any = null; onmessage: any = null; onclose: any = null; onerror: any = null
  readyState = 1
  sent: any[] = []
  closed = false
  send(s: string) { this.sent.push(JSON.parse(s)) }
  close() { this.closed = true }
  emit(o: any) { this.onmessage?.({ data: JSON.stringify(o) }) }
}
function makeBridge(sessionHandle?: string) {
  const sockets: FakeWs[] = []
  const exits: any[] = []
  const bridge = new SessionBridge({
    runId: 'r', repoPath: REPO, sessionHandle, apiKey: 'k', hubUrl: 'http://hub.local', allowDangerousSkipPermissions: false,
    wsFactory: () => { const w = new FakeWs(); sockets.push(w); return w as any },
    runnerFactory: () => ({ isReady: true, start() {}, stop() {}, async stopGracefully() {} }) as any,
  }, { onLog: () => {}, onSpawned: () => {}, onExit: (i) => exits.push(i) })
  bridge.start()
  sockets[0].onopen()
  return { bridge, sockets, exits }
}

describe('SessionBridge handle on the wire', () => {
  test('auth carries the handle, again on reconnect; a primary session sends no key', async () => {
    const extra = makeBridge(H1)
    expect(extra.sockets[0].sent[0].session_handle).toBe(H1)
    extra.sockets[0].emit({ type: 'auth_ok', session_id: 's1' })
    extra.sockets[0].onclose({ code: 1006 })
    await until(() => extra.sockets.length === 2, 'reconnect')
    extra.sockets[1].onopen()
    expect(extra.sockets[1].sent[0].session_handle).toBe(H1)
    await extra.bridge.stop()

    const primary = makeBridge()
    expect('session_handle' in primary.sockets[0].sent[0]).toBe(false)
    await primary.bridge.stop()
  })

  test.each(['unknown_session_handle', 'session_disconnected', 'session_handle_dir_mismatch'])('auth_error %s is final', async (why) => {
    for (const frame of [{ type: 'auth_error', error: why }, { type: 'auth_error', error: 'auth failed', reason: why }]) {
      const { sockets, exits } = makeBridge(H1)
      sockets[0].emit(frame)
      sockets[0].onclose?.({ code: 4002 })
      await new Promise((r) => setTimeout(r, 1200)) // past the first reconnect backoff
      expect(exits).toEqual([{ code: null, reason: why, final: true }])
      expect(sockets.length).toBe(1)
    }
  })

  test('a bare 4002 is final for a handle, and unchanged for the primary session', async () => {
    const extra = makeBridge(H1)
    extra.sockets[0].onclose({ code: 4002 })
    await until(() => extra.exits.length === 1, 'final exit')
    expect(extra.exits[0]).toEqual({ code: null, reason: 'ws_close_4002', final: true })

    const primary = makeBridge()
    primary.sockets[0].onclose({ code: 4002 })
    expect(primary.exits).toEqual([{ code: null, reason: 'ws_close_4002' }])
    await primary.bridge.stop()
  })

  test('a hub that rebinds the handle to another session is refused', async () => {
    const { sockets, exits } = makeBridge(H1)
    sockets[0].emit({ type: 'auth_ok', session_id: 'mine' })
    sockets[0].onclose({ code: 1006 })
    await until(() => sockets.length === 2, 'reconnect')
    sockets[1].onopen()
    sockets[1].emit({ type: 'auth_ok', session_id: 'primary' })
    await until(() => exits.length === 1, 'final exit')
    expect(exits[0]).toEqual({ code: null, reason: 'session_handle_rebound', final: true })
  })
})

describe('ClaudeRunner conversation argv', () => {
  function argv(handle?: string): string[] {
    let cmd: string[] = []
    const r = new ClaudeRunner(REPO, false, undefined, handle)
    r.spawnImpl = ((c: string[]) => { cmd = c; throw new Error('captured') }) as any
    r.start(() => {})
    return cmd
  }

  test('creates the conversation first, resumes it once it has a transcript, never adopts a sibling', () => {
    const home = mkdtempSync(join(ROOT, 'claude-'))
    setEnv('CLAUDE_CONFIG_DIR', home)
    expect(argv(H1).slice(-2)).toEqual(['--session-id', H1])
    mkdirSync(join(home, 'projects', 'any-slug'), { recursive: true })
    writeFileSync(join(home, 'projects', 'any-slug', `${H1}.jsonl`), '{}\n')
    expect(argv(H1).slice(-2)).toEqual(['--resume', H1])
    expect(argv(H2).slice(-2)).toEqual(['--session-id', H2])
  })

  test('the primary session keeps its exact argv', () => {
    expect(argv()).toEqual(['claude', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'])
  })
})

describe('SupervisorClient', () => {
  function makeClient() {
    const client = new SupervisorClient(cfg()) as any
    const sent: any[] = []
    client.send = (m: any) => sent.push(m)
    client.startSessionInventoryPush = client.startUsagePoll = client.startRepoInventoryPush = () => {}
    const stubs: Stub[] = []
    client.pm.bridgeFactory = (opts: any, cb: any) => {
      stubs.push({ opts, cb, stops: 0 })
      return { start() {}, async stop() {}, isAlive: () => true, hasSpawnedRunner: () => true }
    }
    return { client, sent, stubs }
  }
  const startMsg = (run_id: string, over: any = {}) => ({ type: 'session.start', run_id, repo_path: REPO, api_key: 'k', hub_url: 'x', ...over })

  test('hello advertises the capability', async () => {
    const { client, sent } = makeClient()
    await client.handleMessage({ type: 'auth_ok' })
    expect(sent.find((m) => m.type === 'supervisor.hello').capabilities).toContain('session_handle')
  })

  test('session.start passes the handle through, and the inventory frame echoes it', async () => {
    const { client, sent, stubs } = makeClient()
    await client.onSessionStart(startMsg('p'))
    await client.onSessionStart(startMsg('a', { session_handle: H1 }))
    expect(stubs.map((s) => s.opts.sessionHandle)).toEqual([undefined, H1])
    stubs[0].cb.onSessionId!('s-p')
    stubs[1].cb.onSessionId!('s-a')
    client.authenticated = true
    client.ws = { readyState: WebSocket.OPEN }
    client.pushSessionInventory()
    const [p, a] = sent.at(-1).sessions
    expect('session_handle' in p).toBe(false)
    expect(a).toMatchObject({ session_id: 's-a', session_handle: H1 })
  })

  test('a malformed handle refuses the start instead of falling back to the primary session', async () => {
    const { client, sent, stubs } = makeClient()
    for (const bad of ['', '../../etc/passwd', '--dangerously', 7]) {
      await client.onSessionStart(startMsg('bad', { session_handle: bad }))
      expect(sent.at(-1)).toMatchObject({ type: 'supervisor.state', state: 'idle', run_id: 'bad', last_exit: { reason: 'invalid_session_handle' } })
    }
    expect(stubs.length).toBe(0)
    expect(isSessionHandle(H1)).toBe(true)
  })

  test('HEAD is never moved under a live session', async () => {
    const repo = join(ROOT, 'gitrepo')
    const git = (...a: string[]) => {
      const r = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: repo })
      if (r.exitCode !== 0) throw new Error(r.stderr.toString())
      return r.stdout.toString().trim()
    }
    mkdirSync(repo)
    git('init', '-q', '-b', 'main')
    git('commit', '-q', '--allow-empty', '-m', 'x')
    git('branch', 'other')
    const { client } = makeClient()
    await client.onSessionStart(startMsg('p', { repo_path: repo }))
    // A repeated start of the live session itself is refused as a duplicate, so it must not switch branches either.
    await client.onSessionStart(startMsg('p-again', { repo_path: repo, branch: 'other' }))
    expect(git('branch', '--show-current')).toBe('main')
    await client.onSessionStart(startMsg('a', { repo_path: repo + '/', session_handle: H1, branch: 'other' }))
    expect(git('branch', '--show-current')).toBe('main')
    // The same holds when both starts arrive together: the first one's checkout finishes before the second spawns.
    await client.pm.stopAll('test')
    const headAtSpawn: string[] = []
    const factory = client.pm.bridgeFactory
    client.pm.bridgeFactory = (...a: any[]) => { headAtSpawn.push(git('branch', '--show-current')); return factory(...a) }
    await Promise.all([
      client.onSessionStart(startMsg('p2', { repo_path: repo, branch: 'other' })),
      client.onSessionStart(startMsg('a2', { repo_path: repo, session_handle: H1 })),
    ])
    expect(headAtSpawn).toEqual(['other', 'other'])
    expect(client.startQueues.size).toBe(0)
    git('checkout', '-q', 'main')

    // With the directory free, the requested branch is checked out as before.
    await client.pm.stopAll('test')
    await client.onSessionStart(startMsg('b', { repo_path: repo, session_handle: H1, branch: 'other' }))
    expect(git('branch', '--show-current')).toBe('other')
  })
})

// Real ProcessManager, SessionBridge, sockets and child processes; only the hub and the `claude` program are stand-ins.
describe.skipIf(process.platform === 'win32')('two sessions on one directory, end to end', () => {
  test('separate processes and conversations; idle teardown of one spares the other; a restart resumes its own', async () => {
    const bin = mkdtempSync(join(ROOT, 'bin-'))
    const home = mkdtempSync(join(ROOT, 'home-'))
    const spawns = join(home, 'spawns')
    // Same rules as the real CLI (2.1.357): --session-id refuses an existing transcript, --resume a missing one.
    writeFileSync(join(bin, 'claude.mjs'), `
      import { appendFileSync, existsSync, mkdirSync } from 'fs'
      import { createInterface } from 'readline'
      const a = process.argv.slice(2), i = a.findIndex((x) => x === '--session-id' || x === '--resume')
      const id = a[i + 1], dir = process.env.CLAUDE_CONFIG_DIR + '/projects/p', file = dir + '/' + id + '.jsonl'
      mkdirSync(dir, { recursive: true })
      if (existsSync(file) !== (a[i] === '--resume')) process.exit(1)
      appendFileSync(${JSON.stringify(spawns)}, a[i] + ' ' + id + ' ' + process.pid + '\\n')
      console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: id }))
      createInterface({ input: process.stdin }).on('line', (l) => appendFileSync(file, l + '\\n'))
    `)
    writeFileSync(join(bin, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${join(bin, 'claude.mjs')}" "$@"\n`)
    chmodSync(join(bin, 'claude'), 0o755)
    setEnv('PATH', bin + delimiter + process.env.PATH)
    setEnv('CLAUDE_CONFIG_DIR', home)

    const channels = new Map<string, any>()
    const hub = Bun.serve({
      port: 0,
      fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response('no')),
      websocket: {
        message(ws, raw) {
          const m = JSON.parse(String(raw))
          if (m.type !== 'auth') return
          channels.set(m.session_handle, ws)
          ws.send(JSON.stringify({ type: 'auth_ok', session_id: 'row-' + m.session_handle }))
        },
      },
    })
    const lines = () => (existsSync(spawns) ? readFileSync(spawns, 'utf8').trim().split('\n').map((l) => l.split(' ')) : [])
    const alive = (pid: string) => { try { process.kill(Number(pid), 0); return true } catch { return false } }
    const transcript = (h: string) => { const f = join(home, 'projects', 'p', `${h}.jsonl`); return existsSync(f) ? readFileSync(f, 'utf8') : '' }
    const say = (h: string, content: string) => channels.get(h).send(JSON.stringify({ type: 'user_message', content }))
    const real = (runId: string, h: string) => ({ ...spec(runId, h), hubUrl: `http://127.0.0.1:${hub.port}` })
    const newPM = () => new ProcessManager({ onStateChange: () => {}, onLog: () => {} }, cfg())

    let pm = newPM()
    try {
      await pm.start(real('a', H1))
      await pm.start(real('b', H2))
      await until(() => lines().length === 2, 'two processes')
      const pid = Object.fromEntries(lines().map(([, h, p]) => [h, p]))
      expect(pid[H1]).not.toBe(pid[H2])
      // A repeated start reuses the live runner: no third process.
      expect((await pm.start(real('a-again', H1)))?.detail?.active_run_id).toBe('a')
      expect(pm.activeRuns.length).toBe(2)
      say(H1, 'for-one'); say(H2, 'for-two')
      await until(() => transcript(H1) !== '' && transcript(H2) !== '', 'both transcripts')
      expect(transcript(H1)).not.toContain('for-two')
      expect(transcript(H2)).not.toContain('for-one')

      channels.get(H1).send(JSON.stringify({ type: 'shutdown', reason: 'idle_no_subscribers' }))
      await until(() => !alive(pid[H1]), 'first process gone')
      await until(() => pm.activeRuns.length === 1, 'first run gone')
      expect(alive(pid[H2])).toBe(true)
      say(H2, 'still-here')
      await until(() => transcript(H2).includes('still-here'), 'sibling still answers')

      // Supervisor restart: every session comes back on its own conversation.
      await pm.stopAll('restart')
      pm = newPM()
      await pm.start(real('a2', H1))
      await pm.start(real('b2', H2))
      await until(() => lines().length === 4, 'two resumed processes')
      expect(lines().slice(2).map(([mode, h]) => `${mode} ${h}`).sort()).toEqual([`--resume ${H1}`, `--resume ${H2}`])
    } finally {
      await pm.stopAll('test')
      hub.stop(true)
    }
  }, 30_000)
})
