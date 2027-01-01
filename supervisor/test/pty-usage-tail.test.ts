/**
 * PTYCAP Phase 1 (SC-1 / SC-2 / SC-3) — `pty-usage-emitter.ts` + its ported
 * `pty-transcript-tail.ts` tailer.
 *
 * Mirrors the fixture/integration style of `hub/test/transcript-adapter-claude.test.ts`.
 * Every test points `HOME`/`USERPROFILE` at a fresh temp dir (same technique as
 * `supervisor/test/session-read.test.ts`) so NOTHING here ever touches the real
 * `~/.claude/projects` — the emitter's own `resolveSessionDir` call is not
 * itself parameterizable, so this is the only way to keep it off the real home
 * directory. `projectsBase` is also passed explicitly as the documented test
 * seam for the containment check inside `start()`.
 */
import { afterAll, describe, test, expect } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { resolveSessionDir as resolveRealSessionDir, claudeProjectsBase } from '../src/commands/session-read'
import {
  PtyUsageEmitter,
  extractUsage,
  resolveTranscriptPath,
  snapshotPreExistingTranscripts,
  type PtyUsageEventFrame,
} from '../src/usage/pty-usage-emitter'
import { readClaudeProcess } from '../src/usage/claude-session-registry'

/** No CLI process registry, so these cases exercise the locate-by-new-file path on any machine. */
const NO_REGISTRY = join(tmpdir(), 'pty-usage-no-registry')

// Bun's homedir() ignores a HOME changed at runtime, so these fixtures land under the REAL ~/.claude/projects. Start
// each /fake/ one empty (an interrupted run may have left it) and remove it at the end.
const sessionDirs = new Set<string>()
afterAll(() => {
  for (const d of sessionDirs) rmSync(d, { recursive: true, force: true })
})
function resolveSessionDir(projectDir: string): ReturnType<typeof resolveRealSessionDir> {
  const r = resolveRealSessionDir(projectDir)
  if (r.ok && /fake.pty-usage-/.test(r.dir) && !sessionDirs.has(r.dir)) {
    rmSync(r.dir, { recursive: true, force: true })
    sessionDirs.add(r.dir)
  }
  return r
}

function wait(ms: number) {
  return new Promise((r) => setTimeout(r, ms))
}

/** Point HOME/USERPROFILE at a fresh temp dir; caller MUST call restore(). */
function makeHome(): { home: string; restore: () => void } {
  const home = mkdtempSync(join(tmpdir(), 'pty-usage-home-'))
  const prevHome = process.env.HOME
  const prevUserProfile = process.env.USERPROFILE
  process.env.HOME = home
  process.env.USERPROFILE = home
  return {
    home,
    restore: () => {
      process.env.HOME = prevHome
      process.env.USERPROFILE = prevUserProfile
      rmSync(home, { recursive: true, force: true })
    },
  }
}

/** Create the (empty) session transcript dir + file for `projectDir`, returning its path. */
function setupSessionFile(projectDir: string): string {
  const r = resolveSessionDir(projectDir)
  if (!r.ok) throw new Error(`test setup: resolveSessionDir failed: ${r.error}`)
  mkdirSync(r.dir, { recursive: true })
  const file = join(r.dir, 'sess.jsonl')
  writeFileSync(file, '')
  return file
}

const ALL_FRAME_KEYS = [
  'type',
  'session_id',
  'model',
  'input_tokens',
  'output_tokens',
  'cache_creation_input_tokens',
  'cache_read_input_tokens',
  'cost_usd',
  'cost_source',
  'ts',
  'runner_type',
].sort()

describe('extractUsage — pure record extraction', () => {
  test('extracts the four buckets + model from an assistant record with usage', () => {
    const r = extractUsage({
      type: 'assistant',
      message: { model: 'claude-x', usage: { input_tokens: 5, output_tokens: 2, cache_creation_input_tokens: 1, cache_read_input_tokens: 0 } },
    })
    expect(r).toEqual({ inputTokens: 5, outputTokens: 2, cacheCreationInputTokens: 1, cacheReadInputTokens: 0, model: 'claude-x' })
  })

  test('model is null when message.model is not a string', () => {
    const r = extractUsage({ type: 'assistant', message: { usage: { input_tokens: 1 } } })
    expect(r?.model).toBeNull()
  })

  test('missing buckets coerce to 0, never NaN/undefined', () => {
    const r = extractUsage({ type: 'assistant', message: { usage: {} } })
    expect(r).toEqual({ inputTokens: 0, outputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, model: null })
  })

  test('non-assistant type returns null', () => {
    expect(extractUsage({ type: 'user', message: { usage: { input_tokens: 1 } } })).toBeNull()
  })

  test('assistant record with no message.usage returns null', () => {
    expect(extractUsage({ type: 'assistant', message: {} })).toBeNull()
  })

  test('non-object / primitive record returns null, never throws', () => {
    expect(extractUsage('garbage')).toBeNull()
    expect(extractUsage(null)).toBeNull()
    expect(extractUsage(42)).toBeNull()
  })
})

describe('resolveTranscriptPath — capture-once locator (P1-D-B)', () => {
  test('picks the lowest-mtime .jsonl at/after sinceMs, skips one that is too old', () => {
    const dir = mkdtempSync(join(tmpdir(), 'locate-'))
    try {
      const now = Date.now()
      const older = join(dir, 'older.jsonl')
      const newer = join(dir, 'newer.jsonl')
      writeFileSync(older, '')
      writeFileSync(newer, '')
      // Backdate `older` well before the slack window so it doesn't qualify.
      const past = new Date(now - 60_000)
      utimesSync(older, past, past)
      const found = resolveTranscriptPath(dir, now)
      expect(found).toBe(newer)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('returns null when the directory does not exist', () => {
    expect(resolveTranscriptPath(join(tmpdir(), 'does-not-exist-' + Date.now()), Date.now())).toBeNull()
  })

  test('returns null when no entry qualifies (all too old)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'locate-old-'))
    try {
      const now = Date.now()
      const f = join(dir, 'ancient.jsonl')
      writeFileSync(f, '')
      const past = new Date(now - 60_000)
      utimesSync(f, past, past)
      expect(resolveTranscriptPath(dir, now)).toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('QC fix: a pre-existing sibling .jsonl with a fresh mtime (active concurrent session) is excluded via a reliable snapshot even though it would otherwise satisfy the mtime/slack window', () => {
    const dir = mkdtempSync(join(tmpdir(), 'locate-sibling-'))
    try {
      const now = Date.now()
      // The sibling file EXISTED before spawn (it's in the snapshot) but its
      // mtime is fresh — right now — because the sibling session is actively
      // being typed in concurrently. Without exclusion this would win.
      const sibling = join(dir, 'sibling-session.jsonl')
      writeFileSync(sibling, '')
      const preExisting = { reliable: true, names: new Set(['sibling-session.jsonl']) }
      // No genuinely new file has appeared yet — nothing should qualify.
      expect(resolveTranscriptPath(dir, now, preExisting)).toBeNull()
      // Once the real new file lands (absent from the snapshot), it — and only
      // it — qualifies, even though the sibling is still mtime-fresher-or-equal.
      const newFile = join(dir, 'new-session.jsonl')
      writeFileSync(newFile, '')
      expect(resolveTranscriptPath(dir, now, preExisting)).toBe(newFile)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('round-2 QC fix: an UNRELIABLE snapshot (reliable:false) never yields a candidate, however clean the mtime match — absence of entries proves nothing when the dir could not be enumerated', () => {
    const dir = mkdtempSync(join(tmpdir(), 'locate-unreliable-'))
    try {
      const now = Date.now()
      const fresh = join(dir, 'fresh.jsonl')
      writeFileSync(fresh, '')
      const unreliable = { reliable: false, names: new Set<string>() }
      let skipped: string | undefined
      expect(resolveTranscriptPath(dir, now, unreliable, (reason) => { skipped = reason })).toBeNull()
      expect(skipped).toBe('unreliable')
      // The SAME directory, with a RELIABLE (empty) snapshot, picks it up fine —
      // proves the refusal above is specifically about snapshot trust, not the
      // directory contents.
      const reliable = { reliable: true, names: new Set<string>() }
      expect(resolveTranscriptPath(dir, now, reliable)).toBe(fresh)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('round-2 QC fix: two viable new candidates at once are never guessed between — refuses and reports ambiguous, not the previous lowest-mtime tie-break', () => {
    const dir = mkdtempSync(join(tmpdir(), 'locate-ambiguous-'))
    try {
      const now = Date.now()
      const a = join(dir, 'candidate-a.jsonl')
      const b = join(dir, 'candidate-b.jsonl')
      writeFileSync(a, '')
      writeFileSync(b, '')
      let skipped: string | undefined
      let count: number | undefined
      expect(resolveTranscriptPath(dir, now, undefined, (reason, c) => { skipped = reason; count = c })).toBeNull()
      expect(skipped).toBe('ambiguous')
      expect(count).toBe(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('snapshotPreExistingTranscripts', () => {
  test('returns reliable:true + the pre-existing .jsonl basenames for a resolvable, readable project dir', () => {
    const { restore } = makeHome()
    try {
      const projectDir = process.platform === 'win32' ? 'C:/fake/pty-usage-snap' : '/fake/pty-usage-snap'
      const file = setupSessionFile(projectDir) // writes .../sess.jsonl
      const snap = snapshotPreExistingTranscripts(projectDir)
      expect(snap.reliable).toBe(true)
      expect(snap.names.has(file.split(/[\\/]/).pop()!)).toBe(true)
    } finally {
      restore()
    }
  })

  test('PTYCAP fix: returns reliable:true + an EMPTY set when the project dir does not exist yet (this project\'s very first PTY session) — absent-because-nothing-has-run-yet is not the same as an unreadable/unresolvable dir, and must not disable usage accounting for the first-ever session', () => {
    const { restore } = makeHome()
    try {
      const snap = snapshotPreExistingTranscripts(process.platform === 'win32' ? 'C:/fake/never-spawned' : '/fake/never-spawned')
      expect(snap.reliable).toBe(true)
      expect(snap.names.size).toBe(0)
    } finally {
      restore()
    }
  })

  test('PTYCAP fix: a genuine read failure (ENOTDIR — a file sits where the session dir should be) still returns reliable:false, distinct from the absent-dir case above', () => {
    const { restore } = makeHome()
    try {
      const projectDir = process.platform === 'win32' ? 'C:/fake/pty-usage-unreadable' : '/fake/pty-usage-unreadable'
      const r = resolveSessionDir(projectDir)
      if (!r.ok) throw new Error('test setup: resolveSessionDir failed')
      // Create the PARENT, then put a FILE (not a directory) exactly where the
      // session dir would be — readdirSync on it throws ENOTDIR, a genuine
      // "can't enumerate" failure, never an ENOENT "doesn't exist yet".
      mkdirSync(join(r.dir, '..'), { recursive: true })
      writeFileSync(r.dir, '')
      const snap = snapshotPreExistingTranscripts(projectDir)
      expect(snap.reliable).toBe(false)
      expect(snap.names.size).toBe(0)
    } finally {
      restore()
    }
  })
})

describe('PtyUsageEmitter — end-to-end mid-turn accounting (SC-1/SC-2/SC-3)', () => {
  test('a live-appended assistant usage record emits exactly one tagged frame while the file is still open', async () => {
    const { restore } = makeHome()
    const emitter = new PtyUsageEmitter()
    try {
      const projectDir = process.platform === 'win32' ? 'C:/fake/pty-usage-a' : '/fake/pty-usage-a'
      const file = setupSessionFile(projectDir)
      const captured: PtyUsageEventFrame[] = []
      emitter.start({
        sessionId: 'sess-a',
        projectDir,
        cliKind: 'claude', registryDir: NO_REGISTRY,
        emit: (f) => captured.push(f),
        projectsBase: () => claudeProjectsBase(),
      })
      await wait(200)
      writeFileSync(
        file,
        JSON.stringify({
          type: 'assistant',
          uuid: 'u-1',
          message: { model: 'claude-sonnet-5', usage: { input_tokens: 100, output_tokens: 20, cache_creation_input_tokens: 5, cache_read_input_tokens: 3 } },
        }) + '\n',
        { flag: 'a' },
      )
      await wait(700)
      expect(captured.length).toBe(1)
      const frame = captured[0]
      expect(Object.keys(frame).sort()).toEqual(ALL_FRAME_KEYS)
      expect(frame.type).toBe('usage_event')
      expect(frame.session_id).toBe('sess-a')
      expect(frame.model).toBe('claude-sonnet-5')
      expect(frame.input_tokens).toBe(100)
      expect(frame.output_tokens).toBe(20)
      expect(frame.cache_creation_input_tokens).toBe(5)
      expect(frame.cache_read_input_tokens).toBe(3)
      expect(frame.cost_usd).toBe(0)
      expect(frame.cost_source).toBe('estimated')
      expect(frame.runner_type).toBe('pty-interactive')
      expect(typeof frame.ts).toBe('string')
    } finally {
      emitter.stop()
      restore()
    }
  })

  test('a non-assistant record and an assistant record with no usage both emit nothing', async () => {
    const { restore } = makeHome()
    const emitter = new PtyUsageEmitter()
    try {
      const projectDir = process.platform === 'win32' ? 'C:/fake/pty-usage-b' : '/fake/pty-usage-b'
      const file = setupSessionFile(projectDir)
      const captured: PtyUsageEventFrame[] = []
      emitter.start({ sessionId: 'sess-b', projectDir, cliKind: 'claude', registryDir: NO_REGISTRY, emit: (f) => captured.push(f) })
      await wait(200)
      writeFileSync(file, JSON.stringify({ type: 'user', message: { content: 'hi' } }) + '\n', { flag: 'a' })
      writeFileSync(file, JSON.stringify({ type: 'assistant', message: {} }) + '\n', { flag: 'a' })
      await wait(700)
      expect(captured.length).toBe(0)
    } finally {
      emitter.stop()
      restore()
    }
  })

  test('a record whose four buckets are all zero emits nothing (no noise rows)', async () => {
    const { restore } = makeHome()
    const emitter = new PtyUsageEmitter()
    try {
      const projectDir = process.platform === 'win32' ? 'C:/fake/pty-usage-c' : '/fake/pty-usage-c'
      const file = setupSessionFile(projectDir)
      const captured: PtyUsageEventFrame[] = []
      emitter.start({ sessionId: 'sess-c', projectDir, cliKind: 'claude', registryDir: NO_REGISTRY, emit: (f) => captured.push(f) })
      await wait(200)
      writeFileSync(
        file,
        JSON.stringify({ type: 'assistant', uuid: 'u-zero', message: { usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }) + '\n',
        { flag: 'a' },
      )
      await wait(700)
      expect(captured.length).toBe(0)
    } finally {
      emitter.stop()
      restore()
    }
  })

  test('a malformed JSON line is skipped and does not stop the tailer — a valid record after it still emits', async () => {
    const { restore } = makeHome()
    const emitter = new PtyUsageEmitter()
    try {
      const projectDir = process.platform === 'win32' ? 'C:/fake/pty-usage-d' : '/fake/pty-usage-d'
      const file = setupSessionFile(projectDir)
      const captured: PtyUsageEventFrame[] = []
      emitter.start({ sessionId: 'sess-d', projectDir, cliKind: 'claude', registryDir: NO_REGISTRY, emit: (f) => captured.push(f) })
      await wait(200)
      writeFileSync(file, 'this is not { valid json at all\n', { flag: 'a' })
      writeFileSync(
        file,
        JSON.stringify({ type: 'assistant', uuid: 'u-after-bad', message: { usage: { input_tokens: 7, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }) + '\n',
        { flag: 'a' },
      )
      await wait(700)
      expect(captured.length).toBe(1)
      expect(captured[0].input_tokens).toBe(7)
    } finally {
      emitter.stop()
      restore()
    }
  })

  test('appending the SAME record (same uuid) twice emits once', async () => {
    const { restore } = makeHome()
    const emitter = new PtyUsageEmitter()
    try {
      const projectDir = process.platform === 'win32' ? 'C:/fake/pty-usage-e' : '/fake/pty-usage-e'
      const file = setupSessionFile(projectDir)
      const captured: PtyUsageEventFrame[] = []
      emitter.start({ sessionId: 'sess-e', projectDir, cliKind: 'claude', registryDir: NO_REGISTRY, emit: (f) => captured.push(f) })
      await wait(200)
      const line = JSON.stringify({ type: 'assistant', uuid: 'u-dup', message: { usage: { input_tokens: 3, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }) + '\n'
      writeFileSync(file, line, { flag: 'a' })
      await wait(700)
      writeFileSync(file, line, { flag: 'a' })
      await wait(700)
      expect(captured.length).toBe(1)
    } finally {
      emitter.stop()
      restore()
    }
  })

  test('after a truncation resets the tail offset, a previously-seen uuid is NOT re-emitted', async () => {
    const { restore } = makeHome()
    const emitter = new PtyUsageEmitter()
    try {
      const projectDir = process.platform === 'win32' ? 'C:/fake/pty-usage-f' : '/fake/pty-usage-f'
      const file = setupSessionFile(projectDir)
      const captured: PtyUsageEventFrame[] = []
      emitter.start({ sessionId: 'sess-f', projectDir, cliKind: 'claude', registryDir: NO_REGISTRY, emit: (f) => captured.push(f) })
      await wait(200)
      const line = JSON.stringify({ type: 'assistant', uuid: 'u-trunc', message: { usage: { input_tokens: 9, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }) + '\n'
      writeFileSync(file, line, { flag: 'a' })
      await wait(700)
      expect(captured.length).toBe(1)
      // Truncate to 0 bytes (shorter than the tail's tracked offset) — forces
      // the ported tailer's truncation-reset path (offset=0, re-read from top).
      writeFileSync(file, '')
      await wait(700)
      // Re-write the SAME uuid'd record from scratch.
      writeFileSync(file, line, { flag: 'a' })
      await wait(700)
      expect(captured.length).toBe(1) // dedupe survives the truncation/re-read
    } finally {
      emitter.stop()
      restore()
    }
  })

  test('fix/pty-usage-tail-from-start: a transcript file created AFTER emitter start, already containing a complete usage record BEFORE the locator tick pins it, still emits exactly one frame with the right buckets (tail-from-EOF must not drop it)', async () => {
    const { restore } = makeHome()
    const emitter = new PtyUsageEmitter()
    try {
      const projectDir = process.platform === 'win32' ? 'C:/fake/pty-usage-h' : '/fake/pty-usage-h'
      const r = resolveSessionDir(projectDir)
      if (!r.ok) throw new Error(`test setup: resolveSessionDir failed: ${r.error}`)
      mkdirSync(r.dir, { recursive: true })
      const captured: PtyUsageEventFrame[] = []
      // Start the emitter FIRST — nothing on disk yet (first-session case).
      emitter.start({
        sessionId: 'sess-h',
        projectDir,
        cliKind: 'claude', registryDir: NO_REGISTRY,
        emit: (f) => captured.push(f),
        projectsBase: () => claudeProjectsBase(),
      })
      // Simulate the CLI spawning and writing its FIRST turn (a complete
      // record) before the 1s locator poll tick fires and pins the file —
      // the whole point of this scenario is that the record lands before
      // the tailer is even attached.
      const file = join(r.dir, 'sess-h.jsonl')
      writeFileSync(
        file,
        JSON.stringify({
          type: 'assistant',
          uuid: 'u-pre-pin',
          message: { model: 'claude-sonnet-5', usage: { input_tokens: 50, output_tokens: 10, cache_creation_input_tokens: 2, cache_read_input_tokens: 1 } },
        }) + '\n',
      )
      // Wait past the 1s LOCATE_POLL_MS locate tick + tail settle.
      await wait(1600)
      expect(captured.length).toBe(1)
      expect(captured[0].input_tokens).toBe(50)
      expect(captured[0].output_tokens).toBe(10)
      expect(captured[0].cache_creation_input_tokens).toBe(2)
      expect(captured[0].cache_read_input_tokens).toBe(1)
    } finally {
      emitter.stop()
      restore()
    }
  })

  test('fix/pty-usage-tail-from-start: a record appended AFTER pin still emits exactly once (no double-emit of the first record)', async () => {
    const { restore } = makeHome()
    const emitter = new PtyUsageEmitter()
    try {
      // NOTE: this fixture name (and its sessionId) must stay distinct from
      // every other test's — a duplicate literal here previously collided
      // with the "scenario 1: session dir ABSENT" test below (same projectDir
      // string, same sessionId), which under CI's slower/loaded timing let
      // this test's async locate-poll/tail teardown race past its own
      // makeHome()/restore() boundary and pollute the next test's snapshot.
      // Distinct literals make that class of cross-test race structurally
      // impossible regardless of teardown timing.
      const projectDir = process.platform === 'win32' ? 'C:/fake/pty-usage-k' : '/fake/pty-usage-k'
      const r = resolveSessionDir(projectDir)
      if (!r.ok) throw new Error(`test setup: resolveSessionDir failed: ${r.error}`)
      mkdirSync(r.dir, { recursive: true })
      const captured: PtyUsageEventFrame[] = []
      emitter.start({
        sessionId: 'sess-k',
        projectDir,
        cliKind: 'claude', registryDir: NO_REGISTRY,
        emit: (f) => captured.push(f),
        projectsBase: () => claudeProjectsBase(),
      })
      const file = join(r.dir, 'sess-k.jsonl')
      writeFileSync(
        file,
        JSON.stringify({
          type: 'assistant',
          uuid: 'u-first',
          message: { usage: { input_tokens: 11, output_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } },
        }) + '\n',
      )
      // Let it get pinned + the pre-existing record consumed.
      await wait(1600)
      expect(captured.length).toBe(1)
      // Now append a SECOND record after the pin.
      writeFileSync(
        file,
        JSON.stringify({
          type: 'assistant',
          uuid: 'u-second',
          message: { usage: { input_tokens: 22, output_tokens: 3, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } },
        }) + '\n',
        { flag: 'a' },
      )
      await wait(700)
      expect(captured.length).toBe(2)
      expect(captured[0].input_tokens).toBe(11) // first record not re-emitted
      expect(captured[1].input_tokens).toBe(22)
    } finally {
      emitter.stop()
      restore()
    }
  })

  test('stop() is idempotent and no frame is emitted after it', async () => {
    const { restore } = makeHome()
    const freshEmitter = new PtyUsageEmitter()
    freshEmitter.stop() // safe to call before start()
    const emitter = new PtyUsageEmitter()
    try {
      const projectDir = process.platform === 'win32' ? 'C:/fake/pty-usage-g' : '/fake/pty-usage-g'
      const file = setupSessionFile(projectDir)
      const captured: PtyUsageEventFrame[] = []
      emitter.start({ sessionId: 'sess-g', projectDir, cliKind: 'claude', registryDir: NO_REGISTRY, emit: (f) => captured.push(f) })
      await wait(200)
      emitter.stop()
      emitter.stop() // idempotent — must not throw
      writeFileSync(
        file,
        JSON.stringify({ type: 'assistant', uuid: 'u-after-stop', message: { usage: { input_tokens: 4, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }) + '\n',
        { flag: 'a' },
      )
      await wait(700)
      expect(captured.length).toBe(0)
    } finally {
      restore()
    }
  })

  test('QC BLOCKING fix: a pre-existing, actively-active sibling transcript in the same project dir is NEVER attributed to a new session — the new file (once it lands) is picked instead', async () => {
    const { restore } = makeHome()
    const emitter = new PtyUsageEmitter()
    try {
      const projectDir = process.platform === 'win32' ? 'C:/fake/pty-usage-cross' : '/fake/pty-usage-cross'
      const r = resolveSessionDir(projectDir)
      if (!r.ok) throw new Error('test setup failed')
      mkdirSync(r.dir, { recursive: true })
      // A DIFFERENT, already-running Claude session's transcript in the same
      // project dir. It's not new — it existed before this test's "spawn" — but
      // it IS actively being appended to (simulating a concurrently-active
      // sibling PTY session), so its mtime is fresh at every step below.
      const siblingFile = join(r.dir, 'sibling-real-session.jsonl')
      writeFileSync(siblingFile, '')
      // Snapshot BEFORE "spawn" — this is what session-bridge.ts now does before
      // calling pty.start(). The sibling is captured; the new session's own file
      // does not exist yet.
      const preExisting = snapshotPreExistingTranscripts(projectDir)
      expect(preExisting.reliable).toBe(true)
      expect(preExisting.names.has('sibling-real-session.jsonl')).toBe(true)

      const captured: PtyUsageEventFrame[] = []
      emitter.start({
        sessionId: 'sess-cross',
        projectDir,
        cliKind: 'claude', registryDir: NO_REGISTRY,
        emit: (f) => captured.push(f),
        preExistingNames: preExisting,
      })

      // While the new session's CLI is still starting up, the SIBLING keeps
      // getting real turns appended — bumping its mtime into the locator's
      // qualifying window on every poll tick. Without the fix this used to win.
      await wait(150)
      writeFileSync(
        siblingFile,
        JSON.stringify({ type: 'assistant', uuid: 'sibling-u-1', message: { usage: { input_tokens: 999, output_tokens: 999, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }) + '\n',
        { flag: 'a' },
      )
      await wait(150)

      // Only now does the genuinely new session's own transcript file appear.
      const newFile = join(r.dir, 'new-real-session.jsonl')
      writeFileSync(newFile, '')
      await wait(1200) // past the 1000ms locate-poll interval

      writeFileSync(
        newFile,
        JSON.stringify({ type: 'assistant', uuid: 'new-u-1', message: { model: 'claude-sonnet-5', usage: { input_tokens: 42, output_tokens: 7, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }) + '\n',
        { flag: 'a' },
      )
      await wait(800)

      // Exactly the new session's own record was emitted — never the sibling's.
      expect(captured.length).toBe(1)
      expect(captured[0].input_tokens).toBe(42)
      expect(captured[0].session_id).toBe('sess-cross')
    } finally {
      emitter.stop()
      restore()
    }
  })

  test('PTYCAP fix, scenario 1: session dir ABSENT at snapshot time (this project\'s first-ever PTY session) — snapshot is reliable+empty, and this session\'s OWN transcript, once it lands, IS picked up and emitted (first-session usage is no longer silently dropped)', async () => {
    const { restore } = makeHome()
    const emitter = new PtyUsageEmitter()
    try {
      const projectDir = process.platform === 'win32' ? 'C:/fake/pty-usage-i' : '/fake/pty-usage-i'
      // Snapshot BEFORE the session dir exists at all — this is what
      // session-bridge.ts does for the very first PTY session in a brand-new
      // project dir. resolveSessionDir has nothing to enumerate yet.
      const preExisting = snapshotPreExistingTranscripts(projectDir)
      expect(preExisting.reliable).toBe(true)
      expect(preExisting.names.size).toBe(0)

      const captured: PtyUsageEventFrame[] = []
      emitter.start({
        sessionId: 'sess-i',
        projectDir,
        cliKind: 'claude', registryDir: NO_REGISTRY,
        emit: (f) => captured.push(f),
        preExistingNames: preExisting,
      })
      expect(captured.length).toBe(0) // nothing yet — the CLI hasn't written its transcript

      // NOW the directory shows up along with THIS session's own transcript —
      // the exact first-session flow the pre-fix code refused to account for.
      const r = resolveSessionDir(projectDir)
      if (!r.ok) throw new Error('test setup failed')
      mkdirSync(r.dir, { recursive: true })
      const ownFile = join(r.dir, 'first-ever-session.jsonl')
      writeFileSync(ownFile, '')
      await wait(1200) // past the 1000ms locate-poll interval
      writeFileSync(
        ownFile,
        JSON.stringify({ type: 'assistant', uuid: 'first-u1', message: { usage: { input_tokens: 11, output_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }) + '\n',
        { flag: 'a' },
      )
      await wait(800)

      expect(captured.length).toBe(1)
      expect(captured[0].input_tokens).toBe(11)
      expect(captured[0].session_id).toBe('sess-i')
    } finally {
      emitter.stop()
      restore()
    }
  })

  test('round-2 QC fix, scenario 2: two viable new transcript candidates present at resolve time — nothing is pinned, nothing emitted, until it resolves to exactly one', async () => {
    const { restore } = makeHome()
    const emitter = new PtyUsageEmitter()
    try {
      const projectDir = process.platform === 'win32' ? 'C:/fake/pty-usage-j' : '/fake/pty-usage-j'
      const r = resolveSessionDir(projectDir)
      if (!r.ok) throw new Error('test setup failed')
      mkdirSync(r.dir, { recursive: true })
      // Reliable, empty snapshot — a genuinely fresh project dir at spawn time.
      const preExisting = snapshotPreExistingTranscripts(projectDir)
      expect(preExisting.reliable).toBe(true)
      expect(preExisting.names.size).toBe(0)

      const captured: PtyUsageEventFrame[] = []
      const logs: Array<[string, string]> = []
      emitter.start({
        sessionId: 'sess-j',
        projectDir,
        cliKind: 'claude', registryDir: NO_REGISTRY,
        emit: (f) => captured.push(f),
        onLog: (lvl, m) => logs.push([lvl, m]),
        preExistingNames: preExisting,
      })

      // TWO new files land in the same poll window — e.g. this session's own
      // CLI plus another session racing into the same project dir. Neither was
      // in the pre-spawn snapshot, so both are "new"; the old code would have
      // silently picked the lowest-mtime one.
      const candA = join(r.dir, 'race-a.jsonl')
      const candB = join(r.dir, 'race-b.jsonl')
      writeFileSync(candA, '')
      writeFileSync(candB, '')
      await wait(1500) // past the 1000ms locate-poll interval, more than once

      expect(captured.length).toBe(0)
      expect(logs.some(([lvl, m]) => lvl === 'warn' && m.includes('viable new transcript candidates'))).toBe(true)
    } finally {
      emitter.stop()
      restore()
    }
  })

  test('a codex-backed session (cliKind "codex") is a true no-op — no timer, no watcher, no emitted frame', async () => {
    const { restore } = makeHome()
    const emitter = new PtyUsageEmitter()
    try {
      const projectDir = process.platform === 'win32' ? 'C:/fake/pty-usage-h' : '/fake/pty-usage-h'
      setupSessionFile(projectDir) // dir exists, but codex must never even look
      const captured: PtyUsageEventFrame[] = []
      emitter.start({ sessionId: 'sess-h', projectDir, cliKind: 'codex', emit: (f) => captured.push(f) })
      expect(captured.length).toBe(0) // synchronous no-op — codex check runs before any timer
      await wait(1200) // past both the locate (1000ms) and tail (500ms) poll intervals
      expect(captured.length).toBe(0)
    } finally {
      emitter.stop()
      restore()
    }
  })
})

/**
 * PTYCAP-04 G-1 — the CLI transcript writes several `assistant` records per
 * assistant message; they share one `message.id` and carry CUMULATIVE usage.
 * The emitter must dedupe on message.id (fallback uuid), keep per-bucket
 * maxima and emit only positive per-bucket deltas.
 */
describe('PtyUsageEmitter — message.id dedupe with cumulative usage (G-1, D-15)', () => {
  function rec(uuid: string, id: string | null, u: { i: number; o: number; cc?: number; cr?: number }): string {
    const message: Record<string, unknown> = {
      model: 'claude-sonnet-5',
      usage: {
        input_tokens: u.i,
        output_tokens: u.o,
        cache_creation_input_tokens: u.cc ?? 0,
        cache_read_input_tokens: u.cr ?? 0,
      },
    }
    if (id !== null) message.id = id
    return JSON.stringify({ type: 'assistant', uuid, message }) + '\n'
  }
  function sum(frames: PtyUsageEventFrame[]) {
    return frames.reduce(
      (a, f) => ({
        i: a.i + f.input_tokens,
        o: a.o + f.output_tokens,
        cc: a.cc + f.cache_creation_input_tokens,
        cr: a.cr + f.cache_read_input_tokens,
      }),
      { i: 0, o: 0, cc: 0, cr: 0 },
    )
  }
  async function harness(tag: string) {
    const h = makeHome()
    const emitter = new PtyUsageEmitter()
    const projectDir = process.platform === 'win32' ? `C:/fake/pty-usage-g1-${tag}` : `/fake/pty-usage-g1-${tag}`
    const file = setupSessionFile(projectDir)
    const captured: PtyUsageEventFrame[] = []
    emitter.start({ sessionId: `sess-g1-${tag}`, projectDir, cliKind: 'claude', registryDir: NO_REGISTRY, emit: (f) => captured.push(f) })
    await wait(200)
    return { file, captured, done: () => { emitter.stop(); h.restore() } }
  }

  test('three records sharing one message.id with cumulative usage emit frames summing to the LAST record, not 3x', async () => {
    const t = await harness('a')
    try {
      writeFileSync(t.file, rec('u1', 'msg_1', { i: 100, o: 10, cr: 500 }), { flag: 'a' })
      writeFileSync(t.file, rec('u2', 'msg_1', { i: 100, o: 40, cr: 500 }), { flag: 'a' })
      writeFileSync(t.file, rec('u3', 'msg_1', { i: 100, o: 90, cr: 500 }), { flag: 'a' })
      await wait(900)
      expect(sum(t.captured)).toEqual({ i: 100, o: 90, cc: 0, cr: 500 })
      // first frame is the full first record; later frames carry only positive deltas
      expect(t.captured[0].input_tokens).toBe(100)
      expect(t.captured[0].output_tokens).toBe(10)
      expect(t.captured[0].cache_read_input_tokens).toBe(500)
      expect(t.captured[1].input_tokens).toBe(0)
      expect(t.captured[1].output_tokens).toBe(30)
      expect(t.captured[1].cache_read_input_tokens).toBe(0)
      expect(t.captured.every((f) => f.runner_type === 'pty-interactive')).toBe(true)
    } finally {
      t.done()
    }
  })

  test('a later same-id record with a SMALLER bucket emits nothing and does not lower the stored maximum', async () => {
    const t = await harness('b')
    try {
      writeFileSync(t.file, rec('u1', 'msg_2', { i: 100, o: 90, cr: 500 }), { flag: 'a' })
      await wait(700)
      expect(t.captured.length).toBe(1)
      writeFileSync(t.file, rec('u2', 'msg_2', { i: 100, o: 40, cr: 500 }), { flag: 'a' })
      await wait(700)
      expect(t.captured.length).toBe(1) // no negative / no frame
      writeFileSync(t.file, rec('u3', 'msg_2', { i: 100, o: 95, cr: 500 }), { flag: 'a' })
      await wait(700)
      expect(t.captured.length).toBe(2)
      expect(t.captured[1].output_tokens).toBe(5) // delta vs the kept maximum 90, not vs 40
      expect(t.captured.every((f) => f.input_tokens >= 0 && f.output_tokens >= 0 && f.cache_read_input_tokens >= 0 && f.cache_creation_input_tokens >= 0)).toBe(true)
      expect(sum(t.captured)).toEqual({ i: 100, o: 95, cc: 0, cr: 500 })
    } finally {
      t.done()
    }
  })

  test('a byte-identical record appended again (same id, same usage) emits nothing', async () => {
    const t = await harness('c')
    try {
      const line = rec('u1', 'msg_3', { i: 7, o: 3, cc: 2, cr: 11 })
      writeFileSync(t.file, line, { flag: 'a' })
      await wait(700)
      expect(t.captured.length).toBe(1)
      writeFileSync(t.file, line, { flag: 'a' })
      await wait(700)
      expect(t.captured.length).toBe(1)
      expect(sum(t.captured)).toEqual({ i: 7, o: 3, cc: 2, cr: 11 })
    } finally {
      t.done()
    }
  })

  test('records with no message.id keep uuid dedupe: same uuid twice emits once, different uuids emit each', async () => {
    const t = await harness('d')
    try {
      writeFileSync(t.file, rec('same', null, { i: 4, o: 2 }), { flag: 'a' })
      writeFileSync(t.file, rec('same', null, { i: 4, o: 2 }), { flag: 'a' })
      writeFileSync(t.file, rec('other', null, { i: 4, o: 2 }), { flag: 'a' })
      await wait(900)
      expect(t.captured.length).toBe(2)
      expect(sum(t.captured)).toEqual({ i: 8, o: 4, cc: 0, cr: 0 })
    } finally {
      t.done()
    }
  })

  test('a record with all-zero buckets is skipped before any bookkeeping (a later real record for that id still emits in full)', async () => {
    const t = await harness('e')
    try {
      writeFileSync(t.file, rec('u1', 'msg_z', { i: 0, o: 0 }), { flag: 'a' })
      await wait(700)
      expect(t.captured.length).toBe(0)
      writeFileSync(t.file, rec('u2', 'msg_z', { i: 5, o: 6 }), { flag: 'a' })
      await wait(700)
      expect(t.captured.length).toBe(1)
      expect(sum(t.captured)).toEqual({ i: 5, o: 6, cc: 0, cr: 0 })
    } finally {
      t.done()
    }
  })

  test('the per-key bookkeeping is bounded by SEEN_UUID_CAP (5000): after FIFO eviction the oldest id can emit again', async () => {
    const t = await harness('f')
    try {
      // 5001 distinct ids -> msg_0 is evicted (cap 5000, oldest first).
      let lines = ''
      for (let n = 0; n < 5001; n++) lines += rec(`u${n}`, `msg_${n}`, { i: 1, o: 1 })
      writeFileSync(t.file, lines, { flag: 'a' })
      await wait(2500)
      expect(t.captured.length).toBe(5001)
      // A still-retained id replays silently...
      writeFileSync(t.file, rec('r1', 'msg_5000', { i: 1, o: 1 }), { flag: 'a' })
      await wait(700)
      expect(t.captured.length).toBe(5001)
      // ...but the evicted oldest id emits again (the bound is real).
      writeFileSync(t.file, rec('r2', 'msg_0', { i: 1, o: 1 }), { flag: 'a' })
      await wait(700)
      expect(t.captured.length).toBe(5002)
    } finally {
      t.done()
    }
  })
})

/**
 * MSESS-06: several sessions in one directory. Each emitter follows its own CLI process through the CLI's registry
 * (`sessions/<pid>.json`), so what the hub sums per user is exactly what the transcripts say, once.
 */
describe('PtyUsageEmitter: sessions sharing one directory (CAP-05)', () => {
  const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
  let seq = 0

  /** A project folder, a registry, and helpers that act as the CLI would. */
  function world() {
    const projectDir = join(tmpdir(), `pty-usage-siblings-${process.pid}-${++seq}`)
    const registryDir = mkdtempSync(join(tmpdir(), 'pty-usage-registry-'))
    const r = resolveSessionDir(projectDir)
    if (!r.ok) throw new Error(r.error)
    mkdirSync(r.dir, { recursive: true })
    const emitters: PtyUsageEmitter[] = []
    const logs: string[] = []
    let msg = 0
    return {
      projectDir,
      registryDir,
      logs,
      open(sessionId: string, o: { cliPid?: number; now?: () => number } = {}) {
        const frames: PtyUsageEventFrame[] = []
        const e = new PtyUsageEmitter()
        emitters.push(e)
        e.start({
          sessionId,
          projectDir,
          cliKind: 'claude',
          registryDir,
          preExistingNames: snapshotPreExistingTranscripts(projectDir),
          emit: (f) => frames.push(f),
          onLog: (_l, m) => logs.push(m),
          now: o.now,
          cliPid: () => o.cliPid,
        })
        return { stop: () => e.stop(), ids: () => new Set(frames.map((f) => f.session_id)), tokens: () => frames.reduce((n, f) => n + f.input_tokens, 0) }
      },
      register(pid: number, sessionId: string, extra: Record<string, unknown> = {}) {
        writeFileSync(
          join(registryDir, `${pid}.json`),
          JSON.stringify({ pid, sessionId, cwd: projectDir, startedAt: Date.now(), kind: 'interactive', entrypoint: 'cli', ...extra }),
        )
      },
      turn(sessionId: string, tokens: number, at = Date.now() + 5) {
        const record = {
          type: 'assistant',
          uuid: `u${++msg}`,
          timestamp: new Date(at).toISOString(),
          message: { id: `m${msg}`, usage: { input_tokens: tokens, output_tokens: 0 } },
        }
        writeFileSync(join(r.dir, `${sessionId}.jsonl`), JSON.stringify(record) + '\n', { flag: 'a' })
      },
      done() {
        for (const e of emitters) e.stop()
        rmSync(registryDir, { recursive: true, force: true })
        rmSync(r.dir, { recursive: true, force: true })
      },
    }
  }

  test.concurrent('two terminals opened together: each turn is counted once, for the session that ran it', async () => {
    const w = world()
    try {
      const a = w.open('a', { cliPid: 101 })
      const b = w.open('b', { cliPid: 102 })
      w.register(101, uuid(1))
      w.register(102, uuid(2))
      w.turn(uuid(2), 200) // the second one prompts first
      await wait(1500)
      expect([a.tokens(), b.tokens()]).toEqual([0, 200])
      w.turn(uuid(1), 100)
      await wait(1700)
      expect([a.tokens(), b.tokens()]).toEqual([100, 200])
      expect([...a.ids(), ...b.ids()]).toEqual(['a', 'b'])
    } finally {
      w.done()
    }
  }, 15_000)

  test.concurrent('a first prompt sent long after the terminal opened is still counted', async () => {
    const w = world()
    let clock = Date.now()
    try {
      const a = w.open('a', { cliPid: 101, now: () => clock })
      w.register(101, uuid(1))
      clock += 10 * 60_000
      await wait(1200)
      w.turn(uuid(1), 100, clock)
      await wait(1700)
      expect(a.tokens()).toBe(100)
      expect(w.logs.some((m) => m.includes('gave up'))).toBe(false)
    } finally {
      w.done()
    }
  }, 15_000)

  test.concurrent('/clear moves the count to the new conversation; a resumed one does not recount its history', async () => {
    const w = world()
    try {
      w.turn(uuid(3), 5000, Date.now() - 60_000) // an earlier conversation, already counted
      const a = w.open('a', { cliPid: 101 })
      w.register(101, uuid(1))
      w.turn(uuid(1), 100)
      await wait(1500)
      w.register(101, uuid(2), { sessionSince: Date.now() })
      w.turn(uuid(2), 20)
      await wait(1700)
      expect(a.tokens()).toBe(120)
      w.register(101, uuid(3), { sessionSince: Date.now() })
      w.turn(uuid(3), 7)
      await wait(1700)
      expect(a.tokens()).toBe(127)
    } finally {
      w.done()
    }
  }, 15_000)

  test.concurrent('two terminals in ONE conversation count it once, and the second takes over when the first closes', async () => {
    const w = world()
    try {
      const a = w.open('a', { cliPid: 101 })
      w.register(101, uuid(1))
      await wait(50)
      const b = w.open('b', { cliPid: 102 })
      w.register(102, uuid(1))
      w.turn(uuid(1), 100)
      await wait(1700)
      expect(a.tokens() + b.tokens()).toBe(100)
      const [first, second] = a.tokens() ? [a, b] : [b, a]
      first.stop()
      await wait(1100)
      w.turn(uuid(1), 30)
      await wait(1700)
      expect([first.tokens(), second.tokens()]).toEqual([100, 30])
    } finally {
      w.done()
    }
  }, 15_000)

  test.concurrent('a shim pid (Windows claude.cmd) falls back to the directory, in start order, ignoring headless runs', async () => {
    const w = world()
    // The fallback opens 5s after the spawn; a clock that jumps past it stands in for the wait.
    let skew = 0
    const now = () => Date.now() + skew
    try {
      const a = w.open('a', { cliPid: 901, now })
      const b = w.open('b', { cliPid: 902, now })
      w.register(11, uuid(1), { startedAt: Date.now() + 10 })
      w.register(12, uuid(2), { startedAt: Date.now() + 20 })
      w.register(13, uuid(4), { startedAt: Date.now() + 5, kind: 'headless', entrypoint: 'sdk-cli' })
      w.register(14, uuid(5), { cwd: tmpdir() })
      w.turn(uuid(1), 100)
      w.turn(uuid(2), 200)
      w.turn(uuid(4), 9999)
      await wait(1200)
      expect(a.tokens() + b.tokens()).toBe(0) // still inside the grace
      skew = 6000
      await wait(1700)
      expect([a.tokens(), b.tokens()]).toEqual([100, 200])
    } finally {
      w.done()
    }
  }, 15_000)

  test.concurrent('more new processes than sessions: refuses to guess, and says so', async () => {
    const w = world()
    let skew = 0
    try {
      const a = w.open('a', { cliPid: 901, now: () => Date.now() + skew })
      w.register(11, uuid(1))
      w.register(12, uuid(2))
      w.turn(uuid(1), 100)
      skew = 6000
      await wait(1700)
      expect(a.tokens()).toBe(0)
      expect(w.logs.some((m) => m.includes('not guessing'))).toBe(true)
    } finally {
      w.done()
    }
  }, 15_000)

  test.concurrent('its own CLI is followed whatever entrypoint it reports', async () => {
    const w = world()
    try {
      const a = w.open('a', { cliPid: 101 })
      w.register(101, uuid(1), { entrypoint: 'something-new' })
      w.register(13, uuid(4), { kind: 'headless', entrypoint: 'sdk-cli' }) // reports its own usage
      w.turn(uuid(4), 9999)
      w.turn(uuid(1), 100)
      await wait(1700)
      expect(a.tokens()).toBe(100)
    } finally {
      w.done()
    }
  }, 15_000)

  test.concurrent('with a registry but no entry of its own it counts nothing, and says so', async () => {
    const w = world()
    let skew = 0
    try {
      const a = w.open('a', { cliPid: 901, now: () => Date.now() + skew })
      w.register(13, uuid(4), { kind: 'headless', entrypoint: 'sdk-cli' })
      w.turn(uuid(4), 9999)
      skew = 61_000
      await wait(1700)
      expect(a.tokens()).toBe(0)
      expect(w.logs.some((m) => m.includes('NOT being counted'))).toBe(true)
    } finally {
      w.done()
    }
  }, 15_000)

  test.concurrent('a CLI without the registry: two sessions never both count one transcript', async () => {
    const w = world()
    try {
      const a = w.open('a')
      const b = w.open('b')
      w.turn(uuid(1), 100)
      await wait(1700)
      expect(a.tokens() + b.tokens()).toBe(100)
      w.turn(uuid(2), 40)
      await wait(1700)
      expect([a.tokens(), b.tokens()].sort((x, y) => y - x)).toEqual([100, 40])
    } finally {
      w.done()
    }
  }, 15_000)

  test('a malformed or hostile registry entry is no entry', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pty-usage-registry-'))
    const ok = { pid: 1, sessionId: uuid(1), cwd: '/x', startedAt: 5 }
    try {
      const write = (v: unknown) => writeFileSync(join(dir, '1.json'), typeof v === 'string' ? v : JSON.stringify(v))
      write(ok)
      expect(readClaudeProcess(dir, 1)).toEqual(ok)
      for (const bad of ['{"pid":1,', 'null', { ...ok, pid: 2 }, { ...ok, sessionId: '../../secret' }, { ...ok, cwd: 3 }, { ...ok, startedAt: 'x' }]) {
        write(bad)
        expect(readClaudeProcess(dir, 1)).toBeNull()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
